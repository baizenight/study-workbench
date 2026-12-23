import { afterEach, describe, expect, it, vi } from 'vitest';
import { AgentRuntimeError } from '../../src/main/backend/agent-runtime';
import { registerChatIpc } from '../../src/main/backend/chat-ipc';
import {
  chatErrorMessage,
  type ChatSnapshot,
  type ChatStreamEvent
} from '../../src/shared/chat';
import { IPC_CHANNELS } from '../../src/shared/contract';
import { createFakeIpcMain } from '../helpers/fake-ipc';
import {
  EXAM_SCOPE,
  createChatHarness,
  createEventRecorder,
  disposeActiveChatHarnesses,
  updatedEvents
} from '../helpers/chat-harness';

afterEach(disposeActiveChatHarnesses);

const CHAT_CHANNELS = [
  IPC_CHANNELS.getChatSnapshot,
  IPC_CHANNELS.createChatThread,
  IPC_CHANNELS.renameChatThread,
  IPC_CHANNELS.deleteChatThread,
  IPC_CHANNELS.selectChatThread,
  IPC_CHANNELS.selectChatModel,
  IPC_CHANNELS.sendChatMessage,
  IPC_CHANNELS.stopChatMessage,
  IPC_CHANNELS.retryChatMessage,
  IPC_CHANNELS.selectChatPreset
] as const;

const SCOPE = { mode: 'exam', workspaceId: 'ws-1' } as const;
const TRUST_ALL = { isTrustedSender: () => true };

