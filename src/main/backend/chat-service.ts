import { randomUUID } from 'node:crypto';
import {
  DEFAULT_THREAD_TITLE,
  MAX_CHAT_MESSAGE_LENGTH,
  MAX_THREAD_TITLE_LENGTH,
  chatErrorMessage,
  type ChatErrorCode,
  type ChatMessage,
  type ChatMessageStatus,
  type ChatScope,
  type ChatSnapshot,
  type ChatStreamEvent,
  type ChatThread,
  type ChatThreadState
} from '../../shared/chat';
import { isMode, type Mode } from '../../shared/domain';
import {
  AgentRuntimeError,
  isAbortError,
  type AgentRuntime,
  type AgentRuntimeMessage
} from './agent-runtime';
import { isRecord } from './fs-utils';
import type { ThreadRepository } from './thread-repository';

export interface ChatServiceOptions {
  repository: ThreadRepository;
  runtime: AgentRuntime;
  resolveWorkspace: (mode: Mode, workspaceId: string) => Promise<boolean> | boolean;
  makeId?: () => string;
  now?: () => string;
  onStreamEvent?: (event: ChatStreamEvent) => void;
  onWarning?: (warning: string) => void;
  /** Delay before starting runtime after send/retry returns snapshot; default 0 via setTimeout. */
  streamStartDelayMs?: number;
}

const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

interface ActiveRun {
  controller: AbortController;
  scope: ChatScope;
  scopeKey: string;
  threadId: string;
  messageId: string;
  attempt: number;
  requestMessages: AgentRuntimeMessage[];
  promise: Promise<void>;
  resolve: () => void;
  started: boolean;
  timer: ReturnType<typeof setTimeout> | null;
}

interface RunFinalization {
  content: string;
  status: ChatMessageStatus;
  errorCode?: ChatErrorCode;
  errorMessage?: string;
}

function cloneState(state: ChatThreadState): ChatThreadState {
  return structuredClone(state);
}

function normalizeLoadedState(raw: ChatThreadState): ChatThreadState {
  const state = cloneState(raw);
  const threads = Array.isArray(state.threads) ? state.threads : [];
  const activeThreadId = state.activeThreadId;
  const activeValid =
    typeof activeThreadId === 'string' && threads.some((thread) => thread.id === activeThreadId);
  return {
    threads,
    activeThreadId: activeValid ? activeThreadId : (threads[0]?.id ?? null)
  };
}

function requireRecord(input: unknown): Record<string, unknown> {
  if (!isRecord(input)) throw new Error('参数无效');
  return input;
}

function requireThreadId(input: Record<string, unknown>): string {
  const threadId = input.threadId;
  if (typeof threadId !== 'string' || threadId.trim().length === 0) {
    throw new Error('对话线程不存在');
  }
  return threadId;
}

function requireMessageId(input: Record<string, unknown>): string {
  const messageId = input.messageId;
  if (typeof messageId !== 'string' || messageId.trim().length === 0) {
    throw new Error('消息不存在');
  }
  return messageId;
}

function normalizeTitle(value: unknown): string {
  if (typeof value !== 'string') throw new Error('对话标题不能为空');
  const trimmed = value.trim();
  if (trimmed.length === 0) throw new Error('对话标题不能为空');
  if (trimmed.length > MAX_THREAD_TITLE_LENGTH) {
    throw new Error(`对话标题不能超过 ${MAX_THREAD_TITLE_LENGTH} 个字符`);
  }
  return trimmed;
}

function normalizeContent(value: unknown): string {
  if (typeof value !== 'string') throw new Error('消息不能为空');
  const trimmed = value.trim();
  if (trimmed.length === 0) throw new Error('消息不能为空');
  if (trimmed.length > MAX_CHAT_MESSAGE_LENGTH) {
    throw new Error(`消息不能超过 ${MAX_CHAT_MESSAGE_LENGTH} 个字符`);
  }
  return trimmed;
}

/**
 * 只把用户消息与已完成且有内容的助手消息送入运行时，避免把停止/失败留下的半截回答
 * 当作上下文；请求中必须至少包含一条用户消息。
 */
function buildRuntimeMessages(messages: readonly ChatMessage[]): AgentRuntimeMessage[] {
  const runtimeMessages: AgentRuntimeMessage[] = [];
  for (const message of messages) {
    if (message.content.length === 0) continue;
    if (message.role === 'assistant' && message.status !== 'complete') continue;
    runtimeMessages.push({ role: message.role, content: message.content });
  }
  return runtimeMessages;
}

