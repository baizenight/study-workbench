import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import {
  WHITE_NOISE_IMPORT_MESSAGES,
  WHITE_NOISE_MAX_BATCH_BYTES,
  WHITE_NOISE_MAX_BATCH_FILES,
  WHITE_NOISE_MAX_FILE_BYTES,
  extensionForWhiteNoiseFileName,
  isWhiteNoiseExtension,
  normalizeWhiteNoiseFileName,
  validateWhiteNoiseImportFile,
  type DeleteWhiteNoiseTrackRequest,
  type ImportWhiteNoiseFilesRequest,
  type ReadWhiteNoiseAudioRequest,
  type WhiteNoiseAudioContent,
  type WhiteNoiseExtension,
  type WhiteNoiseImportResult,
  type WhiteNoiseImportSkipped,
  type WhiteNoiseSnapshot,
  type WhiteNoiseTrack
} from '../../shared/white-noise';
import { isRecord, readJsonFile, writeJsonAtomic, writeTextAtomic } from './fs-utils';
import { SerialQueue } from './safe-fs';

export interface OpenWhiteNoiseStoreOptions { dataRoot: string; makeId?: () => string; now?: () => Date; }

export interface WhiteNoiseStore {
  getWhiteNoiseSnapshot(): Promise<WhiteNoiseSnapshot>;
  importWhiteNoiseFiles(input: ImportWhiteNoiseFilesRequest): Promise<WhiteNoiseImportResult>;
  deleteWhiteNoiseTrack(input: DeleteWhiteNoiseTrackRequest): Promise<WhiteNoiseSnapshot>;
  readWhiteNoiseAudio(input: ReadWhiteNoiseAudioRequest): Promise<WhiteNoiseAudioContent>;
  dispose(): Promise<void>;
}

const MANIFEST_FILE = 'white-noise.json';
const AUDIO_DIR = 'white-noise';
const MANIFEST_VERSION = 1;
const SAFE_TRACK_ID = /^wn_[A-Za-z0-9_-]+$/;
const ISO_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})?)?$/;
const ERROR = {
  closed: '白噪音存储已关闭',
  manifestWrite: '保存白噪音清单失败，请重试',
  fileWrite: '写入音频文件失败',
  notFound: '音频不存在或已被删除',
  invalidPath: '音频路径无效',
  missingAudio: '音频文件不存在，请删除后重新导入',
  emptyAudio: '音频文件内容为空，请删除后重新导入',
  largeAudio: '音频文件超过 50 MB 上限，请删除后重新导入',
  readFailed: '读取音频文件失败，请稍后重试'
} as const;

function resolveAudioPath(audioDir: string, id: string, extension: WhiteNoiseExtension): string {
  if (!SAFE_TRACK_ID.test(id) || !isWhiteNoiseExtension(extension)) throw new Error(ERROR.invalidPath);
  const root = path.resolve(audioDir);
  const target = path.resolve(root, `${id}${extension}`);
  if (!target.startsWith(`${root}${path.sep}`)) throw new Error(ERROR.invalidPath);
  return target;
}

function isIsoDateString(value: unknown): value is string {
  return typeof value === 'string' && ISO_DATE_PATTERN.test(value) && !Number.isNaN(Date.parse(value));
}

function validateStoredTrack(raw: unknown): WhiteNoiseTrack | null {
  if (!isRecord(raw)) return null;
  const { id, name, extension, mimeType, size, importedAt } = raw;
  if (typeof id !== 'string' || !SAFE_TRACK_ID.test(id)) return null;
  if (typeof name !== 'string' || name.trim().length === 0) return null;
  if (!isWhiteNoiseExtension(extension)) return null;
  if (typeof mimeType !== 'string' || mimeType.trim().length === 0) return null;
  if (typeof size !== 'number' || !Number.isSafeInteger(size) || size < 0) return null;
  if (!isIsoDateString(importedAt)) return null;
  return { id, name, extension, mimeType, size, importedAt };
}

function isManifestDocument(value: unknown): value is { tracks: unknown[] } {
  return isRecord(value) && value.version === MANIFEST_VERSION && Array.isArray(value.tracks);
}

async function isolateCorruptManifest(manifestPath: string, stampText: string): Promise<void> {
  const stamp = stampText.replace(/[^0-9A-Za-z]/g, '-') || String(Date.now());
  for (let attempt = 1; attempt <= 100; attempt += 1) {
    const suffix = attempt === 1 ? '' : `-${attempt}`;
    try {
      await fs.rename(manifestPath, `${manifestPath}.corrupt-${stamp}${suffix}`);
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === 'ENOENT') return;
      if (code === 'EEXIST' || code === 'EPERM' || code === 'ENOTEMPTY') continue;
      throw error;
    }
  }
}

function readStamp(now: () => Date): string {
  try {
    return now().toISOString();
  } catch {
    return new Date().toISOString();
  }
}

