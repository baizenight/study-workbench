import { promises as fs } from 'node:fs';
import path from 'node:path';
import {
  LIBRARY_FILE_TYPE_LABELS,
  mimeTypeForFileName,
  truncateText,
  validateLibraryTitle,
  type LibraryDigestContent,
  type LibraryEntry,
  type LibraryImportResult,
  type LibraryIndexContent,
  type LibrarySkippedFile,
  type LibrarySnapshot,
  type LibrarySourceContent
} from '../../shared/library';
import {
  LIBRARY_IMPORT_SKIP_REASONS,
  LIBRARY_MAX_BATCH_BYTES,
  LIBRARY_MAX_BATCH_FILES,
  LIBRARY_MAX_DIGEST_READ_BYTES,
  LIBRARY_MAX_FILE_BYTES,
  LIBRARY_MAX_INDEX_READ_BYTES,
  LIBRARY_READ_LIMIT_ERRORS
} from '../../shared/library-limits';
import type { DigestPipelineOptions, DigestProcessorRegistry } from './digest';
import { DigestScheduler, type DigestTaskOutcome } from './digest-scheduler';
import { renderLibraryIndex } from './library-index';
import {
  LIBRARY_MANIFEST_FILE,
  cloneEntry,
  copyBytes,
  describeError,
  loadManifestFile,
  normalizeDigestResult,
  normalizeStoredEntries,
  parseImportFileName,
  serializeManifest
} from './library-manifest';
import {
  SYMLINK_ERROR,
  SafeStoreFs,
  SerialQueue,
  lstatIfExists,
  resolveLibraryPath,
  type LibraryFileHooks
} from './safe-fs';

export { LIBRARY_MANIFEST_FILE } from './library-manifest';
export const LIBRARY_TRASH_DIR = '.trash';
export { resolveLibraryPath, SYMLINK_ERROR } from './safe-fs';
export type { LibraryFileHooks, LibraryFileOperation } from './safe-fs';
export const LIBRARY_SOURCES_DIR = 'sources';
export const LIBRARY_DIGESTED_DIR = 'digested';
export const LIBRARY_INDEX_FILE = 'INDEX.md';

const SAFE_ENTRY_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;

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

function isModeRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

export class FileLibrary {
  readonly libraryDir: string;
  readonly workspaceId: string;
  private readonly makeId: () => string;
  private readonly now: () => string;
  private readonly processors: DigestProcessorRegistry;
  private readonly onWarning?: (warning: string) => void;
  private readonly safeFs: SafeStoreFs;
  private readonly scheduler: DigestScheduler;
  private readonly queue = new SerialQueue();
  private readonly generations = new Map<string, number>();
  private entries: LibraryEntry[] = [];
  private warnings: string[] = [];
  private generationCounter = 0;
  private renameTempCounter = 0;
  private disposed = false;

  constructor(options: FileLibraryOptions) {
    this.libraryDir = path.resolve(options.libraryDir);
    this.workspaceId = options.workspaceId;
    this.makeId = options.makeId;
    this.now = options.now;
    this.processors = options.processors ?? {};
    this.onWarning = options.onWarning;
    this.safeFs = new SafeStoreFs(this.libraryDir, { hooks: options.hooks });
    this.scheduler = new DigestScheduler({
      ...options.digestOptions,
      onError: (message, error) => this.emitWarning(`${message}${error ? `：${describeError(error, '未知错误')}` : ''}`)
    });
  }

  /**
   * 启动对账（所有磁盘状态以 library.json 为唯一事实来源）：
   * 1. 建立安全目录 → 2. 读取/校验 manifest（损坏备份、未知版本拒绝覆盖）→
   * 3. 恢复残留 digesting 为 failed → 4. 提交恢复后的 manifest →
   * 5. 源文件对账、清理孤儿/旧临时文件/历史 .trash → 6. 必要时重建 INDEX.md。
   * 单条目对账/清理失败记录 warning 并继续处理其它条目，不整体中止。
   */
  async init(): Promise<void> {
    await this.safeFs.ensureRootSafe();
    await this.safeFs.ensureSafeChildDir(LIBRARY_SOURCES_DIR);
    await this.safeFs.ensureSafeChildDir(LIBRARY_DIGESTED_DIR);

    const stamp = this.now();
    const loaded = await loadManifestFile(this.safeFs, stamp);
    if (loaded.status === 'unsupported') {
      this.emitWarning(loaded.warning);
      throw new Error(loaded.error);
    }

    let entries: LibraryEntry[];
    let needsWrite = false;
    if (loaded.status === 'reset') {
      for (const warning of loaded.warnings) this.emitWarning(warning);
      entries = [];
      needsWrite = true;
    } else {
      for (const warning of loaded.warnings) this.emitWarning(warning);
      entries = loaded.entries.map(cloneEntry);
      needsWrite = loaded.needsWrite;
    }

    let recovered = 0;
    entries = entries.map((entry) => {
      if (entry.digest.status !== 'digesting') return cloneEntry(entry);
      recovered += 1;
      return {
        ...cloneEntry(entry),
        digest: {
          status: 'failed',
          updatedAt: stamp,
          error: '上次消化未完成，请重新消化'
        },
        updatedAt: stamp
      };
    });
    if (recovered > 0) {
      needsWrite = true;
      this.emitWarning(`上次未完成的消化任务已恢复为可重试的失败状态（${recovered} 条）。`);
    }

    entries = normalizeStoredEntries(entries);
    if (needsWrite) {
      await this.writeManifestOnly(entries);
    }
    this.entries = entries;

    await this.reconcileSources();
    const stateChanged = await this.cleanupOrphansAndTemp(stamp);
    if (stateChanged) {
      const normalized = normalizeStoredEntries(this.entries);
      await this.writeManifestOnly(normalized);
      this.entries = normalized;
    }
    await this.ensureIndexBestEffort(this.entries);
  }

