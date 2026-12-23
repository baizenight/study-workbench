import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ChatStreamEvent, ChatThreadState } from '../../src/shared/chat';
import {
  EXAM_SCOPE,
  createChatHarness,
  createEventRecorder,
  deferred,
  disposeActiveChatHarnesses,
  updatedEvents
} from '../helpers/chat-harness';

afterEach(disposeActiveChatHarnesses);

describe('ChatService 生命周期与事件出口', () => {
  it('deleteThread 删除正在生成的线程时先中止并结算运行再删除，其他线程保留', async () => {
    const h = createChatHarness();
    const first = await h.service.createThread({ ...EXAM_SCOPE, title: '保留' });
    const second = await h.service.createThread({ ...EXAM_SCOPE, title: '删除' });
    const firstId = first.threads[0]!.id;
    const secondId = second.threads[1]!.id;
    expect(second.activeThreadId).toBe(secondId);

    const sent = await h.service.sendMessage({
      ...EXAM_SCOPE,
      threadId: secondId,
      content: '生成中删除'
    });
    const assistantId = sent.threads[1]!.messages[1]!.id;
    const call = await h.runtime.waitForCall(0);
    call.push('部分');
    await h.events.waitFor(
      (event) => event.type === 'message-delta' && event.messageId === assistantId
    );

    const afterDelete = await h.service.deleteThread({
      ...EXAM_SCOPE,
      threadId: secondId
    });
    expect(call.request.signal.aborted).toBe(true);
    await call.done;
    expect(afterDelete.threads.map((thread) => thread.id)).toEqual([firstId]);
    expect(afterDelete.activeThreadId).toBe(firstId);
    const stoppedEvents = updatedEvents(h.events.events);
    expect(stoppedEvents).toHaveLength(1);
    expect(stoppedEvents[0]!.message).toMatchObject({
      id: assistantId,
      status: 'stopped',
      content: '部分'
    });
    expect(h.repository.writes.at(-1)!.state.threads.map((thread) => thread.id)).toEqual([
      firstId
    ]);

    const afterDeleteInactive = await h.service.deleteThread({
      ...EXAM_SCOPE,
      threadId: firstId
    });
    expect(afterDeleteInactive.threads).toEqual([]);
    expect(afterDeleteInactive.activeThreadId).toBeNull();
  });

  it('dispose 中止所有作用域的活动运行、结算落盘，且可重复调用不产生新写入', async () => {
    const h = createChatHarness({ explorationChat: true });
    const exam = await h.service.createThread({
      mode: 'exam',
      workspaceId: 'ws-1',
      title: '备考'
    });
    const exploration = await h.service.createThread({
      mode: 'exploration',
      workspaceId: 'ws-2',
      title: '探索'
    });
    const examThreadId = exam.activeThreadId!;
    const explorationThreadId = exploration.activeThreadId!;

    const sentExam = await h.service.sendMessage({
      mode: 'exam',
      workspaceId: 'ws-1',
      threadId: examThreadId,
      content: '开始一'
    });
    const sentExploration = await h.service.sendMessage({
      mode: 'exploration',
      workspaceId: 'ws-2',
      threadId: explorationThreadId,
      content: '开始二'
    });
    const examAssistantId = sentExam.threads[0]!.messages[1]!.id;
    const explorationAssistantId = sentExploration.threads[0]!.messages[1]!.id;

    const examCall = await h.runtime.waitForCall(0);
    const explorationCall = await h.runtime.waitForCall(1);
    expect(examCall.request.threadId).toBe(examThreadId);
    expect(explorationCall.request.threadId).toBe(explorationThreadId);
    examCall.push('内容一');
    explorationCall.push('内容二');
    await h.events.waitUntil(
      (events) =>
        events.filter((event) => event.type === 'message-delta').length >= 2,
      { description: '两个作用域的首个增量' }
    );

    await h.service.dispose();
    expect(examCall.request.signal.aborted).toBe(true);
    expect(explorationCall.request.signal.aborted).toBe(true);
    await Promise.all([examCall.done, explorationCall.done]);

    const finals = updatedEvents(h.events.events);
    expect(finals).toHaveLength(2);
    expect(
      finals.find((event) => event.message.id === examAssistantId)!.message
    ).toMatchObject({ status: 'stopped', content: '内容一' });
    expect(
      finals.find((event) => event.message.id === explorationAssistantId)!.message
    ).toMatchObject({ status: 'stopped', content: '内容二' });

    const examSnapshot = await h.service.getSnapshot({
      mode: 'exam',
      workspaceId: 'ws-1'
    });
    expect(examSnapshot.threads[0]!.messages[1]).toMatchObject({
      status: 'stopped',
      content: '内容一'
    });
    const explorationSnapshot = await h.service.getSnapshot({
      mode: 'exploration',
      workspaceId: 'ws-2'
    });
    expect(explorationSnapshot.threads[0]!.messages[1]).toMatchObject({
      status: 'stopped',
      content: '内容二'
    });
    expect(
      h.repository.getPersistedState({ mode: 'exam', workspaceId: 'ws-1' })
    ).toEqual({
      threads: examSnapshot.threads,
      activeThreadId: examSnapshot.activeThreadId
    });
    expect(
      h.repository.getPersistedState({ mode: 'exploration', workspaceId: 'ws-2' })
    ).toEqual({
      threads: explorationSnapshot.threads,
      activeThreadId: explorationSnapshot.activeThreadId
    });

    const writesAfterDispose = h.repository.writes.length;
    const eventsAfterDispose = h.events.events.length;
    await h.service.dispose();
    expect(h.repository.writes).toHaveLength(writesAfterDispose);
    expect(h.events.events).toHaveLength(eventsAfterDispose);
  });

  it('事件回调抛错不会中断运行并触发 onWarning，终态仍完成落盘', async () => {
    const onWarning = vi.fn();
    const h = createChatHarness({
      onStreamEvent: () => {
        throw new Error('渲染进程已关闭');
      },
      onWarning
    });
    const created = await h.service.createThread(EXAM_SCOPE);
    const threadId = created.activeThreadId!;
    const sent = await h.service.sendMessage({ ...EXAM_SCOPE, threadId, content: '你好' });
    const assistantId = sent.threads[0]!.messages[1]!.id;
    const call = await h.runtime.waitForCall(0);
    call.push('你好');
    call.push('，世界');
    call.finish();

    const finalEvent = await h.events.waitFor(
      (event) => event.type === 'message-updated' && event.message.id === assistantId
    );
    if (finalEvent.type !== 'message-updated') throw new Error('事件类型不符');
    expect(finalEvent.message).toMatchObject({
      status: 'complete',
      content: '你好，世界'
    });
    expect(h.warnings.some((warning) =>
      warning.includes('对话流事件订阅回调异常') && warning.includes('渲染进程已关闭')
    )).toBe(true);
    expect(onWarning).toHaveBeenCalled();
    expect(h.repository.getPersistedState(EXAM_SCOPE).threads[0]!.messages[1]).toMatchObject({
      status: 'complete',
      content: '你好，世界'
    });
  });

  it('setEventSink 覆盖事件出口后旧回调不再收到事件，传 undefined 时静默运行', async () => {
    const h = createChatHarness();
    const replaced = createEventRecorder();
    h.service.setEventSink((event) => replaced.push(event));

    const created = await h.service.createThread(EXAM_SCOPE);
    const threadId = created.activeThreadId!;
    const sent = await h.service.sendMessage({ ...EXAM_SCOPE, threadId, content: '你好' });
    const assistantId = sent.threads[0]!.messages[1]!.id;
    const call = await h.runtime.waitForCall(0);
    call.push('你好');
    call.push('，世界');
    call.finish();
    const finalEvent = await replaced.waitFor(
      (event) => event.type === 'message-updated' && event.message.id === assistantId
    );
    if (finalEvent.type !== 'message-updated') throw new Error('事件类型不符');
    expect(finalEvent.message).toMatchObject({ status: 'complete', content: '你好，世界' });
    expect(replaced.events.map((event) => event.type)).toEqual([
      'message-delta',
      'message-delta',
      'message-updated'
    ]);
    expect(h.events.events).toEqual([]);

    h.service.setEventSink(undefined);
    const second = await h.service.createThread({ mode: 'exam', workspaceId: 'ws-2' });
    const secondThreadId = second.activeThreadId!;
    const secondSent = await h.service.sendMessage({
      mode: 'exam',
      workspaceId: 'ws-2',
      threadId: secondThreadId,
      content: '静默'
    });
    const secondAssistantId = secondSent.threads[0]!.messages[1]!.id;
    const finalWrite = deferred<ChatThreadState>();
    h.repository.beforeWrite = (info) => {
      const thread = info.state.threads.find((candidate) => candidate.id === secondThreadId);
      if (thread?.messages[1]?.status === 'complete') {
        finalWrite.resolve(info.state);
      }
    };
    const secondCall = await h.runtime.waitForCall(1);
    secondCall.push('静默回答');
    secondCall.finish();
    const persistedState = await finalWrite.promise;
    expect(
      persistedState.threads[0]!.messages.find((message) => message.id === secondAssistantId)
    ).toMatchObject({ status: 'complete', content: '静默回答' });

    const silentSnapshot = await h.getSnapshot({ mode: 'exam', workspaceId: 'ws-2' });
    expect(silentSnapshot.threads[0]!.messages[1]).toMatchObject({
      status: 'complete',
      content: '静默回答'
    });
    expect(replaced.events.some((event) => event.workspaceId === 'ws-2')).toBe(false);
    expect(h.events.events).toEqual([]);
    const allEvents: ChatStreamEvent[] = replaced.events;
    expect(allEvents.every((event) => event.workspaceId === 'ws-1')).toBe(true);
  });
});
