import { zlibSync } from 'fflate';
import type { PDFPageProxy } from 'pdfjs-dist';
import {
  DigestResourceLimitError,
  normalizeAbortError,
  throwIfAborted
} from '../errors';
import { invalidPdfError, mapPdfError } from './errors';
import { OPS } from './loader';
import { PdfBudget } from './limits';
import { preparePdfInput } from './input';
import { decodedBase64Bytes } from '../bytes';
import { withPdfDocument } from './loader';
import { guardPdfStreams } from './stream-guard';

export interface PdfOcrImage {
  readonly width: number;
  readonly height: number;
  readonly mimeType: 'image/png';
  readonly base64: string;
}

export interface PdfOcrPage {
  readonly pageNumber: number;
  readonly images: readonly PdfOcrImage[];
}

export interface PdfOcrLimits {
  readonly maxPages: number;
  readonly maxImagesPerPage: number;
  readonly maxImagePixels: number;
  readonly maxImageBytes: number;
  readonly maxTotalImageBytes: number;
}

export const PDF_OCR_LIMITS: PdfOcrLimits = Object.freeze({
  maxPages: 50,
  maxImagesPerPage: 8,
  maxImagePixels: 16 * 1024 * 1024,
  maxImageBytes: 8 * 1024 * 1024,
  maxTotalImageBytes: 32 * 1024 * 1024
});

export interface PdfOcrImagesOptions {
  readonly signal?: AbortSignal;
  /** 按页回调；调用方处理完当前页后才会提取下一页，避免全量 base64 累积。 */
  readonly onPage: (page: PdfOcrPage) => void | Promise<void>;
  /** 测试可覆盖预算上限以验证边界行为；生产使用 PDF_OCR_LIMITS。 */
  readonly limits?: Partial<PdfOcrLimits>;
}

let crcTable: Uint32Array | null = null;

function getCrcTable(): Uint32Array {
  if (crcTable) return crcTable;
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  crcTable = table;
  return table;
}

