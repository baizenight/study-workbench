import { promises as fs, type Stats } from 'node:fs';
import path from 'node:path';
import {
  LIBRARY_FILE_TYPE_LABELS,
  extensionForFileName,
  fileTypeForFileName,
  isDigestStatus,
  isExtensionForType,
  isLibraryFileType,
  mimeTypeForFileName,
  renderLibraryIndex,
  truncateText,
  validateLibraryTitle,
  type DigestStatus,
  type LibraryDigest,
  type LibraryDigestContent,
  type LibraryEntry,
  type LibraryFileType,
  type LibraryImportResult,
  type LibraryIndexContent,
  type LibrarySkippedFile,
  type LibrarySnapshot,
  type LibrarySourceContent
} from '../../shared/library';
import {
  DEFAULT_DIGEST_MAX_CONCURRENT,
  DEFAULT_DIGEST_TIMEOUT_MS,
  MAX_DIGEST_MAX_CONCURRENT,
  MAX_DIGEST_TIMEOUT_MS,
  MIN_DIGEST_TIMEOUT_MS,
  type DigestInput,
  type DigestPipelineOptions,
  type DigestProcessor,
  type DigestProcessorRegistry,
  type DigestResult
} from './digest';
import { isRecord, readJsonFile, writeTextAtomic } from './fs-utils';

export const LIBRARY_MANIFEST_FILE = 'library.json';
export const LIBRARY_SOURCES_DIR = 'sources';
export const LIBRARY_DIGESTED_DIR = 'digested';
export const LIBRARY_INDEX_FILE = 'INDEX.md';
/** 删除/重新消化时的暂存目录；正常结束后清理，异常重启时在 init 中清理。 */
export const LIBRARY_TRASH_DIR = '.trash';

const MANIFEST_VERSION = 1;
const SAFE_ENTRY_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;
const MAX_IMPORT_FILES = 500;
const MAX_SUMMARY_LENGTH = 120;
const MAX_KEYWORD_LENGTH = 30;
const MAX_KEYWORDS = 8;
const MAX_ERROR_LENGTH = 240;
const SYMLINK_ERROR = '资料库路径不能经过符号链接或重解析点';
const DIGEST_CANCEL_PENDING_GRACE_MS = 500;

export type LibraryFileOperation =
  | 'write-manifest'
  | 'write-index'
  | 'restore-manifest'
  | 'backup-manifest'
  | 'write-source'
  | 'write-digest'
  | 'remove-digest'
  | 'rename-source'
  | 'restore-source'
  | 'trash-old-digest'
  | 'restore-old-digest'
  | 'move-source-to-trash'
  | 'move-digest-to-trash'
  | 'restore-source-from-trash'
  | 'restore-digest-from-trash'
  | 'purge-trash';

export interface LibraryFileHooks {
  /** 测试与故障注入用：在具体文件操作前调用，可抛错模拟磁盘失败。 */
  beforeOperation?: (operation: LibraryFileOperation, targetPath: string) => void | Promise<void>;
}

export interface FileLibraryOptions {
  libraryDir: string;
  workspaceId: string;
  makeId: () => string;
  now: () => string;
  processors?: DigestProcessorRegistry;
  hooks?: LibraryFileHooks;
  digestOptions?: DigestPipelineOptions;
  onWarning?: (warning: string) => void;
}

export interface LibraryManifest {
  version: number;
  entries: LibraryEntry[];
}

interface DigestJob {
  entryId: string;
  generation: number;
  controller: AbortController;
  cancelled: boolean;
  promise: Promise<void>;
  pendingSettled?: Promise<void>;
}

/**
 * 把相对片段解析到资料库根目录内；任何越界（绝对路径、`..`、根目录本身）一律拒绝。
 * 这是纯词法检查；实际读写还会经过 FileLibrary.resolveSafePath 的 lstat / realpath 校验。
 */
export function resolveLibraryPath(libraryDir: string, ...segments: string[]): string {
  const root = path.resolve(libraryDir);
  const target = path.resolve(root, ...segments);
  const relative = path.relative(root, target);
  if (
    relative === '' ||
    relative === '..' ||
    relative.startsWith(`..${path.sep}`) ||
    path.isAbsolute(relative)
  ) {
    throw new Error('文件路径超出当前工作区资料库范围');
  }
  return target;
}

function singleLine(value: string): string {
  return value.replace(/\s+/g, ' ').trim();
}

function describeError(error: unknown, fallback: string): string {
  let message = '';
  if (error instanceof Error) message = error.message;
  else if (typeof error === 'string') message = error;
  const cleaned = truncateText(singleLine(message.replace(/^Error:\s*/, '')), MAX_ERROR_LENGTH);
  return cleaned || fallback;
}

function cloneEntry(entry: LibraryEntry): LibraryEntry {
  return {
    ...entry,
    digest: {
      ...entry.digest,
      ...(entry.digest.keywords ? { keywords: [...entry.digest.keywords] } : {})
    }
  };
}

