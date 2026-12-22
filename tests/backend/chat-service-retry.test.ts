import { afterEach, describe, expect, it } from 'vitest';
import { AgentRuntimeError } from '../../src/main/backend/agent-runtime';
import { chatErrorMessage, type ChatErrorCode } from '../../src/shared/chat';
import {
  EXAM_SCOPE,
  createChatHarness,
  disposeActiveChatHarnesses,
  type ChatHarness
} from '../helpers/chat-harness';

afterEach(disposeActiveChatHarnesses);

async function waitForAssistantUpdate(h: ChatHarness, messageId: string) {
  return h.events.waitFor(
    (event) => event.type === 'message-updated' && event.message.id === messageId
  );
}

describe('ChatService 重试与上下文构造', () => {
  it('停止后重试追加 attempt 2 的新助手消息并生成新回答，保留旧消息', async () => {
    const h = createChatHarness();
    const created = await h.service.createThread(EXAM_SCOPE);
    const threadId = created.activeThreadId!;
    const sent = await h.service.sendMessage({
      ...EXAM_SCOPE,
      threadId,
      content: '解释导数'
    });
    const userId = sent.threads[0]!.messages[0]!.id;
    const firstAssistantId = sent.threads[0]!.messages[1]!.id;
    const firstCall = await h.runtime.waitForCall(0);
    firstCall.push('第一版片段');
    await h.events.waitFor(
      (event) => event.type === 'message-delta' && event.messageId === firstAssistantId
    );
    await h.service.stopMessage({ ...EXAM_SCOPE, threadId });
    const eventCountBeforeRetry = h.events.events.length;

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

    const retryCall = await h.runtime.waitForCall(1);
    expect(retryCall.request).toMatchObject({ threadId, attempt: 2 });
    expect(retryCall.request.messages).toEqual([{ role: 'user', content: '解释导数' }]);
    retryCall.push('第二版');
    retryCall.push('完整回答');
    retryCall.finish();

    const finalEvent = await waitForAssistantUpdate(h, secondAssistant.id);
    if (finalEvent.type !== 'message-updated') throw new Error('事件类型不符');
    expect(finalEvent.message).toMatchObject({
      status: 'complete',
      content: '第二版完整回答',
      attempt: 2
    });
    expect(h.runtime.requests).toHaveLength(2);
    expect(
      h.events.events
        .slice(eventCountBeforeRetry)
        .some((event) => event.type === 'message-delta')
    ).toBe(true);

    const latest = await h.getSnapshot();
    expect(latest.threads[0]!.messages[1]).toMatchObject({
      status: 'stopped',
      content: '第一版片段'
    });
    expect(latest.threads[0]!.messages[2]).toMatchObject({
      status: 'complete',
      content: '第二版完整回答'
    });
    expect(h.repository.getPersistedState(EXAM_SCOPE)).toEqual({
      threads: latest.threads,
      activeThreadId: latest.activeThreadId
    });
  });

  it.each(['network', 'auth', 'model-not-found'] as const)(
    '运行时 %s 错误后重试生成 attempt 2 新回答并保留旧错误消息',
    async (code: ChatErrorCode) => {
      const h = createChatHarness();
      const created = await h.service.createThread(EXAM_SCOPE);
      const threadId = created.activeThreadId!;
      const sent = await h.service.sendMessage({
        ...EXAM_SCOPE,
        threadId,
        content: '会失败的问题'
      });
      const userId = sent.threads[0]!.messages[0]!.id;
      const failedAssistantId = sent.threads[0]!.messages[1]!.id;
      const firstCall = await h.runtime.waitForCall(0);
      firstCall.fail(new AgentRuntimeError(code));

      const failedEvent = await waitForAssistantUpdate(h, failedAssistantId);
      if (failedEvent.type !== 'message-updated') throw new Error('事件类型不符');
      expect(failedEvent.message).toMatchObject({
        id: failedAssistantId,
        status: 'error',
        content: '',
        errorCode: code,
        errorMessage: chatErrorMessage(code)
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
      const retryCall = await h.runtime.waitForCall(1);
      expect(retryCall.request).toMatchObject({ threadId, attempt: 2 });
      expect(retryCall.request.messages).toEqual([{ role: 'user', content: '会失败的问题' }]);
      retryCall.push('重试成功');
      retryCall.finish();
      const retriedFinal = await waitForAssistantUpdate(h, newAssistant.id);
      if (retriedFinal.type !== 'message-updated') throw new Error('事件类型不符');
      expect(retriedFinal.message).toMatchObject({
        status: 'complete',
        content: '重试成功',
        attempt: 2
      });

      const latest = await h.getSnapshot();
      expect(latest.threads[0]!.messages[1]).toMatchObject({
        status: 'error',
        errorCode: code,
        errorMessage: chatErrorMessage(code)
      });
      expect(latest.threads[0]!.messages[2]).toMatchObject({
        status: 'complete',
        content: '重试成功',
        attempt: 2
      });
    }
  );

  it('多次重试按目标消息 attempt 递增', async () => {
    const h = createChatHarness();
    const created = await h.service.createThread(EXAM_SCOPE);
    const threadId = created.activeThreadId!;
    const sent = await h.service.sendMessage({
      ...EXAM_SCOPE,
      threadId,
      content: '重试多次'
    });
    const firstErrorId = sent.threads[0]!.messages[1]!.id;
    const firstCall = await h.runtime.waitForCall(0);
    firstCall.fail(new AgentRuntimeError('network'));
    await waitForAssistantUpdate(h, firstErrorId);

    const second = await h.service.retryMessage({
      ...EXAM_SCOPE,
      threadId,
      messageId: firstErrorId
    });
    const secondErrorId = second.threads[0]!.messages[2]!.id;
    expect(second.threads[0]!.messages[2]).toMatchObject({ attempt: 2, status: 'streaming' });
    const secondCall = await h.runtime.waitForCall(1);
    secondCall.fail(new AgentRuntimeError('network'));
    const secondErrorEvent = await waitForAssistantUpdate(h, secondErrorId);
    if (secondErrorEvent.type !== 'message-updated') throw new Error('事件类型不符');
    expect(secondErrorEvent.message).toMatchObject({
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
    const thirdCall = await h.runtime.waitForCall(2);
    thirdCall.push('第三次成功');
    thirdCall.finish();
    const thirdEvent = await waitForAssistantUpdate(h, third.threads[0]!.messages[3]!.id);
    if (thirdEvent.type !== 'message-updated') throw new Error('事件类型不符');
    expect(thirdEvent.message).toMatchObject({
      attempt: 3,
      status: 'complete',
      content: '第三次成功'
    });
    expect(h.runtime.requests.map((request) => request.attempt)).toEqual([1, 2, 3]);
    const latest = await h.getSnapshot();
    expect(latest.threads[0]!.messages.map((message) => message.attempt)).toEqual([
      undefined,
      1,
      2,
      3
    ]);
  });

  it('重试上下文只包含目标轮次及之前的完整历史，不包含旧失败助手消息与后续轮次', async () => {
    const h = createChatHarness();
    const created = await h.service.createThread(EXAM_SCOPE);
    const threadId = created.activeThreadId!;

    const firstTurn = await h.service.sendMessage({
      ...EXAM_SCOPE,
      threadId,
      content: '问题一'
    });
    const assistant1Id = firstTurn.threads[0]!.messages[1]!.id;
    const call1 = await h.runtime.waitForCall(0);
    call1.push('回答一');
    call1.finish();
    await waitForAssistantUpdate(h, assistant1Id);

    const secondTurn = await h.service.sendMessage({
      ...EXAM_SCOPE,
      threadId,
      content: '问题二'
    });
    const userId2 = secondTurn.threads[0]!.messages[2]!.id;
    const assistant2Id = secondTurn.threads[0]!.messages[3]!.id;
    const call2 = await h.runtime.waitForCall(1);
    call2.fail(new AgentRuntimeError('network'));
    const errorEvent = await waitForAssistantUpdate(h, assistant2Id);
    if (errorEvent.type !== 'message-updated') throw new Error('事件类型不符');
    expect(errorEvent.message).toMatchObject({ status: 'error', errorCode: 'network' });

    const retried = await h.service.retryMessage({
      ...EXAM_SCOPE,
      threadId,
      messageId: assistant2Id
    });
    expect(retried.threads[0]!.messages).toHaveLength(5);
    expect(retried.threads[0]!.messages[3]).toMatchObject({
      id: assistant2Id,
      status: 'error',
      attempt: 1
    });
    const retryAssistant = retried.threads[0]!.messages[4]!;
    expect(retryAssistant).toMatchObject({
      role: 'assistant',
      status: 'streaming',
      attempt: 2,
      replyToMessageId: userId2
    });

    const retryCall = await h.runtime.waitForCall(2);
    expect(retryCall.request).toMatchObject({ threadId, attempt: 2 });
    expect(retryCall.request.messages).toEqual([
      { role: 'user', content: '问题一' },
      { role: 'assistant', content: '回答一' },
      { role: 'user', content: '问题二' }
    ]);
    retryCall.push('重试回答二');
    retryCall.finish();
    const retryEvent = await waitForAssistantUpdate(h, retryAssistant.id);
    if (retryEvent.type !== 'message-updated') throw new Error('事件类型不符');
    expect(retryEvent.message).toMatchObject({
      status: 'complete',
      content: '重试回答二',
      attempt: 2
    });

    const latest = await h.getSnapshot();
    expect(latest.threads[0]!.messages).toHaveLength(5);
    expect(latest.threads[0]!.messages[3]).toMatchObject({
      id: assistant2Id,
      status: 'error',
      content: ''
    });
    expect(latest.threads[0]!.messages[4]).toMatchObject({
      id: retryAssistant.id,
      status: 'complete',
      content: '重试回答二',
      attempt: 2
    });
    expect(h.repository.getPersistedState(EXAM_SCOPE).threads[0]!.messages).toEqual(
      latest.threads[0]!.messages
    );
  });

  it('拒绝重试非最新的旧助手消息并说明原因，校验目标状态与活动运行', async () => {
    const h = createChatHarness();
    const created = await h.service.createThread(EXAM_SCOPE);
    const threadId = created.activeThreadId!;

    const first = await h.service.sendMessage({
      ...EXAM_SCOPE,
      threadId,
      content: '问题一'
    });
    const userId1 = first.threads[0]!.messages[0]!.id;
    const stoppedAssistantId = first.threads[0]!.messages[1]!.id;
    const call1 = await h.runtime.waitForCall(0);
    call1.push('第一轮片段');
    await h.events.waitFor(
      (event) => event.type === 'message-delta' && event.messageId === stoppedAssistantId
    );
    await h.service.stopMessage({ ...EXAM_SCOPE, threadId });

    const writesAfterStop = h.repository.writes.length;
    await expect(
      h.service.retryMessage({ ...EXAM_SCOPE, threadId, messageId: userId1 })
    ).rejects.toThrow('该消息不可重试');
    await expect(
      h.service.retryMessage({ ...EXAM_SCOPE, threadId, messageId: 'ghost' })
    ).rejects.toThrow('消息不存在');
    await expect(
      h.service.retryMessage({ ...EXAM_SCOPE, threadId, messageId: '' })
    ).rejects.toThrow('消息不存在');
    expect(h.repository.writes).toHaveLength(writesAfterStop);

    const second = await h.service.sendMessage({
      ...EXAM_SCOPE,
      threadId,
      content: '问题二'
    });
    const secondAssistantId = second.threads[0]!.messages[3]!.id;
    const call2 = await h.runtime.waitForCall(1);
    call2.push('第二轮');
    await h.events.waitFor(
      (event) => event.type === 'message-delta' && event.messageId === secondAssistantId
    );

    const writesWhileActive = h.repository.writes.length;
    await expect(
      h.service.retryMessage({
        ...EXAM_SCOPE,
        threadId,
        messageId: stoppedAssistantId
      })
    ).rejects.toThrow('当前对话正在生成回答，请先停止');
    expect(h.repository.writes).toHaveLength(writesWhileActive);
    expect((await h.getSnapshot()).threads[0]!.messages).toHaveLength(4);

    call2.push('完成');
    call2.finish();
    const secondFinal = await waitForAssistantUpdate(h, secondAssistantId);
    if (secondFinal.type !== 'message-updated') throw new Error('事件类型不符');
    expect(secondFinal.message).toMatchObject({
      status: 'complete',
      content: '第二轮完成'
    });

    const writesAfterSecond = h.repository.writes.length;
    const requestsAfterSecond = h.runtime.requests.length;
    await expect(
      h.service.retryMessage({
        ...EXAM_SCOPE,
        threadId,
        messageId: stoppedAssistantId
      })
    ).rejects.toThrow('仅支持重试最新的助手消息');
    await expect(
      h.service.retryMessage({
        ...EXAM_SCOPE,
        threadId,
        messageId: secondAssistantId
      })
    ).rejects.toThrow('该消息不可重试');
    expect(h.repository.writes).toHaveLength(writesAfterSecond);
    expect(h.runtime.requests).toHaveLength(requestsAfterSecond);
    expect((await h.getSnapshot()).threads[0]!.messages).toHaveLength(4);

    const errorHarness = createChatHarness();
    const errorThread = await errorHarness.service.createThread(EXAM_SCOPE);
    const errorThreadId = errorThread.activeThreadId!;
    const errorFirst = await errorHarness.service.sendMessage({
      ...EXAM_SCOPE,
      threadId: errorThreadId,
      content: '旧问题'
    });
    const olderErrorId = errorFirst.threads[0]!.messages[1]!.id;
    const errorCall = await errorHarness.runtime.waitForCall(0);
    errorCall.fail(new AgentRuntimeError('network'));
    await waitForAssistantUpdate(errorHarness, olderErrorId);
    const secondTurn = await errorHarness.service.sendMessage({
      ...EXAM_SCOPE,
      threadId: errorThreadId,
      content: '新问题'
    });
    const newerAssistantId = secondTurn.threads[0]!.messages[3]!.id;
    const secondCall = await errorHarness.runtime.waitForCall(1);
    secondCall.push('新回答');
    secondCall.finish();
    await waitForAssistantUpdate(errorHarness, newerAssistantId);
    await expect(
      errorHarness.service.retryMessage({
        ...EXAM_SCOPE,
        threadId: errorThreadId,
        messageId: olderErrorId
      })
    ).rejects.toThrow('仅支持重试最新的助手消息');
  });

  it('retryMessage 校验输入参数与目标前缺少用户消息的情况且不写盘', async () => {
    const h = createChatHarness();
    await expect(h.service.retryMessage(null)).rejects.toThrow('参数无效');
    await expect(
      h.service.retryMessage({ ...EXAM_SCOPE, threadId: 'missing', messageId: 'm1' })
    ).rejects.toThrow('对话线程不存在');

    const created = await h.service.createThread(EXAM_SCOPE);
    const threadId = created.activeThreadId!;
    const writesAfterCreate = h.repository.writes.length;
    await expect(
      h.service.retryMessage({ ...EXAM_SCOPE, threadId, messageId: 'ghost' })
    ).rejects.toThrow('消息不存在');
    await expect(
      h.service.retryMessage({ ...EXAM_SCOPE, threadId, messageId: '   ' })
    ).rejects.toThrow('消息不存在');
    expect(h.repository.writes).toHaveLength(writesAfterCreate);

    const timestamp = '2026-01-01T00:00:00.000Z';
    const seeded = createChatHarness();
    seeded.repository.seed(EXAM_SCOPE, {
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
      seeded.service.retryMessage({ ...EXAM_SCOPE, threadId: 't1', messageId: 'a1' })
    ).rejects.toThrow('找不到可重试的用户消息');
    expect(seeded.repository.writes).toEqual([]);
  });
});