function describeError(error: unknown): string {
  if (error instanceof Error) return error.message || error.name;
  return String(error);
}

function formatScopeKey(scope: ChatScope): string {
  return `${scope.mode}:${scope.workspaceId}`;
}

function formatRunKey(scopeKey: string, threadId: string): string {
  return `${scopeKey}:${threadId}`;
}

/**
 * 工作区对话线程与流式回答的核心服务。
 *
 * 状态按 `${mode}:${workspaceId}` 独立缓存在内存中，首次访问时从 ThreadRepository 加载；
 * 所有显式变更都先克隆状态、写盘成功后才替换内存缓存，写盘失败不会污染内存。
 * 流式回答通过 AgentRuntime 生成，增量与终态通过固定事件出口广播。
 */
export class ChatService {
  private readonly repository: ThreadRepository;
  private readonly runtime: AgentRuntime;
  private readonly resolveWorkspace: ChatServiceOptions['resolveWorkspace'];
  private readonly makeId: () => string;
  private readonly now: () => string;
  private readonly onWarning?: (warning: string) => void;
  private readonly streamStartDelayMs: number;
  private eventSink?: (event: ChatStreamEvent) => void;
  private readonly cache = new Map<string, ChatThreadState>();
  private readonly activeRuns = new Map<string, ActiveRun>();
  private readonly locks = new Map<string, Promise<void>>();

  constructor(options: ChatServiceOptions) {
    this.repository = options.repository;
    this.runtime = options.runtime;
    this.resolveWorkspace = options.resolveWorkspace;
    this.makeId = options.makeId ?? (() => randomUUID());
    this.now = options.now ?? (() => new Date().toISOString());
    this.onWarning = options.onWarning;
    this.eventSink = options.onStreamEvent;
    this.streamStartDelayMs = options.streamStartDelayMs ?? 0;
  }

  /**
   * 替换流式事件出口（IPC 层注册时把它接到固定主进程→渲染层事件通道）。
   * ChatService 会捕获出口抛出的异常并转为 onWarning，避免推送失败中断回答。
   */
  setEventSink(sink: ((event: ChatStreamEvent) => void) | undefined): void {
    this.eventSink = sink;
  }

  async getSnapshot(input: unknown): Promise<ChatSnapshot> {
    const record = requireRecord(input);
    const { scope, key } = await this.resolveScope(record);
    return this.withScopeLock(key, async () => {
      const state = await this.ensureState(key, scope);
      return this.toSnapshot(scope, state);
    });
  }

  async createThread(input: unknown): Promise<ChatSnapshot> {
    const record = requireRecord(input);
    const { scope, key } = await this.resolveScope(record);
    const title = record.title === undefined ? DEFAULT_THREAD_TITLE : normalizeTitle(record.title);
    return this.withScopeLock(key, async () => {
      const next = cloneState(await this.ensureState(key, scope));
      const timestamp = this.now();
      const thread: ChatThread = {
        id: this.makeId(),
        title,
        createdAt: timestamp,
        updatedAt: timestamp,
        messages: []
      };
      next.threads.push(thread);
      next.activeThreadId = thread.id;
      await this.commit(scope, key, next);
      return this.toSnapshot(scope, next);
    });
  }

  async renameThread(input: unknown): Promise<ChatSnapshot> {
    const record = requireRecord(input);
    const { scope, key } = await this.resolveScope(record);
    const threadId = requireThreadId(record);
    const title = normalizeTitle(record.title);
    return this.withScopeLock(key, async () => {
      const next = cloneState(await this.ensureState(key, scope));
      const thread = next.threads.find((candidate) => candidate.id === threadId);
      if (!thread) throw new Error('对话线程不存在');
      thread.title = title;
      thread.updatedAt = this.now();
      await this.commit(scope, key, next);
      return this.toSnapshot(scope, next);
    });
  }

  async deleteThread(input: unknown): Promise<ChatSnapshot> {
    const record = requireRecord(input);
    const { scope, key } = await this.resolveScope(record);
    const threadId = requireThreadId(record);
    await this.abortThreadRun(key, threadId);
    return this.withScopeLock(key, async () => {
      const next = cloneState(await this.ensureState(key, scope));
      const index = next.threads.findIndex((candidate) => candidate.id === threadId);
      if (index === -1) throw new Error('对话线程不存在');
      const [removed] = next.threads.splice(index, 1);
      if (removed && next.activeThreadId === removed.id) {
        next.activeThreadId = next.threads.at(-1)?.id ?? null;
      }
      await this.commit(scope, key, next);
      return this.toSnapshot(scope, next);
    });
  }

