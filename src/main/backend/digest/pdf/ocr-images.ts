import { zlibSync } from 'fflate';
import type { PDFPageProxy } from 'pdfjs-dist';
import {
  DigestResourceLimitError,
  normalizeAbortError,
  throwIfAborted
} from '../errors';
import { invalidPdfError, mapPdfError } from './errors';
import { OPS } from './loader';
import { PDF_LIMITS, PdfBudget } from './limits';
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

export interface PdfOcrImagesOptions {
  readonly signal?: AbortSignal;
}

const MAX_OCR_PAGES = 50;
const MAX_IMAGES_PER_PAGE = 8;
const MAX_IMAGE_PIXELS = 16 * 1024 * 1024;
const MAX_OUTPUT_IMAGE_BYTES = 8 * 1024 * 1024;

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

function encodeImageObject(raw: unknown): PdfOcrImage | null {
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
  if (width * height > MAX_IMAGE_PIXELS) {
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
  if (png.length > MAX_OUTPUT_IMAGE_BYTES) {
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

async function extractPageOcrImages(page: PDFPageProxy, budget: PdfBudget): Promise<PdfOcrImage[]> {
  const operatorList = await budget.await(page.getOperatorList());
  const images: PdfOcrImage[] = [];
  const seen = new Set<string>();
  const add = (image: PdfOcrImage | null): void => {
    if (!image) return;
    if (images.length >= MAX_IMAGES_PER_PAGE) {
      throw new DigestResourceLimitError(
        `扫描 PDF 单页图片数量超过 OCR 上限（最多 ${MAX_IMAGES_PER_PAGE} 张）`
      );
    }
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
        add(encodeImageObject(page.objs.get(objId)));
      } catch (error) {
        if (error instanceof DigestResourceLimitError) throw error;
      }
      continue;
    }
    if (fn === OPS.paintInlineImageXObject) {
      const inline = Array.isArray(args) ? args[0] : undefined;
      if (!isRecord(inline)) continue;
      try {
        add(encodeImageObject(inline));
      } catch (error) {
        if (error instanceof DigestResourceLimitError) throw error;
      }
    }
  }
  return images;
}

function hasPdfHeader(bytes: Uint8Array): boolean {
  const limit = Math.min(bytes.byteLength, 1024);
  for (let index = 0; index <= limit - 6; index += 1) {
    if (
      bytes[index] === 0x25 &&
      bytes[index + 1] === 0x50 &&
      bytes[index + 2] === 0x44 &&
      bytes[index + 3] === 0x46 &&
      bytes[index + 4] === 0x2d
    ) {
      const version = bytes[index + 5] ?? 0;
      return version >= 0x30 && version <= 0x39;
    }
  }
  return false;
}

function normalizePdfInput(bytes: Uint8Array): Uint8Array {
  const isExactOwnedView =
    !Buffer.isBuffer(bytes) &&
    bytes.byteOffset === 0 &&
    bytes.byteLength === bytes.buffer.byteLength &&
    bytes.buffer instanceof ArrayBuffer;
  if (isExactOwnedView) return bytes;
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy;
}

/**
 * 从扫描 PDF 提取每页内嵌图片并编码为 PNG，供主线程调用视觉模型 OCR。
 * 解析仍在独立 worker 中完成；只返回页面像素图片与页码，不接收文件路径。
 */
export async function extractPdfOcrImages(
  bytes: Uint8Array,
  options: PdfOcrImagesOptions = {}
): Promise<PdfOcrPage[]> {
  const signal = options.signal;
  throwIfAborted(signal);
  if (!(bytes instanceof Uint8Array) || bytes.byteLength === 0) throw invalidPdfError();
  if (bytes.byteLength > PDF_LIMITS.maxInputBytes) {
    throw new DigestResourceLimitError(
      `PDF 文件过大，超过本地解析上限（最多 ${PDF_LIMITS.maxInputBytes} 字节）`
    );
  }
  if (!hasPdfHeader(bytes)) throw invalidPdfError();

  const budget = new PdfBudget(signal);
  try {
    const pdfBytes = normalizePdfInput(bytes);
    guardPdfStreams(pdfBytes, budget);
    return await withPdfDocument(pdfBytes, budget, async (document) => {
      if (!Number.isInteger(document.numPages) || document.numPages <= 0) {
        throw invalidPdfError();
      }
      if (document.numPages > MAX_OCR_PAGES) {
        throw new DigestResourceLimitError(
          `扫描 PDF 页数超过模型 OCR 上限（最多 ${MAX_OCR_PAGES} 页）`
        );
      }
      const pages: PdfOcrPage[] = [];
      for (let pageNumber = 1; pageNumber <= document.numPages; pageNumber += 1) {
        budget.check();
        await budget.yield();
        const page = await budget.await(document.getPage(pageNumber));
        try {
          pages.push({ pageNumber, images: await extractPageOcrImages(page, budget) });
        } finally {
          try {
            page.cleanup();
          } catch {
            // ignore cleanup failure
          }
        }
      }
      return pages;
    });
  } catch (error) {
    throw mapPdfError(normalizeAbortError(error, signal));
  }
}
