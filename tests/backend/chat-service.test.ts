import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  AgentRuntimeError,
  type AgentRuntime,
  type AgentRuntimeRequest
} from '../../src/main/backend/agent-runtime';
import { ChatService } from '../../src/main/backend/chat-service';
import type { ThreadRepository } from '../../src/main/backend/thread-repository';
import {
  DEFAULT_THREAD_TITLE,
  MAX_CHAT_MESSAGE_LENGTH,
  MAX_THREAD_TITLE_LENGTH,
  chatErrorMessage,
  type ChatMessage,
  type ChatScope,
  type ChatSnapshot,
  type ChatStreamEvent,
  type ChatThread,
  type ChatThreadState
} from '../../src/shared/chat';
import type { Mode } from '../../src/shared/domain';

const EXAM_SCOPE: ChatScope = { mode: 'exam', workspaceId: 'ws-1' };

function scopeKey(scope: ChatScope): string {
  return `${scope.mode}:${scope.workspaceId}`;
}

class MemoryThreadRepository implements ThreadRepository {
  readonly data = new Map<string, ChatThreadState>();
  readonly reads: ChatScope[] = [];
  readonly writes: Array<{ scope: ChatScope; state: ChatThreadState }> = [];
  failWrites = false;
  failNextWrite = false;

  seed(scope: ChatScope, state: ChatThreadState): void {
    this.data.set(scopeKey(scope), structuredClone(state));
  }

  async read(scope: ChatScope): Promise<ChatThreadState> {
    this.reads.push({ ...scope });
    const state = this.data.get(scopeKey(scope));
    return state ? structuredClone(state) : { threads: [], activeThreadId: null };
  }

  async write(scope: ChatScope, state: ChatThreadState): Promise<void> {
    if (this.failWrites || this.failNextWrite) {
      this.failNextWrite = false;
      throw new Error('磁盘写入失败');
    }
    this.writes.push({ scope: { ...scope }, state: structuredClone(state) });
    this.data.set(scopeKey(scope), structuredClone(state));
  }
}

type RuntimeHandler = (request: AgentRuntimeRequest) => AsyncIterable<string>;

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T | PromiseLike<T>) => void;
}

function deferred<T = void>(): Deferred<T> {
  let resolve!: (value: T | PromiseLike<T>) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

function createAbortError(): Error {
  const error = new Error('操作已取消');
  error.name = 'AbortError';
  return error;
}

function waitForAbort(signal: AbortSignal): Promise<never> {
  return new Promise<never>((_resolve, reject) => {
    if (signal.aborted) {
      reject(createAbortError());
      return;
    }
    signal.addEventListener('abort', () => reject(createAbortError()), { once: true });
  });
}

function chunkedRuntime(chunks: readonly string[]): RuntimeHandler {
  return (request) =>
    (async function* () {
      for (const chunk of chunks) {
        await Promise.resolve();
        if (request.signal.aborted) throw createAbortError();
        yield chunk;
      }
    })();
}

function failingRuntime(error: unknown): RuntimeHandler {
  return () =>
    (async function* () {
      await Promise.resolve();
      throw error;
    })();
}

async function waitFor(predicate: () => boolean, message = '等待条件超时'): Promise<void> {
  const deadline = Date.now() + 2000;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error(message);
    await new Promise((resolve) => setTimeout(resolve, 1));
  }
}

interface HarnessOptions {
  runtime?: RuntimeHandler;
  resolveWorkspace?: (mode: Mode, workspaceId: string) => Promise<boolean> | boolean;
  repository?: MemoryThreadRepository;
  onStreamEvent?: (event: ChatStreamEvent) => void;
  onWarning?: (warning: string) => void;
  streamStartDelayMs?: number;
}

interface Harness {
  repository: MemoryThreadRepository;
  requests: AgentRuntimeRequest[];
  events: ChatStreamEvent[];
  warnings: string[];
  resolveWorkspaceCalls: Array<{ mode: Mode; workspaceId: string }>;
  service: ChatService;
}

const activeServices: ChatService[] = [];

afterEach(async () => {
  const services = activeServices.splice(0);
  await Promise.all(services.map((service) => service.dispose()));
});

function createHarness(options: HarnessOptions = {}): Harness {
  const repository = options.repository ?? new MemoryThreadRepository();
  const requests: AgentRuntimeRequest[] = [];
  const events: ChatStreamEvent[] = [];
  const warnings: string[] = [];
  const resolveWorkspaceCalls: Array<{ mode: Mode; workspaceId: string }> = [];
  let idCounter = 0;
  let clock = 0;
  const handler = options.runtime ?? chunkedRuntime(['你好', '，', '世界']);
  const runtime: AgentRuntime = {
    stream(request) {
      requests.push(request);
      return handler(request);
    }
  };
  const service = new ChatService({
    repository,
    runtime,
    resolveWorkspace: (mode, workspaceId) => {
      resolveWorkspaceCalls.push({ mode, workspaceId });
      return options.resolveWorkspace ? options.resolveWorkspace(mode, workspaceId) : true;
    },
    makeId: () => `id_${(idCounter += 1)}`,
    now: () => {
      clock += 1;
      return `2026-12-22T00:00:${String(clock).padStart(2, '0')}.000Z`;
    },
    onStreamEvent:
      options.onStreamEvent ??
      ((event) => {
        events.push(event);
      }),
    onWarning:
      options.onWarning ??
      ((warning) => {
        warnings.push(warning);
      }),
    streamStartDelayMs: options.streamStartDelayMs
  });
  activeServices.push(service);
  return { repository, requests, events, warnings, resolveWorkspaceCalls, service };
}

function updatedEvents(events: readonly ChatStreamEvent[]) {
  return events.filter(
    (event): event is Extract<ChatStreamEvent, { type: 'message-updated' }> =>
      event.type === 'message-updated'
  );
}