  async selectThread(input: unknown): Promise<ChatSnapshot> {
    const record = requireRecord(input);
    const { scope, key } = await this.resolveScope(record);
    const threadId = requireThreadId(record);
    return this.withScopeLock(key, async () => {
      const next = cloneState(await this.ensureState(key, scope));
      if (!next.threads.some((candidate) => candidate.id === threadId)) {
        throw new Error('对话线程不存在');
      }
      next.activeThreadId = threadId;
      await this.commit(scope, key, next);
      return this.toSnapshot(scope, next);
    });
  }

  async sendMessage(input: unknown): Promise<ChatSnapshot> {
    const record = requireRecord(input);
    const { scope, key } = await this.resolveScope(record);
    const threadId = requireThreadId(record);
    const content = normalizeContent(record.content);
    return this.withScopeLock(key, async () => {
      const state = await this.ensureState(key, scope);
      if (!state.threads.some((candidate) => candidate.id === threadId)) {
        throw new Error('对话线程不存在');
      }
      if (this.activeRuns.has(formatRunKey(key, threadId))) {
        throw new Error('当前对话正在生成回答，请先停止');
      }
      const next = cloneState(state);
      const thread = next.threads.find((candidate) => candidate.id === threadId)!;
      const timestamp = this.now();
      const userMessage: ChatMessage = {
        id: this.makeId(),
        role: 'user',
        content,
        status: 'complete',
        createdAt: timestamp
      };
      const assistantMessage: ChatMessage = {
        id: this.makeId(),
        role: 'assistant',
        content: '',
        status: 'streaming',
        createdAt: timestamp,
        attempt: 1,
        replyToMessageId: userMessage.id
      };
      thread.messages.push(userMessage, assistantMessage);
      thread.updatedAt = timestamp;
      await this.commit(scope, key, next);
      const requestMessages = buildRuntimeMessages(thread.messages.slice(0, -1));
      this.scheduleRun({
        scope,
        scopeKey: key,
        threadId,
        messageId: assistantMessage.id,
        attempt: 1,
        requestMessages
      });
      return this.toSnapshot(scope, next);
    });
  }

  async retryMessage(input: unknown): Promise<ChatSnapshot> {
    const record = requireRecord(input);
    const { scope, key } = await this.resolveScope(record);
    const threadId = requireThreadId(record);
    const messageId = requireMessageId(record);
    return this.withScopeLock(key, async () => {
      const state = await this.ensureState(key, scope);
      const thread = state.threads.find((candidate) => candidate.id === threadId);
      if (!thread) throw new Error('对话线程不存在');
      const targetIndex = thread.messages.findIndex((message) => message.id === messageId);
      if (targetIndex === -1) throw new Error('消息不存在');
      const target = thread.messages[targetIndex]!;
      if (target.role !== 'assistant' || (target.status !== 'error' && target.status !== 'stopped')) {
        throw new Error('该消息不可重试');
      }
      let userMessage: ChatMessage | undefined;
      for (let index = targetIndex - 1; index >= 0; index -= 1) {
        const candidate = thread.messages[index]!;
        if (candidate.role === 'user') {
          userMessage = candidate;
          break;
        }
      }
      if (!userMessage) throw new Error('找不到可重试的用户消息');
      if (this.activeRuns.has(formatRunKey(key, threadId))) {
        throw new Error('当前对话正在生成回答，请先停止');
      }

      const next = cloneState(state);
      const nextThread = next.threads.find((candidate) => candidate.id === threadId)!;
      const timestamp = this.now();
      const attempt = (target.attempt ?? 1) + 1;
      const assistantMessage: ChatMessage = {
        id: this.makeId(),
        role: 'assistant',
        content: '',
        status: 'streaming',
        createdAt: timestamp,
        attempt,
        replyToMessageId: userMessage.id
      };
      nextThread.messages.push(assistantMessage);
      nextThread.updatedAt = timestamp;
      const requestMessages = buildRuntimeMessages(nextThread.messages.slice(0, -1));
      if (!requestMessages.some((message) => message.role === 'user')) {
        throw new Error('找不到可重试的用户消息');
      }
      await this.commit(scope, key, next);
      this.scheduleRun({
        scope,
        scopeKey: key,
        threadId,
        messageId: assistantMessage.id,
        attempt,
        requestMessages
      });
      return this.toSnapshot(scope, next);
    });
  }

