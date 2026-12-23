import { randomBytes } from 'node:crypto';
import { constants as fsConstants, promises as fs } from 'node:fs';
import path from 'node:path';

export const TEMP_FILE_SUFFIX = '.tmp';

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export type JsonFileReadResult =
  | { status: 'missing' }
  | { status: 'ok'; value: unknown }
  | { status: 'invalid' };

/**
 * 读取并解析 JSON。只有「文件不存在」与「JSON 语法错误」是可恢复的缺失；
 * 其它 IO 错误（EACCES / EBUSY / EISDIR 等）必须向调用方抛出，避免把读错误当成空配置覆盖。
 */
export async function readJsonFile(filePath: string): Promise<JsonFileReadResult> {
  let raw: string;
  try {
    raw = await fs.readFile(filePath, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return { status: 'missing' };
    }
    throw error;
  }
  try {
    return { status: 'ok', value: JSON.parse(raw) };
  } catch (error) {
    if (error instanceof SyntaxError) {
      return { status: 'invalid' };
    }
    throw error;
  }
}

export async function readJsonIfPossible(filePath: string): Promise<unknown> {
  const result = await readJsonFile(filePath);
  return result.status === 'ok' ? result.value : undefined;
}

/** 读取文本文件；只有 ENOENT 视为缺失，权限/占用等错误必须抛出。 */
export async function readTextFileIfExists(filePath: string): Promise<string | undefined> {
  try {
    return await fs.readFile(filePath, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return undefined;
    }
    throw error;
  }
}

/** 读取原始字节；只有 ENOENT 视为缺失，权限/占用等错误必须抛出。 */
export async function readBytesFileIfExists(filePath: string): Promise<Buffer | undefined> {
  try {
    return await fs.readFile(filePath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return undefined;
    }
    throw error;
  }
}

/** 统一的临时文件名：与目标同目录、带进程与随机标记，便于原子 rename 与崩溃残留清理。 */
export function createTempFilePath(filePath: string): string {
  const token = randomBytes(4).toString('hex');
  return `${filePath}.${process.pid}.${Date.now()}.${token}${TEMP_FILE_SUFFIX}`;
}

export function isTempFileName(name: string): boolean {
  return name.toLowerCase().endsWith(TEMP_FILE_SUFFIX);
}

export interface AtomicWriteHooks {
  /** 在创建目录/临时文件之前调用；测试用于故障注入。 */
  beforeWrite?: (filePath: string) => void | Promise<void>;
}

/**
 * 先写同目录互斥临时文件再 rename，避免进程中断留下半个文件；失败时清理临时文件。
 */
export async function writeTextAtomic(
  filePath: string,
  content: string | Uint8Array,
  hooks: AtomicWriteHooks = {}
): Promise<void> {
  await hooks.beforeWrite?.(filePath);
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  const tempPath = createTempFilePath(filePath);
  try {
    await fs.writeFile(
      tempPath,
      content,
      typeof content === 'string' ? { encoding: 'utf8', flag: 'wx' } : { flag: 'wx' }
    );
    await fs.rename(tempPath, filePath);
  } catch (error) {
    await fs.rm(tempPath, { force: true }).catch(() => undefined);
    throw error;
  }
}

export async function writeJsonAtomic(
  filePath: string,
  value: unknown,
  hooks: AtomicWriteHooks = {}
): Promise<void> {
  await writeTextAtomic(filePath, `${JSON.stringify(value, null, 2)}\n`, hooks);
}

export async function writeTextIfMissing(filePath: string, content: string): Promise<void> {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  try {
    await fs.writeFile(filePath, content, { encoding: 'utf8', flag: 'wx' });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') {
      throw error;
    }
  }
}

/** 时间戳清洗（连续非法字符折叠为 `-`，去掉首尾 `-`）。 */
export function sanitizeBackupStamp(text: string, fallback = 'unknown'): string {
  const sanitized = text.replace(/[^0-9A-Za-z]+/g, '-').replace(/^-+|-+$/g, '');
  return sanitized.length > 0 ? sanitized : fallback;
}