  getWarnings(): string[] {
    return [...this.warnings];
  }

  getSnapshot(): Promise<LibrarySnapshot> {
    return this.enqueue(async () => this.snapshot());
  }

  async importFiles(rawFiles: unknown): Promise<LibraryImportResult> {
    return this.enqueue(async () => {
      if (!Array.isArray(rawFiles)) throw new Error('导入文件参数无效');
      const nextEntries = this.entries.map(cloneEntry);
      const importedIds: string[] = [];
      const skipped: LibrarySkippedFile[] = [];
      const pendingDigests: Array<{ id: string; generation: number }> = [];
      const createdSourceDirs: string[] = [];
      let acceptedBytes = 0;

      for (let index = 0; index < rawFiles.length; index += 1) {
        const raw = rawFiles[index];
        const fallbackName =
          isModeRecord(raw) && typeof raw.name === 'string' && raw.name.trim()
            ? truncateText(raw.name.replace(/\s+/g, ' ').trim(), 60)
            : '未命名文件';
        if (index >= LIBRARY_MAX_BATCH_FILES) {
          skipped.push({ name: fallbackName, reason: LIBRARY_IMPORT_SKIP_REASONS.tooManyFiles });
          continue;
        }
        if (!isModeRecord(raw) || typeof raw.name !== 'string') {
          skipped.push({ name: fallbackName, reason: '文件信息无效' });
          continue;
        }
        let parsed: ReturnType<typeof parseImportFileName>;
        try {
          parsed = parseImportFileName(raw.name);
        } catch (error) {
          skipped.push({ name: fallbackName, reason: describeError(error, '文件名无效') });
          continue;
        }
        const rawBytes: unknown = raw.bytes;
        const rawLength =
          rawBytes instanceof ArrayBuffer
            ? rawBytes.byteLength
            : ArrayBuffer.isView(rawBytes)
              ? rawBytes.byteLength
              : undefined;
        if (rawLength === undefined) {
          skipped.push({ name: fallbackName, reason: '文件内容无效' });
          continue;
        }
        if (rawLength > LIBRARY_MAX_FILE_BYTES) {
          skipped.push({ name: fallbackName, reason: LIBRARY_IMPORT_SKIP_REASONS.fileTooLarge });
          continue;
        }
        if (acceptedBytes + rawLength > LIBRARY_MAX_BATCH_BYTES) {
          skipped.push({ name: fallbackName, reason: LIBRARY_IMPORT_SKIP_REASONS.batchTooLarge });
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
        let sourceDir: string | undefined;
        try {
          sourceDir = await this.safeFs.ensureSafeChildDir(LIBRARY_SOURCES_DIR, id);
          const sourcePath = await this.safeFs.resolveSafePath(
            LIBRARY_SOURCES_DIR,
            id,
            fileName
          );
          await this.safeFs.writeText(sourcePath, content, 'write-source');
        } catch (error) {
          if (sourceDir) {
            try {
              await this.safeFs.removeDir(sourceDir, 'remove-source');
            } catch {
              // 孤儿目录留给启动 GC 清理。
            }
          }
          skipped.push({ name: fallbackName, reason: describeError(error, '无法写入资料库') });
          continue;
        }
        createdSourceDirs.push(sourceDir);
        acceptedBytes += content.byteLength;
        nextEntries.push(entry);
        importedIds.push(id);
      }

      if (importedIds.length === 0) {
        return { snapshot: this.snapshot(), importedIds, skipped };
      }

      const normalized = normalizeStoredEntries(nextEntries);
      try {
        await this.writeManifestOnly(normalized);
      } catch (error) {
        for (const dir of createdSourceDirs) {
          try {
            await this.safeFs.removeDir(dir, 'remove-source');
          } catch (cleanupError) {
            this.emitWarning(
              `导入失败后清理源文件目录失败：${describeError(cleanupError, '清理失败')}`
            );
          }
        }
        throw error;
      }

      this.entries = normalized;
      await this.ensureIndexBestEffort(normalized);
      for (const id of importedIds) {
        const generation = this.nextGeneration();
        this.generations.set(id, generation);
        pendingDigests.push({ id, generation });
      }
      for (const pending of pendingDigests) this.scheduleDigest(pending.id, pending.generation);
      return { snapshot: this.snapshot(), importedIds, skipped };
    });
  }

  async renameEntry(rawId: unknown, rawTitle: unknown): Promise<LibrarySnapshot> {
    return this.enqueue(async () => {
      const entry = this.findEntry(rawId);
      if (entry.digest.status === 'digesting') {
        throw new Error('资料正在消化中，请稍后再重命名');
      }
      const title = validateLibraryTitle(rawTitle);
      const extension = entry.extension;
      const targetFileName = `${title}${extension}`;

      if (title === entry.title) {
        await this.ensureIndexBestEffort();
        return this.snapshot();
      }

      const duplicate = this.entries.some(
        (item) =>
          item.id !== entry.id && item.fileName.toLowerCase() === targetFileName.toLowerCase()
      );
      if (duplicate) throw new Error(`已存在同名资料「${targetFileName}」`);

      const oldPath = await this.safeFs.resolveSafePath(
        LIBRARY_SOURCES_DIR,
        entry.id,
        entry.fileName
      );
      const oldStat = await lstatIfExists(oldPath);
      if (!oldStat) throw new Error('源文件不存在');
      if (oldStat.isSymbolicLink() || !oldStat.isFile()) {
        throw new Error('源文件路径不能经过符号链接或重解析点');
      }
      const newPath = await this.safeFs.resolveSafePath(
        LIBRARY_SOURCES_DIR,
        entry.id,
        targetFileName
      );
      const caseOnly =
        entry.fileName.toLowerCase() === targetFileName.toLowerCase() &&
        entry.fileName !== targetFileName;
      if (!caseOnly) {
        const existing = await lstatIfExists(newPath);
        if (existing) throw new Error(`目标源文件已存在：${targetFileName}`);
      }

      await this.moveSourceFile(oldPath, newPath, entry.id, caseOnly);

      const now = this.now();
      const renamed: LibraryEntry = {
        ...cloneEntry(entry),
        title,
        fileName: targetFileName,
        updatedAt: now
      };
      const nextEntries = this.entries.map((item) => (item.id === entry.id ? renamed : item));
      try {
        await this.commitManifest(nextEntries);
      } catch (error) {
        try {
          const backStat = await lstatIfExists(newPath);
          if (backStat && !backStat.isSymbolicLink() && backStat.isFile()) {
            await this.moveSourceFile(newPath, oldPath, entry.id, caseOnly);
          }
        } catch (restoreError) {
          this.emitWarning(
            `保存重命名失败后无法恢复源文件名（将由下次启动对账收敛）：${describeError(
              restoreError,
              '恢复失败'
            )}`
          );
        }
        throw error;
      }
      return this.snapshot();
    });
  }

  async deleteEntry(rawId: unknown): Promise<LibrarySnapshot> {
    if (typeof rawId === 'string' && SAFE_ENTRY_ID.test(rawId)) {
      await this.scheduler.cancel(rawId);
    }
    try {
      return await this.enqueue(async () => {
      const entry = this.findEntry(rawId);
      const sourceDir = await this.safeFs.resolveSafePath(LIBRARY_SOURCES_DIR, entry.id);
      const digestPath = await this.safeFs.resolveSafePath(
        LIBRARY_DIGESTED_DIR,
        `${entry.id}.md`
      );
      const sourceStat = await lstatIfExists(sourceDir);
      const digestStat = await lstatIfExists(digestPath);
      if (sourceStat && (sourceStat.isSymbolicLink() || !sourceStat.isDirectory())) {
        throw new Error(SYMLINK_ERROR);
      }
      if (digestStat && (digestStat.isSymbolicLink() || !digestStat.isFile())) {
        throw new Error('消化产物路径无效');
      }

      const nextEntries = this.entries.filter((item) => item.id !== entry.id);
      await this.commitManifest(nextEntries);
      this.generations.delete(entry.id);

      // manifest 已提交移除；后续清理是尽力而为，失败留给下次启动 GC，不改变 API 成功结果。
      try {
        await this.safeFs.removeDir(sourceDir, 'remove-source');
      } catch (error) {
        this.emitWarning(
          `删除资料「${entry.title}」后清理源文件失败（将在下次启动重试）：${describeError(
            error,
            '清理失败'
          )}`
        );
      }
      try {
        await this.safeFs.removeFile(digestPath, 'remove-digest');
      } catch (error) {
        this.emitWarning(
          `删除资料「${entry.title}」后清理消化产物失败（将在下次启动重试）：${describeError(
            error,
            '清理失败'
          )}`
        );
      }
        return this.snapshot();
      });
    } catch (error) {
      if (typeof rawId === 'string' && SAFE_ENTRY_ID.test(rawId)) {
        await this.recoverFailedDelete(rawId).catch(() => undefined);
      }
      throw error;
    }
  }

  private async recoverFailedDelete(entryId: string): Promise<void> {
    await this.enqueue(async () => {
      if (this.disposed) return;
      const entry = this.entries.find((candidate) => candidate.id === entryId);
      if (!entry || entry.digest.status !== 'digesting') return;
      const generation = this.nextGeneration();
      this.generations.set(entry.id, generation);
      this.scheduleDigest(entry.id, generation);
    });
  }
  async retryDigest(rawId: unknown): Promise<LibrarySnapshot> {
    return this.enqueue(async () => {
      const entry = this.findEntry(rawId);
      if (entry.digest.status === 'digesting') throw new Error('该资料正在消化中，请稍候');
      await this.scheduler.cancel(entry.id);
      await this.safeFs.resolveSafePath(LIBRARY_DIGESTED_DIR, `${entry.id}.md`);

      const now = this.now();
      const nextEntry: LibraryEntry = {
        ...cloneEntry(entry),
        digest: { status: 'digesting', updatedAt: now },
        updatedAt: now
      };
      const nextEntries = this.entries.map((item) =>
        item.id === entry.id ? nextEntry : item
      );
      await this.commitManifest(nextEntries);
      await this.removeDigestBestEffort(entry.id);
      const generation = this.nextGeneration();
      this.generations.set(entry.id, generation);
      this.scheduleDigest(entry.id, generation);
      return this.snapshot();
    });
  }

  async readSource(rawId: unknown): Promise<LibrarySourceContent> {
    return this.enqueue(async () => {
      const entry = this.findEntry(rawId);
      const sourcePath = await this.safeFs.resolveSafePath(
        LIBRARY_SOURCES_DIR,
        entry.id,
        entry.fileName
      );
      const stat = await lstatIfExists(sourcePath);
      if (!stat) throw new Error('源文件不存在');
      if (stat.isSymbolicLink() || !stat.isFile()) {
        throw new Error('源文件路径不能经过符号链接或重解析点');
      }
      if (stat.size > LIBRARY_MAX_FILE_BYTES) {
        throw new Error(LIBRARY_READ_LIMIT_ERRORS.source);
      }
      let data: Buffer;
      try {
        data = await fs.readFile(sourcePath);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw new Error('源文件不存在');
        throw error;
      }
      if (data.byteLength > LIBRARY_MAX_FILE_BYTES) {
        throw new Error(LIBRARY_READ_LIMIT_ERRORS.source);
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
      const digestPath = await this.safeFs.resolveSafePath(
        LIBRARY_DIGESTED_DIR,
        `${entry.id}.md`
      );
      const stat = await lstatIfExists(digestPath);
      if (!stat) throw new Error('消化产物不存在，请重新消化');
      if (stat.isSymbolicLink() || !stat.isFile()) {
        throw new Error('消化产物路径不能经过符号链接或重解析点');
      }
      if (stat.size > LIBRARY_MAX_DIGEST_READ_BYTES) {
        throw new Error(LIBRARY_READ_LIMIT_ERRORS.digest);
      }
      let markdown: string;
      try {
        markdown = await fs.readFile(digestPath, 'utf8');
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
          throw new Error('消化产物不存在，请重新消化');
        }
        throw error;
      }
      if (Buffer.byteLength(markdown, 'utf8') > LIBRARY_MAX_DIGEST_READ_BYTES) {
        throw new Error(LIBRARY_READ_LIMIT_ERRORS.digest);
      }
      return { markdown };
    });
  }

  async readIndex(): Promise<LibraryIndexContent> {
    return this.enqueue(async () => {
      await this.ensureIndexBestEffort();
      const indexPath = await this.safeFs.resolveSafePath(LIBRARY_INDEX_FILE);
      const stat = await lstatIfExists(indexPath);
      if (!stat) throw new Error('索引文件不存在');
      if (stat.isSymbolicLink() || !stat.isFile()) throw new Error('索引文件路径无效');
      if (stat.size > LIBRARY_MAX_INDEX_READ_BYTES) {
        throw new Error(LIBRARY_READ_LIMIT_ERRORS.index);
      }
      let markdown: string;
      try {
        markdown = await fs.readFile(indexPath, 'utf8');
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
          throw new Error('索引文件不存在');
        }
        throw error;
      }
      if (Buffer.byteLength(markdown, 'utf8') > LIBRARY_MAX_INDEX_READ_BYTES) {
        throw new Error(LIBRARY_READ_LIMIT_ERRORS.index);
      }
      return { markdown };
    });
  }

