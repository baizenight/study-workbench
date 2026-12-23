import { afterEach, describe, expect, it } from 'vitest';
import { AgentRuntimeError } from '../../src/main/backend/agent-runtime';
import {
  MAX_CHAT_MESSAGE_LENGTH,
  chatErrorMessage,
  type ChatStreamEvent
} from '../../src/shared/chat';
import {
  EXAM_SCOPE,
  createAbortError,
  createChatHarness,
  deltaEvents,
  disposeActiveChatHarnesses,
  updatedEvents
} from '../helpers/chat-harness';

afterEach(disposeActiveChatHarnesses);

describe('ChatService 流式发送、停止与错误', () => {
  it('sendMessage 先落盘用户与流式助手消息再返回快照，随后流式事件与最终持久化', async () => {
    const h = createChatHarness();
    const created = await h.service.createThread(EXAM_SCOPE);
    const threadId = created.activeThreadId!;
    const rawContent = '  你好，请讲解极限\n第二行  ';

    const snapshot = await h.service.sendMessage({
      ...EXAM_SCOPE,
      threadId,
      content: rawContent
    });
    const messages = snapshot.threads[0]!.messages;
    expect(messages).toHaveLength(2);
    const user = messages[0]!;
    const assistant = messages[1]!;
    expect(user).toMatchObject({
      role: 'user',
      content: rawContent,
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
    expect(h.events.events).toEqual([]);

    const call = await h.runtime.waitForCall();
    expect(call.request).toMatchObject({
      threadId,
      attempt: 1,
      messages: [{ role: 'user', content: rawContent }]
    });
    expect(call.request.signal.aborted).toBe(false);

    call.push('你好');
    call.push('，');
    call.push('世界');
    call.finish();

    const finalEvent = await h.events.waitFor(
      (event) => event.type === 'message-updated' && event.message.id === assistant.id
    );
    expect(h.events.events.map((event) => event.type)).toEqual([
      'message-delta',
      'message-delta',
      'message-delta',
      'message-updated'
    ]);
    expect(deltaEvents(h.events.events).map((event) => event.delta)).toEqual([
      '你好',
      '，',
      '世界'
    ]);
    for (const event of deltaEvents(h.events.events)) {
      expect(event).toMatchObject({
        mode: 'exam',
        workspaceId: 'ws-1',
        threadId,
        messageId: assistant.id
      });
    }
    if (finalEvent.type !== 'message-updated') throw new Error('事件类型不符');
    expect(finalEvent).toMatchObject({ mode: 'exam', workspaceId: 'ws-1', threadId });
    expect(finalEvent.message).toMatchObject({
      id: assistant.id,
      role: 'assistant',
      content: '你好，世界',
      status: 'complete',
      attempt: 1,
      replyToMessageId: user.id
    });
    expect(finalEvent.message.errorCode).toBeUndefined();
    expect(finalEvent.message.errorMessage).toBeUndefined();

    const persisted = h.repository.writes.at(-1)!.state.threads[0]!;
    expect(persisted.messages[1]).toMatchObject({ content: '你好，世界', status: 'complete' });
    expect(persisted.updatedAt > snapshot.threads[0]!.updatedAt).toBe(true);
    const latest = await h.getSnapshot();
    expect(latest.threads[0]!.messages[1]).toMatchObject({
      content: '你好，世界',
      status: 'complete'
    });
  });

  it('sendMessage 校验消息内容与线程，生成中拒绝重复发送且不落盘', async () => {
    const h = createChatHarness();
    const created = await h.service.createThread(EXAM_SCOPE);
    const threadId = created.activeThreadId!;

    for (const content of ['', '   ', '\n\t', 123, null, undefined]) {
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
    expect(h.runtime.requests).toHaveLength(0);

    const first = await h.service.sendMessage({ ...EXAM_SCOPE, threadId, content: '第一条' });
    const assistantId = first.threads[0]!.messages[1]!.id;
    const call = await h.runtime.waitForCall();
    call.push('第一段');
    await h.events.waitFor(
      (event) => event.type === 'message-delta' && event.messageId === assistantId
    );
    const writesBefore = h.repository.writes.length;

    await expect(
      h.service.sendMessage({ ...EXAM_SCOPE, threadId, content: '第二条' })
    ).rejects.toThrow('当前对话正在生成回答，请先停止');
    expect(h.repository.writes).toHaveLength(writesBefore);
    expect((await h.getSnapshot()).threads[0]!.messages).toHaveLength(2);
    expect(h.runtime.requests).toHaveLength(1);

    call.push('第二段');
    call.finish();
    const finalEvent = await h.events.waitFor(
      (event) => event.type === 'message-updated' && event.message.id === assistantId
    );
    if (finalEvent.type !== 'message-updated') throw new Error('事件类型不符');
    expect(finalEvent.message).toMatchObject({
      id: assistantId,
      status: 'complete',
      content: '第一段第二段'
    });
  });

  it('stopMessage 中止运行并保留部分回答，终态落盘，重复停止幂等', async () => {
    const h = createChatHarness();
    const created = await h.service.createThread(EXAM_SCOPE);
    const threadId = created.activeThreadId!;
    const sent = await h.service.sendMessage({ ...EXAM_SCOPE, threadId, content: '请开始' });
    const assistantId = sent.threads[0]!.messages[1]!.id;
    const call = await h.runtime.waitForCall();
    call.push('已生成的');
    call.push('前半段');
    await h.events.waitUntil(
      (events) => deltaEvents(events).length >= 2,
      { description: '两条流式增量' }
    );

    const stopped = await h.service.stopMessage({ ...EXAM_SCOPE, threadId });
    expect(stopped.threads[0]!.messages[1]).toMatchObject({
      status: 'stopped',
      content: '已生成的前半段'
    });
    expect(call.request.signal.aborted).toBe(true);
    await call.done;

    const finalEvents = updatedEvents(h.events.events);
    expect(finalEvents).toHaveLength(1);
    expect(finalEvents[0]!.message).toMatchObject({
      id: assistantId,
      status: 'stopped',
      content: '已生成的前半段'
    });
    expect(finalEvents[0]!.message.errorCode).toBeUndefined();
    expect(finalEvents[0]!.message.errorMessage).toBeUndefined();
    expect(h.repository.writes.at(-1)!.state.threads[0]!.messages[1]).toMatchObject({
      status: 'stopped',
      content: '已生成的前半段'
    });
    expect(deltaEvents(h.events.events)).toHaveLength(2);

    const writesAfterStop = h.repository.writes.length;
    const eventsAfterStop = h.events.events.length;
    const stoppedAgain = await h.service.stopMessage({ ...EXAM_SCOPE, threadId });
    expect(stoppedAgain.threads[0]!.messages[1]).toMatchObject({
      status: 'stopped',
      content: '已生成的前半段'
    });
    expect(h.repository.writes).toHaveLength(writesAfterStop);
    expect(h.events.events).toHaveLength(eventsAfterStop);
    await expect(
      h.service.stopMessage({ ...EXAM_SCOPE, threadId: 'missing' })
    ).rejects.toThrow('对话线程不存在');
  });

  it.each([
    {
      label: 'network',
      error: new AgentRuntimeError('network'),
      expectedCode: 'network' as const,
      expectedMessage: chatErrorMessage('network')
    },
    {
      label: 'auth',
      error: new AgentRuntimeError('auth'),
      expectedCode: 'auth' as const,
      expectedMessage: chatErrorMessage('auth')
    },
    {
      label: 'model-not-found',
      error: new AgentRuntimeError('model-not-found'),
      expectedCode: 'model-not-found' as const,
      expectedMessage: chatErrorMessage('model-not-found')
    },
    {
      label: 'custom-message',
      error: new AgentRuntimeError('network', '自定义网络提示'),
      expectedCode: 'network' as const,
      expectedMessage: '自定义网络提示'
    },
    {
      label: 'unknown',
      error: new AgentRuntimeError('unknown'),
      expectedCode: 'unknown' as const,
      expectedMessage: chatErrorMessage('unknown')
    },
    {
      label: 'empty-message-fallback',
      error: new AgentRuntimeError('auth', ''),
      expectedCode: 'auth' as const,
      expectedMessage: chatErrorMessage('auth')
    }
  ])('运行时 $label 错误转为可读中文终态', async ({ error, expectedCode, expectedMessage }) => {
    const h = createChatHarness();
    const created = await h.service.createThread(EXAM_SCOPE);
    const threadId = created.activeThreadId!;
    const sent = await h.service.sendMessage({
      ...EXAM_SCOPE,
      threadId,
      content: '会失败的问题'
    });
    const assistantId = sent.threads[0]!.messages[1]!.id;
    const call = await h.runtime.waitForCall();
    call.fail(error);

    const finalEvent = await h.events.waitFor(
      (event) => event.type === 'message-updated' && event.message.id === assistantId
    );
    if (finalEvent.type !== 'message-updated') throw new Error('事件类型不符');
    expect(finalEvent.message).toMatchObject({
      id: assistantId,
      status: 'error',
      content: '',
      errorCode: expectedCode,
      errorMessage: expectedMessage
    });
    expect(deltaEvents(h.events.events)).toEqual([]);

    const failedSnapshot = await h.getSnapshot();
    expect(failedSnapshot.threads[0]!.messages[1]).toMatchObject({
      status: 'error',
      errorCode: expectedCode,
      errorMessage: expectedMessage,
      content: ''
    });
    expect(h.repository.writes.at(-1)!.state.threads[0]!.messages[1]).toMatchObject({
      status: 'error',
      errorCode: expectedCode,
      errorMessage: expectedMessage
    });
  });

  it('流式输出中途出错时保留已生成内容并标记错误；未知异常与中止错误分别映射', async () => {
    const h = createChatHarness();
    const created = await h.service.createThread(EXAM_SCOPE);
    const threadId = created.activeThreadId!;
    const sent = await h.service.sendMessage({
      ...EXAM_SCOPE,
      threadId,
      content: '中途出错'
    });
    const assistantId = sent.threads[0]!.messages[1]!.id;
    const call = await h.runtime.waitForCall();
    call.push('已经生成的');
    await h.events.waitFor(
      (event) => event.type === 'message-delta' && event.messageId === assistantId
    );
    call.fail(new AgentRuntimeError('network'));
    const failedEvent = await h.events.waitFor(
      (event) => event.type === 'message-updated' && event.message.id === assistantId
    );
    if (failedEvent.type !== 'message-updated') throw new Error('事件类型不符');
    expect(failedEvent.message).toMatchObject({
      id: assistantId,
      status: 'error',
      content: '已经生成的',
      errorCode: 'network',
      errorMessage: chatErrorMessage('network')
    });
    expect(h.repository.writes.at(-1)!.state.threads[0]!.messages[1]).toMatchObject({
      status: 'error',
      content: '已经生成的',
      errorCode: 'network',
      errorMessage: chatErrorMessage('network')
    });

    const unknownHarness = createChatHarness();
    const created2 = await unknownHarness.service.createThread(EXAM_SCOPE);
    const sent2 = await unknownHarness.service.sendMessage({
      ...EXAM_SCOPE,
      threadId: created2.activeThreadId!,
      content: '未知异常'
    });
    const assistantId2 = sent2.threads[0]!.messages[1]!.id;
    const call2 = await unknownHarness.runtime.waitForCall();
    call2.fail(new Error('内部栈信息'));
    const unknownEvent = await unknownHarness.events.waitFor(
      (event) => event.type === 'message-updated' && event.message.id === assistantId2
    );
    if (unknownEvent.type !== 'message-updated') throw new Error('事件类型不符');
    expect(unknownEvent.message).toMatchObject({
      id: assistantId2,
      status: 'error',
      content: '',
      errorCode: 'unknown',
      errorMessage: chatErrorMessage('unknown')
    });
    expect(unknownEvent.message.errorMessage).not.toContain('内部栈信息');
    expect(unknownHarness.repository.writes.at(-1)!.state.threads[0]!.messages[1]).toMatchObject({
      status: 'error',
      errorCode: 'unknown',
      errorMessage: chatErrorMessage('unknown')
    });

    const abortHarness = createChatHarness();
    const created3 = await abortHarness.service.createThread(EXAM_SCOPE);
    const sent3 = await abortHarness.service.sendMessage({
      ...EXAM_SCOPE,
      threadId: created3.activeThreadId!,
      content: '中止'
    });
    const assistantId3 = sent3.threads[0]!.messages[1]!.id;
    const call3 = await abortHarness.runtime.waitForCall();
    call3.push('部分');
    await abortHarness.events.waitFor(
      (event) => event.type === 'message-delta' && event.messageId === assistantId3
    );
    call3.fail(createAbortError());
    const abortEvent = await abortHarness.events.waitFor(
      (event) => event.type === 'message-updated' && event.message.id === assistantId3
    );
    if (abortEvent.type !== 'message-updated') throw new Error('事件类型不符');
    expect(abortEvent.message).toMatchObject({
      id: assistantId3,
      status: 'stopped',
      content: '部分'
    });
    expect(abortEvent.message.errorCode).toBeUndefined();
    expect(abortEvent.message.errorMessage).toBeUndefined();
    expect(abortHarness.events.events.filter(
      (event: ChatStreamEvent) => event.type === 'message-updated'
    )).toHaveLength(1);
  });
});
