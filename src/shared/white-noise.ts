/**
 * 用户导入型白噪音的共享类型与纯校验逻辑（主进程、preload、渲染进程共用）。
 * 不包含任何内置音频或合成参数：音源只来自用户导入的本地文件。
 */

export const WHITE_NOISE_EXTENSIONS = ['.mp3', '.wav', '.ogg', '.m4a', '.flac', '.aac'] as const;

export type WhiteNoiseExtension = (typeof WHITE_NOISE_EXTENSIONS)[number];

export const WHITE_NOISE_MAX_FILE_BYTES = 50 * 1024 * 1024;
export const WHITE_NOISE_MAX_BATCH_BYTES = 200 * 1024 * 1024;
export const WHITE_NOISE_MAX_BATCH_FILES = 50;
export const WHITE_NOISE_DEFAULT_VOLUME = 60;
export const WHITE_NOISE_ACCEPT_ATTRIBUTE = WHITE_NOISE_EXTENSIONS.join(',');

const MIME_TYPES: Record<WhiteNoiseExtension, string> = {
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.m4a': 'audio/mp4',
  '.flac': 'audio/flac',
  '.aac': 'audio/aac'
};

const FORMAT_LABELS: Record<WhiteNoiseExtension, string> = {
  '.mp3': 'MP3',
  '.wav': 'WAV',
  '.ogg': 'OGG',
  '.m4a': 'M4A',
  '.flac': 'FLAC',
  '.aac': 'AAC'
};

export interface WhiteNoiseTrack {
  id: string;
  name: string;
  extension: WhiteNoiseExtension;
  mimeType: string;
  size: number;
  importedAt: string;
}

export interface WhiteNoiseSnapshot {
  tracks: WhiteNoiseTrack[];
}

export interface WhiteNoiseImportFile {
  name: string;
  bytes: Uint8Array;
}

export interface WhiteNoiseImportSkipped {
  name: string;
  reason: string;
}

export interface WhiteNoiseImportResult {
  snapshot: WhiteNoiseSnapshot;
  importedIds: string[];
  skipped: WhiteNoiseImportSkipped[];
}

export interface WhiteNoiseAudioContent {
  id: string;
  name: string;
  mimeType: string;
  bytes: Uint8Array;
}

export interface DeleteWhiteNoiseTrackRequest {
  id: string;
}

export interface ReadWhiteNoiseAudioRequest {
  id: string;
}

export interface ImportWhiteNoiseFilesRequest {
  files: WhiteNoiseImportFile[];
}

export const WHITE_NOISE_IMPORT_MESSAGES = {
  unsupportedFormat: '不支持的音频格式（仅支持 MP3、WAV、OGG、M4A、FLAC、AAC）',
  emptyFile: '文件内容为空',
  fileTooLarge: '文件超过 50 MB 上限',
  batchTooLarge: '本批文件总大小超过 200 MB 上限',
  tooManyFiles: '单次最多导入 50 个文件',
  invalidAudio: '文件内容与扩展名不匹配或不是有效音频',
  unreadableFile: '无法读取文件内容'
} as const;

const WHITE_NOISE_FILE_NAME_MAX_LENGTH = 200;

function isUnsafeFileNameCodeUnit(codeUnit: number): boolean {
  if (codeUnit <= 0x1f || codeUnit === 0x7f) return true;
  switch (codeUnit) {
    // HTML/脚本注入与 Windows 文件名危险字符：" ' * : < > ? ` |
    case 0x22:
    case 0x27:
    case 0x2a:
    case 0x3a:
    case 0x3c:
    case 0x3e:
    case 0x3f:
    case 0x60:
    case 0x7c:
      return true;
    default:
      return false;
  }
}

function supportedExtensionForFileName(fileName: string): WhiteNoiseExtension | null {
  const lower = fileName.toLowerCase();
  for (const extension of WHITE_NOISE_EXTENSIONS) {
    if (lower.endsWith(extension)) return extension;
  }
  return null;
}

export function normalizeWhiteNoiseFileName(rawName: unknown): string {
  if (typeof rawName !== 'string') return '';
  const withoutPath = rawName.replace(/\\/g, '/').split('/').pop() ?? '';
  let cleaned = '';
  for (let index = 0; index < withoutPath.length; index += 1) {
    if (!isUnsafeFileNameCodeUnit(withoutPath.charCodeAt(index))) {
      cleaned += withoutPath.charAt(index);
    }
  }
  cleaned = cleaned.trim();
  if (cleaned.length <= WHITE_NOISE_FILE_NAME_MAX_LENGTH) return cleaned;

  const extension = supportedExtensionForFileName(cleaned);
  if (!extension) return cleaned.slice(0, WHITE_NOISE_FILE_NAME_MAX_LENGTH);

  const suffix = cleaned.slice(cleaned.length - extension.length);
  const base = cleaned.slice(0, WHITE_NOISE_FILE_NAME_MAX_LENGTH - suffix.length).trimEnd();
  return `${base}${suffix}`;
}

export function extensionForWhiteNoiseFileName(fileName: string): WhiteNoiseExtension | null {
  return supportedExtensionForFileName(normalizeWhiteNoiseFileName(fileName));
}

export function isWhiteNoiseExtension(value: unknown): value is WhiteNoiseExtension {
  return typeof value === 'string' && (WHITE_NOISE_EXTENSIONS as readonly string[]).includes(value);
}

