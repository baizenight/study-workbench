import { promises as fs, type Stats } from 'node:fs';
import path from 'node:path';
import { writeTextAtomic } from './fs-utils';

export const LIBRARY_SOURCES_DIR = 'sources';
export const LIBRARY_DIGESTED_DIR = 'digested';
export const LIBRARY_INDEX_FILE = 'INDEX.md';
export const LIBRARY_TRASH_DIR = '.trash';
export const SYMLINK_ERROR = '资料库路径不能经过符号链接或重解析点';

/**
 * 资料库存储层可注入的文件操作钩子；测试用它在具体写盘/删除前注入失败。
 * 生产路径不注册钩子。
 */
export type LibraryFileOperation =
  | 'write-manifest'
  | 'write-index'
  | 'backup-manifest'
  | 'write-source'
  | 'remove-source'
  | 'write-digest'
  | 'remove-digest'
  | 'rename-source'
  | 'reconcile-source'
  | 'purge-orphan'
  | 'remove-temp'
  | 'cleanup-trash'
  | 'write-audio'
  | 'remove-audio'
  | 'cleanup-audio'
  | 'quarantine-audio';

export interface LibraryFileHooks {
  beforeOperation?: (operation: LibraryFileOperation, targetPath: string) => void | Promise<void>;
}

export interface SafeStoreFsMessages {
  symlink?: string;
  outOfBounds?: string;
}

export interface ReadFileBytesOptions {
  readonly signal?: AbortSignal;
  readonly maxBytes?: number;
  readonly missingError?: string;
  readonly invalidPathError?: string;
  readonly tooLargeError?: string;
}

export interface SafeStoreFsOptions {
  hooks?: LibraryFileHooks;
  messages?: SafeStoreFsMessages;
}

/**
 * 把相对片段解析到 store 根目录内；任何越界（绝对路径、`..`、根目录本身）一律拒绝。
 * 这是纯词法检查；实际读写还会经过 SafeStoreFs.resolveSafePath 的 lstat / realpath 校验。
 */
