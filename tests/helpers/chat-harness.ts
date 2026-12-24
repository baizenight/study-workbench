import type {
  AgentRuntime,
  AgentRuntimeRequest,
  ChatModelResolver
} from '../../src/main/backend/agent-runtime';
import {
  createDefaultModeRegistry,
  type ModeRuntimeRegistry
} from '../../src/main/backend/mode-runtime';
import {
  CHAT_BASE_SYSTEM_PROMPT,
  type SystemPromptAssembler
} from '../../src/main/backend/system-prompt';
import type { ChatLibraryResolver } from '../../src/main/backend/reference-retrieval';
import { ChatService, type ChatServiceOptions } from '../../src/main/backend/chat-service';
import {
  FileThreadRepository,
  type FileThreadRepositoryOptions,
  type ThreadRepository
} from '../../src/main/backend/thread-repository';
import type {
  ChatScope,
  ChatSnapshot,
  ChatStreamEvent,
  ChatThreadState
} from '../../src/shared/chat';
import type { Mode } from '../../src/shared/domain';
import type { Preset } from '../../src/shared/presets';

export const EXAM_SCOPE: ChatScope = { mode: 'exam', workspaceId: 'ws-1' };
export const EXPLORATION_SCOPE: ChatScope = { mode: 'exploration', workspaceId: 'ws-2' };

export interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T | PromiseLike<T>) => void;
  reject: (reason?: unknown) => void;
}

export function deferred<T = void>(): Deferred<T> {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

export function createAbortError(): Error {
  const error = new Error('已取消生成');
  error.name = 'AbortError';
  return error;
}

export function scopeKey(scope: ChatScope): string {
  return `${scope.mode}:${scope.workspaceId}`;
}

export function createIdGenerator(prefix = 'id'): () => string {
  let counter = 0;
  return () => `${prefix}_${(counter += 1)}`;
}

export function createClock(startIso = '2026-12-22T00:00:00.000Z'): () => string {
  const base = Date.parse(startIso);
  let tick = 0;
  return () => {
    tick += 1;
    return new Date(base + tick * 1000).toISOString();
  };
}

type StreamQueueItem =
  | { kind: 'chunk'; delta: string }
  | { kind: 'end' }
  | { kind: 'error'; error: unknown };

/**
 * 单次受控运行时的流式调用：测试通过 push/finish/fail 精确决定每个块何时到达，
 * 不依赖计时器或轮询；收到中止信号时唤醒等待中的迭代器并抛出 AbortError。
 */
export class ControlledStreamCall {
  readonly request: AgentRuntimeRequest;
  readonly done: Promise<void>;
  private readonly resolveDone: () => void;
  private readonly handleAbort: () => void;
  private readonly queue: StreamQueueItem[] = [];
  private waiter: { resolve: (item: StreamQueueItem) => void; reject: (error: unknown) => void } | null =
    null;
  private closed = false;

  constructor(request: AgentRuntimeRequest) {
    this.request = request;
    let resolveDone!: () => void;
    this.done = new Promise<void>((resolve) => {
      resolveDone = resolve;
    });
    this.resolveDone = resolveDone;
    this.handleAbort = () => {
      const waiter = this.waiter;
      this.waiter = null;
      if (waiter) {
        waiter.reject(createAbortError());
      }
    };
    request.signal.addEventListener('abort', this.handleAbort, { once: true });
  }

  push(delta: string): void {
    if (this.closed || this.request.signal.aborted) return;
    this.enqueue({ kind: 'chunk', delta });
  }

  finish(): void {
    if (this.closed) return;
    this.closed = true;
    if (this.request.signal.aborted) return;
    this.enqueue({ kind: 'end' });
  }

  fail(error: unknown): void {
    if (this.closed) return;
    this.closed = true;
    if (this.request.signal.aborted) return;
    this.enqueue({ kind: 'error', error });
  }

  private enqueue(item: StreamQueueItem): void {
    if (this.waiter) {
      const waiter = this.waiter;
      this.waiter = null;
      waiter.resolve(item);
    } else {
      this.queue.push(item);
    }
  }

  private nextItem(): Promise<StreamQueueItem> {
    if (this.request.signal.aborted) {
      return Promise.reject(createAbortError());
    }
    const item = this.queue.shift();
    if (item) {
      return Promise.resolve(item);
    }
    if (this.waiter) {
      return Promise.reject(new Error('同一运行时调用不支持并发读取'));
    }
    return new Promise<StreamQueueItem>((resolve, reject) => {
      if (this.request.signal.aborted) {
        reject(createAbortError());
        return;
      }
      this.waiter = { resolve, reject };
    });
  }

  async *iterate(): AsyncGenerator<string, void, undefined> {
    try {
      while (true) {
        if (this.request.signal.aborted) {
          throw createAbortError();
        }
        const item = await this.nextItem();
        if (item.kind === 'end') return;
        if (item.kind === 'error') throw item.error;
        if (this.request.signal.aborted) {
          throw createAbortError();
        }
        yield item.delta;
      }
    } finally {
      this.request.signal.removeEventListener('abort', this.handleAbort);
      this.queue.length = 0;
      if (this.waiter) {
        const waiter = this.waiter;
        this.waiter = null;
        waiter.reject(createAbortError());
      }
      this.resolveDone();
    }
  }
}

export class ControllableRuntime implements AgentRuntime {
  readonly requests: AgentRuntimeRequest[] = [];
  private readonly callList: ControlledStreamCall[] = [];
  private readonly waiters: Array<{
    index: number;
    resolve: (call: ControlledStreamCall) => void;
  }> = [];

  get calls(): readonly ControlledStreamCall[] {
    return this.callList;
  }

  stream(request: AgentRuntimeRequest): AsyncIterable<string> {
    const call = new ControlledStreamCall(request);
    this.callList.push(call);
    this.requests.push(request);
    this.resolveWaiters();
    return call.iterate();
  }

  waitForCall(index = 0, timeoutMs = 2000): Promise<ControlledStreamCall> {
    const existing = this.callList[index];
    if (existing) {
      return Promise.resolve(existing);
    }
    return new Promise<ControlledStreamCall>((resolve, reject) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const entry = {
        index,
        resolve: (call: ControlledStreamCall) => {
          if (timer !== undefined) clearTimeout(timer);
          resolve(call);
        }
      };
      const remove = (): void => {
        const position = this.waiters.indexOf(entry);
        if (position !== -1) this.waiters.splice(position, 1);
      };
      timer = setTimeout(() => {
        remove();
        reject(
          new Error(
            `等待运行时第 ${index + 1} 次调用超时（已调用 ${this.callList.length} 次）`
          )
        );
      }, timeoutMs);
      timer.unref?.();
      this.waiters.push(entry);
    });
  }

  private resolveWaiters(): void {
    for (let i = this.waiters.length - 1; i >= 0; i -= 1) {
      const waiter = this.waiters[i]!;
      const call = this.callList[waiter.index];
      if (call) {
        this.waiters.splice(i, 1);
        waiter.resolve(call);
      }
    }
  }
}

