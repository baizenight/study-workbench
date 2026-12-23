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
import { SerialQueue, isRecord } from './fs-store';
import { SafeStoreFs, lstatIfExists } from './safe-fs';
import {
  AUDIO_DIR,
  SAFE_TRACK_ID,
  WHITE_NOISE_OUT_OF_BOUNDS_ERROR,
  WHITE_NOISE_SYMLINK_ERROR,
  loadWhiteNoiseOnStartup,
  writeWhiteNoiseManifest
} from './white-noise-recovery';

export interface WhiteNoiseStoreHooks {
  beforeWrite?: (kind: 'manifest' | 'audio', targetPath: string) => void | Promise<void>;
  beforeBackup?: (targetPath: string) => void | Promise<void>;
}

export interface OpenWhiteNoiseStoreOptions {
  dataRoot: string;
  makeId?: () => string;
  now?: () => Date;
  hooks?: WhiteNoiseStoreHooks;
}

export interface WhiteNoiseStore {
  getWhiteNoiseSnapshot(): Promise<WhiteNoiseSnapshot>;
  importWhiteNoiseFiles(input: ImportWhiteNoiseFilesRequest): Promise<WhiteNoiseImportResult>;
  deleteWhiteNoiseTrack(input: DeleteWhiteNoiseTrackRequest): Promise<WhiteNoiseSnapshot>;
  readWhiteNoiseAudio(input: ReadWhiteNoiseAudioRequest): Promise<WhiteNoiseAudioContent>;
  dispose(): Promise<void>;
}

const ERROR = {
  closed: '白噪音存储已关闭',
  manifestWrite: '保存白噪音清单失败，请重试',
  fileWrite: '写入音频文件失败',
  notFound: '音频不存在或已被删除',
  invalidPath: '音频路径无效',
  symlinkPath: WHITE_NOISE_SYMLINK_ERROR,
  outOfBounds: WHITE_NOISE_OUT_OF_BOUNDS_ERROR,
  missingAudio: '音频文件不存在，请删除后重新导入',
  emptyAudio: '音频文件内容为空，请删除后重新导入',
  largeAudio: '音频文件超过 50 MB 上限，请删除后重新导入',
  sizeMismatch: '音频文件大小与记录不一致，请删除后重新导入',
  readFailed: '读取音频文件失败，请稍后重试'
} as const;
const PATH_SAFETY_MESSAGES: ReadonlySet<string> = new Set([
  ERROR.symlinkPath,
  ERROR.outOfBounds
]);

function isPathSafetyError(error: unknown): boolean {
  return error instanceof Error && PATH_SAFETY_MESSAGES.has(error.message);
}

function createSafeFs(dataRoot: string, hooks?: WhiteNoiseStoreHooks): SafeStoreFs {
  return new SafeStoreFs(dataRoot, {
    messages: { symlink: ERROR.symlinkPath, outOfBounds: ERROR.outOfBounds },
    hooks: {
      beforeOperation: (operation, targetPath) => {
        if (operation === 'backup-manifest') return hooks?.beforeBackup?.(targetPath);
        if (operation === 'write-manifest') return hooks?.beforeWrite?.('manifest', targetPath);
        if (operation === 'write-audio') return hooks?.beforeWrite?.('audio', targetPath);
      }
    }
  });
}

async function resolveAudioTarget(
  safeFs: SafeStoreFs,
  id: string,
  extension: WhiteNoiseExtension
): Promise<string> {
  if (!SAFE_TRACK_ID.test(id) || !isWhiteNoiseExtension(extension)) {
    throw new Error(ERROR.invalidPath);
  }
  return safeFs.resolveSafePath(AUDIO_DIR, `${id}${extension}`);
}

