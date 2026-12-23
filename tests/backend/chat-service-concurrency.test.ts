import { afterEach, describe, expect, it } from 'vitest';
import {
  EXAM_SCOPE,
  createChatHarness,
  deferred,
  deltaEvents,
  disposeActiveChatHarnesses,
  updatedEvents,
  type BeforeWriteInfo
} from '../helpers/chat-harness';

afterEach(disposeActiveChatHarnesses);

describe('ChatService 并发流式增量与提交一致性', () => {
  it('线程一终态写盘挂起期间线程二推送的增量不会丢失或被覆盖', async () => {
    const h = createChatHarness();
    const first = await h.service.createThread({ ...EXAM_SCOPE, title: '线程一' });
    const thread1 = first.activeThreadId!;
    const second = await h.service.createThread({ ...EXAM_SCOPE, title: '线程二' });
    const thread2 = second.threads[1]!.id;

    const sent1 = await h.service.sendMessage({ ...EXAM_SCOPE, threadId: thread1, content: '一' });
    const assistant1 = sent1.threads[0]!.messages[1]!.id;
    const sent2 = await h.service.sendMessage({ ...EXAM_SCOPE, threadId: thread2, content: '二' });
    const assistant2 = sent2.threads[1]!.messages[1]!.id;

    const call1 = await h.runtime.waitForCall(0);
    const call2 = await h.runtime.waitForCall(1);
    expect(call1.request.threadId).toBe(thread1);
    expect(call2.request.threadId).toBe(thread2);

    call1.push('T1-');
    await h.events.waitFor(
      (event) => event.type === 'message-delta' && event.messageId === assistant1
    );
    call2.push('T2-a');
    await h.events.waitFor(
      (event) => event.type === 'message-delta' && event.messageId === assistant2
    );

    const writeStarted = deferred<BeforeWriteInfo>();
    const releaseWrite = deferred();
    let gated = false;
    h.repository.beforeWrite = async (info) => {
      if (gated) return;
      gated = true;
      writeStarted.resolve(info);
      await releaseWrite.promise;
    };
    const writesBeforeGate = h.repository.writes.length;

    call1.finish();
    await writeStarted.promise;
    expect(h.repository.writes).toHaveLength(writesBeforeGate);
    expect(
      updatedEvents(h.events.events).some((event) => event.message.id === assistant1)
    ).toBe(false);

    call2.push('-b');
    call2.push('-c');
    releaseWrite.resolve();

    const final1 = await h.events.waitFor(
      (event) => event.type === 'message-updated' && event.message.id === assistant1
    );
    if (final1.type !== 'message-updated') throw new Error('事件类型不符');
    expect(final1.message).toMatchObject({
      status: 'complete',
      content: 'T1-'
    });
    await h.events.waitUntil(
      (events) =>
        deltaEvents(events)
          .filter((event) => event.messageId === assistant2)
          .map((event) => event.delta)
          .join('|') === 'T2-a|-b|-c',
      { description: '线程二全部增量' }
    );
    call2.finish();
    const final2 = await h.events.waitFor(
      (event) => event.type === 'message-updated' && event.message.id === assistant2
    );
    if (final2.type !== 'message-updated') throw new Error('事件类型不符');
    expect(final2.message).toMatchObject({
      status: 'complete',
      content: 'T2-a-b-c'
    });

    const snapshot = await h.getSnapshot();
    const thread1Snapshot = snapshot.threads.find((thread) => thread.id === thread1)!;
    const thread2Snapshot = snapshot.threads.find((thread) => thread.id === thread2)!;
    expect(thread1Snapshot.messages[1]).toMatchObject({
      id: assistant1,
      status: 'complete',
      content: 'T1-'
    });
    expect(thread2Snapshot.messages[1]).toMatchObject({
      id: assistant2,
      status: 'complete',
      content: 'T2-a-b-c'
    });
    expect(h.repository.getPersistedState(EXAM_SCOPE)).toEqual({
      threads: snapshot.threads,
      activeThreadId: snapshot.activeThreadId
    });
    expect(
      deltaEvents(h.events.events)
        .filter((event) => event.messageId === assistant2)
        .map((event) => event.delta)
    ).toEqual(['T2-a', '-b', '-c']);
    const events = h.events.events;
    const thread1UpdateIndex = events.findIndex(
      (event) => event.type === 'message-updated' && event.message.id === assistant1
    );
    const thread2UpdateIndex = events.findIndex(
      (event) => event.type === 'message-updated' && event.message.id === assistant2
    );
    expect(thread1UpdateIndex).toBeGreaterThan(-1);
    expect(thread2UpdateIndex).toBeGreaterThan(thread1UpdateIndex);
    const thread2LastDeltaIndex = events
      .map((event, index) =>
        event.type === 'message-delta' && event.messageId === assistant2 ? index : -1
      )
      .reduce((latest, index) => Math.max(latest, index), -1);
    expect(thread2LastDeltaIndex).toBeLessThan(thread2UpdateIndex);
  });

  it('另一线程终态写盘失败恢复为错误终态时保留其它线程的实时流式增量', async () => {
    const h = createChatHarness();
    const first = await h.service.createThread({ ...EXAM_SCOPE, title: '线程一' });
    const thread1 = first.activeThreadId!;
    const second = await h.service.createThread({ ...EXAM_SCOPE, title: '线程二' });
    const thread2 = second.threads[1]!.id;

    const sent1 = await h.service.sendMessage({ ...EXAM_SCOPE, threadId: thread1, content: '一' });
    const assistant1 = sent1.threads[0]!.messages[1]!.id;
    const sent2 = await h.service.sendMessage({ ...EXAM_SCOPE, threadId: thread2, content: '二' });
    const assistant2 = sent2.threads[1]!.messages[1]!.id;

    const call1 = await h.runtime.waitForCall(0);
    const call2 = await h.runtime.waitForCall(1);
    call1.push('T1');
    await h.events.waitFor(
      (event) => event.type === 'message-delta' && event.messageId === assistant1
    );
    call2.push('T2-a');
    await h.events.waitFor(
      (event) => event.type === 'message-delta' && event.messageId === assistant2
    );

    h.repository.failNextWrite = true;
    const writeStarted = deferred<BeforeWriteInfo>();
    const releaseWrite = deferred();
    let gated = false;
    h.repository.beforeWrite = async (info) => {
      if (gated) return;
      gated = true;
      writeStarted.resolve(info);
      await releaseWrite.promise;
    };
    const writesBeforeFailure = h.repository.writes.length;
    const attemptsBeforeFailure = h.repository.writeAttempts.length;

    call1.finish();
    await writeStarted.promise;
    call2.push('-b');
    releaseWrite.resolve();

    const recovered = await h.events.waitFor(
      (event) => event.type === 'message-updated' && event.message.id === assistant1
    );
    if (recovered.type !== 'message-updated') throw new Error('事件类型不符');
    await h.events.waitFor(
      (event) =>
        event.type === 'message-delta' &&
        event.messageId === assistant2 &&
        event.delta === '-b'
    );

    expect(h.warnings.some((warning) => warning.includes('对话线程终态保存失败'))).toBe(true);
    expect(h.repository.writes).toHaveLength(writesBeforeFailure + 1);
    expect(h.repository.writeAttempts).toHaveLength(attemptsBeforeFailure + 2);
    const persisted = h.repository.getPersistedState(EXAM_SCOPE);
    const persistedThread1 = persisted.threads.find((thread) => thread.id === thread1)!;
    expect(persistedThread1.messages[1]).toMatchObject({
      id: assistant1,
      status: 'error',
      content: 'T1',
      attempt: 1,
      errorCode: 'unknown',
      errorMessage: '回答保存失败，请重试'
    });
    expect(recovered.message).toEqual(persistedThread1.messages[1]);
    expect(updatedEvents(h.events.events)).toHaveLength(1);
    expect(
      updatedEvents(h.events.events).some((event) => event.message.status === 'complete')
    ).toBe(false);

    const snapshotAfterRecovery = await h.getSnapshot();
    const snapshotThread1 = snapshotAfterRecovery.threads.find(
      (thread) => thread.id === thread1
    )!;
    const snapshotThread2 = snapshotAfterRecovery.threads.find(
      (thread) => thread.id === thread2
    )!;
    expect(snapshotThread1.messages[1]).toEqual(persistedThread1.messages[1]);
    expect(snapshotThread2.messages[1]).toMatchObject({
      id: assistant2,
      status: 'streaming',
      content: 'T2-a-b'
    });
    const persistedThread2 = persisted.threads.find((thread) => thread.id === thread2)!;
    expect(persistedThread2.messages[1]).toMatchObject({
      status: 'streaming',
      content: 'T2-a-b'
    });

    call2.finish();
    const final2 = await h.events.waitFor(
      (event) => event.type === 'message-updated' && event.message.id === assistant2
    );
    if (final2.type !== 'message-updated') throw new Error('事件类型不符');
    expect(final2.message).toMatchObject({
      status: 'complete',
      content: 'T2-a-b'
    });

    const finalSnapshot = await h.getSnapshot();
    expect(
      finalSnapshot.threads.find((thread) => thread.id === thread1)!.messages[1]
    ).toMatchObject({
      id: assistant1,
      status: 'error',
      content: 'T1',
      errorMessage: '回答保存失败，请重试'
    });
    expect(
      finalSnapshot.threads.find((thread) => thread.id === thread2)!.messages[1]
    ).toMatchObject({
      id: assistant2,
      status: 'complete',
      content: 'T2-a-b'
    });
    expect(h.repository.getPersistedState(EXAM_SCOPE)).toEqual({
      threads: finalSnapshot.threads,
      activeThreadId: finalSnapshot.activeThreadId
    });
  });
});
