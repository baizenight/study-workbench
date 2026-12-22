import type { ChatMessage, ChatScope, ChatThreadState } from '../../shared/chat';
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

interface ScopeEntry {
  committed: ChatThreadState;
  liveDeltas: Map<string, string>;
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * 每个作用域一份不可变提交状态：
 * - committed：与磁盘一致的最近一次成功写入快照；
 * - liveDeltas：流式回答中尚未落盘的增量，读取时叠加在 committed 之上；
 * - 所有状态操作通过作用域队列串行化，写盘 await 期间不会与流式增量交错。
 */
export class ChatStateStore {
  private readonly repository: ThreadRepository;
  private readonly onWarning: ((warning: string) => void) | undefined;
  private readonly entries = new Map<string, ScopeEntry>();
  private readonly queues = new Map<string, Promise<void>>();
  private readonly deleted = new Set<string>();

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

  async discardLiveDelta(scope: ChatScope, messageId: string): Promise<void> {
    const key = formatScopeKey(scope);
    await this.enqueue(key, async () => {
      if (this.deleted.has(key)) return;
      const entry = this.entries.get(key);
      if (!entry) return;
      entry.liveDeltas.delete(messageId);
    });
  }

  private assertAlive(key: string): void {
    if (this.deleted.has(key)) {
      throw new ScopeDeletedError();
    }
  }

  private enqueue<T>(key: string, task: () => Promise<T>): Promise<T> {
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
      liveDeltas: new Map()
    };
    this.entries.set(key, entry);
    return entry;
  }

  private viewOf(entry: ScopeEntry): ChatThreadState {
    const view = cloneState(entry.committed);
    if (entry.liveDeltas.size === 0) return view;
    for (const thread of view.threads) {
      for (const message of thread.messages) {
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