async function removeAudioFile(
  safeFs: SafeStoreFs,
  id: string,
  extension: WhiteNoiseExtension
): Promise<void> {
  const audioPath = await resolveAudioTarget(safeFs, id, extension);
  const stat = await lstatIfExists(audioPath);
  if (!stat) return;
  if (stat.isSymbolicLink()) throw new Error(ERROR.symlinkPath);
  if (!stat.isFile()) throw new Error(ERROR.invalidPath);
  await safeFs.removeFile(audioPath, 'remove-audio');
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

export async function openWhiteNoiseStore(
  options: OpenWhiteNoiseStoreOptions
): Promise<WhiteNoiseStore> {
  const dataRoot = path.resolve(options.dataRoot);
  const safeFs = createSafeFs(dataRoot, options.hooks);
  await safeFs.ensureRootSafe();
  await safeFs.ensureSafeChildDir(AUDIO_DIR);
  const now = options.now ?? (() => new Date());
  const queue = new SerialQueue();
  let tracks = await loadWhiteNoiseOnStartup(safeFs, now);
  let disposed = false;
  let disposePromise: Promise<void> | null = null;

  const ensureOpen = (): void => {
    if (disposed) throw new Error(ERROR.closed);
  };
  const snapshot = (): WhiteNoiseSnapshot => ({ tracks: tracks.map((track) => ({ ...track })) });
  const persist = (nextTracks: readonly WhiteNoiseTrack[]): Promise<void> =>
    writeWhiteNoiseManifest(safeFs, nextTracks);

  const importWhiteNoiseFiles = async (
    input: ImportWhiteNoiseFilesRequest
  ): Promise<WhiteNoiseImportResult> => {
    ensureOpen();
    if (!isRecord(input) || !Array.isArray(input.files)) throw new Error('导入请求无效');
    const files: unknown[] = input.files;
    return queue.enqueue(async () => {
      ensureOpen();
      const skipped: WhiteNoiseImportSkipped[] = [];
      const existingIds = new Set(tracks.map((track) => track.id));
      const newTracks: WhiteNoiseTrack[] = [];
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
        const audioPath = await resolveAudioTarget(safeFs, id, validation.extension);
        let importedAt: string;
        try {
          importedAt = now().toISOString();
          await safeFs.writeText(audioPath, bytes, 'write-audio');
        } catch {
          skipped.push({ name: validation.displayName, reason: ERROR.fileWrite });
          continue;
        }
        const track: WhiteNoiseTrack = {
          id,
          name: validation.displayName,
          extension: validation.extension,
          mimeType: validation.mimeType,
          size: bytes.byteLength,
          importedAt
        };
        existingIds.add(id);
        newTracks.push(track);
        importedIds.push(id);
        acceptedCount += 1;
        totalBytes += bytes.byteLength;
      }

      if (newTracks.length > 0) {
        const nextTracks = [...tracks, ...newTracks];
        try {
          await persist(nextTracks);
        } catch (error) {
          await Promise.all(
            newTracks.map((track) =>
              removeAudioFile(safeFs, track.id, track.extension).catch(() => undefined)
            )
          );
          if (isPathSafetyError(error)) throw error;
          throw new Error(ERROR.manifestWrite);
        }
        tracks = nextTracks;
      }
      return { snapshot: snapshot(), importedIds, skipped };
    });
  };

  const deleteWhiteNoiseTrack = async (
    input: DeleteWhiteNoiseTrackRequest
  ): Promise<WhiteNoiseSnapshot> => {
    ensureOpen();
    if (!isRecord(input) || typeof input.id !== 'string' || input.id.trim().length === 0) {
      throw new Error('删除请求无效');
    }
    const id = input.id;
    return queue.enqueue(async () => {
      ensureOpen();
      const target = tracks.find((track) => track.id === id);
      if (!target) throw new Error(ERROR.notFound);
      const audioPath = await resolveAudioTarget(safeFs, target.id, target.extension);
      const audioStat = await lstatIfExists(audioPath);
      if (audioStat && (audioStat.isSymbolicLink() || !audioStat.isFile())) {
        throw new Error(audioStat.isSymbolicLink() ? ERROR.symlinkPath : ERROR.invalidPath);
      }
      const nextTracks = tracks.filter((track) => track.id !== id);
      try {
        await persist(nextTracks);
      } catch (error) {
        if (isPathSafetyError(error)) throw error;
        throw new Error(ERROR.manifestWrite);
      }
      tracks = nextTracks;
      await removeAudioFile(safeFs, target.id, target.extension).catch(() => undefined);
      return snapshot();
    });
  };

  const readWhiteNoiseAudio = async (
    input: ReadWhiteNoiseAudioRequest
  ): Promise<WhiteNoiseAudioContent> => {
    ensureOpen();
    if (!isRecord(input) || typeof input.id !== 'string' || input.id.trim().length === 0) {
      throw new Error('读取音频请求无效');
    }
    const id = input.id;
    return queue.enqueue(async () => {
      ensureOpen();
      const track = tracks.find((candidate) => candidate.id === id);
      if (!track) throw new Error(ERROR.notFound);
      const audioPath = await resolveAudioTarget(safeFs, track.id, track.extension);
      const stat = await lstatIfExists(audioPath);
      if (!stat) throw new Error(ERROR.missingAudio);
      if (stat.isSymbolicLink()) throw new Error(ERROR.symlinkPath);
      if (!stat.isFile()) throw new Error(ERROR.readFailed);
      if (track.size === 0 || stat.size === 0) throw new Error(ERROR.emptyAudio);
      if (track.size > WHITE_NOISE_MAX_FILE_BYTES || stat.size > WHITE_NOISE_MAX_FILE_BYTES) {
        throw new Error(ERROR.largeAudio);
      }
      if (stat.size !== track.size) throw new Error(ERROR.sizeMismatch);
      let buffer: Buffer;
      try {
        buffer = await fs.readFile(audioPath);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw new Error(ERROR.missingAudio);
        throw new Error(ERROR.readFailed);
      }
      if (buffer.byteLength === 0) throw new Error(ERROR.emptyAudio);
      if (buffer.byteLength > WHITE_NOISE_MAX_FILE_BYTES) throw new Error(ERROR.largeAudio);
      if (buffer.byteLength !== track.size) throw new Error(ERROR.sizeMismatch);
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