export function createControllableRuntime(): ControllableRuntime {
  return new ControllableRuntime();
}

export interface WaitForOptions {
  timeoutMs?: number;
  description?: string;
}

export type WaitForArg = WaitForOptions | number;

const DEFAULT_WAIT_TIMEOUT_MS = 3000;

function normalizeWaitOptions(options: WaitForArg | undefined): WaitForOptions {
  if (typeof options === 'number') {
    return { timeoutMs: options };
  }
  return options ?? {};
}

interface ConditionWaiter {
  evaluate: () => boolean;
  onMatched: () => void;
  cleanup: () => void;
}

function truncate(text: string, maxLength = 40): string {
  return text.length > maxLength ? `${text.slice(0, maxLength)}…` : text;
}

function formatEvent(event: ChatStreamEvent): string {
  const scope = `${event.mode}:${event.workspaceId}/${event.threadId}`;
  if (event.type === 'message-delta') {
    return `delta(${scope}/${event.messageId},"${truncate(event.delta)}")`;
  }
  return `updated(${scope}/${event.message.id}:${event.message.status},"${truncate(event.message.content)}")`;
}

function formatEvents(events: readonly ChatStreamEvent[]): string {
  return events.length === 0 ? '无' : events.map(formatEvent).join(', ');
}

export class EventRecorder {
  readonly events: ChatStreamEvent[] = [];
  private readonly waiters = new Set<ConditionWaiter>();

  push(event: ChatStreamEvent): void {
    this.events.push(event);
    for (const waiter of [...this.waiters]) {
      if (!this.waiters.has(waiter)) continue;
      if (!waiter.evaluate()) continue;
      this.waiters.delete(waiter);
      waiter.cleanup();
      waiter.onMatched();
    }
  }

