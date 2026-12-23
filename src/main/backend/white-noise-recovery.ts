import { promises as fs } from 'node:fs';
import path from 'node:path';
import {
  isWhiteNoiseExtension,
  type WhiteNoiseTrack
} from '../../shared/white-noise';
import { isRecord, readJsonFile } from './fs-utils';
import { SafeStoreFs, lstatIfExists } from './safe-fs';

export const AUDIO_DIR = 'white-noise';
export const MANIFEST_FILE = 'white-noise.json';
export const MANIFEST_VERSION = 1;
export const SAFE_TRACK_ID = /^wn_[A-Za-z0-9_-]+$/;
export const WHITE_NOISE_SYMLINK_ERROR = '白噪音存储路径不能经过符号链接或重解析点';
export const WHITE_NOISE_OUT_OF_BOUNDS_ERROR = '白噪音文件路径超出应用数据目录范围';

const ISO_DATE_PATTERN =
  /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})?)?$/;
const MANIFEST_PATH_INVALID = '白噪音清单路径无效';
const BACKUP_FAILED_PREFIX = '无法备份白噪音清单（white-noise.json），已保留原文件：';
const QUARANTINE_FAILED_PREFIX = '隔离未引用音频失败，已保留原文件：';
const RECOVERED_DIR_PREFIX = 'recovered-';

interface TopLevelFile {
  name: string;
  target: string;
}

interface QuarantineResult {
  dirName: string | null;
  moved: number;
}

function describeError(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message.trim()) return error.message.trim();
  if (typeof error === 'string' && error.trim()) return error.trim();
  return fallback;
}

function isIsoDateString(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    ISO_DATE_PATTERN.test(value) &&
    !Number.isNaN(Date.parse(value))
  );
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

export function parseStoredTracks(rawTracks: readonly unknown[]): {
  tracks: WhiteNoiseTrack[];
  dropped: number;
} {
  const tracks: WhiteNoiseTrack[] = [];
  const seen = new Set<string>();
  let dropped = 0;
  for (const raw of rawTracks) {
    const track = validateStoredTrack(raw);
    if (!track || seen.has(track.id)) {
      dropped += 1;
      continue;
    }
    seen.add(track.id);
    tracks.push(track);
  }
  return { tracks, dropped };
}

function serializeManifest(tracks: readonly WhiteNoiseTrack[]): string {
  return `${JSON.stringify({ version: MANIFEST_VERSION, tracks }, null, 2)}\n`;
}

async function resolveManifestTarget(safeFs: SafeStoreFs): Promise<string> {
  const manifestPath = await safeFs.resolveSafePath(MANIFEST_FILE);
  const stat = await lstatIfExists(manifestPath);
  if (stat && (stat.isSymbolicLink() || !stat.isFile())) {
    throw new Error(MANIFEST_PATH_INVALID);
  }
  return manifestPath;
}

export async function writeWhiteNoiseManifest(
  safeFs: SafeStoreFs,
  tracks: readonly WhiteNoiseTrack[]
): Promise<void> {
  const manifestPath = await resolveManifestTarget(safeFs);
  await safeFs.writeText(manifestPath, serializeManifest(tracks), 'write-manifest');
}

function readStamp(now: () => Date): string {
  try {
    return now().toISOString();
  } catch {
    return new Date().toISOString();
  }
}

async function backupManifest(
  safeFs: SafeStoreFs,
  manifestPath: string,
  stampText: string
): Promise<void> {
  try {
    await safeFs.backupFile(manifestPath, MANIFEST_FILE, 'backup-manifest', stampText);
  } catch (error) {
    throw new Error(`${BACKUP_FAILED_PREFIX}${describeError(error, '备份失败')}`);
  }
}

function referencedNames(tracks: readonly WhiteNoiseTrack[]): Set<string> {
  return new Set(tracks.map((track) => `${track.id}${track.extension}`.toLowerCase()));
}

function isAudioName(name: string): boolean {
  return isWhiteNoiseExtension(path.extname(name.toLowerCase()));
}

function isTempName(name: string): boolean {
  return name.toLowerCase().endsWith('.tmp');
}

/**
 * 只扫描 white-noise/ 顶层普通文件：逐项经 resolveSafePath 校验且拒绝任何符号链接。
 * recovered-* 子目录等目录项一律跳过，绝不进入或删除其中的内容。
 */
async function listTopLevelFiles(safeFs: SafeStoreFs): Promise<TopLevelFile[]> {
  const audioDir = await safeFs.ensureSafeChildDir(AUDIO_DIR);
  const names = await fs.readdir(audioDir);
  const files: TopLevelFile[] = [];
  for (const name of names) {
    const target = await safeFs.resolveSafePath(AUDIO_DIR, name);
    const stat = await lstatIfExists(target);
    if (!stat) continue;
    if (stat.isSymbolicLink()) throw new Error(WHITE_NOISE_SYMLINK_ERROR);
    if (!stat.isFile()) continue;
    files.push({ name, target });
  }
  return files;
}

