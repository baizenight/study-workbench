import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { AgentRuntimeError } from '../../src/main/backend/agent-runtime';
import {
  EXAM_SCOPE,
  createChatHarness,
  createControllableRuntime,
  createEventRecorder,
  deferred,
  disposeActiveChatHarnesses,
  type ChatHarness,
  type Deferred
} from '../helpers/chat-harness';
import { pathExists } from '../helpers/temp-dir';
import { createWorkbenchHarness } from '../helpers/workbench-harness';

afterEach(disposeActiveChatHarnesses);

function createGatedResolutionHarness(): {
  h: ChatHarness;
  blockNext(): { entered: Promise<void>; release(): void };
} {
  let gate: Deferred<void> | null = null;
  let onEntered: (() => void) | null = null;
  const h = createChatHarness({
    resolveWorkspace: async () => {
      const pendingGate = gate;
      if (pendingGate) {
        const notify = onEntered;
        onEntered = null;
        notify?.();
        await pendingGate.promise;
      }
      return true;
    }
  });
  return {
    h,
    blockNext() {
      const blockGate = deferred();
      const entered = deferred();
      gate = blockGate;
      onEntered = () => {
        entered.resolve();
      };
      return {
        entered: entered.promise,
        release: () => {
          if (gate === blockGate) gate = null;
          blockGate.resolve();
        }
      };
    }
  };
}

