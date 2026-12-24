import type { ChatErrorCode, ChatMessage, ChatScope, ChatThreadState } from '../../shared/chat';
import { cloneMessage, cloneState, formatScopeKey, normalizeLoadedState } from './chat-domain';
import type { ThreadRepository } from './thread-repository';

export class ScopeDeletedError extends Error {
  constructor() {
    super('工作区不存在');
    this.name = 'ScopeDeletedError';
  }
}

export interface ChatStateStoreOptions {
  repository: ThreadRepository;
  onWarning?: (warning: string) => void;
}

export interface LiveDeltaResult {
  content: string;
  message: ChatMessage;
}

export type RecoverStreamingOutcome =
  | { status: 'stopped' }
  | { status: 'error'; errorCode: ChatErrorCode; errorMessage: string };

export interface RecoverStreamingOptions {
  threadId: string;
  messageId?: string;
  outcome: RecoverStreamingOutcome;
  updatedAt: string;
}

export interface RecoveredStreamingResult {
  state: ChatThreadState;
  recoveredMessages: ChatMessage[];
}

interface ScopeEntry {
  committed: ChatThreadState;
  liveDeltas: Map<string, string>;
  /**
   * 终态恢复写盘失败时的内存自愈覆盖：磁盘可能仍保留 streaming，
   * 但当前作用域读取会立即看到可重试终态；下次成功写盘会把覆盖合入磁盘。
   */
  recoveredMessages: Map<string, ChatMessage>;
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * 每个作用域一份不可变提交状态：
 * - committed：与磁盘一致的最近一次成功写入快照；
 * - liveDeltas：流式回答中尚未落盘的增量，读取时叠加在 committed 之上；
 * - recoveredMessages：恢复终态写盘失败时的内存覆盖，读取时优先于 liveDeltas；
 * - 所有状态操作通过作用域队列串行化，写盘 await 期间不会与流式增量交错。
 */
export class ChatStateStore {
  private readonly repository: ThreadRepository;
  private readonly onWarning: ((warning: string) => void) | undefined;
  private readonly entries = new Map<string, ScopeEntry>();
  private readonly queues = new Map<string, Promise<void>>();
  private readonly deleted = new Set<string>();
  private disposed = false;
  private disposePromise: Promise<void> | null = null;

  constructor(options: ChatStateStoreOptions) {
    this.repository = options.repository;
    this.onWarning = options.onWarning;
  }

  isDeleted(scope: ChatScope): boolean {
    return this.deleted.has(formatScopeKey(scope));
  }

  markScopeDeleted(scope: ChatScope): void {
    const key = formatScopeKey(scope);
    this.deleted.add(key);
    this.entries.delete(key);
  }

  async waitForIdle(scope: ChatScope): Promise<void> {
    const pending = this.queues.get(formatScopeKey(scope));
    if (pending) {
      await pending.catch(() => undefined);
    }
  }

  /** 排空所有作用域队列中已入队的读写（不关闭存储，便于既有只读快照继续读取终态）。 */
  async drain(): Promise<void> {
    await Promise.allSettled([...this.queues.values()]);
  }

  /** 数据重置/关停前关闭存储：拒绝新请求并排空所有作用域队列中已入队的读写。 */
  dispose(): Promise<void> {
    this.disposed = true;
    this.disposePromise ??= (async () => {
      await this.drain();
      this.queues.clear();
    })();
    return this.disposePromise;
  }

  async get(scope: ChatScope): Promise<ChatThreadState> {
    const key = formatScopeKey(scope);
    return this.enqueue(key, async () => {
      this.assertAlive(key);
      const entry = await this.loadEntry(scope, key);
      return this.viewOf(entry);
    });
  }

  async mutate(
    scope: ChatScope,
    updater: (current: ChatThreadState) => ChatThreadState
  ): Promise<ChatThreadState> {
    const key = formatScopeKey(scope);
    return this.enqueue(key, async () => {
      this.assertAlive(key);
      const entry = await this.loadEntry(scope, key);
      const next = cloneState(updater(this.viewOf(entry)));
      this.assertAlive(key);
      await this.repository.write(scope, cloneState(next));
      this.assertAlive(key);
      entry.committed = cloneState(next);
      entry.liveDeltas.clear();
      entry.recoveredMessages.clear();
      return this.viewOf(entry);
    });
  }

  async applyDelta(
    scope: ChatScope,
    threadId: string,
    messageId: string,
    delta: string
  ): Promise<LiveDeltaResult | null> {
    const key = formatScopeKey(scope);
    return this.enqueue(key, async () => {
      if (this.deleted.has(key)) return null;
      const entry = await this.loadEntry(scope, key);
      const view = this.viewOf(entry);
      const thread = view.threads.find((candidate) => candidate.id === threadId);
      const message = thread?.messages.find((candidate) => candidate.id === messageId);
      if (!message || message.role !== 'assistant' || message.status !== 'streaming') {
        return null;
      }
      entry.liveDeltas.set(messageId, `${entry.liveDeltas.get(messageId) ?? ''}${delta}`);
      const nextMessage = cloneMessage({ ...message, content: `${message.content}${delta}` });
      return { content: nextMessage.content, message: nextMessage };
    });
  }