  waitFor(
    predicate: (event: ChatStreamEvent) => boolean,
    options: WaitForArg = {}
  ): Promise<ChatStreamEvent> {
    const existing = this.events.find(predicate);
    if (existing) {
      return Promise.resolve(existing);
    }
    const normalized = normalizeWaitOptions(options);
    return new Promise<ChatStreamEvent>((resolve, reject) => {
      this.addWaiter(
        () => this.events.some(predicate),
        () => {
          const matched = this.events.find(predicate);
          if (matched) resolve(matched);
        },
        (error) => reject(error),
        normalized.description ?? '匹配事件',
        normalized
      );
    });
  }

  waitUntil(
    predicate: (events: readonly ChatStreamEvent[]) => boolean,
    options: WaitForArg = {}
  ): Promise<void> {
    if (predicate(this.events)) {
      return Promise.resolve();
    }
    const normalized = normalizeWaitOptions(options);
    return new Promise<void>((resolve, reject) => {
      this.addWaiter(
        () => predicate(this.events),
        () => resolve(),
        (error) => reject(error),
        normalized.description ?? '条件满足',
        normalized
      );
    });
  }

  private addWaiter(
    evaluate: () => boolean,
    onMatched: () => void,
    onTimeout: (error: Error) => void,
    label: string,
    options: WaitForOptions
  ): void {
    const timeoutMs = options.timeoutMs ?? DEFAULT_WAIT_TIMEOUT_MS;
    const waiter: ConditionWaiter = {
      evaluate,
      onMatched,
      cleanup: () => {
        clearTimeout(timer);
      }
    };
    const timer = setTimeout(() => {
      if (!this.waiters.delete(waiter)) return;
      waiter.cleanup();
      onTimeout(
        new Error(`等待${label}超时（${timeoutMs}ms）；已记录事件：${formatEvents(this.events)}`)
      );
    }, timeoutMs);
    timer.unref?.();
    this.waiters.add(waiter);
  }
}

export function createEventRecorder(): EventRecorder {
  return new EventRecorder();
}

export function updatedEvents(
  events: readonly ChatStreamEvent[]
): Array<Extract<ChatStreamEvent, { type: 'message-updated' }>> {
  return events.filter(
    (event): event is Extract<ChatStreamEvent, { type: 'message-updated' }> =>
      event.type === 'message-updated'
  );
}

export function deltaEvents(
  events: readonly ChatStreamEvent[]
): Array<Extract<ChatStreamEvent, { type: 'message-delta' }>> {
  return events.filter(
    (event): event is Extract<ChatStreamEvent, { type: 'message-delta' }> =>
      event.type === 'message-delta'
  );
}

export interface RepositoryWriteRecord {
  scope: ChatScope;
  state: ChatThreadState;
}

export interface BeforeWriteInfo {
  scope: ChatScope;
  state: ChatThreadState;
  attempt: number;
}

export type BeforeWriteHook = (info: BeforeWriteInfo) => void | Promise<void>;

export class MemoryThreadRepository implements ThreadRepository {
  readonly reads: ChatScope[] = [];
  readonly writes: RepositoryWriteRecord[] = [];
  readonly writeAttempts: RepositoryWriteRecord[] = [];
  failWrites = false;
  failNextWrite = false;
  failureMessage = '磁盘写入失败';
  beforeWrite?: BeforeWriteHook;
  private readonly data = new Map<string, ChatThreadState>();

  seed(scope: ChatScope, state: ChatThreadState): void {
    this.data.set(scopeKey(scope), structuredClone(state));
  }

  getPersistedState(scope: ChatScope): ChatThreadState {
    const state = this.data.get(scopeKey(scope));
    return state ? structuredClone(state) : { threads: [], activeThreadId: null };
  }

  hasPersistedScope(scope: ChatScope): boolean {
    return this.data.has(scopeKey(scope));
  }

  get writeCount(): number {
    return this.writes.length;
  }

  get writeAttemptCount(): number {
    return this.writeAttempts.length;
  }

  async read(scope: ChatScope): Promise<ChatThreadState> {
    this.reads.push({ ...scope });
    return this.getPersistedState(scope);
  }

