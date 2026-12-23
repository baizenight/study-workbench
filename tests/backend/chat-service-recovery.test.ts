import { promises as fs } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { AgentRuntimeError } from '../../src/main/backend/agent-runtime';
import { ChatService } from '../../src/main/backend/chat-service';
import { ChatStateStore } from '../../src/main/backend/chat-state-store';
import { createDefaultModeRegistry } from '../../src/main/backend/mode-runtime';
import { FileThreadRepository } from '../../src/main/backend/thread-repository';
import type { ChatThreadState } from '../../src/shared/chat';
import {
  EXAM_SCOPE,
  MemoryThreadRepository,
  createChatHarness,
  createControllableRuntime,
  createEventRecorder,
  createFileChatHarness,
  disposeActiveChatHarnesses,
  updatedEvents
} from '../helpers/chat-harness';
import { createTempDir, removeTempDir } from '../helpers/temp-dir';

afterEach(disposeActiveChatHarnesses);

const LEGACY_TIMESTAMP = '2026-12-22T08:00:00.000Z';

function legacyStreamingState(): ChatThreadState {
  return {
    threads: [
      {
        id: 'legacy-thread',
        title: '遗留对话',
        createdAt: LEGACY_TIMESTAMP,
        updatedAt: LEGACY_TIMESTAMP,
        messages: [
          {
            id: 'legacy-user',
            role: 'user',
            content: '原始问题',
            status: 'complete',
            createdAt: LEGACY_TIMESTAMP
          },
          {
            id: 'legacy-assistant',
            role: 'assistant',
            content: '半截回答',
            status: 'streaming',
            createdAt: LEGACY_TIMESTAMP,
            attempt: 1,
            replyToMessageId: 'legacy-user',
            errorCode: 'network',
            errorMessage: '旧错误'
          }
        ]
      },
      {
        id: 'legacy-user-thread',
        title: '流式用户消息',
        createdAt: LEGACY_TIMESTAMP,
        updatedAt: LEGACY_TIMESTAMP,
        messages: [
          {
            id: 'legacy-streaming-user',
            role: 'user',
            content: '未完成落盘的用户输入',
            status: 'streaming',
            createdAt: LEGACY_TIMESTAMP
          }
        ]
      }
    ],
    activeThreadId: 'legacy-thread'
  };
}