async function loadTracks(manifestPath: string, audioDir: string, now: () => Date): Promise<WhiteNoiseTrack[]> {
  const result = await readJsonFile(manifestPath);
  if (result.status === 'missing') return [];
  if (result.status === 'invalid' || !isManifestDocument(result.value)) {
    await isolateCorruptManifest(manifestPath, readStamp(now));
    return [];
  }
  const tracks: WhiteNoiseTrack[] = [];
  const seen = new Set<string>();
  for (const raw of result.value.tracks) {
    const track = validateStoredTrack(raw);
    if (!track || seen.has(track.id)) continue;
    try {
      resolveAudioPath(audioDir, track.id, track.extension);
    } catch {
      continue;
    }
    seen.add(track.id);
    tracks.push(track);
  }
  return tracks;
}

type CoercedBytes =
  | { ok: true; bytes: Uint8Array }
  | { ok: false; reason: 'unreadable' | 'tooLarge' };

function coerceImportBytes(raw: unknown): CoercedBytes {
  if (raw instanceof Uint8Array) return { ok: true, bytes: raw };
  if (raw instanceof ArrayBuffer) return { ok: true, bytes: new Uint8Array(raw) };
  if (ArrayBuffer.isView(raw)) {
    return { ok: true, bytes: new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength) };
  }
  if (!Array.isArray(raw)) return { ok: false, reason: 'unreadable' };
  if (raw.length > WHITE_NOISE_MAX_FILE_BYTES) return { ok: false, reason: 'tooLarge' };
  const bytes = new Uint8Array(raw.length);
  for (let index = 0; index < raw.length; index += 1) {
    const value = raw[index];
    if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > 255) {
      return { ok: false, reason: 'unreadable' };
    }
    bytes[index] = value;
  }
  return { ok: true, bytes };
}

function rejectUnreadableImport(name: unknown, reason: 'unreadable' | 'tooLarge'): WhiteNoiseImportSkipped {
  const displayName = normalizeWhiteNoiseFileName(name);
  const label = displayName || '未命名文件';
  if (!extensionForWhiteNoiseFileName(displayName)) {
    return { name: label, reason: WHITE_NOISE_IMPORT_MESSAGES.unsupportedFormat };
  }
  const message =
    reason === 'tooLarge'
      ? WHITE_NOISE_IMPORT_MESSAGES.fileTooLarge
      : WHITE_NOISE_IMPORT_MESSAGES.unreadableFile;
  return { name: label, reason: message };
}

function allocateTrackId(existingIds: ReadonlySet<string>, makeId?: () => string): string {
  if (makeId) {
    try {
      const custom = makeId();
      if (typeof custom === 'string' && SAFE_TRACK_ID.test(custom) && !existingIds.has(custom)) {
        return custom;
      }
    } catch {
      // 自定义 id 抛错时回退到安全随机 id
    }
  }
  for (;;) {
    const generated = `wn_${randomUUID()}`;
    if (!existingIds.has(generated)) return generated;
  }
}