/** 文件名时间戳清洗（删除非法字符并截断；用于资料库/白噪音备份名）。 */
export function sanitizeFilenameStamp(
  text: string,
  fallback = 'backup',
  maxLength = 40
): string {
  return text.replace(/[^A-Za-z0-9_-]/g, '').slice(0, maxLength) || fallback;
}

export interface UniqueBackupOptions {
  /** 备份基路径：`<source>.bak-<stamp>`。 */
  basePath: string;
  /** 直接写入的原始字节/文本；与 sourcePath 二选一。 */
  data?: string | Uint8Array;
  /** 从源文件互斥复制（保留原始字节）；与 data 二选一。 */
  sourcePath?: string;
  /**
   * 轮转命名方式：
   * - 0：第一次用 basePath，冲突后追加 `-1`、`-2`……；
   * - 1：第一次用 `${basePath}-1`，冲突后递增。
   */
  startIndex: 0 | 1;
  maxAttempts?: number;
  /** 每次尝试前调用（库存储用于安全路径校验与钩子）。 */
  resolveAttemptPath?: (defaultPath: string, attempt: number) => string | Promise<string>;
  /** 每次尝试写入前调用（用于测试钩子/记录）。 */
  beforeAttempt?: (sourcePath: string | undefined, targetPath: string) => void | Promise<void>;
  conflictError?: string;
}

/**
 * 写互斥备份文件：按轮转不断尝试直到成功，已有备份绝不覆盖；非 EEXIST 错误直接抛出。
 * 返回实际写入的备份路径。
 */
export async function writeUniqueBackup(options: UniqueBackupOptions): Promise<string> {
  const hasData = options.data !== undefined;
  const hasSource = options.sourcePath !== undefined;
  if (hasData === hasSource) {
    throw new Error('备份写入必须且只能指定 data 或 sourcePath');
  }
  const maxAttempts = options.maxAttempts ?? 100;
  const startIndex = options.startIndex;
  const lastIndex = startIndex === 0 ? maxAttempts - 1 : maxAttempts;

  for (let attempt = startIndex; attempt <= lastIndex; attempt += 1) {
    const defaultPath =
      startIndex === 0 && attempt === 0
        ? options.basePath
        : `${options.basePath}-${attempt}`;
    const targetPath = options.resolveAttemptPath
      ? await options.resolveAttemptPath(defaultPath, attempt)
      : defaultPath;
    await options.beforeAttempt?.(options.sourcePath, targetPath);
    try {
      if (options.sourcePath !== undefined) {
        await fs.copyFile(options.sourcePath, targetPath, fsConstants.COPYFILE_EXCL);
      } else if (typeof options.data === 'string') {
        await fs.writeFile(targetPath, options.data, { encoding: 'utf8', flag: 'wx' });
      } else {
        await fs.writeFile(targetPath, options.data!, { flag: 'wx' });
      }
      return targetPath;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
        continue;
      }
      throw error;
    }
  }
  throw new Error(options.conflictError ?? '无法生成唯一的备份文件');
}

export interface CleanupTempFilesOptions {
  /** 返回 false 时跳过（例如目录或需要特殊安全检查的项）。 */
  shouldRemove?: (name: string, filePath: string) => boolean | Promise<boolean>;
  remove: (filePath: string, name: string) => void | Promise<void>;
  onError?: (name: string, error: unknown) => void;
}

/** 清理目录顶层的 `.tmp` 残留；具体删除方式与跳过规则由调用方注入。 */
export async function cleanupTempFiles(
  directory: string,
  options: CleanupTempFilesOptions
): Promise<void> {
  const names = await fs.readdir(directory);
  for (const name of names) {
    if (!isTempFileName(name)) continue;
    const target = path.join(directory, name);
    try {
      if (options.shouldRemove && !(await options.shouldRemove(name, target))) continue;
      await options.remove(target, name);
    } catch (error) {
      if (options.onError) options.onError(name, error);
      else throw error;
    }
  }
}

/** 可复用的串行队列：保证同一存储实例的写入/读取按调用顺序执行。 */
export class SerialQueue {
  private queue: Promise<unknown> = Promise.resolve();

  enqueue<T>(task: () => Promise<T> | T): Promise<T> {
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
