import { DigestResourceLimitError, normalizeAbortError, throwIfAborted } from './errors';
import {
  PDF_INVALID_MESSAGE,
  PDF_SCANNED_MESSAGE,
  PdfDigestError,
  invalidPdfError,
  mapPdfError
} from './pdf/errors';
import { extractPageImages } from './pdf/image-extract';
import { PDF_LIMITS, PdfBudget } from './pdf/limits';
import { withPdfDocument } from './pdf/loader';
import { renderPdfMarkdown, type PdfPageRenderData } from './pdf/render';
import { guardPdfStreams } from './pdf/stream-guard';
import { buildLines, extractPageText } from './pdf/text-extract';

export interface PdfDigestOptions {
  readonly title: string;
  readonly signal?: AbortSignal;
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

/**
 * 仅当输入无法直接、安全地交给 pdfjs 时复制一次：
 * Buffer 会与其它缓冲区共享内存池，子视图/共享缓冲区也会导致 pdfjs 转移整个底层 ArrayBuffer。
 * 其它精确覆盖自身 ArrayBuffer 的 Uint8Array 直接传递（归 pdfjs 所有并被其转移）。
 */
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
 * 消化 PDF 文字层并输出结构化 Markdown（标题、页码、标题层级、段落、GFM 表格、
 * 块级公式与图片位置）。底层由 pdfjs-dist 解析，所有失败均转换为可读错误。
 */
export async function digestPdf(bytes: Uint8Array, options: PdfDigestOptions): Promise<string> {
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
        throw new PdfDigestError(PDF_INVALID_MESSAGE);
      }
      if (document.numPages > PDF_LIMITS.maxPages) {
        throw new DigestResourceLimitError(
          `PDF 页数超过上限（最多 ${PDF_LIMITS.maxPages} 页）`
        );
      }

      const pages: PdfPageRenderData[] = [];
      let hasAnyText = false;
      let totalTextChars = 0;

      for (let pageNumber = 1; pageNumber <= document.numPages; pageNumber += 1) {
        budget.check();
        await budget.yield();
        const page = await budget.await(document.getPage(pageNumber));
        try {
          const extracted = await extractPageText(page, budget);
          if (extracted.hasText) {
            hasAnyText = true;
            totalTextChars += extracted.charCount;
            if (totalTextChars > PDF_LIMITS.maxTotalTextChars) {
              throw new DigestResourceLimitError(
                `PDF 文字总量超过上限（最多 ${PDF_LIMITS.maxTotalTextChars} 字符）`
              );
            }
          }
          const images = await extractPageImages(page, budget);
          pages.push({ lines: buildLines(extracted.items), images });
        } finally {
          try {
            page.cleanup();
          } catch {
            // 页面清理失败不影响已抽取内容
          }
        }
      }

      if (!hasAnyText) throw new PdfDigestError(PDF_SCANNED_MESSAGE);
      budget.check();
      return renderPdfMarkdown(options.title, pages, budget);
    });
  } catch (error) {
    const normalized = normalizeAbortError(error, signal);
    throw mapPdfError(normalized);
  }
}
