import { inflateSync } from 'node:zlib';
import { DigestResourceLimitError } from '../errors';
import { PDF_LIMITS, type PdfBudget } from './limits';

/**
 * 轻量流预检：在交给 pdfjs 之前线性扫描 PDF 流对象，限制声明长度、流数量与
 * FlateDecode 解压膨胀量，避免压缩炸弹在 pdfjs 内部耗尽内存。
 * 仅检查非图片的 FlateDecode 流；解压失败（损坏/其它过滤器）交由 pdfjs 处理。
 */

const LENGTH_RE = /\/Length\s+(\d+)(?!\d)(?!\s+\d+\s+R)/;
const FILTER_RE = /\/Filter\s*(\[[^\]]*\]|\/[A-Za-z0-9]+)/;
const IMAGE_SUBTYPE_RE = /\/Subtype\s*\/Image\b/;
const FLATE_RE = /\/FlateDecode\b/;
const ENDSTREAM = Buffer.from('endstream', 'latin1');
const MAX_DICT_BYTES = 64 * 1024;

function isWhitespaceByte(byte: number): boolean {
  return byte === 0 || byte === 9 || byte === 10 || byte === 12 || byte === 13 || byte === 32;
}

function isStreamKeywordAt(buffer: Buffer, index: number): boolean {
  if (index > 0) {
    const previous = buffer[index - 1] ?? 0;
    if (!isWhitespaceByte(previous) && previous !== 0x3e) return false;
  }
  const after = buffer[index + 6];
  if (after === undefined) return false;
  return after === 0x0d || after === 0x0a || after === 0x20 || after === 0x09;
}

function findDictionaryStart(buffer: Buffer, endIndex: number): number {
  const lowerBound = Math.max(0, endIndex - MAX_DICT_BYTES);
  let depth = 0;
  for (let index = endIndex; index > lowerBound; index -= 1) {
    if (index < 1) break;
    const current = buffer[index];
    const previous = buffer[index - 1];
    if (current === 0x3e && previous === 0x3e) {
      depth += 1;
      index -= 1;
      continue;
    }
    if (current === 0x3c && previous === 0x3c) {
      depth -= 1;
      if (depth === 0) return index - 1;
      index -= 1;
    }
  }
  return -1;
}

function locateDataStart(buffer: Buffer, keywordEnd: number): number {
  let position = keywordEnd;
  if (buffer[position] === 0x0d) {
    position += 1;
    if (buffer[position] === 0x0a) position += 1;
    return position;
  }
  if (buffer[position] === 0x0a) return position + 1;
  while (buffer[position] === 0x20 || buffer[position] === 0x09) position += 1;
  if (buffer[position] === 0x0d) {
    position += 1;
    if (buffer[position] === 0x0a) position += 1;
    return position;
  }
  if (buffer[position] === 0x0a) return position + 1;
  return -1;
}

export function guardPdfStreams(bytes: Uint8Array, budget: PdfBudget): void {
  budget.check();
  const buffer = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let searchFrom = 0;
  let scannedStreams = 0;
  let inflatedBytes = 0;

  while (searchFrom < buffer.length) {
    const keywordIndex = buffer.indexOf('stream', searchFrom, 'latin1');
    if (keywordIndex < 0) break;
    const keywordEnd = keywordIndex + 6;
    if (!isStreamKeywordAt(buffer, keywordIndex)) {
      searchFrom = keywordIndex + 1;
      continue;
    }

    let headerEnd = keywordIndex - 1;
    while (headerEnd >= 0 && isWhitespaceByte(buffer[headerEnd] ?? 0)) headerEnd -= 1;
    if (headerEnd < 1 || buffer[headerEnd] !== 0x3e || buffer[headerEnd - 1] !== 0x3e) {
      searchFrom = keywordEnd;
      continue;
    }
    const dictStart = findDictionaryStart(buffer, headerEnd);
    if (dictStart < 0) {
      searchFrom = keywordEnd;
      continue;
    }
    const dataStart = locateDataStart(buffer, keywordEnd);
    if (dataStart < 0) {
      searchFrom = keywordEnd;
      continue;
    }

    scannedStreams += 1;
    if (scannedStreams > PDF_LIMITS.maxScannedStreams) {
      throw new DigestResourceLimitError(
        `PDF 流对象数量超过上限（最多 ${PDF_LIMITS.maxScannedStreams} 个）`
      );
    }
    if ((scannedStreams & 127) === 0) budget.check();

    const dictText = buffer.toString('latin1', dictStart, headerEnd + 1);
    const lengthMatch = LENGTH_RE.exec(dictText);
    let declaredLength: number | null = null;
    if (lengthMatch?.[1] !== undefined) {
      declaredLength = Number(lengthMatch[1]);
      if (!Number.isSafeInteger(declaredLength) || declaredLength > PDF_LIMITS.maxDeclaredStreamBytes) {
        throw new DigestResourceLimitError(
          `PDF 流长度超过上限（最多 ${PDF_LIMITS.maxDeclaredStreamBytes} 字节）`
        );
      }
    }

    let dataEnd = -1;
    let nextSearch = -1;
    if (declaredLength !== null && dataStart + declaredLength <= buffer.length) {
      dataEnd = dataStart + declaredLength;
      const endstreamIndex = buffer.indexOf(ENDSTREAM, dataEnd);
      nextSearch =
        endstreamIndex >= 0 && endstreamIndex - dataEnd <= 4096
          ? endstreamIndex + ENDSTREAM.length
          : dataEnd;
    } else {
      const endstreamIndex = buffer.indexOf(ENDSTREAM, dataStart);
      if (endstreamIndex < 0) break;
      dataEnd = endstreamIndex;
      while (dataEnd > dataStart) {
        const byte = buffer[dataEnd - 1] ?? 0;
        if (byte === 0x0a || byte === 0x0d || byte === 0x20 || byte === 0x09) dataEnd -= 1;
        else break;
      }
      nextSearch = endstreamIndex + ENDSTREAM.length;
    }

    if (dataEnd > dataStart && !IMAGE_SUBTYPE_RE.test(dictText)) {
      const filterMatch = FILTER_RE.exec(dictText);
      const filterText = filterMatch?.[1] ?? '';
      if (FLATE_RE.test(filterText)) {
        const remainingTotal = PDF_LIMITS.maxTotalInflatedStreamBytes - inflatedBytes;
        if (remainingTotal <= 0) {
          throw new DigestResourceLimitError('PDF 压缩流解压总量超过安全上限');
        }
        const maxOutputLength = Math.min(PDF_LIMITS.maxInflatedStreamBytes, remainingTotal);
        try {
          const inflated = inflateSync(buffer.subarray(dataStart, dataEnd), { maxOutputLength });
          inflatedBytes += inflated.byteLength;
          if (inflatedBytes > PDF_LIMITS.maxTotalInflatedStreamBytes) {
            throw new DigestResourceLimitError('PDF 压缩流解压总量超过安全上限');
          }
        } catch (error) {
          if (error instanceof DigestResourceLimitError) throw error;
          if (
            error instanceof RangeError ||
            (error instanceof Error && (error as { code?: unknown }).code === 'ERR_BUFFER_TOO_LARGE')
          ) {
            throw new DigestResourceLimitError('PDF 压缩流解压后超出安全上限');
          }
          // 损坏或未识别的压缩流交给 pdfjs 容错/报错
        }
      }
    }

    searchFrom = Math.max(keywordEnd, nextSearch);
  }
}
