import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  AgentRuntimeError,
  type AgentRuntime,
  type AgentRuntimeRequest
} from '../../src/main/backend/agent-runtime';
import { registerChatIpc } from '../../src/main/backend/chat-ipc';
import { ChatService } from '../../src/main/backend/chat-service';
import type { ThreadRepository } from '../../src/main/backend/thread-repository';
import {
  chatErrorMessage,
  type ChatScope,
  type ChatSnapshot,
  type ChatStreamEvent,
  type ChatThreadState
} from '../../src/shared/chat';
import { IPC_CHANNELS } from '../../src/shared/contract';
import { createFakeIpcMain } from '../helpers/fake-ipc';

const CHAT_CHANNELS = [
  IPC_CHANNELS.getChatSnapshot,
  IPC_CHANNELS.createChatThread,
  IPC_CHANNELS.renameChatThread,
  IPC_CHANNELS.deleteChatThread,
  IPC_CHANNELS.selectChatThread,
  IPC_CHANNELS.sendChatMessage,
  IPC_CHANNELS.stopChatMessage,
  IPC_CHANNELS.retryChatMessage
] as const;

const SCOPE = { mode: 'exam', workspaceId: 'ws-1' } as const;
const TRUST_ALL = { isTrustedSender: () => true };

function scopeKey(scope: ChatScope): string {
  return `${scope.mode}:${scope.workspaceId}`;
}

class MemoryThreadRepository implements ThreadRepository {
  readonly data = new Map<string, ChatThreadState>();
  readonly reads: ChatScope[] = [];
  readonly writes: Array<{ scope: ChatScope; state: ChatThreadState }> = [];

  async read(scope: ChatScope): Promise<ChatThreadState> {
    this.reads.push({ ...scope });
    const state = this.data.get(scopeKey(scope));
    return state ? structuredClone(state) : { threads: [], activeThreadId: null };
  }

  async write(scope: ChatScope, state: ChatThreadState): Promise<void> {
    this.writes.push({ scope: { ...scope }, state: structuredClone(state) });
    this.data.set(scopeKey(scope), structuredClone(state));
  }
}

type RuntimeHandler = (request: AgentRuntimeRequest) => AsyncIterable<string>;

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

interface ServiceOptions {
  runtime?: RuntimeHandler;
  onWarning?: (warning: string) => void;
}

interface ServiceHarness {
  service: ChatService;
  repository: MemoryThreadRepository;
  requests: AgentRuntimeRequest[];
  warnings: string[];
}

const activeServices: ChatService[] = [];

afterEach(async () => {
  const services = activeServices.splice(0);
  await Promise.all(services.map((service) => service.dispose()));
});

function createService(options: ServiceOptions = {}): ServiceHarness {
  const repository = new MemoryThreadRepository();
  const requests: AgentRuntimeRequest[] = [];
  const warnings: string[] = [];
  let idCounter = 0;
  let clock = 0;
  const handler = options.runtime ?? chunkedRuntime(['回答', '完成']);
  const runtime: AgentRuntime = {
    stream(request) {
      requests.push(request);
      return handler(request);
    }
  };
  // 不在此处传 onStreamEvent：事件出口由 registerChatIpc 的 sendEvent 注入。
  const service = new ChatService({
    repository,
    runtime,
    resolveWorkspace: () => true,
    makeId: () => `id_${(idCounter += 1)}`,
    now: () => {
      clock += 1;
      return `2026-12-22T00:00:${String(clock).padStart(2, '0')}.000Z`;
    },
    onWarning:
      options.onWarning ??
      ((warning) => {
        warnings.push(warning);
      })
  });
  activeServices.push(service);
  return { service, repository, requests, warnings };
}

function updatedEvents(events: readonly ChatStreamEvent[]) {
  return events.filter(
    (event): event is Extract<ChatStreamEvent, { type: 'message-updated' }> =>
      event.type === 'message-updated'
  );
}

function deltaEvents(events: readonly ChatStreamEvent[]) {
  return events.filter(
    (event): event is Extract<ChatStreamEvent, { type: 'message-delta' }> =>
      event.type === 'message-delta'
  );
}