function compareEntries(a: LibraryEntry, b: LibraryEntry): number {
  if (a.importedAt !== b.importedAt) return b.importedAt.localeCompare(a.importedAt);
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

function copyBytes(value: unknown): Buffer | undefined {
  if (value instanceof Uint8Array) return Buffer.from(value);
  if (value instanceof ArrayBuffer) return Buffer.from(new Uint8Array(value));
  if (ArrayBuffer.isView(value)) {
    return Buffer.from(new Uint8Array(value.buffer, value.byteOffset, value.byteLength));
  }
  return undefined;
}

function serializeManifest(entries: LibraryEntry[]): string {
  const manifest: LibraryManifest = { version: MANIFEST_VERSION, entries };
  return `${JSON.stringify(manifest, null, 2)}\n`;
}

async function lstatIfExists(target: string): Promise<Stats | undefined> {
  try {
    return await fs.lstat(target);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}

interface ParsedImportName {
  title: string;
  extension: string;
  type: LibraryFileType;
}

function parseImportFileName(rawName: string): ParsedImportName {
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

function parseManifestEntries(entriesRaw: unknown[]): { entries: LibraryEntry[]; dropped: number } {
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

interface NormalizedDigest {
  markdown: string;
  summary?: string;
  keywords?: string[];
}

function normalizeDigestResult(raw: unknown): NormalizedDigest | undefined {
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

function validateDigestOptions(options: DigestPipelineOptions | undefined): {
  maxConcurrent: number;
  timeoutMs: number;
} {
  const maxConcurrent = options?.maxConcurrent ?? DEFAULT_DIGEST_MAX_CONCURRENT;
  if (!Number.isInteger(maxConcurrent) || maxConcurrent < 1 || maxConcurrent > MAX_DIGEST_MAX_CONCURRENT) {
    throw new Error(`消化并发上限无效（允许 1-${MAX_DIGEST_MAX_CONCURRENT}）`);
  }
  const timeoutMs = options?.timeoutMs ?? DEFAULT_DIGEST_TIMEOUT_MS;
  if (!Number.isInteger(timeoutMs) || timeoutMs < MIN_DIGEST_TIMEOUT_MS || timeoutMs > MAX_DIGEST_TIMEOUT_MS) {
    throw new Error(`消化超时配置无效（允许 ${MIN_DIGEST_TIMEOUT_MS}-${MAX_DIGEST_TIMEOUT_MS} 毫秒）`);
  }
  return { maxConcurrent, timeoutMs };
}

/**
 * 单个工作区资料库的持久化与文件操作。所有磁盘读写都限制在 libraryDir 内，
 * 并拒绝经过符号链接 / 重解析点的路径。
 *
 * 一致性策略：内存条目清单只在磁盘（library.json + INDEX.md）提交成功后替换（copy-on-write）；
 * 部分失败会回滚已做的磁盘改动；删除/重新消化先移入 .trash，失败可恢复，成功后的清理失败不影响逻辑结果。
 */
export class FileLibrary {
  readonly libraryDir: string;
  readonly workspaceId: string;
  private readonly makeId: () => string;
  private readonly now: () => string;
  private readonly processors: DigestProcessorRegistry;
  private readonly hooks: LibraryFileHooks;
  private readonly digestMaxConcurrent: number;
  private readonly digestTimeoutMs: number;
  private readonly onWarning?: (warning: string) => void;
  private entries: LibraryEntry[] = [];
  private warnings: string[] = [];
  private queue: Promise<unknown> = Promise.resolve();
  private generations = new Map<string, number>();
  private generationCounter = 0;
  private trashCounter = 0;
  private disposed = false;

  private readonly digestQueue: DigestJob[] = [];
  private readonly activeDigestJobs = new Map<string, DigestJob>();
  private activeDigestCount = 0;

  constructor(options: FileLibraryOptions) {
    this.libraryDir = path.resolve(options.libraryDir);
    this.workspaceId = options.workspaceId;
    this.makeId = options.makeId;
    this.now = options.now;
    this.processors = options.processors ?? {};
    this.hooks = options.hooks ?? {};
    this.onWarning = options.onWarning;
    const digestOptions = validateDigestOptions(options.digestOptions);
    this.digestMaxConcurrent = digestOptions.maxConcurrent;
    this.digestTimeoutMs = digestOptions.timeoutMs;
  }

  async init(): Promise<void> {
    await this.ensureRootSafe();
    await this.ensureSafeChildDir(LIBRARY_SOURCES_DIR);
    await this.ensureSafeChildDir(LIBRARY_DIGESTED_DIR);
    await this.ensureSafeChildDir(LIBRARY_TRASH_DIR);
    await this.cleanupTrashBestEffort();

    const manifestPath = await this.resolveSafePath(LIBRARY_MANIFEST_FILE);
    const manifestStat = await lstatIfExists(manifestPath);
    if (manifestStat && (manifestStat.isSymbolicLink() || !manifestStat.isFile())) {
      throw new Error('资料库清单路径无效');
    }
    const readResult = await readJsonFile(manifestPath);

    if (readResult.status === 'missing') {
      this.entries = [];
      await this.persistEntries([]);
      return;
    }

    if (readResult.status === 'invalid') {
      const backup = await this.backupManifest();
      this.emitWarning(
        `资料库清单（${LIBRARY_MANIFEST_FILE}）已损坏，已备份为 ${backup} 并重置为空资料库。`
      );
      this.entries = [];
      await this.persistEntries([]);
      return;
    }

    const raw = readResult.value;
    if (!isRecord(raw)) {
      const backup = await this.backupManifest();
      this.emitWarning(
        `资料库清单（${LIBRARY_MANIFEST_FILE}）格式无效，已备份为 ${backup} 并重置为空资料库。`
      );
      this.entries = [];
      await this.persistEntries([]);
      return;
    }

    if (raw.version !== MANIFEST_VERSION) {
      const backup = await this.backupManifest();
      const versionText =
        typeof raw.version === 'number' || typeof raw.version === 'string'
          ? String(raw.version)
          : '未知';
      const message = `资料库清单版本不受支持（${versionText}），原文件已保留并备份为 ${backup}，未做任何覆盖。`;
      this.emitWarning(message);
      throw new Error(message);
    }

    const entriesRaw = Array.isArray(raw.entries) ? raw.entries : [];
    const { entries: parsed, dropped } = parseManifestEntries(entriesRaw);
    const normalized = parsed.map(cloneEntry).sort(compareEntries);

    let needsPersist = false;
    if (dropped > 0 || !Array.isArray(raw.entries)) {
      const backup = await this.backupManifest();
      const reason = !Array.isArray(raw.entries)
        ? '缺少有效的 entries 列表'
        : `有 ${dropped} 条无效或重复条目已被忽略`;
      this.emitWarning(`资料库清单（${LIBRARY_MANIFEST_FILE}）${reason}，已备份为 ${backup}。`);
      needsPersist = true;
    }

    const recoveredIds: string[] = [];
    const timestamp = this.now();
    for (const entry of normalized) {
      if (entry.digest.status === 'digesting') {
        entry.digest = {
          status: 'failed',
          updatedAt: timestamp,
          error: '上次消化未完成，请重新消化'
        };
        recoveredIds.push(entry.id);
        needsPersist = true;
      }
    }

    if (!needsPersist) {
      this.entries = normalized;
      return;
    }

    const previousEntries = parsed.map(cloneEntry).sort(compareEntries);
    await this.persistEntries(normalized, previousEntries);
    this.entries = normalized;
    for (const recoveredId of recoveredIds) {
      await this.removeDigestFileBestEffort(recoveredId);
    }
    if (recoveredIds.length > 0) {
      this.emitWarning(
        `上次未完成的消化任务已恢复为可重试的失败状态（${recoveredIds.length} 条）。`
      );
    }
  }

  getWarnings(): string[] {
    return [...this.warnings];
  }

  async getSnapshot(): Promise<LibrarySnapshot> {
    return this.enqueue(async () => this.snapshot());
  }

  async importFiles(rawFiles: unknown): Promise<LibraryImportResult> {
    return this.enqueue(async () => {
      if (!Array.isArray(rawFiles)) throw new Error('导入文件参数无效');
      if (rawFiles.length > MAX_IMPORT_FILES) {
        throw new Error(`一次最多导入 ${MAX_IMPORT_FILES} 个文件`);
      }
      const importedIds: string[] = [];
      const skipped: LibrarySkippedFile[] = [];
      const pendingDigests: Array<{ id: string; generation: number }> = [];
      const nextEntries = this.entries.map(cloneEntry);
      const createdSourceDirs: string[] = [];

      try {
        for (const raw of rawFiles) {
          const fallbackName =
            isRecord(raw) && typeof raw.name === 'string' && raw.name.trim()
              ? truncateText(singleLine(raw.name), 60)
              : '未命名文件';
          if (!isRecord(raw) || typeof raw.name !== 'string') {
            skipped.push({ name: fallbackName, reason: '文件信息无效' });
            continue;
          }
          let parsed: ParsedImportName;
          try {
            parsed = parseImportFileName(raw.name);
          } catch (error) {
            skipped.push({ name: fallbackName, reason: describeError(error, '文件名无效') });
            continue;
          }
          const content = copyBytes(raw.bytes);
          if (!content) {
            skipped.push({ name: fallbackName, reason: '文件内容无效' });
            continue;
          }
          const title = this.allocateUniqueTitle(parsed.title, parsed.extension, nextEntries);
          const id = await this.allocateEntryId(nextEntries);
          const now = this.now();
          const fileName = `${title}${parsed.extension}`;
          const entry: LibraryEntry = {
            id,
            title,
            fileName,
            extension: parsed.extension,
            type: parsed.type,
            size: content.byteLength,
            importedAt: now,
            updatedAt: now,
            digest: { status: 'digesting', updatedAt: now }
          };
          let sourceDir: string;
          let sourcePath: string;
          try {
            sourceDir = await this.ensureSafeChildDir(LIBRARY_SOURCES_DIR, id);
            sourcePath = await this.resolveSafePath(LIBRARY_SOURCES_DIR, id, fileName);
            await this.writeChecked(sourcePath, content, 'write-source');
          } catch (error) {
            if (sourceDir!) {
              await fs.rm(sourceDir, { recursive: true, force: true }).catch(() => undefined);
            }
            skipped.push({ name: fallbackName, reason: describeError(error, '无法写入资料库') });
            continue;
          }
          createdSourceDirs.push(sourceDir);
          nextEntries.push(entry);
          nextEntries.sort(compareEntries);
          importedIds.push(id);
        }

        if (pendingDigests.length > 0 || importedIds.length > 0) {
          await this.persistEntries(nextEntries);
        }
      } catch (error) {
        for (const dir of createdSourceDirs) {
          await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
        }
        throw error;
      }

      if (importedIds.length === 0) {
        return { snapshot: this.snapshot(), importedIds, skipped };
      }

      this.entries = nextEntries;
      for (const id of importedIds) {
        const generation = this.nextGeneration();
        this.generations.set(id, generation);
        pendingDigests.push({ id, generation });
      }
      for (const pending of pendingDigests) this.startDigest(pending.id, pending.generation);
      return { snapshot: this.snapshot(), importedIds, skipped };
    });
  }

  async renameEntry(rawId: unknown, rawTitle: unknown): Promise<LibrarySnapshot> {
    return this.enqueue(async () => {
      const entry = this.findEntry(rawId);
      const title = validateLibraryTitle(rawTitle);
      const extension = entry.extension;
      const targetFileName = `${title}${extension}`;

      if (title === entry.title) {
        // 同名重试也重新提交 manifest + INDEX，用于修复此前部分持久化失败。
        await this.persistEntries(this.entries, this.entries);
        return this.snapshot();
      }

      const duplicate = this.entries.some(
        (item) =>
          item.id !== entry.id && item.fileName.toLowerCase() === targetFileName.toLowerCase()
      );
      if (duplicate) throw new Error(`已存在同名资料「${targetFileName}」`);

      const oldPath = await this.resolveSafePath(LIBRARY_SOURCES_DIR, entry.id, entry.fileName);
      const oldStat = await lstatIfExists(oldPath);
      if (!oldStat) throw new Error('源文件不存在');
      if (oldStat.isSymbolicLink() || !oldStat.isFile()) {
        throw new Error('源文件路径不能经过符号链接或重解析点');
      }
      const newPath = await this.resolveSafePath(LIBRARY_SOURCES_DIR, entry.id, targetFileName);
      const caseOnly =
        entry.fileName.toLowerCase() === targetFileName.toLowerCase() && entry.fileName !== targetFileName;
      if (!caseOnly) {
        const existing = await lstatIfExists(newPath);
        if (existing) throw new Error(`目标源文件已存在：${targetFileName}`);
      }

      await this.renameChecked(oldPath, newPath, 'rename-source');
      const now = this.now();
      const renamed: LibraryEntry = {
        ...cloneEntry(entry),
        title,
        fileName: targetFileName,
        updatedAt: now
      };
      const nextEntries = this.entries.map((item) => (item.id === entry.id ? renamed : item));
      try {
        await this.persistEntries(nextEntries);
      } catch (error) {
        try {
          await this.renameChecked(newPath, oldPath, 'restore-source');
        } catch (rollbackError) {
          throw new Error(
            `保存重命名失败，且恢复源文件失败：${describeError(error, '持久化失败')}；${describeError(
              rollbackError,
              '恢复失败'
            )}`
          );
        }
        throw error;
      }
      this.entries = nextEntries;
      return this.snapshot();
    });
  }

  async deleteEntry(rawId: unknown): Promise<LibrarySnapshot> {
    if (typeof rawId === 'string' && SAFE_ENTRY_ID.test(rawId)) {
      await this.cancelJobsForEntry(rawId);
    }
    return this.enqueue(async () => {
      const entry = this.findEntry(rawId);
      const sourceDirLexical = resolveLibraryPath(this.libraryDir, LIBRARY_SOURCES_DIR, entry.id);
      const digestLexical = resolveLibraryPath(
        this.libraryDir,
        LIBRARY_DIGESTED_DIR,
        `${entry.id}.md`
      );
      const sourceStat = await lstatIfExists(sourceDirLexical);
      const digestStat = await lstatIfExists(digestLexical);
      if (sourceStat) {
        await this.resolveSafePath(LIBRARY_SOURCES_DIR, entry.id);
        if (sourceStat.isSymbolicLink()) throw new Error(SYMLINK_ERROR);
      }
      if (digestStat) {
        await this.resolveSafePath(LIBRARY_DIGESTED_DIR, `${entry.id}.md`);
        if (digestStat.isSymbolicLink() || !digestStat.isFile()) {
          throw new Error('消化产物路径无效');
        }
      }

      let trashDir: string | undefined;
      let sourceInTrash: string | undefined;
      let digestInTrash: string | undefined;
      let sourceMoved = false;
      let digestMoved = false;
      if (sourceStat || digestStat) {
        trashDir = await this.createTrashDir(entry.id);
        sourceInTrash = path.join(trashDir, 'source');
        digestInTrash = path.join(trashDir, 'digest.md');
        try {
          if (sourceStat) {
            await this.renameChecked(sourceDirLexical, sourceInTrash, 'move-source-to-trash');
            sourceMoved = true;
          }
          if (digestStat) {
            await this.renameChecked(digestLexical, digestInTrash, 'move-digest-to-trash');
            digestMoved = true;
          }
        } catch (error) {
          try {
            if (digestMoved && digestInTrash) {
              await this.renameChecked(
                digestInTrash,
                digestLexical,
                'restore-digest-from-trash'
              );
            }
            if (sourceMoved && sourceInTrash) {
              await this.renameChecked(
                sourceInTrash,
                sourceDirLexical,
                'restore-source-from-trash'
              );
            }
            if (trashDir) await this.purgeTrashDirBestEffort(trashDir);
          } catch (rollbackError) {
            throw new Error(
              `删除资料失败，且恢复文件失败：${describeError(error, '移动失败')}；${describeError(
                rollbackError,
                '恢复失败'
              )}`
            );
          }
          throw error;
        }
      }

      const nextEntries = this.entries.filter((item) => item.id !== entry.id);
      try {
        await this.persistEntries(nextEntries);
      } catch (error) {
        try {
          if (digestMoved && digestInTrash) {
            await this.renameChecked(digestInTrash, digestLexical, 'restore-digest-from-trash');
          }
          if (sourceMoved && sourceInTrash) {
            await this.renameChecked(sourceInTrash, sourceDirLexical, 'restore-source-from-trash');
          }
          if (trashDir) await this.purgeTrashDirBestEffort(trashDir);
        } catch (rollbackError) {
          throw new Error(
            `保存删除结果失败，且恢复文件失败：${describeError(error, '持久化失败')}；${describeError(
              rollbackError,
              '恢复失败'
            )}`
          );
        }
        throw error;
      }

      this.entries = nextEntries;
      this.generations.delete(entry.id);
      if (trashDir) await this.purgeTrashDirBestEffort(trashDir);
      return this.snapshot();
    });
  }

  async retryDigest(rawId: unknown): Promise<LibrarySnapshot> {
    return this.enqueue(async () => {
      const entry = this.findEntry(rawId);
      if (entry.digest.status === 'digesting') throw new Error('该资料正在消化中，请稍候');

      const digestLexical = resolveLibraryPath(
        this.libraryDir,
        LIBRARY_DIGESTED_DIR,
        `${entry.id}.md`
      );
      const existingDigest = await lstatIfExists(digestLexical);
      let trashDir: string | undefined;
      let oldDigestInTrash: string | undefined;
      if (existingDigest) {
        await this.resolveSafePath(LIBRARY_DIGESTED_DIR, `${entry.id}.md`);
        if (existingDigest.isSymbolicLink() || !existingDigest.isFile()) {
          throw new Error('消化产物路径无效');
        }
        trashDir = await this.createTrashDir(entry.id);
        oldDigestInTrash = path.join(trashDir, 'old-digest.md');
        await this.renameChecked(digestLexical, oldDigestInTrash, 'trash-old-digest');
      }

      const now = this.now();
      const nextEntry: LibraryEntry = {
        ...cloneEntry(entry),
        digest: { status: 'digesting', updatedAt: now },
        updatedAt: now
      };
      const nextEntries = this.entries.map((item) =>
        item.id === entry.id ? nextEntry : item
      );
      try {
        await this.persistEntries(nextEntries);
      } catch (error) {
        if (trashDir && oldDigestInTrash) {
          try {
            await this.renameChecked(oldDigestInTrash, digestLexical, 'restore-old-digest');
            await this.purgeTrashDirBestEffort(trashDir);
          } catch (rollbackError) {
            throw new Error(
              `保存消化状态失败，且恢复旧消化产物失败：${describeError(error, '持久化失败')}；${describeError(
                rollbackError,
                '恢复失败'
              )}`
            );
          }
        }
        throw error;
      }

      this.entries = nextEntries;
      const generation = this.nextGeneration();
      this.generations.set(entry.id, generation);
      this.startDigest(entry.id, generation);
      if (trashDir) await this.purgeTrashDirBestEffort(trashDir);
      return this.snapshot();
    });
  }

  async readSource(rawId: unknown): Promise<LibrarySourceContent> {
    return this.enqueue(async () => {
      const entry = this.findEntry(rawId);
      const sourcePath = await this.resolveSafePath(
        LIBRARY_SOURCES_DIR,
        entry.id,
        entry.fileName
      );
      const stat = await lstatIfExists(sourcePath);
      if (!stat) throw new Error('源文件不存在');
      if (stat.isSymbolicLink() || !stat.isFile()) {
        throw new Error('源文件路径不能经过符号链接或重解析点');
      }
      let data: Buffer;
      try {
        data = await fs.readFile(sourcePath);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw new Error('源文件不存在');
        throw error;
      }
      return {
        fileName: entry.fileName,
        type: entry.type,
        mimeType: mimeTypeForFileName(entry.fileName),
        bytes: new Uint8Array(data)
      };
    });
  }

  async readDigest(rawId: unknown): Promise<LibraryDigestContent> {
    return this.enqueue(async () => {
      const entry = this.findEntry(rawId);
      if (entry.digest.status !== 'done') {
        throw new Error(
          entry.digest.status === 'failed' ? '消化失败，尚未生成消化产物' : '消化产物尚未生成'
        );
      }
      const digestPath = await this.resolveSafePath(
        LIBRARY_DIGESTED_DIR,
        `${entry.id}.md`
      );
      const stat = await lstatIfExists(digestPath);
      if (!stat) throw new Error('消化产物不存在，请重新消化');
      if (stat.isSymbolicLink() || !stat.isFile()) {
        throw new Error('消化产物路径不能经过符号链接或重解析点');
      }
      try {
        return { markdown: await fs.readFile(digestPath, 'utf8') };
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
          throw new Error('消化产物不存在，请重新消化');
        }
        throw error;
      }
    });
  }

  async readIndex(): Promise<LibraryIndexContent> {
    return this.enqueue(async () => {
      const indexPath = await this.resolveSafePath(LIBRARY_INDEX_FILE);
      try {
        return { markdown: await fs.readFile(indexPath, 'utf8') };
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
          await this.persistEntries(this.entries, this.entries);
          return { markdown: await fs.readFile(indexPath, 'utf8') };
        }
        throw error;
      }
    });
  }

  /**
   * 仅供主进程系统集成（用默认应用打开 / 在资源管理器中定位）使用，不向渲染进程暴露路径。
   */
  async getSourcePath(rawId: unknown): Promise<string> {
    return this.enqueue(async () => {
      const entry = this.findEntry(rawId);
      const sourcePath = await this.resolveSafePath(
        LIBRARY_SOURCES_DIR,
        entry.id,
        entry.fileName
      );
      const stat = await lstatIfExists(sourcePath);
      if (!stat) throw new Error('源文件不存在');
      if (stat.isSymbolicLink() || !stat.isFile()) {
        throw new Error('源文件路径不能经过符号链接或重解析点');
      }
      return sourcePath;
    });
  }

  async dispose(): Promise<void> {
    if (!this.disposed) {
      this.disposed = true;
      const active = [...this.activeDigestJobs.values()];
      for (const job of this.digestQueue) job.cancelled = true;
      this.digestQueue.length = 0;
      for (const job of active) {
        job.cancelled = true;
        job.controller.abort(new Error('消化已取消'));
      }
      await Promise.allSettled(active.map((job) => job.promise));
      await Promise.all(active.map((job) => this.waitForPendingJob(job)));
    }
    await this.enqueue(async () => undefined);
    await this.cleanupTrashBestEffort();
  }

  private snapshot(): LibrarySnapshot {
    return {
      workspaceId: this.workspaceId,
      entries: this.entries.map(cloneEntry)
    };
  }

  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    const run = this.queue.then(task, task);
    this.queue = run.then(
      () => undefined,
      () => undefined
    );
    return run;
  }

  private emitWarning(message: string): void {
    this.warnings.push(message);
    if (this.onWarning) {
      this.onWarning(message);
    } else {
      console.warn(`[资料库] ${message}`);
    }
  }

  private nextGeneration(): number {
    this.generationCounter += 1;
    return this.generationCounter;
  }

  private async ensureRootSafe(): Promise<string> {
    const root = this.libraryDir;
    const existing = await lstatIfExists(root);
    if (!existing) {
      await fs.mkdir(root, { recursive: true });
    } else if (existing.isSymbolicLink() || !existing.isDirectory()) {
      throw new Error(SYMLINK_ERROR);
    }
    const stat = await fs.lstat(root);
    if (stat.isSymbolicLink() || !stat.isDirectory()) throw new Error(SYMLINK_ERROR);
    return fs.realpath(root);
  }

  private async resolveSafePath(...segments: string[]): Promise<string> {
    const lexicalRoot = path.resolve(this.libraryDir);
    const target = resolveLibraryPath(lexicalRoot, ...segments);
    const realRoot = await this.ensureRootSafe();
    const relative = path.relative(lexicalRoot, target);
    const parts = relative.split(path.sep).filter(Boolean);
    if (parts.length === 0) throw new Error('文件路径超出当前工作区资料库范围');

    let cursor = lexicalRoot;
    for (let index = 0; index < parts.length; index += 1) {
      cursor = path.join(cursor, parts[index]!);
      const stat = await lstatIfExists(cursor);
      if (!stat) break;
      if (stat.isSymbolicLink()) throw new Error(SYMLINK_ERROR);
      if (index < parts.length - 1 && !stat.isDirectory()) break;
    }

    let probe = target;
    for (;;) {
      const stat = await lstatIfExists(probe);
      if (stat) {
        if (stat.isSymbolicLink()) throw new Error(SYMLINK_ERROR);
        const realProbe = await fs.realpath(probe);
        const probeIsRoot = path.resolve(probe) === lexicalRoot;
        if (probeIsRoot && realProbe === realRoot) break;
        const rel = path.relative(realRoot, realProbe);
        if (
          rel === '' ||
          rel === '..' ||
          rel.startsWith(`..${path.sep}`) ||
          path.isAbsolute(rel)
        ) {
          throw new Error('文件路径超出当前工作区资料库范围');
        }
        break;
      }
      const parent = path.dirname(probe);
      if (parent === probe) throw new Error('文件路径超出当前工作区资料库范围');
      const relParent = path.relative(lexicalRoot, parent);
      if (relParent === '..' || relParent.startsWith(`..${path.sep}`) || path.isAbsolute(relParent)) {
        throw new Error('文件路径超出当前工作区资料库范围');
      }
      probe = parent;
    }
    return target;
  }

  private async ensureSafeChildDir(...segments: string[]): Promise<string> {
    const target = await this.resolveSafePath(...segments);
    const stat = await lstatIfExists(target);
    if (stat) {
      if (stat.isSymbolicLink() || !stat.isDirectory()) throw new Error(SYMLINK_ERROR);
      return target;
    }
    await fs.mkdir(target, { recursive: true });
    const created = await fs.lstat(target);
    if (created.isSymbolicLink() || !created.isDirectory()) throw new Error(SYMLINK_ERROR);
    return target;
  }

  private async writeChecked(
    filePath: string,
    content: string | Uint8Array,
    operation: LibraryFileOperation
  ): Promise<void> {
    await this.hooks.beforeOperation?.(operation, filePath);
    await writeTextAtomic(filePath, content);
  }

  private async renameChecked(
    from: string,
    to: string,
    operation: LibraryFileOperation
  ): Promise<void> {
    await this.hooks.beforeOperation?.(operation, to);
    await fs.rename(from, to);
  }

  /**
   * 以 copy-on-write 方式提交条目清单：先写 library.json，再写 INDEX.md；
   * INDEX.md 失败时把 library.json 回滚为 previousEntries（默认当前内存清单），内存不提前变更。
   */
  private async persistEntries(
    nextEntries: LibraryEntry[],
    previousEntries: LibraryEntry[] = this.entries
  ): Promise<void> {
    const manifestPath = await this.resolveSafePath(LIBRARY_MANIFEST_FILE);
    const indexPath = await this.resolveSafePath(LIBRARY_INDEX_FILE);
    await this.writeChecked(manifestPath, serializeManifest(nextEntries), 'write-manifest');
    try {
      await this.writeChecked(indexPath, renderLibraryIndex(nextEntries), 'write-index');
    } catch (error) {
      try {
        await this.writeChecked(
          manifestPath,
          serializeManifest(previousEntries),
          'restore-manifest'
        );
      } catch (rollbackError) {
        throw new Error(
          `写入索引文件失败，且回滚资料库清单失败：${describeError(error, '写入失败')}；${describeError(
            rollbackError,
            '回滚失败'
          )}`
        );
      }
      throw error;
    }
  }

  private async backupManifest(): Promise<string> {
    await this.resolveSafePath(LIBRARY_MANIFEST_FILE);
    const sourcePath = resolveLibraryPath(this.libraryDir, LIBRARY_MANIFEST_FILE);
    const raw = await fs.readFile(sourcePath);
    const stamp =
      this.now()
        .replace(/[^0-9A-Za-z_-]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 40) || 'backup';
    for (let attempt = 0; attempt < 100; attempt += 1) {
      const suffix = attempt === 0 ? '' : `-${attempt + 1}`;
      const fileName = `${LIBRARY_MANIFEST_FILE}.bak-${stamp}${suffix}`;
      const targetPath = await this.resolveSafePath(fileName);
      try {
        await this.hooks.beforeOperation?.('backup-manifest', targetPath);
        await fs.writeFile(targetPath, raw, { flag: 'wx' });
        return fileName;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'EEXIST') continue;
        throw new Error(
          `无法备份资料库清单（${LIBRARY_MANIFEST_FILE}），已保留原文件：${describeError(
            error,
            '备份失败'
          )}`
        );
      }
    }
    throw new Error(
      `无法备份资料库清单（${LIBRARY_MANIFEST_FILE}），已保留原文件：备份文件名冲突`
    );
  }

  private async createTrashDir(entryId: string): Promise<string> {
    await this.ensureSafeChildDir(LIBRARY_TRASH_DIR);
    const stamp =
      this.now()
        .replace(/[^0-9A-Za-z_-]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 24) || 'now';
    for (let attempt = 0; attempt < 100; attempt += 1) {
      this.trashCounter += 1;
      const name = `${entryId}-${stamp}-${this.trashCounter}`;
      const target = await this.resolveSafePath(LIBRARY_TRASH_DIR, name);
      try {
        await fs.mkdir(target, { recursive: false });
        return target;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'EEXIST') continue;
        throw error;
      }
    }
    throw new Error('无法创建资料库回收目录');
  }

  private async purgeTrashDirBestEffort(trashDir: string): Promise<void> {
    try {
      await this.hooks.beforeOperation?.('purge-trash', trashDir);
      await fs.rm(trashDir, { recursive: true, force: true });
    } catch {
      // 逻辑结果已提交；残留的 .trash 在下次启动 / dispose 时继续清理。
    }
  }

  private async cleanupTrashBestEffort(): Promise<void> {
    try {
      const trashRoot = await this.resolveSafePath(LIBRARY_TRASH_DIR);
      const stat = await lstatIfExists(trashRoot);
      if (!stat || stat.isSymbolicLink() || !stat.isDirectory()) return;
      const names = await fs.readdir(trashRoot);
      for (const name of names) {
        const target = await this.resolveSafePath(LIBRARY_TRASH_DIR, name);
        await this.purgeTrashDirBestEffort(target);
      }
    } catch {
      // 清理失败不影响资料库主流程。
    }
  }

  private findEntry(rawId: unknown): LibraryEntry {
    if (typeof rawId !== 'string' || !SAFE_ENTRY_ID.test(rawId)) throw new Error('资料不存在');
    const entry = this.entries.find((item) => item.id === rawId);
    if (!entry) throw new Error('资料不存在');
    return entry;
  }

  private async allocateEntryId(entries: LibraryEntry[]): Promise<string> {
    for (let attempt = 0; attempt < 20; attempt += 1) {
      const id = this.makeId();
      if (typeof id !== 'string' || !SAFE_ENTRY_ID.test(id)) {
        throw new Error('生成的资料标识无效');
      }
      const taken =
        entries.some((entry) => entry.id === id) ||
        this.generations.has(id) ||
        (await lstatIfExists(resolveLibraryPath(this.libraryDir, LIBRARY_SOURCES_DIR, id))) !==
          undefined;
      if (!taken) return id;
    }
    throw new Error('无法生成唯一的资料标识');
  }

  private allocateUniqueTitle(
    title: string,
    extension: string,
    entries: LibraryEntry[]
  ): string {
    const exists = (candidate: string): boolean => {
      const fileName = `${candidate}${extension}`.toLowerCase();
      return entries.some((entry) => entry.fileName.toLowerCase() === fileName);
    };
    if (!exists(title)) return title;
    for (let suffixNumber = 2; suffixNumber < 10000; suffixNumber += 1) {
      const suffix = ` (${suffixNumber})`;
      const base = [...title].slice(0, 80 - [...suffix].length).join('').trimEnd();
      const candidate = `${base}${suffix}`;
      if (!exists(candidate)) return candidate;
    }
    throw new Error('同名资料过多，无法生成唯一名称');
  }

  private async removeDigestFileBestEffort(entryId: string): Promise<void> {
    try {
      const digestPath = await this.resolveSafePath(LIBRARY_DIGESTED_DIR, `${entryId}.md`);
      const stat = await lstatIfExists(digestPath);
      if (!stat || stat.isSymbolicLink() || !stat.isFile()) return;
      await this.hooks.beforeOperation?.('remove-digest', digestPath);
      await fs.rm(digestPath, { force: true });
    } catch {
      // 清理旧产物是尽力而为；失败时不影响状态一致性（状态不会再引用它）。
    }
  }

  private startDigest(entryId: string, generation: number): void {
    if (this.disposed) return;
    const job: DigestJob = {
      entryId,
      generation,
      controller: new AbortController(),
      cancelled: false,
      promise: Promise.resolve()
    };
    this.digestQueue.push(job);
    this.pumpDigests();
  }

  private pumpDigests(): void {
    if (this.disposed) return;
    while (this.activeDigestCount < this.digestMaxConcurrent) {
      let job: DigestJob | undefined;
      while (this.digestQueue.length > 0) {
        const candidate = this.digestQueue.shift();
        if (candidate && !candidate.cancelled) {
          job = candidate;
          break;
        }
      }
      if (!job) return;
      this.activeDigestCount += 1;
      this.activeDigestJobs.set(job.entryId, job);
      const current = job;
      current.promise = this.runDigestJob(current)
        .catch(() => undefined)
        .finally(() => {
          this.activeDigestCount -= 1;
          if (this.activeDigestJobs.get(current.entryId) === current) {
            this.activeDigestJobs.delete(current.entryId);
          }
          this.pumpDigests();
        });
    }
  }

  private async cancelJobsForEntry(entryId: string): Promise<void> {
    const active = this.activeDigestJobs.get(entryId);
    if (active) {
      active.cancelled = true;
      active.controller.abort(new Error('消化已取消'));
      await active.promise.catch(() => undefined);
      await this.waitForPendingJob(active);
    }
    for (const job of this.digestQueue) {
      if (job.entryId === entryId) job.cancelled = true;
    }
  }

  private async waitForPendingJob(job: DigestJob): Promise<void> {
    if (!job.pendingSettled) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        job.pendingSettled,
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, DIGEST_CANCEL_PENDING_GRACE_MS);
        })
      ]);
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  }

  private runProcessor(
    processor: DigestProcessor,
    input: DigestInput,
    signal: AbortSignal,
    timeoutMs: number,
    onPending?: (pending: Promise<void>) => void
  ): Promise<DigestResult> {
    return new Promise<DigestResult>((resolve, reject) => {
      let settled = false;
      const finish = (callback: () => void): void => {
        if (settled) return;
        settled = true;
        signal.removeEventListener('abort', onAbort);
        callback();
      };
      const onAbort = (): void => {
        const reason = signal.reason as unknown;
        const message =
          reason instanceof Error && reason.message ? reason.message : '消化已取消';
        finish(() => reject(new Error(message)));
      };
      if (signal.aborted) {
        onAbort();
        return;
      }
      signal.addEventListener('abort', onAbort, { once: true });
      let pending: Promise<DigestResult>;
      try {
        pending = Promise.resolve(processor.digest(input, { signal, timeoutMs }));
      } catch (error) {
        finish(() => reject(error));
        return;
      }
      onPending?.(pending.then(() => undefined, () => undefined));
      pending.then(
        (result) => finish(() => resolve(result)),
        (error) => finish(() => reject(error))
      );
    });
  }

  private async runDigestJob(job: DigestJob): Promise<void> {
    const entry = this.entries.find((item) => item.id === job.entryId);
    if (!entry || this.generations.get(job.entryId) !== job.generation) return;
    const input: DigestInput = {
      sourceId: entry.id,
      title: entry.title,
      fileName: entry.fileName,
      extension: entry.extension,
      type: entry.type,
      sourcePath: this.sourcePath(entry)
    };
    let normalized: NormalizedDigest | undefined;
    let failure: string | undefined;
    const timeoutMs = this.digestTimeoutMs;
    const timer = setTimeout(() => {
      job.controller.abort(new Error(`消化超时（超过 ${timeoutMs} 毫秒）`));
    }, timeoutMs);
    try {
      const safeSource = await this.resolveSafePath(
        LIBRARY_SOURCES_DIR,
        entry.id,
        entry.fileName
      );
      const sourceStat = await lstatIfExists(safeSource);
      if (!sourceStat) throw new Error('源文件不存在');
      if (sourceStat.isSymbolicLink() || !sourceStat.isFile()) {
        throw new Error('源文件路径不能经过符号链接或重解析点');
      }
      const processor = this.processors[entry.type];
      if (!processor) {
        failure = `尚未接入 ${LIBRARY_FILE_TYPE_LABELS[input.type]}（${input.extension}）类型的消化器`;
      } else {
        try {
          const raw = await this.runProcessor(
            processor,
            input,
            job.controller.signal,
            timeoutMs,
            (pending) => {
              job.pendingSettled = pending;
            }
          );
          normalized = normalizeDigestResult(raw);
          if (!normalized) failure = '消化器返回了无效的消化产物';
        } catch (error) {
          failure = describeError(error, '消化失败');
        }
      }
    } catch (error) {
      failure = describeError(error, '消化失败');
    } finally {
      clearTimeout(timer);
    }
    if (
      job.cancelled ||
      this.disposed ||
      this.generations.get(job.entryId) !== job.generation
    ) {
      return;
    }
    await this.commitDigestOutcome(job.entryId, job.generation, normalized, failure);
  }

  private async commitDigestOutcome(
    entryId: string,
    generation: number,
    normalized: NormalizedDigest | undefined,
    failure: string | undefined
  ): Promise<void> {
    try {
      await this.enqueue(async () => {
        if (this.disposed) return;
        if (this.generations.get(entryId) !== generation) return;
        const entry = this.entries.find((item) => item.id === entryId);
        if (!entry) return;

        if (normalized) {
          const now = this.now();
          try {
            const digestPath = await this.resolveSafePath(
              LIBRARY_DIGESTED_DIR,
              `${entryId}.md`
            );
            await this.writeChecked(digestPath, normalized.markdown, 'write-digest');
          } catch (error) {
            await this.applyDigestFailure(
              entryId,
              generation,
              `无法写入消化产物：${describeError(error, '写入失败')}`
            );
            return;
          }
          const doneEntry: LibraryEntry = {
            ...cloneEntry(entry),
            digest: {
              status: 'done',
              updatedAt: now,
              ...(normalized.summary ? { summary: normalized.summary } : {}),
              ...(normalized.keywords ? { keywords: [...normalized.keywords] } : {})
            },
            updatedAt: now
          };
          const nextEntries = this.entries.map((item) =>
            item.id === entryId ? doneEntry : item
          );
          try {
            await this.persistEntries(nextEntries);
          } catch (error) {
            await this.removeDigestFileBestEffort(entryId);
            await this.applyDigestFailure(
              entryId,
              generation,
              `无法保存消化结果：${describeError(error, '写入失败')}`
            );
            return;
          }
          this.entries = nextEntries;
          return;
        }

        await this.removeDigestFileBestEffort(entryId);
        await this.applyDigestFailure(entryId, generation, failure ?? '消化失败');
      });
    } catch (error) {
      // 后台任务绝不允许产生未处理的 rejection；失败时保留上一次一致的磁盘/内存状态并记录警告。
      try {
        this.emitWarning(`记录消化结果失败：${describeError(error, '未知错误')}`);
      } catch {
        // ignore
      }
    }
  }

  private async applyDigestFailure(
    entryId: string,
    generation: number,
    message: string
  ): Promise<void> {
    if (this.disposed || this.generations.get(entryId) !== generation) return;
    const entry = this.entries.find((item) => item.id === entryId);
    if (!entry) return;
    let lastError: unknown;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      if (this.disposed || this.generations.get(entryId) !== generation) return;
      const current = this.entries.find((item) => item.id === entryId);
      if (!current) return;
      const now = this.now();
      const failedEntry: LibraryEntry = {
        ...cloneEntry(current),
        digest: {
          status: 'failed',
          updatedAt: now,
          error: truncateText(singleLine(message), MAX_ERROR_LENGTH)
        },
        updatedAt: now
      };
      const nextEntries = this.entries.map((item) =>
        item.id === entryId ? failedEntry : item
      );
      try {
        await this.persistEntries(nextEntries);
        this.entries = nextEntries;
        return;
      } catch (error) {
        lastError = error;
      }
    }
    throw lastError instanceof Error ? lastError : new Error('记录消化失败状态失败');
  }

  private manifestPath(): string {
    return resolveLibraryPath(this.libraryDir, LIBRARY_MANIFEST_FILE);
  }

  private nextDigestPath(entryId: string): string {
    return resolveLibraryPath(this.libraryDir, LIBRARY_DIGESTED_DIR, `${entryId}.md`);
  }

  private sourcePath(entry: LibraryEntry): string {
    return resolveLibraryPath(
      this.libraryDir,
      LIBRARY_SOURCES_DIR,
      entry.id,
      entry.fileName
    );
  }
}
