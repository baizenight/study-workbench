import { promises as fs } from 'node:fs';
import {
  extensionForFileName,
  fileTypeForFileName,
  isDigestStatus,
  isExtensionForType,
  isLibraryFileType,
  truncateText,
  validateLibraryTitle,
  type DigestStatus,
  type LibraryDigest,
  type LibraryEntry,
  type LibraryFileType
} from '../../shared/library';
import { isRecord, readJsonFile } from './fs-utils';
import { lstatIfExists, type SafeStoreFs } from './safe-fs';

export const LIBRARY_MANIFEST_FILE = 'library.json';
export const LIBRARY_MANIFEST_VERSION = 1;

const SAFE_ENTRY_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;
const MAX_SUMMARY_LENGTH = 120;
const MAX_KEYWORD_LENGTH = 30;
const MAX_KEYWORDS = 8;
const MAX_ERROR_LENGTH = 240;

export interface LibraryManifest {
  version: number;
  entries: LibraryEntry[];
}

export interface ParsedImportName {
  title: string;
  extension: string;
  type: LibraryFileType;
}

export interface NormalizedDigest {
  markdown: string;
  summary?: string;
  keywords?: string[];
}

export function singleLine(value: string): string {
  return value.replace(/\s+/g, ' ').trim();
}

export function describeError(error: unknown, fallback: string): string {
  let message = '';
  if (error instanceof Error) message = error.message;
  else if (typeof error === 'string') message = error;
  const cleaned = truncateText(singleLine(message.replace(/^Error:\s*/, '')), MAX_ERROR_LENGTH);
  return cleaned || fallback;
}

export function cloneEntry(entry: LibraryEntry): LibraryEntry {
  return {
    ...entry,
    digest: {
      ...entry.digest,
      ...(entry.digest.keywords ? { keywords: [...entry.digest.keywords] } : {})
    }
  };
}