describe('ChatService 崩溃恢复、终态一致性与并发增量', () => {
  it('加载遗留 streaming 状态时规范化为可重试终态 persisted 到仓库，并可立即重试', async () => {
    const h = createChatHarness();
    h.repository.seed(EXAM_SCOPE, legacyStreamingState());

    const snapshot = await h.getSnapshot();
    expect(snapshot.activeThreadId).toBe('legacy-thread');
    const legacyAssistant = snapshot.threads[0]!.messages[1]!;
    expect(legacyAssistant).toMatchObject({
      id: 'legacy-assistant',
      role: 'assistant',
      status: 'stopped',
      content: '半截回答',
      attempt: 1,
      replyToMessageId: 'legacy-user'
    });
    expect(legacyAssistant.errorCode).toBeUndefined();
    expect(legacyAssistant.errorMessage).toBeUndefined();
    expect(snapshot.threads[1]!.messages[0]).toMatchObject({
      id: 'legacy-streaming-user',
      role: 'user',
      status: 'complete',
      content: '未完成落盘的用户输入'
    });
    expect(snapshot.threads.flatMap((thread) => thread.messages).some(
      (message) => message.status === 'streaming'
    )).toBe(false);
    expect(h.repository.writes).toHaveLength(1);
    expect(h.repository.getPersistedState(EXAM_SCOPE)).toEqual({
      threads: snapshot.threads,
      activeThreadId: snapshot.activeThreadId
    });

    await h.getSnapshot();
    expect(h.repository.reads).toHaveLength(1);
    expect(h.repository.writes).toHaveLength(1);

    const retried = await h.service.retryMessage({
      ...EXAM_SCOPE,
      threadId: 'legacy-thread',
      messageId: 'legacy-assistant'
    });
    const newAssistant = retried.threads[0]!.messages[2]!;
    expect(newAssistant).toMatchObject({
      role: 'assistant',
      status: 'streaming',
      attempt: 2,
      replyToMessageId: 'legacy-user'
    });
    const call = await h.runtime.waitForCall(0);
    expect(call.request.messages).toEqual([{ role: 'user', content: '原始问题' }]);
    call.push('重试成功');
    call.finish();
    const retryEvent = await h.events.waitFor(
      (event) => event.type === 'message-updated' && event.message.id === newAssistant.id
    );
    if (retryEvent.type !== 'message-updated') throw new Error('事件类型不符');
    expect(retryEvent.message).toMatchObject({
      status: 'complete',
      content: '重试成功',
      attempt: 2
    });

    const latest = await h.getSnapshot();
    expect(latest.threads[0]!.messages[1]).toMatchObject({
      status: 'stopped',
      content: '半截回答',
      attempt: 1
    });
    expect(latest.threads[0]!.messages[2]).toMatchObject({
      status: 'complete',
      content: '重试成功',
      attempt: 2
    });
    expect(h.repository.getPersistedState(EXAM_SCOPE)).toEqual({
      threads: latest.threads,
      activeThreadId: latest.activeThreadId
    });
  });

  it('磁盘上的遗留 streaming 状态经加载规范化后写回 threads.json，重启后保持 stopped', async () => {
    const dataRoot = await createTempDir();
    try {
      const writer = new FileThreadRepository({ dataRoot });
      await writer.write(EXAM_SCOPE, legacyStreamingState());
      const filePath = path.join(
        dataRoot,
        'workspaces',
        'exam',
        'ws-1',
        'threads',
        'threads.json'
      );
      expect(await fs.readFile(filePath, 'utf8')).toContain('"status": "streaming"');

      const h = createFileChatHarness(dataRoot);
      try {
        const snapshot = await h.getSnapshot();
        expect(snapshot.threads[0]!.messages[1]).toMatchObject({
          id: 'legacy-assistant',
          status: 'stopped',
          content: '半截回答'
        });
        expect(snapshot.threads[0]!.messages[1]!.errorCode).toBeUndefined();
        expect(snapshot.threads[0]!.messages[1]!.errorMessage).toBeUndefined();
        expect(snapshot.threads[1]!.messages[0]).toMatchObject({
          id: 'legacy-streaming-user',
          status: 'complete'
        });

        const onDisk = JSON.parse(await fs.readFile(filePath, 'utf8')) as ChatThreadState;
        expect(onDisk).toEqual({
          threads: snapshot.threads,
          activeThreadId: snapshot.activeThreadId
        });
        expect(await fs.readFile(filePath, 'utf8')).not.toContain('"streaming"');
        expect(h.warnings).toEqual([]);

        await h.restart();
        const afterRestart = await h.getSnapshot();
        expect(afterRestart).toEqual(snapshot);
        expect(h.warnings).toEqual([]);
      } finally {
        await h.dispose();
      }
    } finally {
      await removeTempDir(dataRoot);
    }
  });

  it('终态写盘失败时当前会话内恢复为可重试错误并落盘，无需重启即可重试与继续发送', async () => {
    const h = createChatHarness();
    const created = await h.service.createThread(EXAM_SCOPE);
    const threadId = created.activeThreadId!;
    const sent = await h.service.sendMessage({ ...EXAM_SCOPE, threadId, content: '问题' });
    const assistantId = sent.threads[0]!.messages[1]!.id;
    const initialWrites = h.repository.writes.length;
    const initialAttempts = h.repository.writeAttempts.length;
    expect(initialWrites).toBe(2);
    h.repository.failNextWrite = true;

    const call = await h.runtime.waitForCall(0);
    call.push('答复');
    call.finish();

    const recoveredEvent = await h.events.waitFor(
      (event) => event.type === 'message-updated' && event.message.id === assistantId
    );
    if (recoveredEvent.type !== 'message-updated') throw new Error('事件类型不符');

    expect(h.warnings.some((warning) => warning.includes('对话线程终态保存失败'))).toBe(true);
    expect(h.repository.writes).toHaveLength(initialWrites + 1);
    expect(h.repository.writeAttempts).toHaveLength(initialAttempts + 2);
    const persistedAfterFailure = h.repository.getPersistedState(EXAM_SCOPE);
    const persistedAssistant = persistedAfterFailure.threads[0]!.messages[1]!;
    expect(persistedAssistant).toMatchObject({
      id: assistantId,
      status: 'error',
      content: '答复',
      attempt: 1,
      errorCode: 'unknown',
      errorMessage: '回答保存失败，请重试'
    });
    expect(recoveredEvent.message).toEqual(persistedAssistant);
    expect(updatedEvents(h.events.events)).toHaveLength(1);
    expect(
      updatedEvents(h.events.events).some((event) => event.message.status === 'complete')
    ).toBe(false);

    const snapshotAfterFailure = await h.getSnapshot();
    expect(snapshotAfterFailure.threads).toEqual(persistedAfterFailure.threads);
    expect(snapshotAfterFailure.activeThreadId).toBe(persistedAfterFailure.activeThreadId);
    expect(snapshotAfterFailure.threads[0]!.messages[1]).toMatchObject({
      id: assistantId,
      status: 'error',
      content: '答复',
      errorCode: 'unknown',
      errorMessage: '回答保存失败，请重试'
    });

    const retried = await h.service.retryMessage({
      ...EXAM_SCOPE,
      threadId,
      messageId: assistantId
    });
    const retryAssistant = retried.threads[0]!.messages[2]!;
    expect(retryAssistant).toMatchObject({
      role: 'assistant',
      status: 'streaming',
      attempt: 2
    });
    const retryCall = await h.runtime.waitForCall(1);
    expect(retryCall.request).toMatchObject({ threadId, attempt: 2 });
    expect(retryCall.request.messages).toEqual([{ role: 'user', content: '问题' }]);
    retryCall.push('重试答复');
    retryCall.finish();
    const retryEvent = await h.events.waitFor(
      (event) => event.type === 'message-updated' && event.message.id === retryAssistant.id
    );
    if (retryEvent.type !== 'message-updated') throw new Error('事件类型不符');
    expect(retryEvent.message).toMatchObject({
      status: 'complete',
      content: '重试答复',
      attempt: 2
    });

    const afterRetry = await h.getSnapshot();
    expect(afterRetry.threads[0]!.messages[1]).toMatchObject(persistedAssistant);
    expect(afterRetry.threads[0]!.messages[2]).toMatchObject({
      id: retryAssistant.id,
      status: 'complete',
      content: '重试答复',
      attempt: 2
    });
    expect(h.repository.getPersistedState(EXAM_SCOPE)).toEqual({
      threads: afterRetry.threads,
      activeThreadId: afterRetry.activeThreadId
    });

    const continued = await h.service.sendMessage({
      ...EXAM_SCOPE,
      threadId,
      content: '继续问'
    });
    const followUp = continued.threads[0]!.messages[4]!;
    expect(continued.threads[0]!.messages[3]).toMatchObject({
      role: 'user',
      content: '继续问',
      status: 'complete'
    });
    expect(followUp).toMatchObject({ role: 'assistant', status: 'streaming', attempt: 1 });
    const continueCall = await h.runtime.waitForCall(2);
    continueCall.push('继续答复');
    continueCall.finish();
    await h.events.waitFor(
      (event) => event.type === 'message-updated' && event.message.id === followUp.id
    );
    const finalSnapshot = await h.getSnapshot();
    expect(finalSnapshot.threads[0]!.messages[1]).toMatchObject({
      id: assistantId,
      status: 'error',
      content: '答复',
      errorMessage: '回答保存失败，请重试'
    });
    expect(finalSnapshot.threads[0]!.messages[4]).toMatchObject({
      status: 'complete',
      content: '继续答复'
    });
    expect(h.repository.getPersistedState(EXAM_SCOPE)).toEqual({
      threads: finalSnapshot.threads,
      activeThreadId: finalSnapshot.activeThreadId
    });

    await h.restart();
    const afterRestart = await h.getSnapshot();
    expect(afterRestart.threads).toEqual(finalSnapshot.threads);
    expect(h.repository.getPersistedState(EXAM_SCOPE)).toEqual({
      threads: afterRestart.threads,
      activeThreadId: afterRestart.activeThreadId
    });
  });

  it('终态与恢复终态都写盘失败时当前会话内自愈为可重试错误，后续重试合并落盘且重启保留', async () => {
    const h = createChatHarness();
    const created = await h.service.createThread(EXAM_SCOPE);
    const threadId = created.activeThreadId!;
    const sent = await h.service.sendMessage({ ...EXAM_SCOPE, threadId, content: '问题' });
    const assistantId = sent.threads[0]!.messages[1]!.id;

    const call = await h.runtime.waitForCall(0);
    call.push('部分答复');
    h.repository.failWrites = true;
    call.finish();

    const recoveredEvent = await h.events.waitFor(
      (event) => event.type === 'message-updated' && event.message.id === assistantId
    );
    if (recoveredEvent.type !== 'message-updated') throw new Error('事件类型不符');

    expect(h.warnings.some((warning) => warning.includes('对话线程终态保存失败'))).toBe(true);
    expect(h.warnings.some((warning) => warning.includes('对话线程恢复终态落盘失败'))).toBe(true);
    const diskAfterFailure = h.repository.getPersistedState(EXAM_SCOPE);
    expect(diskAfterFailure.threads[0]!.messages[1]).toMatchObject({
      id: assistantId,
      status: 'streaming',
      content: ''
    });
    const snapshotAfterFailure = await h.getSnapshot();
    expect(snapshotAfterFailure.threads[0]!.messages[1]).toMatchObject({
      id: assistantId,
      status: 'error',
      content: '部分答复',
      attempt: 1,
      errorCode: 'unknown',
      errorMessage: '回答保存失败，请重试'
    });
    expect(recoveredEvent.message).toEqual(snapshotAfterFailure.threads[0]!.messages[1]);
    expect(updatedEvents(h.events.events)).toHaveLength(1);

    await h.service.getSnapshot({ mode: 'exam', workspaceId: 'ws-other' });
    const afterScopeSwitch = await h.getSnapshot();
    expect(afterScopeSwitch.threads[0]!.messages[1]).toMatchObject({
      id: assistantId,
      status: 'error',
      content: '部分答复',
      errorMessage: '回答保存失败，请重试'
    });

    h.repository.failWrites = false;
    const retried = await h.service.retryMessage({
      ...EXAM_SCOPE,
      threadId,
      messageId: assistantId
    });
    const retryAssistant = retried.threads[0]!.messages[2]!;
    const retryCall = await h.runtime.waitForCall(1);
    retryCall.push('重试答复');
    retryCall.finish();
    await h.events.waitFor(
      (event) => event.type === 'message-updated' && event.message.id === retryAssistant.id
    );

    const finalSnapshot = await h.getSnapshot();
    expect(finalSnapshot.threads[0]!.messages[1]).toMatchObject({
      id: assistantId,
      status: 'error',
      content: '部分答复',
      errorMessage: '回答保存失败，请重试'
    });
    expect(finalSnapshot.threads[0]!.messages[2]).toMatchObject({
      id: retryAssistant.id,
      status: 'complete',
      content: '重试答复',
      attempt: 2
    });
    expect(h.repository.getPersistedState(EXAM_SCOPE)).toEqual({
      threads: finalSnapshot.threads,
      activeThreadId: finalSnapshot.activeThreadId
    });

    await h.restart();
    const afterRestart = await h.getSnapshot();
    expect(afterRestart.threads).toEqual(finalSnapshot.threads);
  });

  it('stopMessage 将无活动 run 的孤儿 streaming 修复为 stopped，且磁盘/快照/广播一致', async () => {
    const repository = new MemoryThreadRepository();
    const store = new ChatStateStore({ repository });
    const events = createEventRecorder();
    const warnings: string[] = [];
    const threadId = 'orphan-thread';
    const createdAt = '2026-12-23T00:00:00.000Z';
    const orphanUpdatedAt = '2026-12-23T00:00:01.000Z';
    const repairedAt = '2026-12-23T00:00:02.000Z';
    const service = new ChatService({
      repository,
      store,
      modes: createDefaultModeRegistry({ examExecutor: createControllableRuntime() }),
      resolveWorkspace: () => true,
      now: () => repairedAt,
      onStreamEvent: (event) => events.push(event),
      onWarning: (warning) => warnings.push(warning)
    });

    try {
      const orphanState: ChatThreadState = {
        threads: [
          {
            id: threadId,
            title: '孤儿流式线程',
            createdAt,
            updatedAt: orphanUpdatedAt,
            messages: [
              {
                id: 'orphan-user',
                role: 'user',
                content: '孤儿问题',
                status: 'complete',
                createdAt
              },
              {
                id: 'orphan-assistant',
                role: 'assistant',
                content: '半截回答',
                status: 'streaming',
                createdAt: orphanUpdatedAt,
                attempt: 1,
                replyToMessageId: 'orphan-user',
                errorCode: 'network',
                errorMessage: '旧错误'
              }
            ]
          }
        ],
        activeThreadId: threadId
      };
      await store.mutate(EXAM_SCOPE, () => orphanState);

      const stopped = await service.stopMessage({ ...EXAM_SCOPE, threadId });
      const stoppedAssistant = stopped.threads[0]!.messages[1]!;
      expect(stoppedAssistant).toMatchObject({
        id: 'orphan-assistant',
        role: 'assistant',
        status: 'stopped',
        content: '半截回答',
        attempt: 1,
        replyToMessageId: 'orphan-user'
      });
      expect(stoppedAssistant).not.toHaveProperty('errorCode');
      expect(stoppedAssistant).not.toHaveProperty('errorMessage');
      expect(stopped.threads[0]!.updatedAt).toBe(repairedAt);
      expect(repository.getPersistedState(EXAM_SCOPE)).toEqual({
        threads: stopped.threads,
        activeThreadId: stopped.activeThreadId
      });
      const broadcast = updatedEvents(events.events);
      expect(broadcast).toHaveLength(1);
      expect(broadcast[0]).toMatchObject({
        type: 'message-updated',
        mode: EXAM_SCOPE.mode,
        workspaceId: EXAM_SCOPE.workspaceId,
        threadId,
        message: stoppedAssistant
      });
      expect(await service.getSnapshot(EXAM_SCOPE)).toEqual(stopped);
      expect(warnings).toEqual([]);
    } finally {
      await service.dispose();
    }
  });

  it('终态与恢复终态都写盘失败后直接重启，磁盘残留 streaming 归一化为 stopped 并可重试', async () => {
    const h = createChatHarness();
    const created = await h.service.createThread(EXAM_SCOPE);
    const threadId = created.activeThreadId!;
    const sent = await h.service.sendMessage({ ...EXAM_SCOPE, threadId, content: '问题' });
    const assistantId = sent.threads[0]!.messages[1]!.id;
    h.repository.failWrites = true;

    const call = await h.runtime.waitForCall(0);
    call.push('半截回答');
    call.finish();
    const recoveredEvent = await h.events.waitFor(
      (event) => event.type === 'message-updated' && event.message.id === assistantId
    );
    if (recoveredEvent.type !== 'message-updated') throw new Error('事件类型不符');
    expect(recoveredEvent.message).toMatchObject({
      id: assistantId,
      status: 'error',
      content: '半截回答',
      errorCode: 'unknown',
      errorMessage: '回答保存失败，请重试'
    });
    expect(h.repository.getPersistedState(EXAM_SCOPE).threads[0]!.messages[1]).toMatchObject({
      id: assistantId,
      status: 'streaming',
      content: ''
    });

    h.repository.failWrites = false;
    await h.restart();
    const reloaded = await h.getSnapshot();
    const normalized = reloaded.threads[0]!.messages[1]!;
    expect(normalized).toMatchObject({
      id: assistantId,
      status: 'stopped',
      content: '',
      attempt: 1
    });
    expect(normalized.errorCode).toBeUndefined();
    expect(normalized.errorMessage).toBeUndefined();
    expect(h.repository.getPersistedState(EXAM_SCOPE)).toEqual({
      threads: reloaded.threads,
      activeThreadId: reloaded.activeThreadId
    });

    const retried = await h.service.retryMessage({
      ...EXAM_SCOPE,
      threadId,
      messageId: assistantId
    });
    const retryAssistant = retried.threads[0]!.messages[2]!;
    expect(retryAssistant).toMatchObject({
      role: 'assistant',
      status: 'streaming',
      attempt: 2
    });
    const retryCall = await h.runtime.waitForCall(1);
    expect(retryCall.request.messages).toEqual([{ role: 'user', content: '问题' }]);
    retryCall.push('重试答复');
    retryCall.finish();
    await h.events.waitFor(
      (event) => event.type === 'message-updated' && event.message.id === retryAssistant.id
    );
    const finalSnapshot = await h.getSnapshot();
    expect(finalSnapshot.threads[0]!.messages[1]).toMatchObject({
      id: assistantId,
      status: 'stopped',
      content: '',
      attempt: 1
    });
    expect(finalSnapshot.threads[0]!.messages[2]).toMatchObject({
      id: retryAssistant.id,
      status: 'complete',
      content: '重试答复',
      attempt: 2
    });
    expect(h.repository.getPersistedState(EXAM_SCOPE)).toEqual({
      threads: finalSnapshot.threads,
      activeThreadId: finalSnapshot.activeThreadId
    });
  });

  it('完整重启后恢复线程、全部消息与 activeThreadId，且重试上下文保持正确', async () => {
    const h = createChatHarness();
    const created = await h.service.createThread({ ...EXAM_SCOPE, title: '重启恢复' });
    const threadId = created.activeThreadId!;
    const rawFirst = '  第一问\n  保留原文  ';

    const turn1 = await h.service.sendMessage({ ...EXAM_SCOPE, threadId, content: rawFirst });
    const assistant1Id = turn1.threads[0]!.messages[1]!.id;
    const call1 = await h.runtime.waitForCall(0);
    call1.push('答一');
    call1.finish();
    await h.events.waitFor(
      (event) => event.type === 'message-updated' && event.message.id === assistant1Id
    );

    const turn2 = await h.service.sendMessage({ ...EXAM_SCOPE, threadId, content: '第二问' });
    const userId2 = turn2.threads[0]!.messages[2]!.id;
    const assistant2Id = turn2.threads[0]!.messages[3]!.id;
    const call2 = await h.runtime.waitForCall(1);
    call2.fail(new AgentRuntimeError('network'));
    await h.events.waitFor(
      (event) => event.type === 'message-updated' && event.message.id === assistant2Id
    );
    const otherThread = await h.service.createThread({ ...EXAM_SCOPE, title: '另一个线程' });
    const otherThreadId = otherThread.threads[1]!.id;
    const beforeRestart = await h.getSnapshot();
    expect(beforeRestart.activeThreadId).toBe(otherThreadId);
    expect(beforeRestart.activeThreadId).not.toBe(threadId);
    expect(beforeRestart.threads[0]!.messages).toHaveLength(4);

    await h.restart();
    const writesBeforeRead = h.repository.writes.length;
    const afterRestart = await h.getSnapshot();
    expect(afterRestart).toEqual(beforeRestart);
    expect(afterRestart.activeThreadId).toBe(otherThreadId);
    expect(afterRestart.threads.map((thread) => thread.title)).toEqual([
      '重启恢复',
      '另一个线程'
    ]);
    expect(afterRestart.threads[0]!.title).toBe('重启恢复');
    expect(afterRestart.threads[0]!.messages.map((message) => message.status)).toEqual([
      'complete',
      'complete',
      'complete',
      'error'
    ]);
    expect(afterRestart.threads[0]!.messages[0]).toMatchObject({
      role: 'user',
      content: rawFirst
    });
    expect(afterRestart.threads[0]!.messages[1]).toMatchObject({
      role: 'assistant',
      content: '答一',
      status: 'complete',
      attempt: 1
    });
    expect(afterRestart.threads[0]!.messages[3]).toMatchObject({
      role: 'assistant',
      status: 'error',
      attempt: 1,
      errorCode: 'network'
    });
    expect(h.repository.writes).toHaveLength(writesBeforeRead);

    const retried = await h.service.retryMessage({
      ...EXAM_SCOPE,
      threadId,
      messageId: assistant2Id
    });
    expect(retried.threads[0]!.messages).toHaveLength(5);
    const retryAssistant = retried.threads[0]!.messages[4]!;
    expect(retryAssistant).toMatchObject({
      status: 'streaming',
      attempt: 2,
      replyToMessageId: userId2
    });
    const retryCall = await h.runtime.waitForCall(2);
    expect(retryCall.request).toMatchObject({ threadId, attempt: 2 });
    expect(retryCall.request.messages).toEqual([
      { role: 'user', content: rawFirst },
      { role: 'assistant', content: '答一' },
      { role: 'user', content: '第二问' }
    ]);
    retryCall.push('答二');
    retryCall.finish();
    const retryFinal = await h.events.waitFor(
      (event) => event.type === 'message-updated' && event.message.id === retryAssistant.id
    );
    if (retryFinal.type !== 'message-updated') throw new Error('事件类型不符');
    expect(retryFinal.message).toMatchObject({
      status: 'complete',
      content: '答二',
      attempt: 2
    });
    const finalSnapshot = await h.getSnapshot();
    expect(finalSnapshot.activeThreadId).toBe(otherThreadId);
    expect(finalSnapshot.threads[0]!.messages).toHaveLength(5);
    expect(finalSnapshot.threads[0]!.messages[3]).toMatchObject({
      id: assistant2Id,
      status: 'error',
      errorCode: 'network'
    });
    expect(finalSnapshot.threads[0]!.messages[4]).toMatchObject({
      id: retryAssistant.id,
      status: 'complete',
      content: '答二',
      attempt: 2
    });
    expect(h.repository.getPersistedState(EXAM_SCOPE)).toEqual({
      threads: finalSnapshot.threads,
      activeThreadId: finalSnapshot.activeThreadId
    });
  });
});
