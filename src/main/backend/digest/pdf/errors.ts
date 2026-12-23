import {
  DigestCancelledError,
  DigestResourceLimitError,
  DigestTimeoutError
} from '../errors';
import { PDF_LIMITS } from './limits';

export const PDF_INVALID_MESSAGE = '不是有效的 PDF 文件';
export const PDF_ENCRYPTED_MESSAGE = 'PDF 已加密，无法提取文字层';
export const PDF_SCANNED_MESSAGE = 'PDF 缺少可提取的文字层（扫描件暂不支持 OCR）';

export type PdfDigestErrorCode =
  | 'PDF_INVALID'
  | 'PDF_ENCRYPTED'
  | 'PDF_NO_TEXT_LAYER'
  | 'PDF_PARSE_FAILED';

/** 面向用户的 PDF 解析错误（消息仅用于展示，控制流使用 code 判定）。 */
export class PdfDigestError extends Error {
  readonly code: PdfDigestErrorCode;

  constructor(message: string, code: PdfDigestErrorCode = 'PDF_PARSE_FAILED') {
    super(message);
    this.name = 'PdfDigestError';
    this.code = code;
  }
}

export function invalidPdfError(): PdfDigestError {
  return new PdfDigestError(PDF_INVALID_MESSAGE, 'PDF_INVALID');
}

export function scannedPdfError(): PdfDigestError {
  return new PdfDigestError(PDF_SCANNED_MESSAGE, 'PDF_NO_TEXT_LAYER');
}

function isStackOverflowError(error: unknown): boolean {
  if (error instanceof RangeError) return true;
  if (!(error instanceof Error)) return false;
  if (error.name === 'RangeError' || error.name === 'InternalErrorException') return true;
  const message = error.message.toLowerCase();
  return (
    message.includes('call stack') ||
    message.includes('too much recursion') ||
    message.includes('stack size')
  );
}

/** 把 pdfjs 抛出的底层异常映射为可读中文错误，取消/超时/资源上限保持原类型。 */
export function mapPdfError(error: unknown): Error {
  if (
    error instanceof DigestCancelledError ||
    error instanceof DigestTimeoutError ||
    error instanceof DigestResourceLimitError ||
    error instanceof PdfDigestError
  ) {
    return error;
  }
  if (isStackOverflowError(error)) {
    return new DigestResourceLimitError('PDF 结构过深或过于复杂，无法解析');
  }
  if (error instanceof Error && error.name === 'TimeoutError') {
    return new DigestTimeoutError(PDF_LIMITS.parseBudgetMs, 'PDF 解析超时');
  }
  if (error instanceof Error) {
    switch (error.name) {
      case 'PasswordException':
        return new PdfDigestError(PDF_ENCRYPTED_MESSAGE, 'PDF_ENCRYPTED');
      case 'InvalidPDFException':
      case 'FormatError':
        return new PdfDigestError(PDF_INVALID_MESSAGE, 'PDF_INVALID');
      case 'UnknownErrorException': {
        const message = error.message.toLowerCase();
        if (
          message.includes('circular') ||
          message.includes('invalid') ||
          message.includes('structure') ||
          message.includes('format')
        ) {
          return new PdfDigestError(PDF_INVALID_MESSAGE, 'PDF_INVALID');
        }
        return new PdfDigestError('PDF 解析失败，文件可能已损坏', 'PDF_PARSE_FAILED');
      }
      default:
        break;
    }
    const message = error.message.trim();
    if (message.length > 0) return new PdfDigestError(`PDF 解析失败：${message}`, 'PDF_PARSE_FAILED');
  }
  return new PdfDigestError('PDF 解析失败，文件可能已损坏', 'PDF_PARSE_FAILED');
}