export function mimeTypeForWhiteNoiseExtension(extension: WhiteNoiseExtension): string {
  return MIME_TYPES[extension];
}

export function formatForWhiteNoiseExtension(extension: WhiteNoiseExtension): string {
  return FORMAT_LABELS[extension];
}

export function formatWhiteNoiseFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function clampWhiteNoiseVolume(volume: number): number {
  if (typeof volume !== 'number' || !Number.isFinite(volume)) return 0;
  return Math.min(100, Math.max(0, Math.round(volume)));
}

export function whiteNoiseGainValue(volume: number): number {
  const clamped = clampWhiteNoiseVolume(volume);
  return clamped === 0 ? 0 : clamped / 100;
}

function startsWithAscii(bytes: Uint8Array, offset: number, text: string): boolean {
  if (bytes.length < offset + text.length) return false;
  for (let index = 0; index < text.length; index += 1) {
    if (bytes[offset + index] !== text.charCodeAt(index)) return false;
  }
  return true;
}

function hasMp3FrameSync(bytes: Uint8Array): boolean {
  if (startsWithAscii(bytes, 0, 'ID3')) return true;
  for (let index = 0; index + 1 < Math.min(bytes.length, 4096); index += 1) {
    if (bytes[index] === 0xff && (bytes[index + 1]! & 0xe0) === 0xe0) return true;
  }
  return false;
}

function matchesMagic(extension: WhiteNoiseExtension, bytes: Uint8Array): boolean {
  switch (extension) {
    case '.wav':
      return startsWithAscii(bytes, 0, 'RIFF') && startsWithAscii(bytes, 8, 'WAVE');
    case '.ogg':
      return startsWithAscii(bytes, 0, 'OggS');
    case '.flac':
      return startsWithAscii(bytes, 0, 'fLaC');
    case '.m4a':
      return bytes.length >= 12 && startsWithAscii(bytes, 4, 'ftyp');
    case '.mp3':
      return hasMp3FrameSync(bytes);
    case '.aac':
      return (
        startsWithAscii(bytes, 0, 'ID3') ||
        (bytes.length >= 2 && bytes[0] === 0xff && (bytes[1]! & 0xf6) === 0xf0)
      );
  }
}

export type WhiteNoiseFileValidation =
  | { ok: true; extension: WhiteNoiseExtension; mimeType: string; displayName: string }
  | { ok: false; name: string; reason: string };

export function validateWhiteNoiseImportFile(input: {
  name: unknown;
  bytes: Uint8Array;
}): WhiteNoiseFileValidation {
  const displayName = normalizeWhiteNoiseFileName(input.name);
  const name = displayName || '未命名文件';
  const extension = extensionForWhiteNoiseFileName(displayName);
  if (!extension) {
    return { ok: false, name, reason: WHITE_NOISE_IMPORT_MESSAGES.unsupportedFormat };
  }
  if (!(input.bytes instanceof Uint8Array)) {
    return { ok: false, name, reason: WHITE_NOISE_IMPORT_MESSAGES.unreadableFile };
  }
  if (input.bytes.byteLength === 0) {
    return { ok: false, name, reason: WHITE_NOISE_IMPORT_MESSAGES.emptyFile };
  }
  if (input.bytes.byteLength > WHITE_NOISE_MAX_FILE_BYTES) {
    return { ok: false, name, reason: WHITE_NOISE_IMPORT_MESSAGES.fileTooLarge };
  }
  if (!matchesMagic(extension, input.bytes)) {
    return { ok: false, name, reason: WHITE_NOISE_IMPORT_MESSAGES.invalidAudio };
  }
  return {
    ok: true,
    extension,
    mimeType: mimeTypeForWhiteNoiseExtension(extension),
    displayName
  };
}

export interface WhiteNoiseImportPrecheck<T extends { name: string; size: number }> {
  accepted: T[];
  skipped: WhiteNoiseImportSkipped[];
}

/** 读取字节前的轻量预检：先挡掉格式、单文件与批量大小、数量上限。 */
export function precheckWhiteNoiseImportFiles<T extends { name: string; size: number }>(
  files: readonly T[]
): WhiteNoiseImportPrecheck<T> {
  const accepted: T[] = [];
  const skipped: WhiteNoiseImportSkipped[] = [];
  let totalBytes = 0;
  let acceptedCount = 0;

  for (const file of files) {
    const name = normalizeWhiteNoiseFileName(file.name) || '未命名文件';
    if (acceptedCount >= WHITE_NOISE_MAX_BATCH_FILES) {
      skipped.push({ name, reason: WHITE_NOISE_IMPORT_MESSAGES.tooManyFiles });
      continue;
    }
    if (!extensionForWhiteNoiseFileName(name)) {
      skipped.push({ name, reason: WHITE_NOISE_IMPORT_MESSAGES.unsupportedFormat });
      continue;
    }
    if (file.size > WHITE_NOISE_MAX_FILE_BYTES) {
      skipped.push({ name, reason: WHITE_NOISE_IMPORT_MESSAGES.fileTooLarge });
      continue;
    }
    if (totalBytes + file.size > WHITE_NOISE_MAX_BATCH_BYTES) {
      skipped.push({ name, reason: WHITE_NOISE_IMPORT_MESSAGES.batchTooLarge });
      continue;
    }
    totalBytes += file.size;
    acceptedCount += 1;
    accepted.push(file);
  }

  return { accepted, skipped };
}