  async write(scope: ChatScope, state: ChatThreadState): Promise<void> {
    const scopeCopy = { ...scope };
    const attempt = this.writeAttempts.length + 1;
    this.writeAttempts.push({ scope: scopeCopy, state: structuredClone(state) });
    if (this.beforeWrite) {
      await this.beforeWrite({
        scope: { ...scope },
        state: structuredClone(state),
        attempt
      });
    }
    if (this.failWrites || this.failNextWrite) {
      if (this.failNextWrite) this.failNextWrite = false;
      throw new Error(this.failureMessage);
    }
    const persisted = structuredClone(state);
    this.writes.push({ scope: scopeCopy, state: structuredClone(persisted) });
    this.data.set(scopeKey(scope), persisted);
  }
}

export type ResolveWorkspace = (mode: Mode, workspaceId: string) => Promise<boolean> | boolean;

export interface CoreHarnessOptions {
  runtime?: ControllableRuntime;
  /** 模式运行时注册表；省略时使用生产默认（备考可用、探索模式对话关闭）。 */
  modes?: ModeRuntimeRegistry<Mode>;
  /** 仅用于需要验证多模式对话隔离的测试：同时为探索模式开放同一测试执行器。 */
  explorationChat?: boolean;
  resolveWorkspace?: ResolveWorkspace;
  resolveModel?: ChatModelResolver;
  hasModelConfig?: (configId: string) => Promise<boolean> | boolean;
  resolvePreset?: (presetId: string) => Promise<Preset | null> | Preset | null;
  resolveLibrary?: ChatLibraryResolver;
  systemPromptAssembler?: SystemPromptAssembler;
  artifactStore?: ChatServiceOptions['artifactStore'];
  makeId?: () => string;
  now?: () => string;
  onStreamEvent?: (event: ChatStreamEvent) => void;
  onWarning?: (warning: string) => void;
  scope?: ChatScope;
}

export interface ChatHarnessOptions extends CoreHarnessOptions {
  repository?: MemoryThreadRepository;
}

export interface FileChatHarnessOptions extends CoreHarnessOptions {
  repositoryOptions?: Omit<FileThreadRepositoryOptions, 'dataRoot'>;
}

interface HarnessContext {
  events: EventRecorder;
  warnings: string[];
  resolveWorkspaceCalls: Array<{ mode: Mode; workspaceId: string }>;
  runtime: ControllableRuntime;
  modes: ModeRuntimeRegistry<Mode>;
  scope: ChatScope;
  makeId: () => string;
  now: () => string;
  resolveWorkspace?: ResolveWorkspace;
  resolveModel?: ChatModelResolver;
  hasModelConfig?: (configId: string) => Promise<boolean> | boolean;
  resolvePreset?: (presetId: string) => Promise<Preset | null> | Preset | null;
  resolveLibrary?: ChatLibraryResolver;
  systemPromptAssembler?: SystemPromptAssembler;
  artifactStore?: ChatServiceOptions['artifactStore'];
  onStreamEvent?: (event: ChatStreamEvent) => void;
  onWarning?: (warning: string) => void;
}

function createHarnessModes(
  runtime: AgentRuntime,
  options: CoreHarnessOptions
): ModeRuntimeRegistry<Mode> {
  if (options.modes && options.explorationChat) {
    throw new Error('modes 与 explorationChat 不能同时指定');
  }
  if (options.modes) return options.modes;
  return createDefaultModeRegistry({
    examExecutor: runtime,
    ...(options.explorationChat
      ? {
          explorationChat: {
            executor: runtime,
            basePrompt: CHAT_BASE_SYSTEM_PROMPT
          }
        }
      : {})
  });
}

function createContext(options: CoreHarnessOptions): HarnessContext {
  const runtime = options.runtime ?? createControllableRuntime();
  return {
    events: createEventRecorder(),
    warnings: [],
    resolveWorkspaceCalls: [],
    runtime,
    modes: createHarnessModes(runtime, options),
    scope: options.scope ?? EXAM_SCOPE,
    makeId: options.makeId ?? createIdGenerator(),
    now: options.now ?? createClock(),
    resolveWorkspace: options.resolveWorkspace,
    resolveModel: options.resolveModel,
    hasModelConfig: options.hasModelConfig,
    resolvePreset: options.resolvePreset,
    resolveLibrary: options.resolveLibrary,
    systemPromptAssembler: options.systemPromptAssembler,
    artifactStore: options.artifactStore,
    onStreamEvent: options.onStreamEvent,
    onWarning: options.onWarning
  };
}