describe('对话 IPC 注册与信任边界', () => {
  it('只注册 10 个对话通道，不注册任何非对话通道', () => {
    const h = createChatHarness();
    const { ipcMain, channels } = createFakeIpcMain();
    registerChatIpc(ipcMain, h.service, { ...TRUST_ALL, sendEvent: () => undefined });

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
    const h = createChatHarness();
    const { ipcMain, invoke } = createFakeIpcMain();
    const sendEvent = vi.fn();
    registerChatIpc(ipcMain, h.service, { isTrustedSender: () => false, sendEvent });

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
    expect(h.repository.reads).toEqual([]);
    expect(h.repository.writes).toEqual([]);
    expect(h.runtime.requests).toEqual([]);
    expect(sendEvent).not.toHaveBeenCalled();
  });

  it('发送方守卫收到原始事件对象，仅信任事件的调用通过', async () => {
    const h = createChatHarness();
    const { ipcMain, invoke } = createFakeIpcMain();
    const seen: unknown[] = [];
    const trustedEvent = { senderFrame: { url: 'file:///app/index.html', parent: null } };
    const untrustedEvent = { senderFrame: { url: 'https://evil.example', parent: null } };
    registerChatIpc(ipcMain, h.service, {
      isTrustedSender: (event) => {
        seen.push(event);
        return event === trustedEvent;
      },
      sendEvent: () => undefined
    });

    await expect(invoke(IPC_CHANNELS.getChatSnapshot, SCOPE, untrustedEvent)).rejects.toThrow(
      '拒绝来自不受信任来源的请求'
    );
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
    const h = createChatHarness();
    const { ipcMain, invoke } = createFakeIpcMain();
    const sent = createEventRecorder();
    registerChatIpc(ipcMain, h.service, {
      ...TRUST_ALL,
      sendEvent: (event) => sent.push(event)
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

    const rawContent = '  请讲解\n  第二行  ';
    const sending = (await invoke(IPC_CHANNELS.sendChatMessage, {
      ...SCOPE,
      threadId,
      content: rawContent
    })) as ChatSnapshot;
    const user = sending.threads[0]!.messages[0]!;
    const assistant = sending.threads[0]!.messages[1]!;
    expect(user).toMatchObject({ role: 'user', content: rawContent, status: 'complete' });
    expect(assistant).toMatchObject({
      role: 'assistant',
      content: '',
      status: 'streaming',
      attempt: 1,
      replyToMessageId: user.id
    });
    expect(sent.events).toEqual([]);

    const call = await h.runtime.waitForCall(0);
    expect(call.request.messages).toEqual([{ role: 'user', content: rawContent }]);
    call.push('回答');
    call.push('完成');
    call.finish();
    const finalEvent = await sent.waitFor(
      (event) => event.type === 'message-updated' && event.message.id === assistant.id
    );
    expect(sent.events.map((event) =>
      event.type === 'message-delta' ? event.delta : `<${event.message.status}>`
    )).toEqual(['回答', '完成', '<complete>']);
    expect(
      sent.events.every(
        (event) =>
          event.mode === 'exam' && event.workspaceId === 'ws-1' && event.threadId === threadId
      )
    ).toBe(true);
    for (const event of sent.events) {
      if (event.type === 'message-delta') {
        expect(event.messageId).toBe(assistant.id);
      }
    }
    if (finalEvent.type !== 'message-updated') throw new Error('事件类型不符');
    expect(finalEvent.message).toMatchObject({
      id: assistant.id,
      role: 'assistant',
      content: '回答完成',
      status: 'complete',
      attempt: 1,
      replyToMessageId: user.id
    });
    expect(h.repository.writes.at(-1)!.state.threads[0]!.messages[1]).toMatchObject({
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
    const h = createChatHarness();
    const { ipcMain, invoke } = createFakeIpcMain();
    const sent = createEventRecorder();
    registerChatIpc(ipcMain, h.service, {
      ...TRUST_ALL,
      sendEvent: (event) => sent.push(event)
    });

    const created = (await invoke(IPC_CHANNELS.createChatThread, {
      ...SCOPE,
      title: '重试'
    })) as ChatSnapshot;
    const threadId = created.activeThreadId!;
    const sendSnapshot = (await invoke(IPC_CHANNELS.sendChatMessage, {
      ...SCOPE,
      threadId,
      content: '问题'
    })) as ChatSnapshot;
    const assistantId = sendSnapshot.threads[0]!.messages[1]!.id;
    const firstCall = await h.runtime.waitForCall(0);
    firstCall.push('部分回答');
    await sent.waitFor(
      (event) => event.type === 'message-delta' && event.messageId === assistantId
    );

    const stopped = (await invoke(IPC_CHANNELS.stopChatMessage, {
      ...SCOPE,
      threadId
    })) as ChatSnapshot;
    expect(firstCall.request.signal.aborted).toBe(true);
    await firstCall.done;
    expect(stopped.threads[0]!.messages[1]).toMatchObject({
      status: 'stopped',
      content: '部分回答'
    });
    expect(updatedEvents(sent.events)).toHaveLength(1);
    expect(updatedEvents(sent.events)[0]!.message).toMatchObject({
      id: assistantId,
      status: 'stopped',
      content: '部分回答'
    });

    const eventCountBeforeRetry = sent.events.length;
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
    const retryCall = await h.runtime.waitForCall(1);
    retryCall.push('重试');
    retryCall.push('回答');
    retryCall.finish();
    const retryFinal = await sent.waitFor(
      (event) => event.type === 'message-updated' && event.message.id === retryAssistant.id
    );
    if (retryFinal.type !== 'message-updated') throw new Error('事件类型不符');
    expect(retryFinal.message).toMatchObject({
      status: 'complete',
      content: '重试回答',
      attempt: 2
    });
    const retryDeltaEvents = sent.events
      .slice(eventCountBeforeRetry)
      .filter(
        (event): event is Extract<ChatStreamEvent, { type: 'message-delta' }> =>
          event.type === 'message-delta'
      );
    expect(retryDeltaEvents.map((event) => event.delta)).toEqual(['重试', '回答']);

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
    const h = createChatHarness();
    const { ipcMain, invoke } = createFakeIpcMain();
    const sent = createEventRecorder();
    registerChatIpc(ipcMain, h.service, {
      ...TRUST_ALL,
      sendEvent: (event) => sent.push(event)
    });

    const created = (await invoke(IPC_CHANNELS.createChatThread, {
      ...SCOPE,
      title: '鉴权失败'
    })) as ChatSnapshot;
    const threadId = created.activeThreadId!;
    const sendSnapshot = (await invoke(IPC_CHANNELS.sendChatMessage, {
      ...SCOPE,
      threadId,
      content: '需要鉴权的问题'
    })) as ChatSnapshot;
    const failedAssistantId = sendSnapshot.threads[0]!.messages[1]!.id;
    const firstCall = await h.runtime.waitForCall(0);
    firstCall.fail(new AgentRuntimeError('auth'));
    await sent.waitFor(
      (event) => event.type === 'message-updated' && event.message.id === failedAssistantId
    );
    expect(updatedEvents(sent.events)[0]!.message).toMatchObject({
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
    const retryCall = await h.runtime.waitForCall(1);
    retryCall.push('成功回答');
    retryCall.finish();
    await sent.waitFor(
      (event) => event.type === 'message-updated' && event.message.id === newAssistant.id
    );
    const retryFinal = updatedEvents(sent.events).find(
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
    const h = createChatHarness();
    const { ipcMain, invoke } = createFakeIpcMain();
    const sent = createEventRecorder();
    registerChatIpc(ipcMain, h.service, {
      ...TRUST_ALL,
      sendEvent: (event) => sent.push(event)
    });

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
      invoke(IPC_CHANNELS.stopChatMessage, null)
    ).rejects.toThrow('参数无效');
    await expect(
      invoke(IPC_CHANNELS.stopChatMessage, { ...SCOPE, threadId: '   ' })
    ).rejects.toThrow('对话线程不存在');
    await expect(
      invoke(IPC_CHANNELS.retryChatMessage, {
        ...SCOPE,
        threadId: 'missing',
        messageId: 'm1'
      })
    ).rejects.toThrow('对话线程不存在');
    expect(h.repository.writes).toEqual([]);
    expect(sent.events).toEqual([]);

    const created = (await invoke(IPC_CHANNELS.createChatThread, {
      ...SCOPE,
      title: '合法'
    })) as ChatSnapshot;
    const threadId = created.activeThreadId!;
    const writesAfterCreate = h.repository.writes.length;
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
    await expect(
      invoke(IPC_CHANNELS.selectChatModel, {
        ...SCOPE,
        threadId,
        modelConfigId: '../非法'
      })
    ).rejects.toThrow('模型选择无效');
    expect(h.repository.writes).toHaveLength(writesAfterCreate);
    expect(sent.events).toEqual([]);
  });

  it('selectChatModel 通过 IPC 持久化线程模型选择，传 null 恢复默认', async () => {
    const h = createChatHarness();
    const { ipcMain, invoke } = createFakeIpcMain();
    registerChatIpc(ipcMain, h.service, { ...TRUST_ALL, sendEvent: () => undefined });
    const created = (await invoke(IPC_CHANNELS.createChatThread, {
      ...SCOPE,
      title: '模型切换'
    })) as ChatSnapshot;
    const threadId = created.activeThreadId!;

    const selected = (await invoke(IPC_CHANNELS.selectChatModel, {
      ...SCOPE,
      threadId,
      modelConfigId: 'model-b'
    })) as ChatSnapshot;
    expect(selected.threads[0]?.modelConfigId).toBe('model-b');
    expect(h.repository.getPersistedState(EXAM_SCOPE).threads[0]?.modelConfigId).toBe('model-b');

    const cleared = (await invoke(IPC_CHANNELS.selectChatModel, {
      ...SCOPE,
      threadId,
      modelConfigId: null
    })) as ChatSnapshot;
    expect(cleared.threads[0]?.modelConfigId).toBeUndefined();
    expect(h.repository.getPersistedState(EXAM_SCOPE).threads[0]?.modelConfigId).toBeUndefined();
  });

  it('stopChatMessage 对不存在的线程拒绝为 对话线程不存在，不写入也不发事件', async () => {
    const h = createChatHarness();
    const { ipcMain, invoke } = createFakeIpcMain();
    const sent = createEventRecorder();
    registerChatIpc(ipcMain, h.service, {
      ...TRUST_ALL,
      sendEvent: (event) => sent.push(event)
    });
    await expect(
      invoke(IPC_CHANNELS.stopChatMessage, { ...SCOPE, threadId: 'missing' })
    ).rejects.toThrow('对话线程不存在');
    expect(h.repository.writes).toEqual([]);
    expect(sent.events).toEqual([]);
  });

  it('sendEvent 抛错不影响流式完成，服务触发 onWarning', async () => {
    const h = createChatHarness();
    const { ipcMain, invoke } = createFakeIpcMain();
    const observed = createEventRecorder();
    const sendEvent = vi.fn((event: ChatStreamEvent) => {
      observed.push(event);
      throw new Error('webContents 已销毁');
    });
    registerChatIpc(ipcMain, h.service, { ...TRUST_ALL, sendEvent });

    const created = (await invoke(IPC_CHANNELS.createChatThread, {
      ...SCOPE,
      title: '事件失败'
    })) as ChatSnapshot;
    const threadId = created.activeThreadId!;
    const sendSnapshot = (await invoke(IPC_CHANNELS.sendChatMessage, {
      ...SCOPE,
      threadId,
      content: '你好'
    })) as ChatSnapshot;
    const assistantId = sendSnapshot.threads[0]!.messages[1]!.id;
    const call = await h.runtime.waitForCall(0);
    call.push('回答');
    call.push('完成');
    call.finish();
    await observed.waitFor(
      (event) => event.type === 'message-updated' && event.message.id === assistantId
    );
    expect(sendEvent).toHaveBeenCalled();
    expect(
      h.warnings.some(
        (warning) =>
          warning.includes('对话流事件订阅回调异常') && warning.includes('webContents 已销毁')
      )
    ).toBe(true);

    const snapshot = (await invoke(IPC_CHANNELS.getChatSnapshot, SCOPE)) as ChatSnapshot;
    expect(snapshot.threads[0]!.messages[1]).toMatchObject({
      status: 'complete',
      content: '回答完成'
    });
    expect(h.repository.getPersistedState(EXAM_SCOPE).threads[0]!.messages[1]).toMatchObject({
      status: 'complete',
      content: '回答完成'
    });
  });
});