describe('ChatService 工作区删除生命周期（discardWorkspaceScope）', () => {
  it('discardWorkspaceScope 中止活动运行、抑制后续事件并清空作用域访问且不写盘', async () => {
    const h = createChatHarness({ explorationChat: true });
    const otherScope = { mode: 'exploration', workspaceId: 'ws-2' } as const;
    await h.service.createThread({ ...otherScope, title: '其它作用域' });
    const created = await h.service.createThread(EXAM_SCOPE);
    const threadId = created.activeThreadId!;
    const sent = await h.service.sendMessage({ ...EXAM_SCOPE, threadId, content: '进行中' });
    const assistantId = sent.threads[0]!.messages[1]!.id;
    const call = await h.runtime.waitForCall(0);
    call.push('部分');
    await h.events.waitFor(
      (event) => event.type === 'message-delta' && event.messageId === assistantId
    );

    const writesBeforeDiscard = h.repository.writes.length;
    const attemptsBeforeDiscard = h.repository.writeAttempts.length;
    const readsBeforeDiscard = h.repository.reads.length;
    const resolveCallsBeforeDiscard = h.resolveWorkspaceCalls.length;
    const eventCountBeforeDiscard = h.events.events.length;

    await h.service.discardWorkspaceScope('exam', 'ws-1');
    expect(call.request.signal.aborted).toBe(true);
    await call.done;
    expect(h.events.events).toHaveLength(eventCountBeforeDiscard);
    expect(h.warnings).toEqual([]);
    expect(h.repository.writes).toHaveLength(writesBeforeDiscard);
    expect(h.repository.writeAttempts).toHaveLength(attemptsBeforeDiscard);

    const inputs = { ...EXAM_SCOPE, threadId };
    await expect(h.service.getSnapshot(EXAM_SCOPE)).rejects.toThrow('工作区不存在');
    await expect(h.service.createThread(EXAM_SCOPE)).rejects.toThrow('工作区不存在');
    await expect(
      h.service.renameThread({ ...inputs, title: '新标题' })
    ).rejects.toThrow('工作区不存在');
    await expect(h.service.selectThread(inputs)).rejects.toThrow('工作区不存在');
    await expect(h.service.deleteThread(inputs)).rejects.toThrow('工作区不存在');
    await expect(
      h.service.sendMessage({ ...inputs, content: '迟到发送' })
    ).rejects.toThrow('工作区不存在');
    await expect(h.service.stopMessage(inputs)).rejects.toThrow('工作区不存在');
    await expect(
      h.service.retryMessage({ ...inputs, messageId: assistantId })
    ).rejects.toThrow('工作区不存在');

    expect(h.repository.reads).toHaveLength(readsBeforeDiscard);
    expect(h.repository.writes).toHaveLength(writesBeforeDiscard);
    expect(h.repository.writeAttempts).toHaveLength(attemptsBeforeDiscard);
    expect(h.resolveWorkspaceCalls).toHaveLength(resolveCallsBeforeDiscard);
    expect(h.events.events).toHaveLength(eventCountBeforeDiscard);
    expect(h.runtime.requests).toHaveLength(1);

    call.push('迟到增量');
    call.finish();
    await call.done;
    expect(h.events.events).toHaveLength(eventCountBeforeDiscard);

    const otherSnapshot = await h.service.getSnapshot(otherScope);
    expect(otherSnapshot.threads.map((thread) => thread.title)).toEqual(['其它作用域']);
  });

  it('discardWorkspaceScope 与等待 resolveWorkspace 的并发 send/retry 竞争时不读取或写入仓库', async () => {
    const sendCase = createGatedResolutionHarness();
    const created = await sendCase.h.service.createThread(EXAM_SCOPE);
    const threadId = created.activeThreadId!;
    const readsAfterCreate = sendCase.h.repository.reads.length;
    const writesAfterCreate = sendCase.h.repository.writes.length;
    const attemptsAfterCreate = sendCase.h.repository.writeAttempts.length;

    const sendBlock = sendCase.blockNext();
    const sendPromise = sendCase.h.service.sendMessage({
      ...EXAM_SCOPE,
      threadId,
      content: '并发发送'
    });
    await sendBlock.entered;
    await sendCase.h.service.discardWorkspaceScope('exam', 'ws-1');
    sendBlock.release();
    await expect(sendPromise).rejects.toThrow('工作区不存在');
    expect(sendCase.h.repository.reads).toHaveLength(readsAfterCreate);
    expect(sendCase.h.repository.writes).toHaveLength(writesAfterCreate);
    expect(sendCase.h.repository.writeAttempts).toHaveLength(attemptsAfterCreate);
    expect(sendCase.h.runtime.requests).toHaveLength(0);
    expect(sendCase.h.events.events).toEqual([]);

    const retryCase = createGatedResolutionHarness();
    const retryThread = await retryCase.h.service.createThread(EXAM_SCOPE);
    const retryThreadId = retryThread.activeThreadId!;
    const sent = await retryCase.h.service.sendMessage({
      ...EXAM_SCOPE,
      threadId: retryThreadId,
      content: '会失败'
    });
    const failedAssistantId = sent.threads[0]!.messages[1]!.id;
    const failedCall = await retryCase.h.runtime.waitForCall(0);
    failedCall.fail(new AgentRuntimeError('network'));
    await retryCase.h.events.waitFor(
      (event) => event.type === 'message-updated' && event.message.id === failedAssistantId
    );
    const readsBeforeRetry = retryCase.h.repository.reads.length;
    const writesBeforeRetry = retryCase.h.repository.writes.length;
    const attemptsBeforeRetry = retryCase.h.repository.writeAttempts.length;
    const eventsBeforeRetry = retryCase.h.events.events.length;

    const retryBlock = retryCase.blockNext();
    const retryPromise = retryCase.h.service.retryMessage({
      ...EXAM_SCOPE,
      threadId: retryThreadId,
      messageId: failedAssistantId
    });
    await retryBlock.entered;
    await retryCase.h.service.discardWorkspaceScope('exam', 'ws-1');
    retryBlock.release();
    await expect(retryPromise).rejects.toThrow('工作区不存在');
    expect(retryCase.h.repository.reads).toHaveLength(readsBeforeRetry);
    expect(retryCase.h.repository.writes).toHaveLength(writesBeforeRetry);
    expect(retryCase.h.repository.writeAttempts).toHaveLength(attemptsBeforeRetry);
    expect(retryCase.h.events.events).toHaveLength(eventsBeforeRetry);
    expect(retryCase.h.runtime.requests).toHaveLength(1);
  });

  it('discardWorkspaceScope 等待进行中的写入任务结束，返回后不再发生任何读写', async () => {
    const h = createChatHarness();
    const created = await h.service.createThread(EXAM_SCOPE);
    const threadId = created.activeThreadId!;
    const writeStarted = deferred();
    const releaseWrite = deferred();
    h.repository.beforeWrite = async () => {
      writeStarted.resolve();
      await releaseWrite.promise;
    };
    const attemptsBeforeSend = h.repository.writeAttempts.length;
    const sendPromise = h.service.sendMessage({
      ...EXAM_SCOPE,
      threadId,
      content: '写入挂起'
    });
    await writeStarted.promise;
    const attemptsWhilePaused = h.repository.writeAttempts.length;
    expect(attemptsWhilePaused).toBe(attemptsBeforeSend + 1);

    let discarded = false;
    const discardPromise = h.service
      .discardWorkspaceScope('exam', 'ws-1')
      .then(() => {
        discarded = true;
      });
    for (let index = 0; index < 5; index += 1) {
      await Promise.resolve();
    }
    expect(discarded).toBe(false);

    releaseWrite.resolve();
    await discardPromise;
    await expect(sendPromise).rejects.toThrow('工作区不存在');
    expect(h.runtime.requests).toHaveLength(0);
    expect(h.events.events).toEqual([]);
    const attemptsAfterDiscard = h.repository.writeAttempts.length;
    const writesAfterDiscard = h.repository.writes.length;
    const readsAfterDiscard = h.repository.reads.length;

    await expect(h.service.getSnapshot(EXAM_SCOPE)).rejects.toThrow('工作区不存在');
    await expect(
      h.service.sendMessage({ ...EXAM_SCOPE, threadId, content: '再次发送' })
    ).rejects.toThrow('工作区不存在');
    expect(h.repository.writeAttempts).toHaveLength(attemptsAfterDiscard);
    expect(h.repository.writes).toHaveLength(writesAfterDiscard);
    expect(h.repository.reads).toHaveLength(readsAfterDiscard);
  });

  it('集成：删除流式中的非最后备考工作区会先中止运行并移除目录，之后不重建、不推送事件', async () => {
    const runtime = createControllableRuntime();
    let workspaceCounter = 0;
    let chatCounter = 0;
    let clock = 0;
    const wb = await createWorkbenchHarness(undefined, {
      runtime,
      makeId: () => `ws-${(workspaceCounter += 1)}`,
      chatMakeId: () => `chat-${(chatCounter += 1)}`,
      chatNow: () => new Date(Date.UTC(2026, 11, 22, 0, 0, (clock += 1))).toISOString()
    });
    const events = createEventRecorder();
    const unsubscribe = wb.api.onChatStream((event) => events.push(event));
    try {
      const initial = await wb.api.getSnapshot();
      expect(initial.workspaces.some((workspace) => workspace.id === 'ws-1' && workspace.mode === 'exam')).toBe(true);
      const createdWs = await wb.api.createWorkspace({ mode: 'exam', name: '流式待删' });
      const target = createdWs.workspaces.find((workspace) => workspace.name === '流式待删')!;
      expect(target.id).toBe('ws-2');

      const createdThread = await wb.api.createChatThread({
        mode: 'exam',
        workspaceId: target.id
      });
      const threadId = createdThread.activeThreadId!;
      const sent = await wb.api.sendChatMessage({
        mode: 'exam',
        workspaceId: target.id,
        threadId,
        content: '流式问题'
      });
      const assistantId = sent.threads[0]!.messages[1]!.id;
      const call = await runtime.waitForCall(0);
      expect(call.request.threadId).toBe(threadId);
      call.push('第一段');
      await events.waitFor(
        (event) => event.type === 'message-delta' && event.messageId === assistantId
      );
      const workspaceDir = path.join(wb.dataRoot, 'workspaces', 'exam', target.id);
      const threadsFile = path.join(workspaceDir, 'threads', 'threads.json');
      expect(await pathExists(threadsFile)).toBe(true);

      const afterDelete = await wb.api.deleteWorkspace({ mode: 'exam', id: target.id });
      expect(afterDelete.workspaces.some((workspace) => workspace.id === target.id)).toBe(false);
      expect(
        afterDelete.workspaces.some(
          (workspace) => workspace.id === 'ws-1' && workspace.mode === 'exam'
        )
      ).toBe(true);
      expect(call.request.signal.aborted).toBe(true);
      await call.done;
      expect(await pathExists(workspaceDir)).toBe(false);
      expect(await pathExists(threadsFile)).toBe(false);
      const eventCountAfterDelete = events.events.length;
      expect(
        events.events.some(
          (event) => event.workspaceId === target.id && event.type === 'message-updated'
        )
      ).toBe(false);

      call.push('迟到增量');
      call.finish();
      await call.done;
      await expect(
        wb.api.getChatSnapshot({ mode: 'exam', workspaceId: target.id })
      ).rejects.toThrow('工作区不存在');
      await expect(
        wb.api.sendChatMessage({
          mode: 'exam',
          workspaceId: target.id,
          threadId,
          content: '再次发送'
        })
      ).rejects.toThrow('工作区不存在');
      await expect(
        wb.api.createChatThread({ mode: 'exam', workspaceId: target.id })
      ).rejects.toThrow('工作区不存在');
      await expect(
        wb.api.retryChatMessage({
          mode: 'exam',
          workspaceId: target.id,
          threadId,
          messageId: assistantId
        })
      ).rejects.toThrow('工作区不存在');
      expect(await pathExists(workspaceDir)).toBe(false);
      expect(await pathExists(threadsFile)).toBe(false);
      expect(events.events).toHaveLength(eventCountAfterDelete);

      const defaultChat = await wb.api.getChatSnapshot({ mode: 'exam', workspaceId: 'ws-1' });
      expect(defaultChat.threads).toEqual([]);
      expect(defaultChat.activeThreadId).toBeNull();
    } finally {
      unsubscribe();
      await wb.dispose();
    }
  });

  it('集成：删除最后一个备考工作区会新建默认工作区，但原工作区目录与线程不会被重建', async () => {
    const runtime = createControllableRuntime();
    let workspaceCounter = 0;
    let chatCounter = 0;
    let clock = 0;
    const wb = await createWorkbenchHarness(undefined, {
      runtime,
      makeId: () => `ws-${(workspaceCounter += 1)}`,
      chatMakeId: () => `chat-${(chatCounter += 1)}`,
      chatNow: () => new Date(Date.UTC(2026, 11, 22, 0, 0, (clock += 1))).toISOString()
    });
    const events = createEventRecorder();
    const unsubscribe = wb.api.onChatStream((event) => events.push(event));
    try {
      const createdThread = await wb.api.createChatThread({
        mode: 'exam',
        workspaceId: 'ws-1'
      });
      const threadId = createdThread.activeThreadId!;
      const sent = await wb.api.sendChatMessage({
        mode: 'exam',
        workspaceId: 'ws-1',
        threadId,
        content: '最后一问'
      });
      const assistantId = sent.threads[0]!.messages[1]!.id;
      const call = await runtime.waitForCall(0);
      call.push('半截');
      await events.waitFor(
        (event) => event.type === 'message-delta' && event.messageId === assistantId
      );
      const oldDir = path.join(wb.dataRoot, 'workspaces', 'exam', 'ws-1');
      expect(await pathExists(oldDir)).toBe(true);

      const afterDelete = await wb.api.deleteWorkspace({ mode: 'exam', id: 'ws-1' });
      const examWorkspaces = afterDelete.workspaces.filter(
        (workspace) => workspace.mode === 'exam'
      );
      expect(examWorkspaces).toHaveLength(1);
      expect(examWorkspaces[0]!.name).toBe('默认工作区');
      expect(examWorkspaces[0]!.id).not.toBe('ws-1');
      const newWorkspaceId = examWorkspaces[0]!.id;
      expect(newWorkspaceId).toBe('ws-2');
      expect(call.request.signal.aborted).toBe(true);
      await call.done;
      expect(await pathExists(oldDir)).toBe(false);

      const eventCountAfterDelete = events.events.length;
      call.push('迟到');
      call.finish();
      await call.done;
      expect(await pathExists(oldDir)).toBe(false);
      await expect(
        wb.api.getChatSnapshot({ mode: 'exam', workspaceId: 'ws-1' })
      ).rejects.toThrow('工作区不存在');
      await expect(
        wb.api.retryChatMessage({
          mode: 'exam',
          workspaceId: 'ws-1',
          threadId,
          messageId: assistantId
        })
      ).rejects.toThrow('工作区不存在');
      await expect(
        wb.api.sendChatMessage({
          mode: 'exam',
          workspaceId: 'ws-1',
          threadId,
          content: '重建尝试'
        })
      ).rejects.toThrow('工作区不存在');
      expect(await pathExists(oldDir)).toBe(false);
      expect(events.events).toHaveLength(eventCountAfterDelete);

      const newChat = await wb.api.getChatSnapshot({
        mode: 'exam',
        workspaceId: newWorkspaceId
      });
      expect(newChat).toEqual({
        mode: 'exam',
        workspaceId: newWorkspaceId,
        threads: [],
        activeThreadId: null
      });
      expect(await pathExists(oldDir)).toBe(false);

      await wb.restart();
      const afterRestart = await wb.api.getChatSnapshot({
        mode: 'exam',
        workspaceId: newWorkspaceId
      });
      expect(afterRestart).toEqual(newChat);
      expect(await pathExists(oldDir)).toBe(false);
    } finally {
      unsubscribe();
      await wb.dispose();
    }
  });
});