function createServiceFor(repository: ThreadRepository, context: HarnessContext): ChatService {
  return new ChatService({
    repository,
    modes: context.modes,
    resolveWorkspace: (mode, workspaceId) => {
      context.resolveWorkspaceCalls.push({ mode, workspaceId });
      return context.resolveWorkspace ? context.resolveWorkspace(mode, workspaceId) : true;
    },
    makeId: context.makeId,
    now: context.now,
    ...(context.resolveModel ? { resolveModel: context.resolveModel } : {}),
    ...(context.hasModelConfig ? { hasModelConfig: context.hasModelConfig } : {}),
    ...(context.resolvePreset ? { resolvePreset: context.resolvePreset } : {}),
    ...(context.resolveLibrary ? { resolveLibrary: context.resolveLibrary } : {}),
    ...(context.systemPromptAssembler
      ? { systemPromptAssembler: context.systemPromptAssembler }
      : {}),
    ...(context.artifactStore ? { artifactStore: context.artifactStore } : {}),
    onStreamEvent: (event) => {
      context.events.push(event);
      context.onStreamEvent?.(event);
    },
    onWarning: (warning) => {
      context.warnings.push(warning);
      context.onWarning?.(warning);
    }
  });
}

export interface ChatHarness<TRepository extends ThreadRepository = MemoryThreadRepository> {
  readonly scope: ChatScope;
  readonly service: ChatService;
  readonly repository: TRepository;
  readonly runtime: ControllableRuntime;
  readonly events: EventRecorder;
  readonly warnings: string[];
  readonly resolveWorkspaceCalls: Array<{ mode: Mode; workspaceId: string }>;
  getSnapshot(scope?: ChatScope): Promise<ChatSnapshot>;
  storedState(scope?: ChatScope): Promise<ChatThreadState>;
  restart(): Promise<ChatService>;
  dispose(): Promise<void>;
}

const activeHarnesses = new Set<{ dispose(): Promise<void> }>();

export function createChatHarness(options: ChatHarnessOptions = {}): ChatHarness {
  const repository = options.repository ?? new MemoryThreadRepository();
  const context = createContext(options);
  let service = createServiceFor(repository, context);
  let disposed = false;

  const harness: ChatHarness = {
    scope: context.scope,
    repository,
    runtime: context.runtime,
    events: context.events,
    warnings: context.warnings,
    resolveWorkspaceCalls: context.resolveWorkspaceCalls,
    get service() {
      return service;
    },
    getSnapshot: (scope) => service.getSnapshot(scope ?? context.scope),
    storedState: (scope) => Promise.resolve(repository.getPersistedState(scope ?? context.scope)),
    restart: async () => {
      await service.dispose();
      service = createServiceFor(repository, context);
      return service;
    },
    dispose: async () => {
      if (disposed) return;
      disposed = true;
      activeHarnesses.delete(harness);
      await service.dispose();
    }
  };
  activeHarnesses.add(harness);
  return harness;
}

export function createFileChatHarness(
  dataRoot: string,
  options: FileChatHarnessOptions = {}
): ChatHarness<FileThreadRepository> {
  const context = createContext(options);
  const createRepository = (): FileThreadRepository =>
    new FileThreadRepository({ dataRoot, ...options.repositoryOptions });
  let repository = createRepository();
  let service = createServiceFor(repository, context);
  let disposed = false;

  const harness: ChatHarness<FileThreadRepository> = {
    scope: context.scope,
    get repository() {
      return repository;
    },
    runtime: context.runtime,
    events: context.events,
    warnings: context.warnings,
    resolveWorkspaceCalls: context.resolveWorkspaceCalls,
    get service() {
      return service;
    },
    getSnapshot: (scope) => service.getSnapshot(scope ?? context.scope),
    storedState: (scope) => repository.read(scope ?? context.scope),
    restart: async () => {
      await service.dispose();
      repository = createRepository();
      service = createServiceFor(repository, context);
      return service;
    },
    dispose: async () => {
      if (disposed) return;
      disposed = true;
      activeHarnesses.delete(harness);
      await service.dispose();
    }
  };
  activeHarnesses.add(harness);
  return harness;
}

/** 供各测试文件的 afterEach 清理所有未手动释放的 harness 活动运行。 */
export async function disposeActiveChatHarnesses(): Promise<void> {
  const harnesses = [...activeHarnesses];
  await Promise.all(
    harnesses.map(async (harness) => {
      try {
        await harness.dispose();
      } catch {
        // 清理阶段不掩盖测试断言失败；dispose 自身应为幂等且不抛。
      }
    })
  );
}