  async stopMessage(input: unknown): Promise<ChatSnapshot> {
    const record = requireRecord(input);
    const { scope, key } = await this.resolveScope(record);
    const threadId = requireThreadId(record);
    const exists = await this.withScopeLock(key, async () => {
      const state = await this.ensureState(key, scope);
      return state.threads.some((candidate) => candidate.id === threadId);
    });
    if (!exists) throw new Error('对话线程不存在');
    await this.abortThreadRun(key, threadId);
    const latest = await this.ensureState(key, scope);
    return this.toSnapshot(scope, latest);
  }

  async dispose(): Promise<void> {
    const runs = [...this.activeRuns.values()];
    for (const run of runs) {
      if (!run.controller.signal.aborted) run.controller.abort();
    }
    await Promise.all(runs.map((run) => run.promise));
    for (const run of runs) {
      if (run.timer !== null) {
        clearTimeout(run.timer);
        run.timer = null;
      }
    }
  }

  private async resolveScope(
    record: Record<string, unknown>
  ): Promise<{ scope: ChatScope; key: string }> {
    const mode = record.mode;
    if (!isMode(mode)) throw new Error('工作区模式无效');
    const workspaceId = record.workspaceId;
    if (typeof workspaceId !== 'string' || !SAFE_ID.test(workspaceId)) {
      throw new Error('工作区不存在');
    }
    const exists = await this.resolveWorkspace(mode, workspaceId);
    if (!exists) throw new Error('工作区不存在');
    const scope: ChatScope = { mode, workspaceId };
    return { scope, key: formatScopeKey(scope) };
  }

  private async ensureState(scopeKey: string, scope: ChatScope): Promise<ChatThreadState> {
    const cached = this.cache.get(scopeKey);
    if (cached) return cached;
    const loaded = await this.repository.read(scope);
    const state = normalizeLoadedState(loaded);
    this.cache.set(scopeKey, state);
    return state;
  }

  private async commit(scope: ChatScope, scopeKey: string, next: ChatThreadState): Promise<void> {
    await this.repository.write(scope, next);
    this.cache.set(scopeKey, next);
  }

  private toSnapshot(scope: ChatScope, state: ChatThreadState): ChatSnapshot {
    return {
      mode: scope.mode,
      workspaceId: scope.workspaceId,
      threads: structuredClone(state.threads),
      activeThreadId: state.activeThreadId
    };
  }

  private async abortThreadRun(scopeKey: string, threadId: string): Promise<void> {
    const run = this.activeRuns.get(formatRunKey(scopeKey, threadId));
    if (!run) return;
    if (!run.controller.signal.aborted) run.controller.abort();
    await run.promise;
  }

  private scheduleRun(params: {
    scope: ChatScope;
    scopeKey: string;
    threadId: string;
    messageId: string;
    attempt: number;
    requestMessages: AgentRuntimeMessage[];
  }): void {
    const controller = new AbortController();
    let resolvePromise!: () => void;
    const promise = new Promise<void>((resolve) => {
      resolvePromise = resolve;
    });
    const run: ActiveRun = {
      controller,
      scope: params.scope,
      scopeKey: params.scopeKey,
      threadId: params.threadId,
      messageId: params.messageId,
      attempt: params.attempt,
      requestMessages: params.requestMessages,
      promise,
      resolve: resolvePromise,
      started: false,
      timer: null
    };
    const launch = (): void => {
      if (run.started) return;
      if (run.timer !== null) {
        clearTimeout(run.timer);
        run.timer = null;
      }
      run.started = true;
      void this.executeRun(run);
    };
    this.activeRuns.set(formatRunKey(params.scopeKey, params.threadId), run);
    controller.signal.addEventListener('abort', launch, { once: true });
    const delay =
      Number.isFinite(this.streamStartDelayMs) && this.streamStartDelayMs > 0
        ? this.streamStartDelayMs
        : 0;
    run.timer = setTimeout(launch, delay);
  }

