import { DigestResourceLimitError, normalizeAbortError, throwIfAborted } from './errors';
import {
  PDF_INVALID_MESSAGE,
  PdfDigestError,
  invalidPdfError,
  mapPdfError,
  scannedPdfError
} from './pdf/errors';
import { extractPageImages } from './pdf/image-extract';
import { preparePdfInput } from './pdf/input';
import { PDF_LIMITS, PdfBudget } from './pdf/limits';
import { withPdfDocument } from './pdf/loader';
import { renderPdfMarkdown, type PdfPageRenderData } from './pdf/render';
import { guardPdfStreams } from './pdf/stream-guard';
import { buildLines, extractPageText } from './pdf/text-extract';

export interface PdfDigestOptions {
  readonly title: string;
  readonly signal?: AbortSignal;
}

/**
 * 消化 PDF 文字层并输出结构化 Markdown（标题、页码、标题层级、段落、GFM 表格、
 * 块级公式与图片位置）。底层由 pdfjs-dist 解析，所有失败均转换为可读错误。
 */
export async function digestPdf(bytes: Uint8Array, options: PdfDigestOptions): Promise<string> {
  const signal = options.signal;
  throwIfAborted(signal);

  const budget = new PdfBudget(signal);
  try {
    const pdfBytes = preparePdfInput(bytes);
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

      if (!hasAnyText) throw scannedPdfError();
      budget.check();
      return renderPdfMarkdown(options.title, pages, budget);
    });
  } catch (error) {
    const normalized = normalizeAbortError(error, signal);
    throw mapPdfError(normalized);
  }
}
