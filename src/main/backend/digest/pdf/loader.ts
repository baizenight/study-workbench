import { createRequire } from 'node:module';
import path from 'node:path';
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import { PDF_LIMITS, type PdfBudget } from './limits';

export const OPS = pdfjs.OPS;

function resolvePdfJsDir(): string | null {
  try {
    const require = createRequire(import.meta.url);
    return path.dirname(require.resolve('pdfjs-dist/package.json'));
  } catch {
    return null;
  }
}

function factoryUrl(directory: string | null, name: string): string | null {
  if (!directory) return null;
  const full = path.join(directory, name).replace(/\\/g, '/');
  return full.endsWith('/') ? full : `${full}/`;
}

const PDFJS_DIR = resolvePdfJsDir();
const CMAP_URL = factoryUrl(PDFJS_DIR, 'cmaps');
const STANDARD_FONTS_URL = factoryUrl(PDFJS_DIR, 'standard_fonts');

/**
 * 打开 PDF 文档并保证 loadingTask 在 finally 中被销毁（pdfjs v6 的清理入口为
 * loadingTask.destroy()，文档代理本身没有 destroy）。所有数据均以内存字节传入，
 * 不启用网络 fetch / eval / 系统字体，也不接受外部文件路径。
 */
export async function withPdfDocument<T>(
  bytes: Uint8Array,
  budget: PdfBudget,
  handler: (document: PDFDocumentProxy) => Promise<T>
): Promise<T> {
  budget.check();
  let loadingTask: ReturnType<typeof pdfjs.getDocument> | undefined;
  type DocumentInitOptions = NonNullable<Parameters<typeof pdfjs.getDocument>[0]>;
  const documentOptions: DocumentInitOptions & { isEvalSupported?: boolean } = {
    data: bytes,
    useWorkerFetch: false,
    isEvalSupported: false,
    verbosity: 0,
    stopAtErrors: false,
    useSystemFonts: false,
    disableFontFace: true,
    isOffscreenCanvasSupported: false,
    isImageDecoderSupported: false,
    useWasm: false,
    maxImageSize: PDF_LIMITS.maxImagePixels,
    ...(CMAP_URL ? { cMapUrl: CMAP_URL } : {}),
    ...(STANDARD_FONTS_URL ? { standardFontDataUrl: STANDARD_FONTS_URL } : {})
  };
  try {
    loadingTask = pdfjs.getDocument(documentOptions);
    const document = await budget.await(loadingTask.promise);
    return await handler(document);
  } finally {
    if (loadingTask) {
      try {
        await loadingTask.destroy();
      } catch {
        // 清理失败不影响主流程或错误语义
      }
    }
  }
}