export async function openWhiteNoiseStore(options: OpenWhiteNoiseStoreOptions): Promise<WhiteNoiseStore> {
  const dataRoot = path.resolve(options.dataRoot);
  const audioDir = path.join(dataRoot, AUDIO_DIR);
  const manifestPath = path.join(dataRoot, MANIFEST_FILE);
  const now = options.now ?? (() => new Date());
  const queue = new SerialQueue();
  await fs.mkdir(audioDir, { recursive: true });
  let tracks = await loadTracks(manifestPath, audioDir, now);
  let disposed = false;
  let disposePromise: Promise<void> | null = null;

  const ensureOpen = (): void => {
    if (disposed) throw new Error(ERROR.closed);
  };
  const snapshot = (): WhiteNoiseSnapshot => ({ tracks: tracks.map((track) => ({ ...track })) });
  const persist = (nextTracks: readonly WhiteNoiseTrack[]): Promise<void> =>
    writeJsonAtomic(manifestPath, { version: MANIFEST_VERSION, tracks: nextTracks });

  const importWhiteNoiseFiles = async (input: ImportWhiteNoiseFilesRequest): Promise<WhiteNoiseImportResult> => {
    ensureOpen();
    if (!isRecord(input) || !Array.isArray(input.files)) throw new Error('导入请求无效');
    const files: unknown[] = input.files;
    return queue.enqueue(async () => {
      ensureOpen();
      const skipped: WhiteNoiseImportSkipped[] = [];
      const existingIds = new Set(tracks.map((track) => track.id));
      const newTracks: WhiteNoiseTrack[] = [];
      const newFilePaths: string[] = [];
      const importedIds: string[] = [];
      let acceptedCount = 0;
      let totalBytes = 0;

      for (const rawFile of files) {
        const record = isRecord(rawFile) ? rawFile : null;
        const rawName = record ? record.name : undefined;
        const label = normalizeWhiteNoiseFileName(rawName) || '未命名文件';
        if (acceptedCount >= WHITE_NOISE_MAX_BATCH_FILES) {
          skipped.push({ name: label, reason: WHITE_NOISE_IMPORT_MESSAGES.tooManyFiles });
          continue;
        }
        const coerced = coerceImportBytes(record?.bytes);
        if (!coerced.ok) {
          skipped.push(rejectUnreadableImport(rawName, coerced.reason));
          continue;
        }
        const bytes = coerced.bytes;
        const validation = validateWhiteNoiseImportFile({ name: rawName, bytes });
        if (!validation.ok) {
          skipped.push({ name: validation.name, reason: validation.reason });
          continue;
        }
        if (totalBytes + bytes.byteLength > WHITE_NOISE_MAX_BATCH_BYTES) {
          skipped.push({ name: validation.displayName, reason: WHITE_NOISE_IMPORT_MESSAGES.batchTooLarge });
          continue;
        }
        const id = allocateTrackId(existingIds, options.makeId);
        const audioPath = resolveAudioPath(audioDir, id, validation.extension);
        let importedAt: string;
        try {
          importedAt = now().toISOString();
          await writeTextAtomic(audioPath, bytes);
        } catch {
          await fs.rm(audioPath, { force: true }).catch(() => undefined);
          skipped.push({ name: validation.displayName, reason: ERROR.fileWrite });
          continue;
        }
        const track: WhiteNoiseTrack = {
          id, name: validation.displayName, extension: validation.extension,
          mimeType: validation.mimeType, size: bytes.byteLength, importedAt
        };
        existingIds.add(id);
        newTracks.push(track);
        newFilePaths.push(audioPath);
        importedIds.push(id);
        acceptedCount += 1;
        totalBytes += bytes.byteLength;
      }

      if (newTracks.length > 0) {
        const nextTracks = [...tracks, ...newTracks];
        try {
          await persist(nextTracks);
        } catch {
          await Promise.all(
            newFilePaths.map((filePath) => fs.rm(filePath, { force: true }).catch(() => undefined))
          );
          throw new Error(ERROR.manifestWrite);
        }
        tracks = nextTracks;
      }
      return { snapshot: snapshot(), importedIds, skipped };
    });
  };

  const deleteWhiteNoiseTrack = async (input: DeleteWhiteNoiseTrackRequest): Promise<WhiteNoiseSnapshot> => {
    ensureOpen();
    if (!isRecord(input) || typeof input.id !== 'string' || input.id.trim().length === 0) {
      throw new Error('删除请求无效');
    }
    const id = input.id;
    return queue.enqueue(async () => {
      ensureOpen();
      const target = tracks.find((track) => track.id === id);
      if (!target) throw new Error(ERROR.notFound);
      const nextTracks = tracks.filter((track) => track.id !== id);
      await persist(nextTracks).catch(() => {
        throw new Error(ERROR.manifestWrite);
      });
      tracks = nextTracks;
      const audioPath = resolveAudioPath(audioDir, target.id, target.extension);
      await fs.rm(audioPath, { force: true }).catch(() => undefined);
      return snapshot();
    });
  };

  const readWhiteNoiseAudio = async (input: ReadWhiteNoiseAudioRequest): Promise<WhiteNoiseAudioContent> => {
    ensureOpen();
    if (!isRecord(input) || typeof input.id !== 'string' || input.id.trim().length === 0) {
      throw new Error('读取音频请求无效');
    }
    const id = input.id;
    return queue.enqueue(async () => {
      ensureOpen();
      const track = tracks.find((candidate) => candidate.id === id);
      if (!track) throw new Error(ERROR.notFound);
      if (track.size === 0) throw new Error(ERROR.emptyAudio);
      if (track.size > WHITE_NOISE_MAX_FILE_BYTES) throw new Error(ERROR.largeAudio);
      const audioPath = resolveAudioPath(audioDir, track.id, track.extension);
      let buffer: Buffer;
      try {
        buffer = await fs.readFile(audioPath);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw new Error(ERROR.missingAudio);
        throw new Error(ERROR.readFailed);
      }
      if (buffer.byteLength === 0) throw new Error(ERROR.emptyAudio);
      if (buffer.byteLength > WHITE_NOISE_MAX_FILE_BYTES) throw new Error(ERROR.largeAudio);
      return { id: track.id, name: track.name, mimeType: track.mimeType, bytes: new Uint8Array(buffer) };
    });
  };

  const dispose = (): Promise<void> => {
    disposePromise ??= (async () => {
      await queue.drain();
      disposed = true;
    })();
    return disposePromise;
  };

  return {
    getWhiteNoiseSnapshot: async () => {
      ensureOpen();
      return queue.enqueue(async () => {
        ensureOpen();
        return snapshot();
      });
    },
    importWhiteNoiseFiles,
    deleteWhiteNoiseTrack,
    readWhiteNoiseAudio,
    dispose
  };
}
