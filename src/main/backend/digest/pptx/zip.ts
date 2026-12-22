import { unzipSync } from 'fflate';
import { DigestResourceLimitError, throwIfAborted } from '../errors';

/** ZIP 结构损坏统一提示（不暴露底层异常细节）。 */
export const CORRUPT_ZIP_MESSAGE = '不是有效的 PPTX 文件（ZIP 结构损坏）';

/** ZIP 防御上限：条目数、单条目解压大小、总解压大小。 */
const MAX_ZIP_ENTRIES = 4096;
const MAX_ENTRY_UNCOMPRESSED_BYTES = 64 * 1024 * 1024;
const MAX_TOTAL_UNCOMPRESSED_BYTES = 256 * 1024 * 1024;

function corruptZipError(): Error {
  return new Error(CORRUPT_ZIP_MESSAGE);
}

const CRC32_TABLE = ((): Uint32Array => {
  const table = new Uint32Array(256);
  for (let index = 0; index < 256; index += 1) {
    let value = index;
    for (let bit = 0; bit < 8; bit += 1) {
      value = (value & 1) !== 0 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    }
    table[index] = value >>> 0;
  }
  return table;
})();

function crc32(data: Uint8Array): number {
  let crc = 0xffffffff;
  for (let index = 0; index < data.length; index += 1) {
    const tableValue = CRC32_TABLE[(crc ^ data[index]!) & 0xff]!;
    crc = tableValue ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

const UTF8_DECODER = new TextDecoder('utf-8');

function decodeUtf8(bytes: Uint8Array): string {
  return UTF8_DECODER.decode(bytes);
}

/** 校验并规范化 ZIP 条目名；拒绝绝对路径、盘符与路径穿越。 */
function normalizeZipEntryName(rawName: string): string | null {
  if (!rawName || rawName.includes('\0')) return null;
  const name = rawName.replace(/\\/g, '/');
  if (name.startsWith('/') || /^[A-Za-z]:/.test(name)) return null;
  if (name.split('/').some((segment) => segment === '..')) return null;
  return name;
}

function readUint16(view: DataView, offset: number): number {
  return view.getUint16(offset, true);
}

function readUint32(view: DataView, offset: number): number {
  return view.getUint32(offset, true);
}

interface ZipEntryMeta {
  readonly name: string;
  readonly method: number;
  readonly crc: number;
  readonly compressedSize: number;
  readonly uncompressedSize: number;
  readonly localHeaderOffset: number;
}

function findEocdOffset(view: DataView, length: number): number {
  if (length < 22) throw corruptZipError();
  let eocdOffset = -1;
  let fallbackOffset = -1;
  const scanStart = Math.max(0, length - 22 - 0xffff);
  for (let offset = length - 22; offset >= scanStart; offset -= 1) {
    if (readUint32(view, offset) !== 0x06054b50) continue;
    const commentLength = readUint16(view, offset + 20);
    if (offset + 22 + commentLength === length) {
      eocdOffset = offset;
      break;
    }
    if (fallbackOffset === -1) fallbackOffset = offset;
  }
  if (eocdOffset === -1) eocdOffset = fallbackOffset;
  if (eocdOffset < 0) throw corruptZipError();
  return eocdOffset;
}

function resourceLimitError(message: string): Error {
  return new DigestResourceLimitError(message);
}

/** 扫描中央目录：只读元数据，限制条目数/单条目与总解压大小，并校验路径安全。 */
function readCentralDirectory(
  bytes: Uint8Array,
  view: DataView,
  signal: AbortSignal | undefined
): Map<string, ZipEntryMeta> {
  const length = bytes.byteLength;
  const eocdOffset = findEocdOffset(view, length);
  const diskNumber = readUint16(view, eocdOffset + 4);
  const centralDisk = readUint16(view, eocdOffset + 6);
  const entriesOnDisk = readUint16(view, eocdOffset + 8);
  const totalEntries = readUint16(view, eocdOffset + 10);
  const centralSize = readUint32(view, eocdOffset + 12);
  const centralOffset = readUint32(view, eocdOffset + 16);

  if (diskNumber !== 0 || centralDisk !== 0 || entriesOnDisk !== totalEntries) {
    throw corruptZipError();
  }
  if (
    totalEntries === 0xffff ||
    centralSize === 0xffffffff ||
    centralOffset === 0xffffffff
  ) {
    throw corruptZipError();
  }
  if (totalEntries > MAX_ZIP_ENTRIES) {
    throw resourceLimitError(
      `PPTX 文件条目数量超过安全上限（最多 ${MAX_ZIP_ENTRIES} 个）`
    );
  }
  if (centralOffset > length || centralOffset + centralSize > length) {
    throw corruptZipError();
  }

  const entries = new Map<string, ZipEntryMeta>();
  let cursor = centralOffset;
  let totalUncompressed = 0;

  for (let index = 0; index < totalEntries; index += 1) {
    throwIfAborted(signal);
    if (cursor + 46 > length || readUint32(view, cursor) !== 0x02014b50) {
      throw corruptZipError();
    }
    const flags = readUint16(view, cursor + 8);
    const method = readUint16(view, cursor + 10);
    const crc = readUint32(view, cursor + 16);
    const compressedSize = readUint32(view, cursor + 20);
    const uncompressedSize = readUint32(view, cursor + 24);
    const nameLength = readUint16(view, cursor + 28);
    const extraLength = readUint16(view, cursor + 30);
    const commentLength = readUint16(view, cursor + 32);
    const localHeaderOffset = readUint32(view, cursor + 42);
    const nextCursor = cursor + 46 + nameLength + extraLength + commentLength;
    if (nextCursor > length) throw corruptZipError();

    if (
      compressedSize === 0xffffffff ||
      uncompressedSize === 0xffffffff ||
      localHeaderOffset === 0xffffffff
    ) {
      throw corruptZipError();
    }
    if (uncompressedSize > MAX_ENTRY_UNCOMPRESSED_BYTES) {
      throw resourceLimitError(
        `PPTX 文件单条解压后大小超过安全上限（最多 ${MAX_ENTRY_UNCOMPRESSED_BYTES / (1024 * 1024)} MB）`
      );
    }
    totalUncompressed += uncompressedSize;
    if (totalUncompressed > MAX_TOTAL_UNCOMPRESSED_BYTES) {
      throw resourceLimitError(
        `PPTX 文件解压后总大小超过安全上限（最多 ${MAX_TOTAL_UNCOMPRESSED_BYTES / (1024 * 1024)} MB）`
      );
    }
    if ((flags & 0x1) !== 0) throw corruptZipError();
    if (method !== 0 && method !== 8) throw corruptZipError();

    const rawName = decodeUtf8(bytes.subarray(cursor + 46, cursor + 46 + nameLength));
    const entryName = normalizeZipEntryName(rawName);
    if (entryName === null) throw corruptZipError();
    cursor = nextCursor;
    if (entryName.endsWith('/')) continue;
    entries.set(entryName, {
      name: entryName,
      method,
      crc,
      compressedSize,
      uncompressedSize,
      localHeaderOffset
    });
  }

  return entries;
}

function validateLocalHeaders(
  bytes: Uint8Array,
  view: DataView,
  entries: ReadonlyMap<string, ZipEntryMeta>,
  signal: AbortSignal | undefined
): void {
  const length = bytes.byteLength;
  for (const meta of entries.values()) {
    throwIfAborted(signal);
    const offset = meta.localHeaderOffset;
    if (offset + 30 > length || readUint32(view, offset) !== 0x04034b50) {
      throw corruptZipError();
    }
    const localFlags = readUint16(view, offset + 6);
    const localMethod = readUint16(view, offset + 8);
    if ((localFlags & 0x1) !== 0 || localMethod !== meta.method) {
      throw corruptZipError();
    }
    const localNameLength = readUint16(view, offset + 26);
    const localExtraLength = readUint16(view, offset + 28);
    const dataStart = offset + 30 + localNameLength + localExtraLength;
    if (dataStart > length || meta.compressedSize > length - dataStart) {
      throw corruptZipError();
    }
  }
}

export interface PptxZipArchive {
  has(name: string): boolean;
  listNames(): string[];
  readPart(name: string): Uint8Array | undefined;
  prefetch(names: Iterable<string>): void;
}

class OnDemandZipArchive implements PptxZipArchive {
  private readonly entries: ReadonlyMap<string, ZipEntryMeta>;
  private readonly extracted = new Map<string, Uint8Array>();

  constructor(
    private readonly bytes: Uint8Array,
    entries: ReadonlyMap<string, ZipEntryMeta>,
    private readonly signal: AbortSignal | undefined
  ) {
    this.entries = entries;
  }

  has(name: string): boolean {
    return this.entries.has(name);
  }

  listNames(): string[] {
    return [...this.entries.keys()];
  }

  prefetch(names: Iterable<string>): void {
    const wanted = new Set<string>();
    for (const name of names) {
      throwIfAborted(this.signal);
      if (this.entries.has(name) && !this.extracted.has(name)) wanted.add(name);
    }
    if (wanted.size === 0) return;
    this.extractBatch(wanted);
  }

  readPart(name: string): Uint8Array | undefined {
    const cached = this.extracted.get(name);
    if (cached) return cached;
    if (!this.entries.has(name)) return undefined;
    this.extractBatch(new Set([name]));
    return this.extracted.get(name);
  }

  /** 仅按需解压指定部件；filter 之外的媒体/主题等条目不会进入 fflate 解压与 CRC 校验。 */
  private extractBatch(wanted: ReadonlySet<string>): void {
    throwIfAborted(this.signal);
    let unzipped: Record<string, Uint8Array>;
    try {
      unzipped = unzipSync(this.bytes, {
        filter: (info) => {
          const normalized = normalizeZipEntryName(info.name);
          return normalized !== null && wanted.has(normalized);
        }
      });
    } catch (error) {
      if (error instanceof DigestResourceLimitError) throw error;
      throw corruptZipError();
    }
    throwIfAborted(this.signal);

    const outputs = new Map<string, Uint8Array>();
    for (const [rawName, data] of Object.entries(unzipped)) {
      throwIfAborted(this.signal);
      const normalized = normalizeZipEntryName(rawName);
      if (normalized !== null && wanted.has(normalized)) outputs.set(normalized, data);
    }

    for (const name of wanted) {
      throwIfAborted(this.signal);
      const meta = this.entries.get(name)!;
      const data = outputs.get(name);
      if (!data || data.length !== meta.uncompressedSize) throw corruptZipError();
      if (crc32(data) !== meta.crc) throw corruptZipError();
      this.extracted.set(name, data);
    }
  }
}

/**
 * 打开 PPTX ZIP：仅解析中央目录元数据并强制安全上限，
 * 部件数据保持按需解压（媒体条目不参与解压/CRC）。
 */
export function openPptxZip(bytes: Uint8Array, signal?: AbortSignal): PptxZipArchive {
  throwIfAborted(signal);
  if (bytes.byteLength < 22) throw corruptZipError();
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const entries = readCentralDirectory(bytes, view, signal);
  validateLocalHeaders(bytes, view, entries, signal);
  return new OnDemandZipArchive(bytes, entries, signal);
}