  private async executeRun(run: ActiveRun): Promise<void> {
    const { signal } = run.controller;
    let content = '';
    let status: ChatMessageStatus;
    let errorCode: ChatErrorCode | undefined;
    let errorMessage: string | undefined;
    try {
      if (!signal.aborted) {
        for await (const delta of this.runtime.stream({
          threadId: run.threadId,
          messages: run.requestMessages,
          attempt: run.attempt,
          signal
        })) {
          if (signal.aborted) break;
          if (typeof delta !== 'string' || delta.length === 0) continue;
          content += delta;
          this.applyDeltaToCache(run, delta);
          this.emit({
            type: 'message-delta',
            mode: run.scope.mode,
            workspaceId: run.scope.workspaceId,
            threadId: run.threadId,
            messageId: run.messageId,
            delta
          });
        }
      }
      status = signal.aborted ? 'stopped' : 'complete';
    } catch (error) {
      if (signal.aborted || isAbortError(error)) {
        status = 'stopped';
      } else if (error instanceof AgentRuntimeError) {
        status = 'error';
        errorCode = error.code;
        errorMessage = error.message || chatErrorMessage(error.code);
      } else {
        status = 'error';
        errorCode = 'unknown';
        errorMessage = chatErrorMessage('unknown');
      }
    }

    try {
      await this.finalizeRun(run, { content, status, errorCode, errorMessage });
    } catch (error) {
      this.warn(`保存对话回答失败：${describeError(error)}`);
    } finally {
      const key = formatRunKey(run.scopeKey, run.threadId);
      if (this.activeRuns.get(key) === run) {
        this.activeRuns.delete(key);
      }
      run.resolve();
    }
  }

  private applyDeltaToCache(run: ActiveRun, delta: string): void {
    const state = this.cache.get(run.scopeKey);
    const thread = state?.threads.find((candidate) => candidate.id === run.threadId);
    const message = thread?.messages.find((candidate) => candidate.id === run.messageId);
    if (message) message.content += delta;
  }

  private async finalizeRun(run: ActiveRun, result: RunFinalization): Promise<void> {
    const { scope, scopeKey, threadId, messageId } = run;
    const finalMessage = await this.withScopeLock<ChatMessage | null>(scopeKey, async () => {
      const cached = this.cache.get(scopeKey);
      if (!cached) return null;
      const next = cloneState(cached);
      const thread = next.threads.find((candidate) => candidate.id === threadId);
      const message = thread?.messages.find((candidate) => candidate.id === messageId);
      if (!thread || !message) return null;
      message.content = result.content;
      message.status = result.status;
      if (result.status === 'error') {
        message.errorCode = result.errorCode ?? 'unknown';
        message.errorMessage =
          result.errorMessage ?? chatErrorMessage(result.errorCode ?? 'unknown');
      } else {
        delete message.errorCode;
        delete message.errorMessage;
      }
      thread.updatedAt = this.now();
      const finishedMessage = structuredClone(message);
      try {
        await this.repository.write(scope, next);
        this.cache.set(scopeKey, next);
      } catch (error) {
        this.warn(`写入对话线程失败：${describeError(error)}`);
        // 持久化失败时仍让内存状态与已广播的终态一致（保留已流式累积的内容）。
        if (this.cache.get(scopeKey) === cached) {
          const cachedThread = cached.threads.find((candidate) => candidate.id === threadId);
          const cachedMessage = cachedThread?.messages.find(
            (candidate) => candidate.id === messageId
          );
          if (cachedThread && cachedMessage) {
            cachedMessage.content = message.content;
            cachedMessage.status = message.status;
            if (message.errorCode === undefined) delete cachedMessage.errorCode;
            else cachedMessage.errorCode = message.errorCode;
            if (message.errorMessage === undefined) delete cachedMessage.errorMessage;
            else cachedMessage.errorMessage = message.errorMessage;
            cachedThread.updatedAt = thread.updatedAt;
          }
        }
      }
      return finishedMessage;
    });
    if (!finalMessage) return;
    this.emit({
      type: 'message-updated',
      mode: scope.mode,
      workspaceId: scope.workspaceId,
      threadId,
      message: finalMessage
    });
  }

  private emit(event: ChatStreamEvent): void {
    const sink = this.eventSink;
    if (!sink) return;
    try {
      sink(event);
    } catch (error) {
      this.warn(`推送对话流事件失败：${describeError(error)}`);
    }
  }

  private warn(warning: string): void {
    try {
      this.onWarning?.(warning);
    } catch {
      // 告警回调自身的错误不能影响对话流程。
    }
  }

  private async withScopeLock<T>(key: string, task: () => Promise<T>): Promise<T> {
    const previous = this.locks.get(key) ?? Promise.resolve();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const tail = previous.then(() => gate);
    this.locks.set(key, tail);
    await previous;
    try {
      return await task();
    } finally {
      release();
      if (this.locks.get(key) === tail) {
        this.locks.delete(key);
      }
    }
  }
}
