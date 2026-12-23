import { DigestResourceLimitError } from '../errors';
import { normalizeOwnedBytes } from '../bytes';
import { PDF_LIMITS } from './limits';
import { invalidPdfError } from './errors';

export function hasPdfHeader(bytes: Uint8Array): boolean {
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

/** 统一 PDF 输入校验：非空字节、大小上限与 PDF 头魔数。 */
export function validatePdfInput(bytes: Uint8Array): void {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength === 0) throw invalidPdfError();
  if (bytes.byteLength > PDF_LIMITS.maxInputBytes) {
    throw new DigestResourceLimitError(
      `PDF 文件过大，超过本地解析上限（最多 ${PDF_LIMITS.maxInputBytes} 字节）`
    );
  }
  if (!hasPdfHeader(bytes)) throw invalidPdfError();
}

/** 校验后复制/复用为 pdfjs 可安全接管的自有字节视图。 */
export function preparePdfInput(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  validatePdfInput(bytes);
  return normalizeOwnedBytes(bytes);
}