describe('对话 IPC 注册与信任边界', () => {
  it('只注册 8 个对话通道，不注册任何非对话通道', () => {
    const { service } = createService();
    const { ipcMain, channels } = createFakeIpcMain();
    registerChatIpc(ipcMain, service, { ...TRUST_ALL, sendEvent: () => undefined });

    expect(channels).toHaveLength(CHAT_CHANNELS.length);
    expect([...channels].sort()).toEqual([...CHAT_CHANNELS].sort());
    expect(new Set(channels)).toEqual(new Set(CHAT_CHANNELS));
    for (const channel of Object.values(IPC_CHANNELS)) {
      if (!(CHAT_CHANNELS as readonly string[]).includes(channel)) {
        expect(channels).not.toContain(channel);
      }
    }
  });

  it('不受信任来源调用任何对话通道都被拒绝且不进入服务', async () => {
    const { service, repository } = createService();
    const { ipcMain, invoke } = createFakeIpcMain();
    const sendEvent = vi.fn();
    registerChatIpc(ipcMain, service, { isTrustedSender: () => false, sendEvent });

    for (const channel of CHAT_CHANNELS) {
      await expect(
        invoke(channel, {
          mode: 'exam',
          workspaceId: 'ws-1',
          threadId: 't1',
          content: '越权',
          title: '越权',
          messageId: 'm1'
        })
      ).rejects.toThrow('拒绝来自不受信任来源的请求');
    }
    expect(repository.reads).toEqual([]);
    expect(repository.writes).toEqual([]);
    expect(sendEvent).not.toHaveBeenCalled();
  });

  it('发送方守卫收到原始事件对象，仅信任事件的调用通过', async () => {
    const { service } = createService();
    const { ipcMain, invoke } = createFakeIpcMain();
    const seen: unknown[] = [];
    const trustedEvent = { senderFrame: { url: 'file:///app/index.html', parent: null } };
    const untrustedEvent = { senderFrame: { url: 'https://evil.example', parent: null } };
    registerChatIpc(ipcMain, service, {
      isTrustedSender: (event) => {
        seen.push(event);
        return event === trustedEvent;
      },
      sendEvent: () => undefined
    });

    await expect(
      invoke(IPC_CHANNELS.getChatSnapshot, SCOPE, untrustedEvent)
    ).rejects.toThrow('拒绝来自不受信任来源的请求');
    const snapshot = (await invoke(
      IPC_CHANNELS.getChatSnapshot,
      SCOPE,
      trustedEvent
    )) as ChatSnapshot;
    expect(seen).toEqual([untrustedEvent, trustedEvent]);
    expect(snapshot).toEqual({
      mode: 'exam',
      workspaceId: 'ws-1',
      threads: [],
      activeThreadId: null
    });
  });

  it('可信调用经全部对话通道操作服务，流式事件按 delta→message-updated 顺序经 sendEvent 发出', async () => {
    const { service, repository } = createService();
    const { ipcMain, invoke } = createFakeIpcMain();
    const sentEvents: ChatStreamEvent[] = [];
    registerChatIpc(ipcMain, service, {
      ...TRUST_ALL,
      sendEvent: (event) => sentEvents.push(event)
    });

    const initial = (await invoke(IPC_CHANNELS.getChatSnapshot, SCOPE)) as ChatSnapshot;
    expect(initial).toEqual({
      mode: 'exam',
      workspaceId: 'ws-1',
      threads: [],
      activeThreadId: null
    });

    const created = (await invoke(IPC_CHANNELS.createChatThread, {
      ...SCOPE,
      title: '  新对话  '
    })) as ChatSnapshot;
    expect(created.threads).toHaveLength(1);
    const threadId = created.activeThreadId!;
    expect(created.threads[0]).toMatchObject({ id: threadId, title: '新对话', messages: [] });

    const second = (await invoke(IPC_CHANNELS.createChatThread, {
      ...SCOPE,
      title: '第二个'
    })) as ChatSnapshot;
    const secondId = second.threads[1]!.id;
    expect(second.activeThreadId).toBe(secondId);

    const selected = (await invoke(IPC_CHANNELS.selectChatThread, {
      ...SCOPE,
      threadId
    })) as ChatSnapshot;
    expect(selected.activeThreadId).toBe(threadId);

    const renamed = (await invoke(IPC_CHANNELS.renameChatThread, {
      ...SCOPE,
      threadId,
      title: '数学问答'
    })) as ChatSnapshot;
    expect(renamed.threads[0]!.title).toBe('数学问答');

    const deleted = (await invoke(IPC_CHANNELS.deleteChatThread, {
      ...SCOPE,
      threadId: secondId
    })) as ChatSnapshot;
    expect(deleted.threads.map((thread) => thread.id)).toEqual([threadId]);
    expect(deleted.activeThreadId).toBe(threadId);

    const sending = (await invoke(IPC_CHANNELS.sendChatMessage, {
      ...SCOPE,
      threadId,
      content: '  请讲解  '
    })) as ChatSnapshot;
    const user = sending.threads[0]!.messages[0]!;
    const assistant = sending.threads[0]!.messages[1]!;
    expect(user).toMatchObject({ role: 'user', content: '请讲解', status: 'complete' });
    expect(assistant).toMatchObject({
      role: 'assistant',
      content: '',
      status: 'streaming',
      attempt: 1,
      replyToMessageId: user.id
    });
    // 快照先于流事件返回，事件由主进程稍后经固定事件通道推送。
    expect(sentEvents).toEqual([]);

    await waitFor(() => sentEvents.some((event) => event.type === 'message-updated'));
    expect(
      sentEvents.map((event) =>
        event.type === 'message-delta' ? event.delta : `<${event.message.status}>`
      )
    ).toEqual(['回答', '完成', '<complete>']);
    expect(
      sentEvents.every(
        (event) =>
          event.mode === 'exam' && event.workspaceId === 'ws-1' && event.threadId === threadId
      )
    ).toBe(true);
    for (const event of deltaEvents(sentEvents)) {
      expect(event.messageId).toBe(assistant.id);
    }
    const finalEvent = updatedEvents(sentEvents).at(-1)!;
    expect(finalEvent.message).toMatchObject({
      id: assistant.id,
      role: 'assistant',
      content: '回答完成',
      status: 'complete',
      attempt: 1,
      replyToMessageId: user.id
    });
    expect(repository.writes.at(-1)!.state.threads[0]!.messages[1]).toMatchObject({
      content: '回答完成',
      status: 'complete',
      attempt: 1
    });

    const finalSnapshot = (await invoke(
      IPC_CHANNELS.getChatSnapshot,
      SCOPE
    )) as ChatSnapshot;
    expect(finalSnapshot.threads[0]!.messages[1]).toMatchObject({
      content: '回答完成',
      status: 'complete'
    });
  });

  it('停止与重试通道驱动流式停止并生成新回答', async () => {
    const { service } = createService({
      runtime: (request) => {
        if (request.attempt === 1) {
          return (async function* () {
            yield '部分回答';
            await waitForAbort(request.signal);
          })();
        }
        return (async function* () {
          yield '重试';
          yield '回答';
        })();
      }
    });
    const { ipcMain, invoke } = createFakeIpcMain();
    const sentEvents: ChatStreamEvent[] = [];
    registerChatIpc(ipcMain, service, {
      ...TRUST_ALL,
      sendEvent: (event) => sentEvents.push(event)
    });

    const created = (await invoke(IPC_CHANNELS.createChatThread, {
      ...SCOPE,
      title: '重试'
    })) as ChatSnapshot;
    const threadId = created.activeThreadId!;
    const sent = (await invoke(IPC_CHANNELS.sendChatMessage, {
      ...SCOPE,
      threadId,
      content: '问题'
    })) as ChatSnapshot;
    const assistantId = sent.threads[0]!.messages[1]!.id;
    await waitFor(() => sentEvents.some((event) => event.type === 'message-delta'));

    const stopped = (await invoke(IPC_CHANNELS.stopChatMessage, {
      ...SCOPE,
      threadId
    })) as ChatSnapshot;
    expect(stopped.threads[0]!.messages[1]).toMatchObject({
      status: 'stopped',
      content: '部分回答'
    });
    expect(updatedEvents(sentEvents)).toHaveLength(1);
    expect(updatedEvents(sentEvents)[0]!.message).toMatchObject({
      id: assistantId,
      status: 'stopped',
      content: '部分回答'
    });

    const eventCountBeforeRetry = sentEvents.length;
    const retried = (await invoke(IPC_CHANNELS.retryChatMessage, {
      ...SCOPE,
      threadId,
      messageId: assistantId
    })) as ChatSnapshot;
    expect(retried.threads[0]!.messages).toHaveLength(3);
    const retryAssistant = retried.threads[0]!.messages[2]!;
    expect(retryAssistant).toMatchObject({
      status: 'streaming',
      attempt: 2,
      replyToMessageId: stopped.threads[0]!.messages[0]!.id
    });
    await waitFor(() =>
      updatedEvents(sentEvents).some((event) => event.message.id === retryAssistant.id)
    );
    const retryFinal = updatedEvents(sentEvents).find(
      (event) => event.message.id === retryAssistant.id
    )!;
    expect(retryFinal.message).toMatchObject({
      status: 'complete',
      content: '重试回答',
      attempt: 2
    });
    expect(deltaEvents(sentEvents.slice(eventCountBeforeRetry)).map((event) => event.delta)).toEqual(
      ['重试', '回答']
    );

    const stoppedAgain = (await invoke(IPC_CHANNELS.stopChatMessage, {
      ...SCOPE,
      threadId
    })) as ChatSnapshot;
    expect(stoppedAgain.threads[0]!.messages[2]).toMatchObject({
      status: 'complete',
      content: '重试回答'
    });
  });

  it('运行时错误经通道返回可读错误终态，retryChatMessage 重试后成功', async () => {
    const { service } = createService({
      runtime: (request) => {
        if (request.attempt === 1) {
          return failingRuntime(new AgentRuntimeError('auth'))(request);
        }
        return (async function* () {
          yield '成功回答';
        })();
      }
    });
    const { ipcMain, invoke } = createFakeIpcMain();
    const sentEvents: ChatStreamEvent[] = [];
    registerChatIpc(ipcMain, service, {
      ...TRUST_ALL,
      sendEvent: (event) => sentEvents.push(event)
    });

    const created = (await invoke(IPC_CHANNELS.createChatThread, {
      ...SCOPE,
      title: '鉴权失败'
    })) as ChatSnapshot;
    const threadId = created.activeThreadId!;
    const sent = (await invoke(IPC_CHANNELS.sendChatMessage, {
      ...SCOPE,
      threadId,
      content: '需要鉴权的问题'
    })) as ChatSnapshot;
    const failedAssistantId = sent.threads[0]!.messages[1]!.id;
    await waitFor(() => updatedEvents(sentEvents).length >= 1);
    expect(updatedEvents(sentEvents)[0]!.message).toMatchObject({
      id: failedAssistantId,
      status: 'error',
      content: '',
      errorCode: 'auth',
      errorMessage: chatErrorMessage('auth')
    });
    const errorSnapshot = (await invoke(
      IPC_CHANNELS.getChatSnapshot,
      SCOPE
    )) as ChatSnapshot;
    expect(errorSnapshot.threads[0]!.messages[1]).toMatchObject({
      status: 'error',
      errorCode: 'auth',
      errorMessage: chatErrorMessage('auth')
    });

    const retried = (await invoke(IPC_CHANNELS.retryChatMessage, {
      ...SCOPE,
      threadId,
      messageId: failedAssistantId
    })) as ChatSnapshot;
    const newAssistant = retried.threads[0]!.messages[2]!;
    expect(newAssistant).toMatchObject({ status: 'streaming', attempt: 2 });
    await waitFor(() =>
      updatedEvents(sentEvents).some((event) => event.message.id === newAssistant.id)
    );
    const retryFinal = updatedEvents(sentEvents).find(
      (event) => event.message.id === newAssistant.id
    )!;
    expect(retryFinal.message).toMatchObject({
      status: 'complete',
      content: '成功回答',
      attempt: 2
    });
    const finalSnapshot = (await invoke(
      IPC_CHANNELS.getChatSnapshot,
      SCOPE
    )) as ChatSnapshot;
    expect(finalSnapshot.threads[0]!.messages[1]).toMatchObject({
      status: 'error',
      errorCode: 'auth'
    });
    expect(finalSnapshot.threads[0]!.messages[2]).toMatchObject({
      status: 'complete',
      content: '成功回答',
      attempt: 2
    });
  });

  it('参数与领域校验错误经 IPC 原样拒绝，不产生事件或额外写入', async () => {
    const { service, repository } = createService();
    const { ipcMain, invoke } = createFakeIpcMain();
    const sendEvent = vi.fn();
    registerChatIpc(ipcMain, service, { ...TRUST_ALL, sendEvent });

    await expect(invoke(IPC_CHANNELS.getChatSnapshot, null)).rejects.toThrow('参数无效');
    await expect(
      invoke(IPC_CHANNELS.getChatSnapshot, { mode: 'bad', workspaceId: 'ws-1' })
    ).rejects.toThrow('工作区模式无效');
    await expect(
      invoke(IPC_CHANNELS.createChatThread, { ...SCOPE, title: '   ' })
    ).rejects.toThrow('对话标题不能为空');
    await expect(
      invoke(IPC_CHANNELS.renameChatThread, {
        ...SCOPE,
        threadId: 'missing',
        title: '新标题'
      })
    ).rejects.toThrow('对话线程不存在');
    await expect(
      invoke(IPC_CHANNELS.selectChatThread, { ...SCOPE, threadId: 'missing' })
    ).rejects.toThrow('对话线程不存在');
    await expect(
      invoke(IPC_CHANNELS.deleteChatThread, { ...SCOPE, threadId: 'missing' })
    ).rejects.toThrow('对话线程不存在');
    await expect(
      invoke(IPC_CHANNELS.sendChatMessage, {
        ...SCOPE,
        threadId: 'missing',
        content: '你好'
      })
    ).rejects.toThrow('对话线程不存在');
    await expect(
      invoke(IPC_CHANNELS.stopChatMessage, { ...SCOPE, threadId: 'missing' })
    ).rejects.toThrow('对话线程不存在');
    await expect(
      invoke(IPC_CHANNELS.retryChatMessage, {
        ...SCOPE,
        threadId: 'missing',
        messageId: 'm1'
      })
    ).rejects.toThrow('对话线程不存在');
    expect(repository.writes).toEqual([]);
    expect(sendEvent).not.toHaveBeenCalled();

    const created = (await invoke(IPC_CHANNELS.createChatThread, {
      ...SCOPE,
      title: '合法'
    })) as ChatSnapshot;
    const threadId = created.activeThreadId!;
    const writesAfterCreate = repository.writes.length;
    await expect(
      invoke(IPC_CHANNELS.sendChatMessage, { ...SCOPE, threadId, content: '   ' })
    ).rejects.toThrow('消息不能为空');
    await expect(
      invoke(IPC_CHANNELS.sendChatMessage, {
        ...SCOPE,
        threadId,
        content: 'a'.repeat(20001)
      })
    ).rejects.toThrow('消息不能超过 20000 个字符');
    await expect(
      invoke(IPC_CHANNELS.renameChatThread, {
        ...SCOPE,
        threadId,
        title: 'a'.repeat(61)
      })
    ).rejects.toThrow('对话标题不能超过 60 个字符');
    await expect(
      invoke(IPC_CHANNELS.retryChatMessage, {
        ...SCOPE,
        threadId,
        messageId: 'missing'
      })
    ).rejects.toThrow('消息不存在');
    await expect(
      invoke(IPC_CHANNELS.retryChatMessage, { ...SCOPE, threadId, messageId: '' })
    ).rejects.toThrow('消息不存在');
    expect(repository.writes).toHaveLength(writesAfterCreate);
    expect(sendEvent).not.toHaveBeenCalled();
  });

  it('sendEvent 抛错不影响流式完成，服务触发 onWarning', async () => {
    const { service, repository, warnings } = createService();
    const { ipcMain, invoke } = createFakeIpcMain();
    const sendEvent = vi.fn(() => {
      throw new Error('webContents 已销毁');
    });
    registerChatIpc(ipcMain, service, { ...TRUST_ALL, sendEvent });

    const created = (await invoke(IPC_CHANNELS.createChatThread, {
      ...SCOPE,
      title: '事件失败'
    })) as ChatSnapshot;
    const threadId = created.activeThreadId!;
    await invoke(IPC_CHANNELS.sendChatMessage, { ...SCOPE, threadId, content: '你好' });
    await waitFor(
      () => repository.writes.at(-1)!.state.threads[0]!.messages[1]?.status === 'complete'
    );
    expect(sendEvent).toHaveBeenCalled();
    expect(warnings.length).toBeGreaterThan(0);
    expect(warnings[0]).toContain('推送对话流事件失败');

    const snapshot = (await invoke(IPC_CHANNELS.getChatSnapshot, SCOPE)) as ChatSnapshot;
    expect(snapshot.threads[0]!.messages[1]).toMatchObject({
      status: 'complete',
      content: '回答完成'
    });
  });
});