  /**
   * 将无活动 run 的 streaming 消息恢复为可重试终态，并优先持久化恢复结果。
   * 若恢复写盘本身失败，则在当前作用域内存中保留 recoveredMessages 覆盖并告警：
   * 磁盘仍可能保留 streaming，但后续读取/操作会看到终态，下次成功写盘或重启加载会自愈。
   */
  async recoverStreaming(
    scope: ChatScope,
    options: RecoverStreamingOptions
  ): Promise<RecoveredStreamingResult> {
    const key = formatScopeKey(scope);
    return this.enqueue(key, async () => {
      this.assertAlive(key);
      const entry = await this.loadEntry(scope, key);
      const current = this.viewOf(entry);
      const thread = current.threads.find((candidate) => candidate.id === options.threadId);
      if (!thread) {
        return { state: current, recoveredMessages: [] };
      }
      const targets = thread.messages.filter(
        (message) =>
          message.role === 'assistant' &&
          message.status === 'streaming' &&
          (options.messageId === undefined || message.id === options.messageId)
      );
      if (targets.length === 0) {
        return { state: current, recoveredMessages: [] };
      }

      const next = cloneState(current);
      const nextThread = next.threads.find((candidate) => candidate.id === options.threadId)!;
      const recoveredMessages: ChatMessage[] = [];
      for (const target of targets) {
        const message = nextThread.messages.find((candidate) => candidate.id === target.id)!;
        message.status = options.outcome.status;
        if (options.outcome.status === 'error') {
          message.errorCode = options.outcome.errorCode;
          message.errorMessage = options.outcome.errorMessage;
        } else {
          delete message.errorCode;
          delete message.errorMessage;
        }
        recoveredMessages.push(cloneMessage(message));
      }
      nextThread.updatedAt = options.updatedAt;

      try {
        await this.repository.write(scope, cloneState(next));
        this.assertAlive(key);
        entry.committed = cloneState(next);
        entry.liveDeltas.clear();
        entry.recoveredMessages.clear();
        return { state: this.viewOf(entry), recoveredMessages };
      } catch (error) {
        if (this.deleted.has(key)) throw new ScopeDeletedError();
        this.warn(
          `对话线程恢复终态落盘失败：${describeError(error)}（磁盘可能仍保留 streaming，后续读取/操作会自愈）`
        );
        for (const message of recoveredMessages) {
          entry.liveDeltas.delete(message.id);
          entry.recoveredMessages.set(message.id, cloneMessage(message));
        }
        return { state: this.viewOf(entry), recoveredMessages };
      }
    });
  }

  private assertAlive(key: string): void {
    if (this.deleted.has(key)) {
      throw new ScopeDeletedError();
    }
  }

  private enqueue<T>(key: string, task: () => Promise<T>): Promise<T> {
    if (this.disposed) {
      return Promise.reject(new Error('对话状态存储已关闭'));
    }
    const previous = this.queues.get(key) ?? Promise.resolve();
    const result = previous.then(task, task);
    this.queues.set(
      key,
      result.then(
        () => undefined,
        () => undefined
      )
    );
    return result;
  }

  private async loadEntry(scope: ChatScope, key: string): Promise<ScopeEntry> {
    this.assertAlive(key);
    const existing = this.entries.get(key);
    if (existing) return existing;

    const loaded = await this.repository.read(scope);
    this.assertAlive(key);
    const normalized = normalizeLoadedState(cloneState(loaded));
    if (normalized.changed) {
      try {
        await this.repository.write(scope, cloneState(normalized.state));
        this.assertAlive(key);
      } catch (error) {
        if (this.deleted.has(key)) throw new ScopeDeletedError();
        this.warn(`对话线程遗留状态恢复落盘失败：${describeError(error)}`);
      }
    }
    const entry: ScopeEntry = {
      committed: cloneState(normalized.state),
      liveDeltas: new Map(),
      recoveredMessages: new Map()
    };
    this.entries.set(key, entry);
    return entry;
  }

  private viewOf(entry: ScopeEntry): ChatThreadState {
    const view = cloneState(entry.committed);
    if (entry.recoveredMessages.size === 0 && entry.liveDeltas.size === 0) return view;
    for (const thread of view.threads) {
      for (let index = 0; index < thread.messages.length; index += 1) {
        const message = thread.messages[index]!;
        const recovered = entry.recoveredMessages.get(message.id);
        if (recovered) {
          thread.messages[index] = cloneMessage(recovered);
          continue;
        }
        if (message.role !== 'assistant' || message.status !== 'streaming') continue;
        const delta = entry.liveDeltas.get(message.id);
        if (delta) {
          message.content += delta;
        }
      }
    }
    return view;
  }

  private warn(message: string): void {
    if (this.onWarning) {
      this.onWarning(message);
    }
  }
}
