import { promises as fs } from 'node:fs';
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
import type { DigestInput, DigestProcessorRegistry, DigestResult } from './digest';
import { isRecord, readJsonIfPossible, writeJsonAtomic, writeTextAtomic } from './fs-utils';

export const LIBRARY_MANIFEST_FILE = 'library.json';
export const LIBRARY_SOURCES_DIR = 'sources';
export const LIBRARY_DIGESTED_DIR = 'digested';
export const LIBRARY_INDEX_FILE = 'INDEX.md';

const MANIFEST_VERSION = 1;
const SAFE_ENTRY_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;
const MAX_IMPORT_FILES = 500;
const MAX_SUMMARY_LENGTH = 120;
const MAX_KEYWORD_LENGTH = 30;
const MAX_KEYWORDS = 8;
const MAX_ERROR_LENGTH = 240;

export interface FileLibraryOptions {
  libraryDir: string;
  workspaceId: string;
  makeId: () => string;
  now: () => string;
  processors?: DigestProcessorRegistry;
}

export interface LibraryManifest {
  version: number;
  entries: LibraryEntry[];
}

/**
 * 把相对片段解析到资料库根目录内；任何越界（绝对路径、`..`、根目录本身）一律拒绝。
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

function parseManifest(raw: unknown): LibraryEntry[] {
  if (!isRecord(raw) || !Array.isArray(raw.entries)) return [];
  const seen = new Set<string>();
  const entries: LibraryEntry[] = [];
  for (const item of raw.entries) {
    const entry = parseStoredEntry(item);
    if (!entry || seen.has(entry.id)) continue;
    seen.add(entry.id);
    entries.push(entry);
  }
  return entries;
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

/**
 * 单个工作区资料库的持久化与文件操作。所有磁盘读写都限制在 libraryDir 内。
 * 对条目清单的修改串行执行；消化器在后台运行，结果回到队列里提交。
 */
export class FileLibrary {
  readonly libraryDir: string;
  readonly workspaceId: string;
  private readonly makeId: () => string;
  private readonly now: () => string;
  private readonly processors: DigestProcessorRegistry;
  private entries: LibraryEntry[] = [];
  private queue: Promise<unknown> = Promise.resolve();
  private generations = new Map<string, number>();
  private generationCounter = 0;
  private disposed = false;

  constructor(options: FileLibraryOptions) {
    this.libraryDir = path.resolve(options.libraryDir);
    this.workspaceId = options.workspaceId;
    this.makeId = options.makeId;
    this.now = options.now;
    this.processors = options.processors ?? {};
  }

  async init(): Promise<void> {
    await fs.mkdir(this.libraryDir, { recursive: true });
    await fs.mkdir(this.sourcesDir(), { recursive: true });
    await fs.mkdir(this.digestedDir(), { recursive: true });
    const rawManifest = await readJsonIfPossible(this.manifestPath());
    const parsed = parseManifest(rawManifest).sort(compareEntries);
    let recovered = false;
    const timestamp = this.now();
    for (const entry of parsed) {
      if (entry.digest.status === 'digesting') {
        entry.digest = {
          status: 'failed',
          updatedAt: timestamp,
          error: '上次消化未完成，请重新消化'
        };
        recovered = true;
      }
    }
    this.entries = parsed;
    if (recovered || rawManifest === undefined) await this.persist();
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
        const title = this.allocateUniqueTitle(parsed.title, parsed.extension);
        const id = await this.allocateEntryId();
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
        const sourceDir = resolveLibraryPath(this.libraryDir, LIBRARY_SOURCES_DIR, id);
        const sourcePath = resolveLibraryPath(this.libraryDir, LIBRARY_SOURCES_DIR, id, fileName);
        try {
          await fs.mkdir(sourceDir, { recursive: true });
          await fs.writeFile(sourcePath, content);
        } catch (error) {
          await fs.rm(sourceDir, { recursive: true, force: true }).catch(() => undefined);
          skipped.push({ name: fallbackName, reason: describeError(error, '无法写入资料库') });
          continue;
        }
        this.entries.push(entry);
        this.entries.sort(compareEntries);
        importedIds.push(id);
        const generation = this.nextGeneration();
        this.generations.set(id, generation);
        pendingDigests.push({ id, generation });
      }

