import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { ChatMessage, ChatScope, ChatThread, ChatThreadState } from '../../shared/chat';
import { isMode } from '../../shared/domain';
import { isRecord, readJsonFile, writeJsonAtomic } from './fs-utils';

export interface ThreadRepository {
  /** 读取某个工作区独立的线程状态；文件缺失返回空状态，损坏时备份后恢复为空状态。 */
  read(scope: ChatScope): Promise<ChatThreadState>;
  /** 原子写入整个线程状态文件。 */
  write(scope: ChatScope, state: ChatThreadState): Promise<void>;
}

export interface FileThreadRepositoryHooks {
  /** 写入前钩子（测试故障注入用，生产不传）。 */
  beforeWrite?: (scope: ChatScope) => void | Promise<void>;
}

export interface FileThreadRepositoryOptions {
  dataRoot: string;
  now?: () => string;
  onWarning?: (warning: string) => void;
  hooks?: FileThreadRepositoryHooks;
}

const SAFE_WORKSPACE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const MAX_BACKUP_NAME_ATTEMPTS = 1000;

function createEmptyState(): ChatThreadState {
  return { threads: [], activeThreadId: null };
}

function isValidMessage(value: unknown): value is ChatMessage {
  if (!isRecord(value)) return false;
  return (
    typeof value.id === 'string' &&
    (value.role === 'user' || value.role === 'assistant') &&
    (value.status === 'complete' ||
      value.status === 'streaming' ||
      value.status === 'stopped' ||
      value.status === 'error') &&
    typeof value.content === 'string' &&
    typeof value.createdAt === 'string'
  );
}

function isValidThread(value: unknown): value is ChatThread {
  if (!isRecord(value)) return false;
  return (
    typeof value.id === 'string' &&
    typeof value.title === 'string' &&
    typeof value.createdAt === 'string' &&
    typeof value.updatedAt === 'string' &&
    Array.isArray(value.messages) &&
    value.messages.every(isValidMessage)
  );
}

function parseThreadState(value: unknown): ChatThreadState | null {
  if (!isRecord(value)) return null;
  if (!Array.isArray(value.threads)) return null;
  if (!value.threads.every(isValidThread)) return null;
  if (
    value.activeThreadId !== undefined &&
    value.activeThreadId !== null &&
    typeof value.activeThreadId !== 'string'
  ) {
    return null;
  }
  return {
    threads: value.threads as ChatThread[],
    activeThreadId: typeof value.activeThreadId === 'string' ? value.activeThreadId : null
  };
}

function validateScope(scope: ChatScope): void {
  if (!isRecord(scope)) {
    throw new Error('工作区不存在');
  }
  if (!isMode(scope.mode)) {
    throw new Error('工作区模式无效');
  }
  if (typeof scope.workspaceId !== 'string' || !SAFE_WORKSPACE_ID.test(scope.workspaceId)) {
    throw new Error('工作区不存在');
  }
}

function sanitizeBackupTimestamp(timestamp: string): string {
  const sanitized = timestamp.replace(/[^0-9A-Za-z]+/g, '-').replace(/^-+|-+$/g, '');
  return sanitized.length > 0 ? sanitized : 'unknown';
}

export class FileThreadRepository implements ThreadRepository {
  private readonly dataRoot: string;
  private readonly now: () => string;
  private readonly onWarning?: (warning: string) => void;
  private readonly hooks?: FileThreadRepositoryHooks;

  constructor(options: FileThreadRepositoryOptions) {
    if (
      !options ||
      typeof options.dataRoot !== 'string' ||
      options.dataRoot.trim().length === 0
    ) {
      throw new Error('数据目录无效');
    }
    this.dataRoot = path.resolve(options.dataRoot);
    this.now = options.now ?? (() => new Date().toISOString());
    this.onWarning = options.onWarning;
    this.hooks = options.hooks;
  }

  async read(scope: ChatScope): Promise<ChatThreadState> {
    validateScope(scope);
    const filePath = this.threadsPath(scope);
    const result = await readJsonFile(filePath);
    if (result.status === 'missing') {
      return createEmptyState();
    }
    if (result.status === 'ok') {
      const state = parseThreadState(result.value);
      if (state) {
        return state;
      }
    }
    return this.recoverCorruptFile(filePath);
  }

  async write(scope: ChatScope, state: ChatThreadState): Promise<void> {
    validateScope(scope);
    const parsed = parseThreadState(state);
    if (!parsed) {
      throw new Error('对话线程数据格式无效');
    }

    // 在等待写入钩子前完成同步深拷贝，避免调用方后续修改影响落盘内容。
    let snapshot: ChatThreadState;
    try {
      snapshot = JSON.parse(JSON.stringify(parsed)) as ChatThreadState;
    } catch {
      throw new Error('对话线程数据格式无效');
    }

    await this.hooks?.beforeWrite?.(scope);
    await writeJsonAtomic(this.threadsPath(scope), snapshot);
  }

  private threadsPath(scope: ChatScope): string {
    const workspacesRoot = path.resolve(this.dataRoot, 'workspaces');
    const target = path.resolve(
      workspacesRoot,
      scope.mode,
      scope.workspaceId,
      'threads',
      'threads.json'
    );
    if (!target.startsWith(`${workspacesRoot}${path.sep}`)) {
      throw new Error('工作区不存在');
    }
    return target;
  }

  private async recoverCorruptFile(filePath: string): Promise<ChatThreadState> {
    const rawBytes = await fs.readFile(filePath);
    const backupPath = await this.writeBackup(filePath, rawBytes);
    await writeJsonAtomic(filePath, createEmptyState());
    this.onWarning?.(
      `对话线程数据文件已损坏或格式无效，已将原始内容备份到 ${backupPath} 并重置为空状态`
    );
    return createEmptyState();
  }

  private async writeBackup(filePath: string, rawBytes: Buffer): Promise<string> {
    const stamp = sanitizeBackupTimestamp(this.now());
    const base = `${filePath}.bak-${stamp}`;
    for (let attempt = 0; attempt < MAX_BACKUP_NAME_ATTEMPTS; attempt += 1) {
      const candidate = attempt === 0 ? base : `${base}-${attempt}`;
      try {
        await fs.writeFile(candidate, rawBytes, { flag: 'wx' });
        return candidate;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
          continue;
        }
        throw error;
      }
    }
    throw new Error('无法生成唯一的对话线程备份文件');
  }
}
