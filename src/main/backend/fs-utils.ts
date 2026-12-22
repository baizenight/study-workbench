import { randomBytes } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';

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

/**
 * 先写同目录临时文件再重命名，避免进程中断留下半个文件；失败时清理临时文件。
 */
export async function writeTextAtomic(
  filePath: string,
  content: string | Uint8Array
): Promise<void> {
  const tempPath = `${filePath}.${process.pid}.${Date.now()}.${randomBytes(4).toString('hex')}.tmp`;
  await fs.mkdir(path.dirname(filePath), { recursive: true });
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

export async function writeJsonAtomic(filePath: string, value: unknown): Promise<void> {
  await writeTextAtomic(filePath, `${JSON.stringify(value, null, 2)}\n`);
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