      await this.persist();
      for (const pending of pendingDigests) this.startDigest(pending.id, pending.generation);
      return { snapshot: this.snapshot(), importedIds, skipped };
    });
  }

  async renameEntry(rawId: unknown, rawTitle: unknown): Promise<LibrarySnapshot> {
    return this.enqueue(async () => {
      const entry = this.findEntry(rawId);
      const title = validateLibraryTitle(rawTitle);
      if (title === entry.title) return this.snapshot();
      const extension = entry.extension;
      const targetFileName = `${title}${extension}`;
      const duplicate = this.entries.some(
        (item) =>
          item.id !== entry.id && item.fileName.toLowerCase() === targetFileName.toLowerCase()
      );
      if (duplicate) throw new Error(`已存在同名资料「${targetFileName}」`);
      const oldPath = this.sourcePath(entry);
      const newPath = resolveLibraryPath(
        this.libraryDir,
        LIBRARY_SOURCES_DIR,
        entry.id,
        targetFileName
      );
      try {
        await fs.rename(oldPath, newPath);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw new Error('源文件不存在');
        throw error;
      }
      entry.title = title;
      entry.fileName = targetFileName;
      entry.updatedAt = this.now();
      await this.persist();
      return this.snapshot();
    });
  }

  async deleteEntry(rawId: unknown): Promise<LibrarySnapshot> {
    return this.enqueue(async () => {
      const entry = this.findEntry(rawId);
      this.entries = this.entries.filter((item) => item.id !== entry.id);
      this.generations.delete(entry.id);
      await this.persist();
      await fs.rm(resolveLibraryPath(this.libraryDir, LIBRARY_SOURCES_DIR, entry.id), {
        recursive: true,
        force: true
      });
      await fs.rm(resolveLibraryPath(this.libraryDir, LIBRARY_DIGESTED_DIR, `${entry.id}.md`), {
        force: true
      });
      return this.snapshot();
    });
  }

  async retryDigest(rawId: unknown): Promise<LibrarySnapshot> {
    return this.enqueue(async () => {
      const entry = this.findEntry(rawId);
      if (entry.digest.status === 'digesting') throw new Error('该资料正在消化中，请稍候');
      const generation = this.nextGeneration();
      this.generations.set(entry.id, generation);
      const now = this.now();
      entry.digest = { status: 'digesting', updatedAt: now };
      entry.updatedAt = now;
      await this.persist();
      this.startDigest(entry.id, generation);
      return this.snapshot();
    });
  }

  async readSource(rawId: unknown): Promise<LibrarySourceContent> {
    return this.enqueue(async () => {
      const entry = this.findEntry(rawId);
      let data: Buffer;
      try {
        data = await fs.readFile(this.sourcePath(entry));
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
      const digestPath = this.digestPath(entry.id);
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
      try {
        return { markdown: await fs.readFile(this.indexPath(), 'utf8') };
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
          await this.persist();
          return { markdown: await fs.readFile(this.indexPath(), 'utf8') };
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
      const sourcePath = this.sourcePath(entry);
      try {
        await fs.access(sourcePath);
      } catch {
        throw new Error('源文件不存在');
      }
      return sourcePath;
    });
  }

  async dispose(): Promise<void> {
    this.disposed = true;
    await this.enqueue(async () => undefined);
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

  private nextGeneration(): number {
    this.generationCounter += 1;
    return this.generationCounter;
  }

  private manifestPath(): string {
    return resolveLibraryPath(this.libraryDir, LIBRARY_MANIFEST_FILE);
  }

  private indexPath(): string {
    return resolveLibraryPath(this.libraryDir, LIBRARY_INDEX_FILE);
  }

  private sourcesDir(): string {
    return resolveLibraryPath(this.libraryDir, LIBRARY_SOURCES_DIR);
  }

  private digestedDir(): string {
    return resolveLibraryPath(this.libraryDir, LIBRARY_DIGESTED_DIR);
  }

  private digestPath(entryId: string): string {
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

  private async persist(): Promise<void> {
    const manifest: LibraryManifest = { version: MANIFEST_VERSION, entries: this.entries };
    await writeJsonAtomic(this.manifestPath(), manifest);
    await writeTextAtomic(this.indexPath(), renderLibraryIndex(this.entries));
  }

  private findEntry(rawId: unknown): LibraryEntry {
    if (typeof rawId !== 'string' || !SAFE_ENTRY_ID.test(rawId)) throw new Error('资料不存在');
    const entry = this.entries.find((item) => item.id === rawId);
    if (!entry) throw new Error('资料不存在');
    return entry;
  }

  private async allocateEntryId(): Promise<string> {
    for (let attempt = 0; attempt < 20; attempt += 1) {
      const id = this.makeId();
      if (typeof id !== 'string' || !SAFE_ENTRY_ID.test(id)) {
        throw new Error('生成的资料标识无效');
      }
      const taken =
        this.entries.some((entry) => entry.id === id) ||
        this.generations.has(id) ||
        (await this.pathExists(resolveLibraryPath(this.libraryDir, LIBRARY_SOURCES_DIR, id)));
      if (!taken) return id;
    }
    throw new Error('无法生成唯一的资料标识');
  }

  private allocateUniqueTitle(title: string, extension: string): string {
    const exists = (candidate: string): boolean => {
      const fileName = `${candidate}${extension}`.toLowerCase();
      return this.entries.some((entry) => entry.fileName.toLowerCase() === fileName);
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

  private async pathExists(target: string): Promise<boolean> {
    try {
      await fs.access(target);
      return true;
    } catch {
      return false;
    }
  }

  private startDigest(entryId: string, generation: number): void {
    const entry = this.entries.find((item) => item.id === entryId);
    if (!entry) return;
    const processor = this.processors[entry.type];
    const input: DigestInput = {
      sourceId: entry.id,
      title: entry.title,
      fileName: entry.fileName,
      extension: entry.extension,
      type: entry.type,
      sourcePath: this.sourcePath(entry)
    };
    void this.executeDigest(entryId, input, processor, generation);
  }

  private async executeDigest(
    entryId: string,
    input: DigestInput,
    processor: DigestProcessorRegistry[LibraryFileType],
    generation: number
  ): Promise<void> {
    let normalized: NormalizedDigest | undefined;
    let failure: string | undefined;
    if (!processor) {
      failure = `尚未接入 ${LIBRARY_FILE_TYPE_LABELS[input.type]}（${input.extension}）类型的消化器`;
    } else {
      try {
        const raw: DigestResult = await processor.digest(input);
        normalized = normalizeDigestResult(raw);
        if (!normalized) failure = '消化器返回了无效的消化产物';
      } catch (error) {
        failure = describeError(error, '消化失败');
      }
    }
    if (this.disposed) return;
    await this.enqueue(async () => {
      if (this.disposed) return;
      if (this.generations.get(entryId) !== generation) return;
      const entry = this.entries.find((item) => item.id === entryId);
      if (!entry) return;
      const now = this.now();
      if (!normalized) {
        entry.digest = {
          status: 'failed',
          updatedAt: now,
          error: failure ?? '消化失败'
        };
        entry.updatedAt = now;
        await this.persist();
        return;
      }
      try {
        await writeTextAtomic(this.digestPath(entryId), normalized.markdown);
      } catch (error) {
        entry.digest = {
          status: 'failed',
          updatedAt: now,
          error: describeError(error, '无法写入消化产物')
        };
        entry.updatedAt = now;
        await this.persist();
        return;
      }
      entry.digest = {
        status: 'done',
        updatedAt: now,
        ...(normalized.summary ? { summary: normalized.summary } : {}),
        ...(normalized.keywords ? { keywords: normalized.keywords } : {})
      };
      entry.updatedAt = now;
      await this.persist();
    });
  }
}