function crc32(bytes: Uint8Array): number {
  const table = getCrcTable();
  let crc = 0xffffffff;
  for (let index = 0; index < bytes.length; index += 1) {
    crc = table[(crc ^ bytes[index]!) & 0xff]! ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function writeUint32BE(target: Uint8Array, offset: number, value: number): void {
  target[offset] = (value >>> 24) & 0xff;
  target[offset + 1] = (value >>> 16) & 0xff;
  target[offset + 2] = (value >>> 8) & 0xff;
  target[offset + 3] = value & 0xff;
}

function pngChunk(type: string, data: Uint8Array): Uint8Array {
  const chunk = new Uint8Array(12 + data.length);
  writeUint32BE(chunk, 0, data.length);
  for (let index = 0; index < 4; index += 1) {
    chunk[4 + index] = type.charCodeAt(index);
  }
  chunk.set(data, 8);
  const crc = crc32(chunk.subarray(4, 8 + data.length));
  writeUint32BE(chunk, 8 + data.length, crc);
  return chunk;
}

function concatBytes(chunks: readonly Uint8Array[]): Uint8Array {
  let total = 0;
  for (const chunk of chunks) total += chunk.length;
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.length;
  }
  return merged;
}

function encodePng(width: number, height: number, colorType: 2 | 6, pixels: Uint8Array): Uint8Array {
  const bytesPerPixel = colorType === 6 ? 4 : 3;
  const rowLength = width * bytesPerPixel;
  const raw = new Uint8Array((rowLength + 1) * height);
  for (let y = 0; y < height; y += 1) {
    const targetOffset = y * (rowLength + 1);
    raw[targetOffset] = 0;
    raw.set(pixels.subarray(y * rowLength, (y + 1) * rowLength), targetOffset + 1);
  }
  const ihdr = new Uint8Array(13);
  writeUint32BE(ihdr, 0, width);
  writeUint32BE(ihdr, 4, height);
  ihdr[8] = 8;
  ihdr[9] = colorType;
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  const signature = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  return concatBytes([
    signature,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', zlibSync(raw, { level: 6 })),
    pngChunk('IEND', new Uint8Array())
  ]);
}

interface DecodedImageLike {
  width?: unknown;
  height?: unknown;
  kind?: unknown;
  data?: unknown;
}

/** 将 pdfjs 解码后的图像对象（RGB/RGBA/1bpp）编码为 PNG base64；不支持的格式返回 null。 */
export function encodePdfImageObject(
  raw: unknown,
  limits: PdfOcrLimits = PDF_OCR_LIMITS
): PdfOcrImage | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const image = raw as DecodedImageLike;
  const width = image.width;
  const height = image.height;
  const kind = image.kind;
  const data = image.data;
  if (
    typeof width !== 'number' ||
    typeof height !== 'number' ||
    !Number.isInteger(width) ||
    !Number.isInteger(height) ||
    width <= 0 ||
    height <= 0 ||
    !(data instanceof Uint8Array || data instanceof Uint8ClampedArray)
  ) {
    return null;
  }
  if (width * height > limits.maxImagePixels) {
    throw new DigestResourceLimitError('扫描 PDF 页面图像像素过大，无法进行 OCR');
  }

  let colorType: 2 | 6;
  let pixels: Uint8Array;
  if (kind === 3) {
    if (data.length < width * height * 4) return null;
    colorType = 6;
    pixels = new Uint8Array(data.buffer, data.byteOffset, width * height * 4);
  } else if (kind === 2) {
    if (data.length < width * height * 3) return null;
    colorType = 2;
    pixels = new Uint8Array(data.buffer, data.byteOffset, width * height * 3);
  } else if (kind === 1) {
    const rowBytes = Math.ceil(width / 8);
    if (data.length < rowBytes * height) return null;
    colorType = 2;
    const rgb = new Uint8Array(width * height * 3);
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const byte = data[y * rowBytes + (x >> 3)] ?? 0;
        const bit = (byte >> (7 - (x & 7))) & 1;
        const value = bit === 0 ? 0 : 255;
        const offset = (y * width + x) * 3;
        rgb[offset] = value;
        rgb[offset + 1] = value;
        rgb[offset + 2] = value;
      }
    }
    pixels = rgb;
  } else {
    return null;
  }

  const png = encodePng(width, height, colorType, pixels);
  if (png.length > limits.maxImageBytes) {
    throw new DigestResourceLimitError('扫描 PDF 单页图像过大，无法提交给视觉模型');
  }
  return {
    width,
    height,
    mimeType: 'image/png',
    base64: Buffer.from(png).toString('base64')
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

async function extractPageOcrImages(
  page: PDFPageProxy,
  budget: PdfBudget,
  limits: PdfOcrLimits,
  totalBudget: { usedBytes: number }
): Promise<PdfOcrImage[]> {
  const operatorList = await budget.await(page.getOperatorList());
  const images: PdfOcrImage[] = [];
  const seen = new Set<string>();
  const add = (image: PdfOcrImage | null): void => {
    if (!image) return;
    if (images.length >= limits.maxImagesPerPage) {
      throw new DigestResourceLimitError(
        `扫描 PDF 单页图片数量超过 OCR 上限（最多 ${limits.maxImagesPerPage} 张）`
      );
    }
    const bytes = decodedBase64Bytes(image.base64);
    if (totalBudget.usedBytes + bytes > limits.maxTotalImageBytes) {
      throw new DigestResourceLimitError(
        `扫描 PDF 图片总大小超过 OCR 预算上限（最多 ${limits.maxTotalImageBytes} 字节）`
      );
    }
    totalBudget.usedBytes += bytes;
    images.push(image);
  };

  for (let index = 0; index < operatorList.fnArray.length; index += 1) {
    if ((index & 2047) === 0) budget.check();
    const fn = operatorList.fnArray[index];
    const args = operatorList.argsArray[index];
    if (fn === OPS.paintImageXObject) {
      const objId = Array.isArray(args) ? args[0] : undefined;
      if (typeof objId !== 'string' || seen.has(objId)) continue;
      seen.add(objId);
      if (!page.objs.has(objId)) continue;
      try {
        add(encodePdfImageObject(page.objs.get(objId), limits));
      } catch (error) {
        if (error instanceof DigestResourceLimitError) throw error;
      }
      continue;
    }
    if (fn === OPS.paintInlineImageXObject) {
      const inline = Array.isArray(args) ? args[0] : undefined;
      if (!isRecord(inline)) continue;
      try {
        add(encodePdfImageObject(inline, limits));
      } catch (error) {
        if (error instanceof DigestResourceLimitError) throw error;
      }
    }
  }
  return images;
}

/**
 * 从扫描 PDF 按页流式提取内嵌图片并编码为 PNG，供主线程逐页调用视觉模型 OCR。
 * 只在校验与内存中解析；每页编码后立即回调（worker 中等待主线程 ack 后才处理下一页），
 * 不在解析器内累积全部页面 base64。总 PNG 字节数有预算上限。
 */
export async function extractPdfOcrImages(
  bytes: Uint8Array,
  options: PdfOcrImagesOptions
): Promise<{ pageCount: number }> {
  const signal = options.signal;
  const limits: PdfOcrLimits = { ...PDF_OCR_LIMITS, ...(options.limits ?? {}) };
  throwIfAborted(signal);
  const budget = new PdfBudget(signal);
  try {
    const pdfBytes = preparePdfInput(bytes);
    guardPdfStreams(pdfBytes, budget);
    return await withPdfDocument(pdfBytes, budget, async (document) => {
      if (!Number.isInteger(document.numPages) || document.numPages <= 0) {
        throw invalidPdfError();
      }
      if (document.numPages > limits.maxPages) {
        throw new DigestResourceLimitError(
          `扫描 PDF 页数超过模型 OCR 上限（最多 ${limits.maxPages} 页）`
        );
      }
      const totalBudget = { usedBytes: 0 };
      let pageCount = 0;
      for (let pageNumber = 1; pageNumber <= document.numPages; pageNumber += 1) {
        budget.check();
        await budget.yield();
        const page = await budget.await(document.getPage(pageNumber));
        let images: PdfOcrImage[];
        try {
          images = await extractPageOcrImages(page, budget, limits, totalBudget);
        } finally {
          try {
            page.cleanup();
          } catch {
            // ignore cleanup failure
          }
        }
        pageCount = pageNumber;
        await options.onPage({ pageNumber, images });
        throwIfAborted(signal);
      }
      return { pageCount };
    });
  } catch (error) {
    throw mapPdfError(normalizeAbortError(error, signal));
  }
}