  /**
   * 仅供主进程系统集成（用默认应用打开 / 在资源管理器中定位）使用，不向渲染进程暴露路径。
   */
  async getSourcePath(rawId: unknown): Promise<string> {
    return this.enqueue(async () => {
      const entry = this.findEntry(rawId);
      const sourcePath = await this.safeFs.resolveSafePath(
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
      await this.scheduler.shutdown();
    }
    await this.queue.drain();
  }

  private snapshot(): LibrarySnapshot {
    return {
      workspaceId: this.workspaceId,
      entries: this.entries.map(cloneEntry)
    };
  }

  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    return this.queue.enqueue(task);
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

  private async writeManifestOnly(entries: readonly LibraryEntry[]): Promise<void> {
    const manifestPath = await this.safeFs.resolveSafePath(LIBRARY_MANIFEST_FILE);
    await this.safeFs.writeText(manifestPath, serializeManifest(entries), 'write-manifest');
  }

  /** manifest 是提交点：先写 library.json，再更新内存；INDEX.md 是派生文件，写失败只记录 warning。 */
  private async commitManifest(nextEntries: readonly LibraryEntry[]): Promise<void> {
    const committed = normalizeStoredEntries(nextEntries);
    await this.writeManifestOnly(committed);
    this.entries = committed;
    await this.ensureIndexBestEffort(committed);
  }

  private async ensureIndexBestEffort(
    entries: readonly LibraryEntry[] = this.entries
  ): Promise<boolean> {
    try {
      const indexPath = await this.safeFs.resolveSafePath(LIBRARY_INDEX_FILE);
      const desired = renderLibraryIndex(entries);
      let existing: string | undefined;
      try {
        const stat = await lstatIfExists(indexPath);
        if (stat && !stat.isSymbolicLink() && stat.isFile() && stat.size <= LIBRARY_MAX_INDEX_READ_BYTES) {
          existing = await fs.readFile(indexPath, 'utf8');
        }
      } catch {
        existing = undefined;
      }
      if (existing === desired) return true;
      await this.safeFs.writeText(indexPath, desired, 'write-index');
      return true;
    } catch (error) {
      this.emitWarning(
        `索引文件（INDEX.md）写入/重建失败：${describeError(error, '写入失败')}（将在下次启动时重建）`
      );
      return false;
    }
  }

  private async reconcileSources(): Promise<void> {
    for (const entry of this.entries) {
      try {
        const sourceDir = await this.safeFs.resolveSafePath(LIBRARY_SOURCES_DIR, entry.id);
        const dirStat = await lstatIfExists(sourceDir);
        if (!dirStat) {
          this.emitWarning(`对账：资料「${entry.title}」的源文件目录不存在。`);
          continue;
        }
        if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) {
          this.emitWarning(`对账：资料「${entry.title}」的源文件目录无效。`);
          continue;
        }
        const names = await fs.readdir(sourceDir);
        if (names.includes(entry.fileName)) {
          const expectedPath = await this.safeFs.resolveSafePath(
            LIBRARY_SOURCES_DIR,
            entry.id,
            entry.fileName
          );
          const expectedStat = await lstatIfExists(expectedPath);
          if (!expectedStat || expectedStat.isSymbolicLink() || !expectedStat.isFile()) {
            this.emitWarning(`对账：资料「${entry.title}」的源文件无效。`);
          }
          continue;
        }
        const candidates: string[] = [];
        for (const name of names) {
          const candidatePath = await this.safeFs.resolveSafePath(
            LIBRARY_SOURCES_DIR,
            entry.id,
            name
          );
          const stat = await lstatIfExists(candidatePath);
          if (stat && !stat.isSymbolicLink() && stat.isFile()) candidates.push(name);
        }
        if (candidates.length === 1) {
          const fromName = candidates[0]!;
          const fromPath = await this.safeFs.resolveSafePath(
            LIBRARY_SOURCES_DIR,
            entry.id,
            fromName
          );
          const toPath = await this.safeFs.resolveSafePath(
            LIBRARY_SOURCES_DIR,
            entry.id,
            entry.fileName
          );
          if (
            fromName !== entry.fileName &&
            fromName.toLowerCase() === entry.fileName.toLowerCase()
          ) {
            const tempPath = await this.safeFs.resolveSafePath(
              LIBRARY_SOURCES_DIR,
              entry.id,
              `.reconcile-${entry.id}-${this.nextGeneration()}.tmp`
            );
            await this.safeFs.rename(fromPath, tempPath, 'reconcile-source');
            try {
              await this.safeFs.rename(tempPath, toPath, 'reconcile-source');
            } catch (error) {
              await this.safeFs.rename(tempPath, fromPath, 'reconcile-source').catch(() => undefined);
              throw error;
            }
          } else {
            await this.safeFs.rename(fromPath, toPath, 'reconcile-source');
          }
        } else if (candidates.length === 0) {
          this.emitWarning(`对账：资料「${entry.title}」的源文件缺失。`);
        } else {
          this.emitWarning(
            `对账：资料「${entry.title}」的源文件目录存在多个候选文件，无法自动收敛。`
          );
        }
      } catch (error) {
        this.emitWarning(
          `对账资料「${entry.title}」失败：${describeError(error, '未知错误')}`
        );
      }
    }
  }

  private async cleanupOrphansAndTemp(stamp: string): Promise<boolean> {
    let dirty = false;

    // 1. done 条目必须有消化产物；缺失或路径异常时把状态收敛为可重试失败。
    const checked: LibraryEntry[] = [];
    for (const entry of this.entries) {
      if (entry.digest.status !== 'done') {
        checked.push(cloneEntry(entry));
        continue;
      }
      try {
        const digestPath = await this.safeFs.resolveSafePath(
          LIBRARY_DIGESTED_DIR,
          `${entry.id}.md`
        );
        const stat = await lstatIfExists(digestPath);
        if (!stat || stat.isSymbolicLink() || !stat.isFile()) {
          checked.push({
            ...cloneEntry(entry),
            digest: { status: 'failed', updatedAt: stamp, error: '消化产物缺失，请重新消化' },
            updatedAt: stamp
          });
          dirty = true;
          this.emitWarning(`资料「${entry.title}」的消化产物不存在，已标记为可重试的失败状态。`);
          continue;
        }
      } catch (error) {
        checked.push({
          ...cloneEntry(entry),
          digest: {
            status: 'failed',
            updatedAt: stamp,
            error: `消化产物不可用：${describeError(error, '路径无效')}`
          },
          updatedAt: stamp
        });
        dirty = true;
        this.emitWarning(
          `资料「${entry.title}」的消化产物校验失败，已标记为可重试的失败状态：${describeError(
            error,
            '未知错误'
          )}`
        );
        continue;
      }
      checked.push(cloneEntry(entry));
    }
    if (dirty) this.entries = normalizeStoredEntries(checked);

    // 2. sources 孤儿目录与多余文件。
    const activeById = new Map(this.entries.map((entry) => [entry.id, entry]));
    try {
      const sourcesDir = await this.safeFs.resolveSafePath(LIBRARY_SOURCES_DIR);
      const names = await fs.readdir(sourcesDir);
      for (const name of names) {
        try {
          if (!activeById.has(name)) {
            const target = path.join(sourcesDir, name);
            const stat = await lstatIfExists(target);
            if (!stat) continue;
            if (stat.isSymbolicLink()) await this.safeFs.removeFile(target, 'purge-orphan');
            else if (stat.isDirectory()) await this.safeFs.removeDir(target, 'purge-orphan');
            else await this.safeFs.removeFile(target, 'purge-orphan');
            continue;
          }
          const entry = activeById.get(name)!;
          const sourceDir = await this.safeFs.resolveSafePath(LIBRARY_SOURCES_DIR, name);
          const children = await fs.readdir(sourceDir);
          if (!children.includes(entry.fileName)) continue;
          const expectedPath = await this.safeFs.resolveSafePath(
            LIBRARY_SOURCES_DIR,
            name,
            entry.fileName
          );
          const expectedStat = await lstatIfExists(expectedPath);
          if (!expectedStat || expectedStat.isSymbolicLink() || !expectedStat.isFile()) continue;
          for (const child of children) {
            if (child === entry.fileName) continue;
            try {
              const childPath = path.join(sourceDir, child);
              const childStat = await lstatIfExists(childPath);
              if (!childStat) continue;
              if (childStat.isSymbolicLink()) {
                await this.safeFs.removeFile(childPath, 'purge-orphan');
              } else if (childStat.isDirectory()) {
                await this.safeFs.removeDir(childPath, 'purge-orphan');
              } else {
                await this.safeFs.removeFile(childPath, 'purge-orphan');
              }
            } catch (error) {
              this.emitWarning(
                `清理资料「${entry.title}」的孤儿文件 ${child} 失败：${describeError(
                  error,
                  '清理失败'
                )}`
              );
            }
          }
        } catch (error) {
          this.emitWarning(`清理源文件孤儿 ${name} 失败：${describeError(error, '清理失败')}`);
        }
      }
    } catch (error) {
      this.emitWarning(`清理源文件孤儿目录失败：${describeError(error, '清理失败')}`);
    }

    // 3. digested 孤儿文件：只保留 manifest 中 done 条目的产物。
    const doneIds = new Set(
      this.entries.filter((entry) => entry.digest.status === 'done').map((entry) => entry.id)
    );
    const allowedDigests = new Set([...doneIds].map((id) => `${id}.md`));
    try {
      const digestedDir = await this.safeFs.resolveSafePath(LIBRARY_DIGESTED_DIR);
      const names = await fs.readdir(digestedDir);
      for (const name of names) {
        try {
          const target = path.join(digestedDir, name);
          const stat = await lstatIfExists(target);
          if (!stat) continue;
          if (allowedDigests.has(name) && !stat.isSymbolicLink() && stat.isFile()) continue;
          if (stat.isSymbolicLink()) await this.safeFs.removeFile(target, 'purge-orphan');
          else if (stat.isDirectory()) await this.safeFs.removeDir(target, 'purge-orphan');
          else await this.safeFs.removeFile(target, 'purge-orphan');
        } catch (error) {
          this.emitWarning(`清理消化产物孤儿 ${name} 失败：${describeError(error, '清理失败')}`);
        }
      }
    } catch (error) {
      this.emitWarning(`清理消化产物孤儿目录失败：${describeError(error, '清理失败')}`);
    }

    // 4. 历史 .trash 一次性清理（只迁移清理，不再写入），根目录旧临时文件。
    await this.cleanupLegacyTrash();
    await this.cleanupRootTempFiles();
    return dirty;
  }

  private async cleanupLegacyTrash(): Promise<void> {
    const legacyTrash = path.join(this.libraryDir, '.trash');
    try {
      const stat = await lstatIfExists(legacyTrash);
      if (!stat) return;
      if (stat.isSymbolicLink() || !stat.isDirectory()) {
        await this.safeFs.removeFile(legacyTrash, 'cleanup-trash');
        return;
      }
      const safePath = await this.safeFs.resolveSafePath('.trash');
      await this.safeFs.removeDir(safePath, 'cleanup-trash');
    } catch (error) {
      this.emitWarning(`清理历史 .trash 失败：${describeError(error, '清理失败')}`);
    }
  }

  private async cleanupRootTempFiles(): Promise<void> {
    try {
      const names = await fs.readdir(this.libraryDir);
      for (const name of names) {
        if (!name.endsWith('.tmp')) continue;
        try {
          const target = path.join(this.libraryDir, name);
          const stat = await lstatIfExists(target);
          if (!stat) continue;
          if (stat.isSymbolicLink() || stat.isFile()) {
            await this.safeFs.removeFile(target, 'remove-temp');
          }
        } catch (error) {
          this.emitWarning(`清理临时文件 ${name} 失败：${describeError(error, '清理失败')}`);
        }
      }
    } catch (error) {
      this.emitWarning(`清理临时文件失败：${describeError(error, '未知错误')}`);
    }
  }

  private findEntry(rawId: unknown): LibraryEntry {
    if (typeof rawId !== 'string' || !SAFE_ENTRY_ID.test(rawId)) throw new Error('资料不存在');
    const entry = this.entries.find((item) => item.id === rawId);
    if (!entry) throw new Error('资料不存在');
    return entry;
  }

  private async allocateEntryId(entries: readonly LibraryEntry[]): Promise<string> {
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
    entries: readonly LibraryEntry[]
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

  private async moveSourceFile(
    fromPath: string,
    toPath: string,
    entryId: string,
    caseOnly: boolean
  ): Promise<void> {
    if (!caseOnly) {
      await this.safeFs.rename(fromPath, toPath, 'rename-source');
      return;
    }
    this.renameTempCounter += 1;
    const tempPath = await this.safeFs.resolveSafePath(
      LIBRARY_SOURCES_DIR,
      entryId,
      `.rename-${entryId}-${this.renameTempCounter}.tmp`
    );
    await this.safeFs.rename(fromPath, tempPath, 'rename-source');
    try {
      await this.safeFs.rename(tempPath, toPath, 'rename-source');
    } catch (error) {
      try {
        await this.safeFs.rename(tempPath, fromPath, 'rename-source');
      } catch {
        // 临时名目录内只有单个普通文件，下次启动对账会按 manifest 收敛。
      }
      throw error;
    }
  }

  private async removeDigestBestEffort(entryId: string): Promise<void> {
    try {
      const digestPath = await this.safeFs.resolveSafePath(
        LIBRARY_DIGESTED_DIR,
        `${entryId}.md`
      );
      const stat = await lstatIfExists(digestPath);
      if (!stat || stat.isSymbolicLink() || !stat.isFile()) return;
      await this.safeFs.removeFile(digestPath, 'remove-digest');
    } catch {
      // 清理失败留给启动 GC；状态不会引用该产物。
    }
  }

  private scheduleDigest(entryId: string, generation: number): void {
    if (this.disposed) return;
    this.scheduler.schedule({
      entryId,
      generation,
      execute: async (signal, timeoutMs) => {
        const entry = this.entries.find((item) => item.id === entryId);
        if (!entry || this.generations.get(entryId) !== generation) {
          throw new Error('消化已取消');
        }
        const sourcePath = await this.safeFs.resolveSafePath(
          LIBRARY_SOURCES_DIR,
          entry.id,
          entry.fileName
        );
        const stat = await lstatIfExists(sourcePath);
        if (!stat) throw new Error('源文件不存在');
        if (stat.isSymbolicLink() || !stat.isFile()) {
          throw new Error('源文件路径不能经过符号链接或重解析点');
        }
        const processor = this.processors[entry.type];
        if (!processor) {
          throw new Error(
            `尚未接入 ${LIBRARY_FILE_TYPE_LABELS[entry.type]}（${entry.extension}）类型的消化器`
          );
        }
        return processor.digest(
          {
            sourceId: entry.id,
            title: entry.title,
            fileName: entry.fileName,
            extension: entry.extension,
            type: entry.type,
            sourcePath
          },
          { signal, timeoutMs }
        );
      },
      onSettled: (outcome) =>
        this.enqueue(() => this.commitDigestOutcome(entryId, generation, outcome))
    });
  }

  private async commitDigestOutcome(
    entryId: string,
    generation: number,
    outcome: DigestTaskOutcome
  ): Promise<void> {
    if (this.disposed || this.generations.get(entryId) !== generation) return;
    try {
      if (outcome.status === 'failure') {
        await this.commitDigestFailure(entryId, generation, outcome.error);
        return;
      }
      const normalized = normalizeDigestResult(outcome.result);
      if (!normalized) {
        await this.commitDigestFailure(entryId, generation, '消化器返回了无效的消化产物');
        return;
      }
      try {
        const digestPath = await this.safeFs.resolveSafePath(
          LIBRARY_DIGESTED_DIR,
          `${entryId}.md`
        );
        await this.safeFs.writeText(digestPath, normalized.markdown, 'write-digest');
      } catch (error) {
        await this.commitDigestFailure(
          entryId,
          generation,
          `无法写入消化产物：${describeError(error, '写入失败')}`
        );
        return;
      }
      if (this.disposed || this.generations.get(entryId) !== generation) return;
      const current = this.entries.find((item) => item.id === entryId);
      if (!current) return;
      const now = this.now();
      const doneEntry: LibraryEntry = {
        ...cloneEntry(current),
        digest: {
          status: 'done',
          updatedAt: now,
          ...(normalized.summary ? { summary: normalized.summary } : {}),
          ...(normalized.keywords ? { keywords: normalized.keywords } : {})
        },
        updatedAt: now
      };
      const nextEntries = this.entries.map((item) => (item.id === entryId ? doneEntry : item));
      try {
        await this.commitManifest(nextEntries);
      } catch (error) {
        await this.removeDigestBestEffort(entryId);
        await this.commitDigestFailure(
          entryId,
          generation,
          `无法保存消化结果：${describeError(error, '持久化失败')}`
        );
      }
    } catch (error) {
      this.emitWarning(`记录消化结果失败：${describeError(error, '未知错误')}`);
    }
  }

  private async commitDigestFailure(
    entryId: string,
    generation: number,
    message: string
  ): Promise<void> {
    if (this.disposed || this.generations.get(entryId) !== generation) return;
    await this.removeDigestBestEffort(entryId);
    const current = this.entries.find((item) => item.id === entryId);
    if (!current) return;
    const now = this.now();
    const failedEntry: LibraryEntry = {
      ...cloneEntry(current),
      digest: {
        status: 'failed',
        updatedAt: now,
        error: truncateText(message.replace(/\s+/g, ' ').trim(), 240)
      },
      updatedAt: now
    };
    const nextEntries = this.entries.map((item) => (item.id === entryId ? failedEntry : item));
    await this.commitManifest(nextEntries);
  }
}