describe('ChatService 线程与消息核心', () => {
  it('getSnapshot 返回空状态且不写盘，校验工作区参数并调用 resolveWorkspace', async () => {
    const h = createHarness();
    const snapshot = await h.service.getSnapshot({ mode: 'exam', workspaceId: 'ws-1' });
    expect(snapshot).toEqual({
      mode: 'exam',
      workspaceId: 'ws-1',
      threads: [],
      activeThreadId: null
    });
    expect(h.repository.reads).toEqual([{ mode: 'exam', workspaceId: 'ws-1' }]);
    expect(h.repository.writes).toEqual([]);
    expect(h.resolveWorkspaceCalls).toEqual([{ mode: 'exam', workspaceId: 'ws-1' }]);

    await expect(h.service.getSnapshot(null)).rejects.toThrow('参数无效');
    await expect(h.service.getSnapshot('exam')).rejects.toThrow('参数无效');
    await expect(h.service.getSnapshot([])).rejects.toThrow('参数无效');
    await expect(h.service.getSnapshot({ mode: 'other', workspaceId: 'ws-1' })).rejects.toThrow(
      '工作区模式无效'
    );
    for (const bad of ['', ' ws-1', 'ws/1', 'a'.repeat(129), 42, null, undefined]) {
      await expect(
        h.service.getSnapshot({ mode: 'exam', workspaceId: bad })
      ).rejects.toThrow('工作区不存在');
    }
    expect(h.repository.reads).toHaveLength(1);
  });

  it('resolveWorkspace 返回 false 或异步判断不匹配时抛出 工作区不存在 且不读取仓库', async () => {
    const h = createHarness({
      resolveWorkspace: async (mode, workspaceId) => mode === 'exam' && workspaceId === 'ws-1'
    });
    await expect(h.service.getSnapshot({ mode: 'exam', workspaceId: 'ws-2' })).rejects.toThrow(
      '工作区不存在'
    );
    await expect(
      h.service.getSnapshot({ mode: 'exploration', workspaceId: 'ws-1' })
    ).rejects.toThrow('工作区不存在');
    expect(h.repository.reads).toEqual([]);
    expect(h.repository.writes).toEqual([]);
  });

  it('创建线程使用默认标题、裁剪标题、追加到末尾并持久化到对应作用域', async () => {
    const h = createHarness();
    const created = await h.service.createThread({ mode: 'exam', workspaceId: 'ws-1' });
    expect(created.mode).toBe('exam');
    expect(created.workspaceId).toBe('ws-1');
    expect(created.activeThreadId).toBe('id_1');
    expect(created.threads).toHaveLength(1);
    expect(created.threads[0]).toMatchObject({
      id: 'id_1',
      title: DEFAULT_THREAD_TITLE,
      messages: []
    });
    expect(created.threads[0]!.createdAt).toBe(created.threads[0]!.updatedAt);

    const second = await h.service.createThread({
      mode: 'exam',
      workspaceId: 'ws-1',
      title: '  数学复习  '
    });
    expect(second.threads.map((thread) => thread.id)).toEqual(['id_1', 'id_2']);
    expect(second.threads[1]!.title).toBe('数学复习');
    expect(second.activeThreadId).toBe('id_2');
    expect(h.repository.writes).toHaveLength(2);
    expect(h.repository.writes[1]!.scope).toEqual(EXAM_SCOPE);
    expect(h.repository.data.get('exam:ws-1')).toEqual({
      threads: second.threads,
      activeThreadId: 'id_2'
    });
  });

  it('创建/重命名/选择/删除线程校验标题与目标存在', async () => {
    const h = createHarness();
    await expect(h.service.createThread(null)).rejects.toThrow('参数无效');
    await expect(
      h.service.createThread({ mode: 'exam', workspaceId: 'ws-1', title: '   ' })
    ).rejects.toThrow('对话标题不能为空');
    await expect(
      h.service.createThread({ mode: 'exam', workspaceId: 'ws-1', title: 123 })
    ).rejects.toThrow('对话标题不能为空');
    await expect(
      h.service.createThread({
        mode: 'exam',
        workspaceId: 'ws-1',
        title: 'a'.repeat(MAX_THREAD_TITLE_LENGTH + 1)
      })
    ).rejects.toThrow('对话标题不能超过 60 个字符');
    expect(h.repository.writes).toEqual([]);

    const created = await h.service.createThread({ mode: 'exam', workspaceId: 'ws-1', title: '原题' });
    const firstId = created.activeThreadId!;

    await expect(
      h.service.renameThread({ mode: 'exam', workspaceId: 'ws-1', threadId: firstId, title: '  ' })
    ).rejects.toThrow('对话标题不能为空');
    await expect(
      h.service.renameThread({
        mode: 'exam',
        workspaceId: 'ws-1',
        threadId: firstId,
        title: 'a'.repeat(MAX_THREAD_TITLE_LENGTH + 1)
      })
    ).rejects.toThrow('对话标题不能超过 60 个字符');
    await expect(
      h.service.renameThread({ mode: 'exam', workspaceId: 'ws-1', threadId: 'missing', title: '新' })
    ).rejects.toThrow('对话线程不存在');
    await expect(
      h.service.renameThread({ mode: 'exam', workspaceId: 'ws-1', title: '新' })
    ).rejects.toThrow('对话线程不存在');
    await expect(
      h.service.renameThread({ mode: 'exam', workspaceId: 'ws-1', threadId: '   ', title: '新' })
    ).rejects.toThrow('对话线程不存在');
    await expect(
      h.service.selectThread({ mode: 'exam', workspaceId: 'ws-1', threadId: 'missing' })
    ).rejects.toThrow('对话线程不存在');
    await expect(
      h.service.deleteThread({ mode: 'exam', workspaceId: 'ws-1', threadId: 'missing' })
    ).rejects.toThrow('对话线程不存在');
    expect(h.repository.writes).toHaveLength(1);

    const renamed = await h.service.renameThread({
      mode: 'exam',
      workspaceId: 'ws-1',
      threadId: firstId,
      title: '  新标题  '
    });
    expect(renamed.threads[0]!.title).toBe('新标题');
    expect(renamed.threads[0]!.updatedAt > created.threads[0]!.updatedAt).toBe(true);
    expect(renamed.threads[0]!.createdAt).toBe(created.threads[0]!.createdAt);

    const second = await h.service.createThread({ mode: 'exam', workspaceId: 'ws-1', title: '第二' });
    const secondId = second.threads[1]!.id;
    expect(second.activeThreadId).toBe(secondId);

    const selected = await h.service.selectThread({
      mode: 'exam',
      workspaceId: 'ws-1',
      threadId: firstId
    });
    expect(selected.activeThreadId).toBe(firstId);
    expect(selected.threads[0]!.updatedAt).toBe(renamed.threads[0]!.updatedAt);

    const third = await h.service.createThread({ mode: 'exam', workspaceId: 'ws-1', title: '第三' });
    const thirdId = third.threads[2]!.id;

    const afterDeleteInactive = await h.service.deleteThread({
      mode: 'exam',
      workspaceId: 'ws-1',
      threadId: secondId
    });
    expect(afterDeleteInactive.threads.map((thread) => thread.id)).toEqual([firstId, thirdId]);
    expect(afterDeleteInactive.activeThreadId).toBe(thirdId);

    const afterDeleteActive = await h.service.deleteThread({
      mode: 'exam',
      workspaceId: 'ws-1',
      threadId: thirdId
    });
    expect(afterDeleteActive.threads.map((thread) => thread.id)).toEqual([firstId]);
    expect(afterDeleteActive.activeThreadId).toBe(firstId);

    const afterDeleteLast = await h.service.deleteThread({
      mode: 'exam',
      workspaceId: 'ws-1',
      threadId: firstId
    });
    expect(afterDeleteLast.threads).toEqual([]);
    expect(afterDeleteLast.activeThreadId).toBeNull();
  });

  it('读取时规范化无效 activeThreadId 且不写盘，后续变更才持久化规范化结果', async () => {
    const h = createHarness();
    const base = {
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
      messages: [] as ChatMessage[]
    };
    const first: ChatThread = { ...base, id: 't1', title: '旧对话' };
    const second: ChatThread = { ...base, id: 't2', title: '第二' };
    h.repository.seed(EXAM_SCOPE, { threads: [first, second], activeThreadId: 'ghost' });

    const snapshot = await h.service.getSnapshot(EXAM_SCOPE);
    expect(snapshot.activeThreadId).toBe('t1');
    expect(snapshot.threads.map((thread) => thread.id)).toEqual(['t1', 't2']);
    expect(h.repository.writes).toEqual([]);

    await h.service.getSnapshot(EXAM_SCOPE);
    expect(h.repository.reads).toHaveLength(1);
    expect(h.repository.writes).toEqual([]);

    const renamed = await h.service.renameThread({
      ...EXAM_SCOPE,
      threadId: 't2',
      title: '改名'
    });
    expect(renamed.activeThreadId).toBe('t1');
    expect(h.repository.writes).toHaveLength(1);
    expect(h.repository.writes[0]!.state.activeThreadId).toBe('t1');
  });

  it('加载空线程或 activeThreadId 为 null 的状态时规范化为 null 或首线程', async () => {
    const h = createHarness();
    h.repository.seed(EXAM_SCOPE, { threads: [], activeThreadId: 'ghost' });
    expect((await h.service.getSnapshot(EXAM_SCOPE)).activeThreadId).toBeNull();

    const h2 = createHarness();
    h2.repository.seed(EXAM_SCOPE, {
      threads: [
        {
          id: 'only',
          title: '唯一',
          createdAt: '2026-01-01T00:00:00.000Z',
          updatedAt: '2026-01-01T00:00:00.000Z',
          messages: []
        }
      ],
      activeThreadId: null
    });
    expect((await h2.service.getSnapshot(EXAM_SCOPE)).activeThreadId).toBe('only');
    expect(h2.repository.writes).toEqual([]);
  });

  it('线程状态按模式与工作区严格隔离，跨作用域线程不可见', async () => {
    const h = createHarness();
    const examA = await h.service.createThread({ mode: 'exam', workspaceId: 'ws-1', title: '备考A' });
    const examB = await h.service.createThread({ mode: 'exam', workspaceId: 'ws-2', title: '备考B' });
    const explorationA = await h.service.createThread({
      mode: 'exploration',
      workspaceId: 'ws-1',
      title: '探索A'
    });

    expect(examA.threads.map((thread) => thread.title)).toEqual(['备考A']);
    expect(examB.threads.map((thread) => thread.title)).toEqual(['备考B']);
    expect(explorationA.threads.map((thread) => thread.title)).toEqual(['探索A']);

    expect((await h.service.getSnapshot({ mode: 'exam', workspaceId: 'ws-2' })).threads).toHaveLength(1);
    expect((await h.service.getSnapshot({ mode: 'exploration', workspaceId: 'ws-2' })).threads).toEqual(
      []
    );
    expect(h.repository.writes.map((write) => scopeKey(write.scope))).toEqual([
      'exam:ws-1',
      'exam:ws-2',
      'exploration:ws-1'
    ]);

    await expect(
      h.service.selectThread({
        mode: 'exam',
        workspaceId: 'ws-2',
        threadId: examA.activeThreadId!
      })
    ).rejects.toThrow('对话线程不存在');
    await expect(
      h.service.renameThread({
        mode: 'exploration',
        workspaceId: 'ws-1',
        threadId: examA.activeThreadId!,
        title: '越权'
      })
    ).rejects.toThrow('对话线程不存在');

    const restricted = createHarness({
      resolveWorkspace: (mode, workspaceId) => mode === 'exam' && workspaceId === 'ws-1'
    });
    await restricted.service.createThread({ mode: 'exam', workspaceId: 'ws-1', title: '合法' });
    await expect(
      restricted.service.getSnapshot({ mode: 'exploration', workspaceId: 'ws-1' })
    ).rejects.toThrow('工作区不存在');
  });

  it('写入失败时拒绝且不污染内存缓存（创建、发送、选择、重命名、删除）', async () => {
    const h = createHarness();
    h.repository.failNextWrite = true;
    await expect(
      h.service.createThread({ mode: 'exam', workspaceId: 'ws-1', title: '失败' })
    ).rejects.toThrow('磁盘写入失败');
    expect(await h.service.getSnapshot(EXAM_SCOPE)).toEqual({
      mode: 'exam',
      workspaceId: 'ws-1',
      threads: [],
      activeThreadId: null
    });

    const created = await h.service.createThread({ mode: 'exam', workspaceId: 'ws-1', title: '成功' });
    const threadId = created.activeThreadId!;
    const second = await h.service.createThread({ mode: 'exam', workspaceId: 'ws-1', title: '第二' });
    const secondId = second.threads[1]!.id;
    const before = await h.service.getSnapshot(EXAM_SCOPE);

    h.repository.failNextWrite = true;
    await expect(
      h.service.sendMessage({
        mode: 'exam',
        workspaceId: 'ws-1',
        threadId,
        content: '失败的消息'
      })
    ).rejects.toThrow('磁盘写入失败');
    expect(await h.service.getSnapshot(EXAM_SCOPE)).toEqual(before);
    expect(h.requests).toHaveLength(0);
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(h.events).toEqual([]);

    h.repository.failNextWrite = true;
    await expect(
      h.service.selectThread({ mode: 'exam', workspaceId: 'ws-1', threadId })
    ).rejects.toThrow('磁盘写入失败');
    expect((await h.service.getSnapshot(EXAM_SCOPE)).activeThreadId).toBe(secondId);

    h.repository.failNextWrite = true;
    await expect(
      h.service.renameThread({ mode: 'exam', workspaceId: 'ws-1', threadId, title: '改名' })
    ).rejects.toThrow('磁盘写入失败');
    expect((await h.service.getSnapshot(EXAM_SCOPE)).threads[0]!.title).toBe('成功');

    h.repository.failNextWrite = true;
    await expect(
      h.service.deleteThread({ mode: 'exam', workspaceId: 'ws-1', threadId })
    ).rejects.toThrow('磁盘写入失败');
    expect((await h.service.getSnapshot(EXAM_SCOPE)).threads.map((thread) => thread.id)).toEqual([
      threadId,
      secondId
    ]);
  });

  it('sendMessage 先落盘用户与流式助手消息再返回快照，随后流式事件与最终持久化', async () => {
    const h = createHarness();
    const created = await h.service.createThread(EXAM_SCOPE);
    const threadId = created.activeThreadId!;

    const snapshot = await h.service.sendMessage({
      ...EXAM_SCOPE,
      threadId,
      content: '  你好，请讲解极限  '
    });
    const messages = snapshot.threads[0]!.messages;
    expect(messages).toHaveLength(2);
    const user = messages[0]!;
    const assistant = messages[1]!;
    expect(user).toMatchObject({
      role: 'user',
      content: '你好，请讲解极限',
      status: 'complete'
    });
    expect(assistant).toMatchObject({
      role: 'assistant',
      content: '',
      status: 'streaming',
      attempt: 1,
      replyToMessageId: user.id
    });
    expect(assistant.errorCode).toBeUndefined();
    expect(assistant.errorMessage).toBeUndefined();
    expect(snapshot.threads[0]!.updatedAt).toBe(assistant.createdAt);
    expect(h.repository.writes.at(-1)!.state.threads[0]!.messages[1]).toMatchObject({
      status: 'streaming',
      content: ''
    });
    expect(h.events).toEqual([]);

    await waitFor(() => h.events.some((event) => event.type === 'message-updated'));
    const deltas = h.events.filter(
      (event): event is Extract<ChatStreamEvent, { type: 'message-delta' }> =>
        event.type === 'message-delta'
    );
    expect(deltas.map((event) => event.delta)).toEqual(['你好', '，', '世界']);
    for (const event of deltas) {
      expect(event).toMatchObject({
        mode: 'exam',
        workspaceId: 'ws-1',
        threadId,
        messageId: assistant.id
      });
    }

    const finals = updatedEvents(h.events);
    expect(finals).toHaveLength(1);
    const final = finals[0]!;
    expect(final).toMatchObject({ mode: 'exam', workspaceId: 'ws-1', threadId });
    expect(final.message).toMatchObject({
      id: assistant.id,
      role: 'assistant',
      content: '你好，世界',
      status: 'complete',
      attempt: 1,
      replyToMessageId: user.id
    });
    expect(final.message.errorCode).toBeUndefined();
    expect(final.message.errorMessage).toBeUndefined();

    expect(h.requests).toHaveLength(1);
    expect(h.requests[0]).toMatchObject({
      threadId,
      attempt: 1,
      messages: [{ role: 'user', content: '你好，请讲解极限' }]
    });
    expect(h.requests[0]!.signal.aborted).toBe(false);

    const persisted = h.repository.writes.at(-1)!.state.threads[0]!;
    expect(persisted.messages[1]).toMatchObject({ content: '你好，世界', status: 'complete' });
    expect(persisted.updatedAt > snapshot.threads[0]!.updatedAt).toBe(true);
    const latest = await h.service.getSnapshot(EXAM_SCOPE);
    expect(latest.threads[0]!.messages[1]).toMatchObject({
      content: '你好，世界',
      status: 'complete'
    });
  });

  it('sendMessage 校验消息内容与线程，生成中拒绝重复发送且不落盘', async () => {
    const hold = deferred();
    const h = createHarness({
      runtime: (request) =>
        (async function* () {
          yield '第一段';
          await hold.promise;
          if (request.signal.aborted) throw createAbortError();
          yield '第二段';
        })()
    });
    const created = await h.service.createThread(EXAM_SCOPE);
    const threadId = created.activeThreadId!;

    for (const content of ['', '   ', 123, null, undefined]) {
      await expect(
        h.service.sendMessage({ ...EXAM_SCOPE, threadId, content })
      ).rejects.toThrow('消息不能为空');
    }
    await expect(
      h.service.sendMessage({
        ...EXAM_SCOPE,
        threadId,
        content: 'a'.repeat(MAX_CHAT_MESSAGE_LENGTH + 1)
      })
    ).rejects.toThrow('消息不能超过 20000 个字符');
    await expect(
      h.service.sendMessage({ ...EXAM_SCOPE, threadId: 'missing', content: '你好' })
    ).rejects.toThrow('对话线程不存在');
    expect(h.repository.writes).toHaveLength(1);
    expect(h.requests).toHaveLength(0);

    const first = await h.service.sendMessage({ ...EXAM_SCOPE, threadId, content: '第一条' });
    const assistantId = first.threads[0]!.messages[1]!.id;
    await waitFor(() => h.events.some((event) => event.type === 'message-delta'));
    const writesBefore = h.repository.writes.length;
    await expect(
      h.service.sendMessage({ ...EXAM_SCOPE, threadId, content: '第二条' })
    ).rejects.toThrow('当前对话正在生成回答，请先停止');
    expect(h.repository.writes).toHaveLength(writesBefore);
    expect((await h.service.getSnapshot(EXAM_SCOPE)).threads[0]!.messages).toHaveLength(2);
    expect(h.requests).toHaveLength(1);

    hold.resolve();
    await waitFor(() =>
      updatedEvents(h.events).some((event) => event.message.id === assistantId)
    );
    expect(updatedEvents(h.events)[0]!.message).toMatchObject({
      id: assistantId,
      status: 'complete',
      content: '第一段第二段'
    });
  });

  it('stopMessage 中止运行并保留部分回答，终态落盘，重复停止幂等', async () => {
    const h = createHarness({
      runtime: (request) =>
        (async function* () {
          yield '已生成的';
          yield '前半段';
          await waitForAbort(request.signal);
        })()
    });
    const created = await h.service.createThread(EXAM_SCOPE);
    const threadId = created.activeThreadId!;
    const sent = await h.service.sendMessage({ ...EXAM_SCOPE, threadId, content: '请开始' });
    const assistantId = sent.threads[0]!.messages[1]!.id;
    await waitFor(() => h.events.filter((event) => event.type === 'message-delta').length >= 2);

    const stopped = await h.service.stopMessage({ ...EXAM_SCOPE, threadId });
    expect(stopped.threads[0]!.messages[1]).toMatchObject({
      status: 'stopped',
      content: '已生成的前半段'
    });
    expect(h.requests[0]!.signal.aborted).toBe(true);

    const finalEvents = updatedEvents(h.events);
    expect(finalEvents).toHaveLength(1);
    expect(finalEvents[0]!.message).toMatchObject({
      id: assistantId,
      status: 'stopped',
      content: '已生成的前半段'
    });
    expect(h.repository.writes.at(-1)!.state.threads[0]!.messages[1]).toMatchObject({
      status: 'stopped',
      content: '已生成的前半段'
    });
    expect(h.events.filter((event) => event.type === 'message-delta')).toHaveLength(2);

    const writesAfterStop = h.repository.writes.length;
    const stoppedAgain = await h.service.stopMessage({ ...EXAM_SCOPE, threadId });
    expect(stoppedAgain.threads[0]!.messages[1]).toMatchObject({
      status: 'stopped',
      content: '已生成的前半段'
    });
    expect(h.repository.writes).toHaveLength(writesAfterStop);
    await expect(
      h.service.stopMessage({ ...EXAM_SCOPE, threadId: 'missing' })
    ).rejects.toThrow('对话线程不存在');
  });

  it('streamStartDelayMs 延迟启动运行时；延迟期间停止不会调用运行时', async () => {
    const h = createHarness({ streamStartDelayMs: 40 });
    const created = await h.service.createThread(EXAM_SCOPE);
    const threadId = created.activeThreadId!;
    const sent = await h.service.sendMessage({ ...EXAM_SCOPE, threadId, content: '延迟' });
    expect(sent.threads[0]!.messages[1]!.status).toBe('streaming');
    expect(h.requests).toHaveLength(0);

    const stopped = await h.service.stopMessage({ ...EXAM_SCOPE, threadId });
    expect(h.requests).toHaveLength(0);
    expect(stopped.threads[0]!.messages[1]).toMatchObject({ status: 'stopped', content: '' });
    expect(updatedEvents(h.events)).toHaveLength(1);
  });

  it('retryMessage 在停止后追加 attempt 2 的新助手消息并生成新回答，保留旧消息', async () => {
    const h = createHarness({
      runtime: (request) => {
        if (request.attempt === 1) {
          return (async function* () {
            yield '第一版片段';
            await waitForAbort(request.signal);
          })();
        }
        return (async function* () {
          yield '第二版';
          yield '完整回答';
        })();
      }
    });
    const created = await h.service.createThread(EXAM_SCOPE);
    const threadId = created.activeThreadId!;
    const sent = await h.service.sendMessage({ ...EXAM_SCOPE, threadId, content: '解释导数' });
    const userId = sent.threads[0]!.messages[0]!.id;
    const firstAssistantId = sent.threads[0]!.messages[1]!.id;
    await waitFor(() => h.events.some((event) => event.type === 'message-delta'));
    await h.service.stopMessage({ ...EXAM_SCOPE, threadId });
    const eventCountBeforeRetry = h.events.length;

    const retried = await h.service.retryMessage({
      ...EXAM_SCOPE,
      threadId,
      messageId: firstAssistantId
    });
    const messages = retried.threads[0]!.messages;
    expect(messages).toHaveLength(3);
    expect(messages[0]).toMatchObject({ id: userId, role: 'user', content: '解释导数' });
    expect(messages[1]).toMatchObject({
      id: firstAssistantId,
      role: 'assistant',
      status: 'stopped',
      content: '第一版片段',
      attempt: 1
    });
    const secondAssistant = messages[2]!;
    expect(secondAssistant).toMatchObject({
      role: 'assistant',
      content: '',
      status: 'streaming',
      attempt: 2,
      replyToMessageId: userId
    });
    expect(secondAssistant.id).not.toBe(firstAssistantId);

    await waitFor(() =>
      updatedEvents(h.events).some((event) => event.message.id === secondAssistant.id)
    );
    const finalEvent = updatedEvents(h.events).find(
      (event) => event.message.id === secondAssistant.id
    )!;
    expect(finalEvent.message).toMatchObject({
      status: 'complete',
      content: '第二版完整回答',
      attempt: 2
    });
    expect(h.requests).toHaveLength(2);
    expect(h.requests[1]).toMatchObject({ threadId, attempt: 2 });
    expect(h.requests[1]!.messages).toEqual([{ role: 'user', content: '解释导数' }]);
    expect(h.events.slice(eventCountBeforeRetry).some((event) => event.type === 'message-delta')).toBe(
      true
    );

    const latest = await h.service.getSnapshot(EXAM_SCOPE);
    expect(latest.threads[0]!.messages[1]).toMatchObject({
      status: 'stopped',
      content: '第一版片段'
    });
    expect(latest.threads[0]!.messages[2]).toMatchObject({
      status: 'complete',
      content: '第二版完整回答'
    });
  });

  it.each([
    {
      label: 'network',
      error: new AgentRuntimeError('network'),
      expectedMessage: chatErrorMessage('network')
    },
    {
      label: 'auth',
      error: new AgentRuntimeError('auth'),
      expectedMessage: chatErrorMessage('auth')
    },
    {
      label: 'model-not-found',
      error: new AgentRuntimeError('model-not-found'),
      expectedMessage: chatErrorMessage('model-not-found')
    },
    {
      label: 'custom-message',
      error: new AgentRuntimeError('network', '自定义网络提示'),
      expectedMessage: '自定义网络提示'
    }
  ])('运行时 $label 错误转为可读中文终态并可重试', async ({ error, expectedMessage }) => {
    const h = createHarness({
      runtime: (request) => {
        if (request.attempt === 1) return failingRuntime(error)(request);
        return (async function* () {
          yield '重试成功';
        })();
      }
    });
    const created = await h.service.createThread(EXAM_SCOPE);
    const threadId = created.activeThreadId!;
    const sent = await h.service.sendMessage({ ...EXAM_SCOPE, threadId, content: '会失败的问题' });
    const userId = sent.threads[0]!.messages[0]!.id;
    const failedAssistantId = sent.threads[0]!.messages[1]!.id;
    await waitFor(() => updatedEvents(h.events).length >= 1);
    const finalEvent = updatedEvents(h.events)[0]!;
    expect(finalEvent.message).toMatchObject({
      id: failedAssistantId,
      status: 'error',
      content: '',
      errorCode: error.code,
      errorMessage: expectedMessage
    });
    const failedSnapshot = await h.service.getSnapshot(EXAM_SCOPE);
    expect(failedSnapshot.threads[0]!.messages[1]).toMatchObject({
      status: 'error',
      errorCode: error.code,
      errorMessage: expectedMessage,
      content: ''
    });
    expect(h.repository.writes.at(-1)!.state.threads[0]!.messages[1]).toMatchObject({
      status: 'error',
      errorCode: error.code,
      errorMessage: expectedMessage
    });

    const retried = await h.service.retryMessage({
      ...EXAM_SCOPE,
      threadId,
      messageId: failedAssistantId
    });
    expect(retried.threads[0]!.messages).toHaveLength(3);
    const newAssistant = retried.threads[0]!.messages[2]!;
    expect(newAssistant).toMatchObject({
      status: 'streaming',
      attempt: 2,
      replyToMessageId: userId
    });
    await waitFor(() =>
      updatedEvents(h.events).some((event) => event.message.id === newAssistant.id)
    );
    const retriedFinal = updatedEvents(h.events).find(
      (event) => event.message.id === newAssistant.id
    )!;
    expect(retriedFinal.message).toMatchObject({
      status: 'complete',
      content: '重试成功',
      attempt: 2
    });
    expect(h.requests).toHaveLength(2);
    expect(h.requests[1]).toMatchObject({ threadId, attempt: 2 });
    expect(h.requests[1]!.messages).toEqual([{ role: 'user', content: '会失败的问题' }]);

    const latest = await h.service.getSnapshot(EXAM_SCOPE);
    expect(latest.threads[0]!.messages[1]).toMatchObject({
      status: 'error',
      errorCode: error.code,
      errorMessage: expectedMessage
    });
    expect(latest.threads[0]!.messages[2]).toMatchObject({
      status: 'complete',
      content: '重试成功',
      attempt: 2
    });
  });

  it('流式输出中途出错时保留已生成内容并标记错误；未知异常映射为 unknown', async () => {
    const h = createHarness({
      runtime: () =>
        (async function* () {
          yield '已经生成的';
          await Promise.resolve();
          throw new AgentRuntimeError('network');
        })()
    });
    const created = await h.service.createThread(EXAM_SCOPE);
    const threadId = created.activeThreadId!;
    const sent = await h.service.sendMessage({ ...EXAM_SCOPE, threadId, content: '中途出错' });
    const assistantId = sent.threads[0]!.messages[1]!.id;
    await waitFor(() => updatedEvents(h.events).length >= 1);
    expect(updatedEvents(h.events)[0]!.message).toMatchObject({
      id: assistantId,
      status: 'error',
      content: '已经生成的',
      errorCode: 'network',
      errorMessage: chatErrorMessage('network')
    });
    const persisted = h.repository.writes.at(-1)!.state.threads[0]!.messages[1]!;
    expect(persisted).toMatchObject({
      status: 'error',
      content: '已经生成的',
      errorCode: 'network',
      errorMessage: chatErrorMessage('network')
    });

    const h2 = createHarness({ runtime: failingRuntime(new Error('内部栈信息')) });
    const created2 = await h2.service.createThread(EXAM_SCOPE);
    const threadId2 = created2.activeThreadId!;
    await h2.service.sendMessage({ ...EXAM_SCOPE, threadId: threadId2, content: '未知异常' });
    await waitFor(() => updatedEvents(h2.events).length >= 1);
    const unknownEvent = updatedEvents(h2.events)[0]!;
    expect(unknownEvent.message).toMatchObject({
      status: 'error',
      content: '',
      errorCode: 'unknown',
      errorMessage: chatErrorMessage('unknown')
    });
    expect(unknownEvent.message.errorMessage).not.toContain('内部栈信息');

    const h3 = createHarness({ runtime: failingRuntime(createAbortError()) });
    const created3 = await h3.service.createThread(EXAM_SCOPE);
    const threadId3 = created3.activeThreadId!;
    const sent3 = await h3.service.sendMessage({ ...EXAM_SCOPE, threadId: threadId3, content: '中止' });
    await waitFor(() => updatedEvents(h3.events).length >= 1);
    const abortEvent = updatedEvents(h3.events)[0]!;
    expect(abortEvent.message).toMatchObject({
      id: sent3.threads[0]!.messages[1]!.id,
      status: 'stopped',
      content: ''
    });
    expect(abortEvent.message.errorCode).toBeUndefined();
    expect(abortEvent.message.errorMessage).toBeUndefined();
  });

  it('多次重试按目标消息 attempt 递增', async () => {
    const h = createHarness({
      runtime: (request) => {
        if (request.attempt < 3) return failingRuntime(new AgentRuntimeError('network'))(request);
        return (async function* () {
          yield '第三次成功';
        })();
      }
    });
    const created = await h.service.createThread(EXAM_SCOPE);
    const threadId = created.activeThreadId!;
    const sent = await h.service.sendMessage({ ...EXAM_SCOPE, threadId, content: '重试多次' });
    const firstErrorId = sent.threads[0]!.messages[1]!.id;
    await waitFor(() => updatedEvents(h.events).length >= 1);

    const second = await h.service.retryMessage({
      ...EXAM_SCOPE,
      threadId,
      messageId: firstErrorId
    });
    const secondErrorId = second.threads[0]!.messages[2]!.id;
    expect(second.threads[0]!.messages[2]).toMatchObject({ attempt: 2, status: 'streaming' });
    await waitFor(() => updatedEvents(h.events).length >= 2);
    expect(updatedEvents(h.events)[1]!.message).toMatchObject({
      id: secondErrorId,
      attempt: 2,
      status: 'error',
      errorCode: 'network'
    });

    const third = await h.service.retryMessage({
      ...EXAM_SCOPE,
      threadId,
      messageId: secondErrorId
    });
    expect(third.threads[0]!.messages).toHaveLength(4);
    expect(third.threads[0]!.messages[3]).toMatchObject({ attempt: 3, status: 'streaming' });
    await waitFor(() => updatedEvents(h.events).length >= 3);
    expect(updatedEvents(h.events)[2]!.message).toMatchObject({
      attempt: 3,
      status: 'complete',
      content: '第三次成功'
    });
    expect(h.requests.map((request) => request.attempt)).toEqual([1, 2, 3]);
    const latest = await h.service.getSnapshot(EXAM_SCOPE);
    expect(latest.threads[0]!.messages.map((message) => message.attempt)).toEqual([
      undefined,
      1,
      2,
      3
    ]);
  });

  it('retryMessage 校验目标消息状态、前置用户消息与活动运行', async () => {
    const hold = deferred();
    let callCount = 0;
    const h = createHarness({
      runtime: (request) => {
        callCount += 1;
        if (callCount === 1) {
          return (async function* () {
            yield '第一轮';
            await waitForAbort(request.signal);
          })();
        }
        if (callCount === 2) {
          return (async function* () {
            yield '第二轮';
            await hold.promise;
            if (request.signal.aborted) throw createAbortError();
            yield '完成';
          })();
        }
        return (async function* () {
          yield '重试回答';
        })();
      }
    });
    const created = await h.service.createThread(EXAM_SCOPE);
    const threadId = created.activeThreadId!;
    await expect(
      h.service.retryMessage({ ...EXAM_SCOPE, threadId, messageId: 'ghost' })
    ).rejects.toThrow('消息不存在');
    await expect(
      h.service.retryMessage({ ...EXAM_SCOPE, threadId: 'missing', messageId: 'm1' })
    ).rejects.toThrow('对话线程不存在');
    await expect(h.service.retryMessage(null)).rejects.toThrow('参数无效');

    const first = await h.service.sendMessage({ ...EXAM_SCOPE, threadId, content: '问题一' });
    const userId = first.threads[0]!.messages[0]!.id;
    const stoppedAssistantId = first.threads[0]!.messages[1]!.id;
    await waitFor(() => h.events.some((event) => event.type === 'message-delta'));
    await h.service.stopMessage({ ...EXAM_SCOPE, threadId });

    const writesBeforeInvalidRetry = h.repository.writes.length;
    await expect(
      h.service.retryMessage({ ...EXAM_SCOPE, threadId, messageId: userId })
    ).rejects.toThrow('该消息不可重试');
    await expect(
      h.service.retryMessage({ ...EXAM_SCOPE, threadId, messageId: 'ghost' })
    ).rejects.toThrow('消息不存在');
    await expect(
      h.service.retryMessage({ ...EXAM_SCOPE, threadId, messageId: '' })
    ).rejects.toThrow('消息不存在');
    expect(h.repository.writes).toHaveLength(writesBeforeInvalidRetry);

    const second = await h.service.sendMessage({ ...EXAM_SCOPE, threadId, content: '问题二' });
    const secondAssistantId = second.threads[0]!.messages[3]!.id;
    await waitFor(() =>
      h.events.some(
        (event) => event.type === 'message-delta' && event.messageId === secondAssistantId
      )
    );
    const writesBeforeActiveRetry = h.repository.writes.length;
    await expect(
      h.service.retryMessage({ ...EXAM_SCOPE, threadId, messageId: stoppedAssistantId })
    ).rejects.toThrow('当前对话正在生成回答，请先停止');
    expect(h.repository.writes).toHaveLength(writesBeforeActiveRetry);
    expect((await h.service.getSnapshot(EXAM_SCOPE)).threads[0]!.messages).toHaveLength(4);

    hold.resolve();
    await waitFor(() =>
      updatedEvents(h.events).some(
        (event) => event.message.id === secondAssistantId && event.message.status === 'complete'
      )
    );
    await expect(
      h.service.retryMessage({ ...EXAM_SCOPE, threadId, messageId: secondAssistantId })
    ).rejects.toThrow('该消息不可重试');

    const retried = await h.service.retryMessage({
      ...EXAM_SCOPE,
      threadId,
      messageId: stoppedAssistantId
    });
    expect(retried.threads[0]!.messages).toHaveLength(5);
    expect(retried.threads[0]!.messages[4]).toMatchObject({
      status: 'streaming',
      attempt: 2,
      replyToMessageId: userId
    });
    await waitFor(() =>
      updatedEvents(h.events).some(
        (event) => event.message.id === retried.threads[0]!.messages[4]!.id
      )
    );
    const latest = await h.service.getSnapshot(EXAM_SCOPE);
    expect(latest.threads[0]!.messages[4]).toMatchObject({
      status: 'complete',
      content: '重试回答',
      attempt: 2
    });
  });

  it('retryMessage 在目标消息前没有用户消息时拒绝且不写盘', async () => {
    const h = createHarness();
    const timestamp = '2026-01-01T00:00:00.000Z';
    h.repository.seed(EXAM_SCOPE, {
      threads: [
        {
          id: 't1',
          title: '损坏',
          createdAt: timestamp,
          updatedAt: timestamp,
          messages: [
            {
              id: 'a1',
              role: 'assistant',
              content: '',
              status: 'error',
              createdAt: timestamp,
              attempt: 1,
              errorCode: 'network',
              errorMessage: chatErrorMessage('network')
            }
          ]
        }
      ],
      activeThreadId: 't1'
    });
    await expect(
      h.service.retryMessage({ ...EXAM_SCOPE, threadId: 't1', messageId: 'a1' })
    ).rejects.toThrow('找不到可重试的用户消息');
    expect(h.repository.writes).toEqual([]);
  });

  it('deleteThread 正在生成的线程时先中止并结算运行再删除，其他线程保留', async () => {
    const h = createHarness({
      runtime: (request) =>
        (async function* () {
          yield '部分';
          await waitForAbort(request.signal);
        })()
    });
    const first = await h.service.createThread({ mode: 'exam', workspaceId: 'ws-1', title: '保留' });
    const second = await h.service.createThread({ mode: 'exam', workspaceId: 'ws-1', title: '删除' });
    const firstId = first.threads[0]!.id;
    const secondId = second.threads[1]!.id;
    expect(second.activeThreadId).toBe(secondId);

    await h.service.sendMessage({ ...EXAM_SCOPE, threadId: secondId, content: '生成中删除' });
    await waitFor(() => h.events.some((event) => event.type === 'message-delta'));

    const afterDelete = await h.service.deleteThread({
      ...EXAM_SCOPE,
      threadId: secondId
    });
    expect(h.requests[0]!.signal.aborted).toBe(true);
    expect(afterDelete.threads.map((thread) => thread.id)).toEqual([firstId]);
    expect(afterDelete.activeThreadId).toBe(firstId);
    const stoppedEvent = updatedEvents(h.events)[0]!;
    expect(stoppedEvent.message).toMatchObject({ status: 'stopped', content: '部分' });
    expect(h.repository.writes.at(-1)!.state.threads.map((thread) => thread.id)).toEqual([firstId]);

    const afterDeleteInactive = await h.service.deleteThread({
      ...EXAM_SCOPE,
      threadId: firstId
    });
    expect(afterDeleteInactive.threads).toEqual([]);
    expect(afterDeleteInactive.activeThreadId).toBeNull();
  });

  it('dispose 中止所有活动与待启动运行并等待落盘，可重复调用', async () => {
    const h = createHarness({
      runtime: (request) =>
        (async function* () {
          yield '内容';
          await waitForAbort(request.signal);
        })()
    });
    const exam = await h.service.createThread({ mode: 'exam', workspaceId: 'ws-1', title: '备考' });
    const exploration = await h.service.createThread({
      mode: 'exploration',
      workspaceId: 'ws-2',
      title: '探索'
    });

    await h.service.sendMessage({
      mode: 'exam',
      workspaceId: 'ws-1',
      threadId: exam.activeThreadId!,
      content: '开始一'
    });
    await h.service.sendMessage({
      mode: 'exploration',
      workspaceId: 'ws-2',
      threadId: exploration.activeThreadId!,
      content: '开始二'
    });
    await waitFor(() => h.events.filter((event) => event.type === 'message-delta').length >= 2);
    expect(h.requests).toHaveLength(2);

    await h.service.dispose();
    expect(h.requests.every((request) => request.signal.aborted)).toBe(true);
    expect(updatedEvents(h.events)).toHaveLength(2);
    const examSnapshot = await h.service.getSnapshot({ mode: 'exam', workspaceId: 'ws-1' });
    expect(examSnapshot.threads[0]!.messages[1]).toMatchObject({
      status: 'stopped',
      content: '内容'
    });
    const explorationSnapshot = await h.service.getSnapshot({
      mode: 'exploration',
      workspaceId: 'ws-2'
    });
    expect(explorationSnapshot.threads[0]!.messages[1]).toMatchObject({
      status: 'stopped',
      content: '内容'
    });
    expect(h.events.map((event) => `${event.mode}:${event.workspaceId}`)).toEqual([
      'exam:ws-1',
      'exploration:ws-2',
      'exam:ws-1',
      'exploration:ws-2'
    ]);

    const writesAfterDispose = h.repository.writes.length;
    await h.service.dispose();
    expect(h.repository.writes).toHaveLength(writesAfterDispose);

    const pending = createHarness({ streamStartDelayMs: 40 });
    const created = await pending.service.createThread(EXAM_SCOPE);
    await pending.service.sendMessage({
      ...EXAM_SCOPE,
      threadId: created.activeThreadId!,
      content: '尚未启动'
    });
    await pending.service.dispose();
    expect(pending.requests).toHaveLength(0);
    expect(
      (await pending.service.getSnapshot(EXAM_SCOPE)).threads[0]!.messages[1]
    ).toMatchObject({ status: 'stopped', content: '' });
  });

  it('事件回调抛错不会中断运行并触发 onWarning，终态仍完成', async () => {
    const received: ChatStreamEvent[] = [];
    const onWarning = vi.fn();
    const h = createHarness({
      onStreamEvent: (event) => {
        received.push(event);
        throw new Error('渲染进程已关闭');
      },
      onWarning
    });
    const created = await h.service.createThread(EXAM_SCOPE);
    const threadId = created.activeThreadId!;
    await h.service.sendMessage({ ...EXAM_SCOPE, threadId, content: '你好' });
    await waitFor(
      () => h.repository.writes.at(-1)!.state.threads[0]!.messages[1]?.status === 'complete'
    );
    expect(received.at(-1)).toMatchObject({
      type: 'message-updated',
      message: { status: 'complete', content: '你好，世界' }
    });
    expect(onWarning).toHaveBeenCalled();
    expect((await h.service.getSnapshot(EXAM_SCOPE)).threads[0]!.messages[1]).toMatchObject({
      status: 'complete',
      content: '你好，世界'
    });
  });

  it('终态写盘失败时触发 onWarning，但仍广播 message-updated 并清理活动运行', async () => {
    const h = createHarness({
      runtime: () =>
        (async function* () {
          yield '答复';
          await Promise.resolve();
        })()
    });
    const created = await h.service.createThread(EXAM_SCOPE);
    const threadId = created.activeThreadId!;
    const sent = await h.service.sendMessage({ ...EXAM_SCOPE, threadId, content: '问题' });
    const assistantId = sent.threads[0]!.messages[1]!.id;
    h.repository.failWrites = true;
    await waitFor(() => updatedEvents(h.events).length >= 1);
    expect(updatedEvents(h.events)[0]!.message).toMatchObject({
      id: assistantId,
      status: 'complete',
      content: '答复'
    });
    expect(h.warnings.some((warning) => warning.includes('写入对话线程失败'))).toBe(true);

    const writesBefore = h.repository.writes.length;
    const snapshot = await h.service.stopMessage({ ...EXAM_SCOPE, threadId });
    expect(h.repository.writes).toHaveLength(writesBefore);
    expect(snapshot.threads[0]!.messages[1]!.content).toBe('答复');

    h.repository.failWrites = false;
    const next = await h.service.sendMessage({ ...EXAM_SCOPE, threadId, content: '继续' });
    expect(next.threads[0]!.messages).toHaveLength(4);
    await waitFor(() => updatedEvents(h.events).length >= 2);
    expect(updatedEvents(h.events)[1]!.message).toMatchObject({
      status: 'complete',
      content: '答复'
    });
  });

  it('覆盖事件出口 setEventSink 后旧回调不再收到事件', async () => {
    const h = createHarness();
    const replaced: ChatStreamEvent[] = [];
    h.service.setEventSink((event) => replaced.push(event));
    const created = await h.service.createThread(EXAM_SCOPE);
    await h.service.sendMessage({
      ...EXAM_SCOPE,
      threadId: created.activeThreadId!,
      content: '你好'
    });
    await waitFor(() => replaced.some((event) => event.type === 'message-updated'));
    expect(h.events).toEqual([]);
    expect(replaced.map((event) => event.type)).toEqual([
      'message-delta',
      'message-delta',
      'message-delta',
      'message-updated'
    ]);

    h.service.setEventSink(undefined);
    const second = await h.service.createThread({ mode: 'exam', workspaceId: 'ws-2' });
    await h.service.sendMessage({
      mode: 'exam',
      workspaceId: 'ws-2',
      threadId: second.activeThreadId!,
      content: '静默'
    });
    await waitFor(
      () =>
        h.repository.data.get('exam:ws-2')?.threads[0]?.messages[1]?.status === 'complete'
    );
    expect(replaced.some((event) => event.workspaceId === 'ws-2')).toBe(false);
  });
});