async function createRecoveryDir(safeFs: SafeStoreFs, stampText: string): Promise<string> {
  const stamp = stampText.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 40) || 'recovery';
  for (let attempt = 1; attempt <= 100; attempt += 1) {
    const dirName =
      attempt === 1
        ? `${RECOVERED_DIR_PREFIX}${stamp}`
        : `${RECOVERED_DIR_PREFIX}${stamp}-${attempt}`;
    const probe = await safeFs.resolveSafePath(AUDIO_DIR, dirName);
    const existing = await lstatIfExists(probe);
    if (existing) {
      if (existing.isSymbolicLink()) throw new Error(WHITE_NOISE_SYMLINK_ERROR);
      continue;
    }
    await safeFs.ensureSafeChildDir(AUDIO_DIR, dirName);
    return dirName;
  }
  throw new Error('白噪音恢复隔离目录名称冲突过多，无法创建');
}

/** 把未引用音频原样移动到唯一 recovered-* 隔离目录；任何移动失败都不删除原文件。 */
async function quarantineAudioEntries(
  safeFs: SafeStoreFs,
  entries: readonly TopLevelFile[],
  stampText: string
): Promise<QuarantineResult> {
  if (entries.length === 0) return { dirName: null, moved: 0 };
  const dirName = await createRecoveryDir(safeFs, stampText);
  let moved = 0;
  try {
    for (const entry of entries) {
      const destination = await safeFs.resolveSafePath(AUDIO_DIR, dirName, entry.name);
      const existing = await lstatIfExists(destination);
      if (existing) throw new Error(`目标文件已存在：${entry.name}`);
      await safeFs.rename(entry.target, destination, 'quarantine-audio');
      moved += 1;
    }
  } catch (error) {
    throw new Error(`${QUARANTINE_FAILED_PREFIX}${describeError(error, '移动失败')}`);
  }
  return { dirName, moved };
}

function warnRecovery(reason: string, result: QuarantineResult): void {
  const location = result.dirName ? `${AUDIO_DIR}/${result.dirName}` : '无需隔离目录';
  console.warn(
    `[白噪音存储] 清单恢复（${reason}）：已隔离 ${result.moved} 个音频文件，目录 ${location}`
  );
}

async function reconcileCleanDirectory(
  safeFs: SafeStoreFs,
  tracks: readonly WhiteNoiseTrack[]
): Promise<void> {
  const files = await listTopLevelFiles(safeFs);
  const referenced = referencedNames(tracks);
  for (const file of files) {
    if (referenced.has(file.name.toLowerCase())) continue;
    if (!isAudioName(file.name) && !isTempName(file.name)) continue;
    await safeFs.removeFile(file.target, 'cleanup-audio').catch(() => undefined);
  }
}

async function reconcileMissingManifest(safeFs: SafeStoreFs, stampText: string): Promise<void> {
  const files = await listTopLevelFiles(safeFs);
  const audioEntries = files.filter((file) => isAudioName(file.name));
  if (audioEntries.length > 0) {
    const result = await quarantineAudioEntries(safeFs, audioEntries, stampText);
    warnRecovery('清单缺失但存在音频文件', result);
    return;
  }
  for (const file of files) {
    if (!isTempName(file.name)) continue;
    await safeFs.removeFile(file.target, 'cleanup-audio').catch(() => undefined);
  }
}

/**
 * 启动装载：
 * - 清单缺失且无音频：保持不创建清单，仅清理顶层临时文件；
 * - 清单缺失但已有音频：不创建清单，把音频隔离到 recovered-*，绝不删除；
 * - 清单损坏/结构非法/未知版本/部分非法或重复条目：先备份，再隔离未引用音频，
 *   最后写回规范化清单；隔离失败会拒绝启动且保留原清单与原音频；
 * - 清单干净：只清理顶层未引用音频与临时文件，忽略 recovered-* 等子目录。
 */
export async function loadWhiteNoiseOnStartup(
  safeFs: SafeStoreFs,
  now: () => Date
): Promise<WhiteNoiseTrack[]> {
  const manifestPath = await resolveManifestTarget(safeFs);
  const result = await readJsonFile(manifestPath);
  const stampText = readStamp(now);
  if (result.status === 'missing') {
    await reconcileMissingManifest(safeFs, stampText);
    return [];
  }
  const raw = result.status === 'ok' ? result.value : undefined;
  let tracks: WhiteNoiseTrack[];
  let repairReason: string | null = null;
  if (result.status === 'invalid') {
    tracks = [];
    repairReason = '清单 JSON 损坏';
  } else if (!isRecord(raw)) {
    tracks = [];
    repairReason = '清单结构非法';
  } else if (raw.version !== MANIFEST_VERSION) {
    tracks = [];
    repairReason = `未知清单版本 ${String(raw.version)}`;
  } else if (!Array.isArray(raw.tracks)) {
    tracks = [];
    repairReason = '清单结构非法';
  } else {
    const parsed = parseStoredTracks(raw.tracks);
    tracks = parsed.tracks;
    if (parsed.dropped > 0) repairReason = `丢弃 ${parsed.dropped} 个非法或重复条目`;
  }
  if (!repairReason) {
    await reconcileCleanDirectory(safeFs, tracks);
    return tracks;
  }
  await backupManifest(safeFs, manifestPath, stampText);
  const files = await listTopLevelFiles(safeFs);
  const referenced = referencedNames(tracks);
  const candidates = files.filter(
    (file) => isAudioName(file.name) && !referenced.has(file.name.toLowerCase())
  );
  const quarantine = await quarantineAudioEntries(safeFs, candidates, stampText);
  await writeWhiteNoiseManifest(safeFs, tracks);
  warnRecovery(repairReason, quarantine);
  return tracks;
}