export function resolveLibraryPath(storeDir: string, ...segments: string[]): string {
  const root = path.resolve(storeDir);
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

export async function lstatIfExists(target: string): Promise<Stats | undefined> {
  try {
    return await fs.lstat(target);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}

/** 可复用的串行队列：保证同一存储实例的写入/读取按调用顺序执行。 */
export class SerialQueue {
  private queue: Promise<unknown> = Promise.resolve();

  enqueue<T>(task: () => Promise<T>): Promise<T> {
    const run = this.queue.then(task, task);
    this.queue = run.then(
      () => undefined,
      () => undefined
    );
    return run;
  }

  drain(): Promise<void> {
    return this.enqueue(async () => undefined);
  }
}

/**
 * 安全文件系统基础设施：
 * - 所有路径先做词法包含检查，再逐级 lstat 拒绝符号链接/重解析点，并用 realpath 二次确认未越界；
 * - 原子写、互斥备份、删除/重命名都经过可注入钩子，便于故障注入测试。
 * 设计为后续其它本地 store 可复用；本次不迁移其它票的存储。
 */
export class SafeStoreFs {
  readonly rootDir: string;
  private readonly hooks: LibraryFileHooks;
  private readonly symlinkMessage: string;
  private readonly outOfBoundsMessage: string;

  constructor(rootDir: string, options: SafeStoreFsOptions = {}) {
    this.rootDir = path.resolve(rootDir);
    this.hooks = options.hooks ?? {};
    this.symlinkMessage = options.messages?.symlink ?? SYMLINK_ERROR;
    this.outOfBoundsMessage =
      options.messages?.outOfBounds ?? '文件路径超出当前工作区资料库范围';
  }

  async ensureRootSafe(): Promise<string> {
    const existing = await lstatIfExists(this.rootDir);
    if (!existing) {
      await fs.mkdir(this.rootDir, { recursive: true });
    } else if (existing.isSymbolicLink() || !existing.isDirectory()) {
      throw new Error(this.symlinkMessage);
    }
    const stat = await fs.lstat(this.rootDir);
    if (stat.isSymbolicLink() || !stat.isDirectory()) throw new Error(this.symlinkMessage);
    return fs.realpath(this.rootDir);
  }

  async assertNotSymlink(target: string, message?: string): Promise<Stats | undefined> {
    const stat = await lstatIfExists(target);
    if (!stat) return undefined;
    if (stat.isSymbolicLink()) throw new Error(message ?? this.symlinkMessage);
    return stat;
  }

  async resolveSafePath(...segments: string[]): Promise<string> {
    const lexicalRoot = this.rootDir;
    let target: string;
    try {
      target = resolveLibraryPath(lexicalRoot, ...segments);
    } catch {
      throw new Error(this.outOfBoundsMessage);
    }
    const realRoot = await this.ensureRootSafe();
    const relative = path.relative(lexicalRoot, target);
    const parts = relative.split(path.sep).filter(Boolean);
    if (parts.length === 0) throw new Error(this.outOfBoundsMessage);

    let cursor = lexicalRoot;
    for (let index = 0; index < parts.length; index += 1) {
      cursor = path.join(cursor, parts[index]!);
      const stat = await lstatIfExists(cursor);
      if (!stat) break;
      if (stat.isSymbolicLink()) throw new Error(this.symlinkMessage);
      if (index < parts.length - 1 && !stat.isDirectory()) break;
    }

    let probe = target;
    for (;;) {
      const stat = await lstatIfExists(probe);
      if (stat) {
        if (stat.isSymbolicLink()) throw new Error(this.symlinkMessage);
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
          throw new Error(this.outOfBoundsMessage);
        }
        break;
      }
      const parent = path.dirname(probe);
      if (parent === probe) throw new Error(this.outOfBoundsMessage);
      const relParent = path.relative(lexicalRoot, parent);
      if (relParent === '..' || relParent.startsWith(`..${path.sep}`) || path.isAbsolute(relParent)) {
        throw new Error(this.outOfBoundsMessage);
      }
      probe = parent;
    }
    return target;
  }

  async ensureSafeChildDir(...segments: string[]): Promise<string> {
    const target = await this.resolveSafePath(...segments);
    const stat = await lstatIfExists(target);
    if (stat) {
      if (stat.isSymbolicLink() || !stat.isDirectory()) throw new Error(this.symlinkMessage);
      return target;
    }
    await fs.mkdir(target, { recursive: true });
    const created = await fs.lstat(target);
    if (created.isSymbolicLink() || !created.isDirectory()) {
      throw new Error(this.symlinkMessage);
    }
    return target;
  }

  /**
   * 在安全边界内读取二进制文件：先 resolveSafePath（词法包含 + 逐级 lstat/realpath），
   * 再校验符号链接/普通文件/大小上限，最后按 signal 取消读取。
   */
  async readFileBytes(
    segments: readonly string[],
    options: ReadFileBytesOptions = {}
  ): Promise<Uint8Array> {
    const target = await this.resolveSafePath(...segments);
    const stat = await lstatIfExists(target);
    if (!stat) throw new Error(options.missingError ?? '文件不存在');
    if (stat.isSymbolicLink() || !stat.isFile()) {
      throw new Error(options.invalidPathError ?? SYMLINK_ERROR);
    }
    if (options.maxBytes !== undefined && stat.size > options.maxBytes) {
      throw new Error(options.tooLargeError ?? '文件超过读取上限');
    }
    let data: Buffer;
    try {
      data = await fs.readFile(target, options.signal ? { signal: options.signal } : undefined);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        throw new Error(options.missingError ?? '文件不存在');
      }
      throw error;
    }
    if (options.maxBytes !== undefined && data.byteLength > options.maxBytes) {
      throw new Error(options.tooLargeError ?? '文件超过读取上限');
    }
    return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  }

  async writeText(
    filePath: string,
    content: string | Uint8Array,
    operation: LibraryFileOperation
  ): Promise<void> {
    await this.hooks.beforeOperation?.(operation, filePath);
    await writeTextAtomic(filePath, content);
  }

  async rename(from: string, to: string, operation: LibraryFileOperation): Promise<void> {
    await this.hooks.beforeOperation?.(operation, to);
    await fs.rename(from, to);
  }

  async removeFile(filePath: string, operation: LibraryFileOperation): Promise<void> {
    await this.hooks.beforeOperation?.(operation, filePath);
    try {
      await fs.rm(filePath, { force: true });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }

  async removeDir(dirPath: string, operation: LibraryFileOperation): Promise<void> {
    await this.hooks.beforeOperation?.(operation, dirPath);
    try {
      await fs.rm(dirPath, { recursive: true, force: true });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }

  /**
   * 把原文件按原始字节复制为互不覆盖的备份（`<name>.bak-<时间戳>-<序号>`，序号从 1 开始）。
   * 备份失败时抛错，调用方不得覆盖原文件。
   */
  async backupFile(
    sourcePath: string,
    sourceName: string,
    operation: LibraryFileOperation,
    stampText: string
  ): Promise<{ fileName: string; filePath: string }> {
    const raw = await fs.readFile(sourcePath);
    const stamp = stampText.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 40) || 'backup';
    for (let attempt = 1; attempt <= 100; attempt += 1) {
      const fileName = `${sourceName}.bak-${stamp}-${attempt}`;
      const filePath = await this.resolveSafePath(fileName);
      await this.hooks.beforeOperation?.(operation, filePath);
      try {
        await fs.writeFile(filePath, raw, { flag: 'wx' });
        return { fileName, filePath };
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'EEXIST') continue;
        throw error;
      }
    }
    throw new Error('备份文件名冲突过多，无法创建新备份');
  }
}