export function compareEntries(a: LibraryEntry, b: LibraryEntry): number {
  if (a.importedAt !== b.importedAt) return b.importedAt.localeCompare(a.importedAt);
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

export function copyBytes(value: unknown): Buffer | undefined {
  if (value instanceof Uint8Array) return Buffer.from(value);
  if (value instanceof ArrayBuffer) return Buffer.from(new Uint8Array(value));
  if (ArrayBuffer.isView(value)) {
    return Buffer.from(new Uint8Array(value.buffer, value.byteOffset, value.byteLength));
  }
  return undefined;
}

export function serializeManifest(entries: readonly LibraryEntry[]): string {
  const manifest: LibraryManifest = {
    version: LIBRARY_MANIFEST_VERSION,
    entries: [...entries]
  };
  return `${JSON.stringify(manifest, null, 2)}\n`;
}

export function parseImportFileName(rawName: string): ParsedImportName {
  if (!rawName) throw new Error('文件名不能为空');
  if ([...rawName].length > 255) throw new Error('文件名过长');
  if (CONTROL_CHARS.test(rawName)) throw new Error('文件名不能包含控制字符');
  if (/[\\/]/.test(rawName)) throw new Error('文件名不能包含路径分隔符');
  const extension = extensionForFileName(rawName);
  const type = fileTypeForFileName(rawName);
  if (!type || !extension) {
    throw new Error('不支持的文件类型（仅支持 PDF、TXT、MD、图片、PPTX、音频、视频）');
  }
  const rawTitle = rawName.slice(0, rawName.length - extension.length);
  const title = validateLibraryTitle(rawTitle);
  if ((title + extension).length > 255) throw new Error('文件名过长');
  return { title, extension, type };
}

function parseStoredDigest(raw: unknown): LibraryDigest | undefined {
  if (!isRecord(raw) || !isDigestStatus(raw.status)) return undefined;
  if (typeof raw.updatedAt !== 'string' || !raw.updatedAt) return undefined;
  const digest: LibraryDigest = {
    status: raw.status as DigestStatus,
    updatedAt: raw.updatedAt
  };
  if (typeof raw.summary === 'string' && raw.summary.trim()) {
    digest.summary = truncateText(singleLine(raw.summary), MAX_SUMMARY_LENGTH);
  }
  if (Array.isArray(raw.keywords)) {
    const keywords = raw.keywords
      .filter((item): item is string => typeof item === 'string')
      .map((item) => truncateText(singleLine(item), MAX_KEYWORD_LENGTH))
      .filter(Boolean)
      .slice(0, MAX_KEYWORDS);
    if (keywords.length > 0) digest.keywords = keywords;
  }
  if (typeof raw.error === 'string' && raw.error.trim()) {
    digest.error = truncateText(singleLine(raw.error), MAX_ERROR_LENGTH);
  }
  return digest;
}

function parseStoredEntry(raw: unknown): LibraryEntry | undefined {
  if (!isRecord(raw)) return undefined;
  if (typeof raw.id !== 'string' || !SAFE_ENTRY_ID.test(raw.id)) return undefined;
  if (typeof raw.type !== 'string' || !isLibraryFileType(raw.type)) return undefined;
  if (typeof raw.extension !== 'string' || !isExtensionForType(raw.type, raw.extension)) {
    return undefined;
  }
  if (raw.extension !== raw.extension.toLowerCase()) return undefined;
  if (typeof raw.title !== 'string') return undefined;
  let title: string;
  try {
    title = validateLibraryTitle(raw.title);
  } catch {
    return undefined;
  }
  const fileName = `${title}${raw.extension}`;
  if (fileName.length > 255) return undefined;
  const size = raw.size;
  if (typeof size !== 'number' || !Number.isInteger(size) || size < 0) return undefined;
  if (typeof raw.importedAt !== 'string' || !raw.importedAt) return undefined;
  if (typeof raw.updatedAt !== 'string' || !raw.updatedAt) return undefined;
  const digest = parseStoredDigest(raw.digest);
  if (!digest) return undefined;
  return {
    id: raw.id,
    title,
    fileName,
    extension: raw.extension,
    type: raw.type,
    size,
    importedAt: raw.importedAt,
    updatedAt: raw.updatedAt,
    digest
  };
}

export function parseManifestEntries(entriesRaw: unknown[]): {
  entries: LibraryEntry[];
  dropped: number;
} {
  const seen = new Set<string>();
  const entries: LibraryEntry[] = [];
  let dropped = 0;
  for (const item of entriesRaw) {
    const entry = parseStoredEntry(item);
    if (!entry || seen.has(entry.id)) {
      dropped += 1;
      continue;
    }
    seen.add(entry.id);
    entries.push(entry);
  }
  return { entries, dropped };
}

export function normalizeDigestResult(raw: unknown): NormalizedDigest | undefined {
  if (!isRecord(raw)) return undefined;
  if (typeof raw.markdown !== 'string' || raw.markdown.trim().length === 0) return undefined;
  const result: NormalizedDigest = {
    markdown: raw.markdown.endsWith('\n') ? raw.markdown : `${raw.markdown}\n`
  };
  if (typeof raw.summary === 'string' && raw.summary.trim()) {
    result.summary = truncateText(singleLine(raw.summary), MAX_SUMMARY_LENGTH);
  }
  if (Array.isArray(raw.keywords)) {
    const keywords = raw.keywords
      .filter((item): item is string => typeof item === 'string')
      .map((item) => truncateText(singleLine(item), MAX_KEYWORD_LENGTH))
      .filter(Boolean)
      .slice(0, MAX_KEYWORDS);
    if (keywords.length > 0) result.keywords = keywords;
  }
  return result;
}

export function normalizeStoredEntries(entries: readonly LibraryEntry[]): LibraryEntry[] {
  return entries.map(cloneEntry).sort(compareEntries);
}

export type ManifestLoadResult =
  | {
      status: 'ok';
      entries: LibraryEntry[];
      needsWrite: boolean;
      warnings: string[];
    }
  | {
      status: 'reset';
      warnings: string[];
    }
  | {
      status: 'unsupported';
      warning: string;
      error: string;
    };

function formatVersion(value: unknown): string {
  if (typeof value === 'number' || typeof value === 'string') return String(value);
  try {
    const text = JSON.stringify(value);
    return text === undefined ? String(value) : text;
  } catch {
    return String(value);
  }
}

async function backupForReset(
  safeFs: SafeStoreFs,
  manifestPath: string,
  stampText: string,
  failureMessage: string
): Promise<string> {
  try {
    const backup = await safeFs.backupFile(
      manifestPath,
      LIBRARY_MANIFEST_FILE,
      'backup-manifest',
      stampText
    );
    return backup.fileName;
  } catch (error) {
    throw new Error(`${failureMessage}${describeError(error, '备份失败')}`);
  }
}

/**
 * 读取并校验 library.json。损坏/缺字段会先做原始字节备份再允许重置；
 * 未知版本备份后拒绝覆盖；IO 错误直接抛出，绝不当成空库处理。
 */
export async function loadManifestFile(
  safeFs: SafeStoreFs,
  stampText: string
): Promise<ManifestLoadResult> {
  const manifestPath = await safeFs.resolveSafePath(LIBRARY_MANIFEST_FILE);
  const stat = await lstatIfExists(manifestPath);
  if (stat && (stat.isSymbolicLink() || !stat.isFile())) {
    throw new Error('资料库清单路径无效');
  }
  const result = await readJsonFile(manifestPath);
  if (result.status === 'missing') {
    return { status: 'reset', warnings: [] };
  }
  if (result.status === 'invalid') {
    const backup = await backupForReset(
      safeFs,
      manifestPath,
      stampText,
      '无法备份资料库清单（library.json），已保留原文件：'
    );
    return {
      status: 'reset',
      warnings: [`资料库清单（library.json）已损坏，已备份为 ${backup} 并重置为空资料库。`]
    };
  }
  const raw = result.value;
  if (!isRecord(raw)) {
    const backup = await backupForReset(
      safeFs,
      manifestPath,
      stampText,
      '无法备份格式无效的资料库清单（library.json），已保留原文件：'
    );
    return {
      status: 'reset',
      warnings: [`资料库清单（library.json）格式无效，已备份为 ${backup} 并重置为空资料库。`]
    };
  }
  if (raw.version !== LIBRARY_MANIFEST_VERSION) {
    const versionText = formatVersion(raw.version);
    let backupName = '';
    try {
      const backup = await safeFs.backupFile(
        manifestPath,
        LIBRARY_MANIFEST_FILE,
        'backup-manifest',
        stampText
      );
      backupName = backup.fileName;
    } catch (error) {
      throw new Error(
        `资料库清单版本不受支持（${versionText}），仍保留原文件，但备份失败：${describeError(
          error,
          '备份失败'
        )}`
      );
    }
    const warning = `资料库清单版本不受支持（${versionText}），原文件已保留并备份为 ${backupName}，未做任何覆盖。`;
    return { status: 'unsupported', warning, error: warning };
  }
  if (!Array.isArray(raw.entries)) {
    const backup = await backupForReset(
      safeFs,
      manifestPath,
      stampText,
      '无法备份缺少有效条目列表的资料库清单（library.json），已保留原文件：'
    );
    return {
      status: 'reset',
      warnings: [
        `资料库清单（library.json）缺少有效的 entries 列表，已备份为 ${backup} 并重置为空资料库。`
      ]
    };
  }
  const parsed = parseManifestEntries(raw.entries);
  const warnings: string[] = [];
  let needsWrite = false;
  if (parsed.dropped > 0) {
    const backup = await backupForReset(
      safeFs,
      manifestPath,
      stampText,
      '无法备份含无效条目的资料库清单（library.json），已保留原文件：'
    );
    warnings.push(
      `资料库清单（library.json）有 ${parsed.dropped} 条无效或重复条目已被忽略，已备份为 ${backup}。`
    );
    needsWrite = true;
  }
  return {
    status: 'ok',
    entries: normalizeStoredEntries(parsed.entries),
    needsWrite,
    warnings
  };
}
