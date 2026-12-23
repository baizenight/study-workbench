import { afterEach, describe, expect, it } from 'vitest';
import {
  DEFAULT_THREAD_TITLE,
  MAX_THREAD_TITLE_LENGTH,
  type ChatMessage,
  type ChatThread
} from '../../src/shared/chat';
import { EXPLORATION_CHAT_UNAVAILABLE_REASON } from '../../src/main/backend/mode-runtime';
import {
  EXAM_SCOPE,
  createChatHarness,
  disposeActiveChatHarnesses,
  scopeKey
} from '../helpers/chat-harness';

afterEach(disposeActiveChatHarnesses);

describe('ChatService 线程与作用域', () => {
  it('getSnapshot 返回空状态且不写盘，校验工作区参数并调用 resolveWorkspace', async () => {
    const h = createChatHarness();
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
    await expect(
      h.service.getSnapshot({ mode: 'other', workspaceId: 'ws-1' })
    ).rejects.toThrow('工作区模式无效');
    for (const bad of ['', ' ws-1', 'ws/1', 'a'.repeat(129), 42, null, undefined]) {
      await expect(
        h.service.getSnapshot({ mode: 'exam', workspaceId: bad })
      ).rejects.toThrow('工作区不存在');
    }
    expect(h.repository.reads).toHaveLength(1);
    expect(h.resolveWorkspaceCalls).toHaveLength(1);
  });

  it('resolveWorkspace 返回 false 时抛出 工作区不存在 且不读取仓库；探索模式先被模式边界拒绝', async () => {
    const h = createChatHarness({
      resolveWorkspace: async (mode, workspaceId) => mode === 'exam' && workspaceId === 'ws-1'
    });

    await expect(
      h.service.getSnapshot({ mode: 'exam', workspaceId: 'ws-2' })
    ).rejects.toThrow('工作区不存在');
    await expect(
      h.service.getSnapshot({ mode: 'exploration', workspaceId: 'ws-1' })
    ).rejects.toThrow(EXPLORATION_CHAT_UNAVAILABLE_REASON);
    expect(h.repository.reads).toEqual([]);
    expect(h.repository.writes).toEqual([]);
    expect(h.resolveWorkspaceCalls).toEqual([{ mode: 'exam', workspaceId: 'ws-2' }]);
  });

  it('创建线程使用默认标题、裁剪标题、追加到末尾并持久化到对应作用域', async () => {
    const h = createChatHarness();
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
    const expectedState = {
      threads: second.threads,
      activeThreadId: 'id_2'
    };
    expect(h.repository.getPersistedState(EXAM_SCOPE)).toEqual(expectedState);
    await expect(h.storedState()).resolves.toEqual(expectedState);
  });

  it('创建/重命名/选择/删除线程校验标题与目标存在，并维护 activeThreadId', async () => {
    const h = createChatHarness();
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

    const created = await h.service.createThread({
      mode: 'exam',
      workspaceId: 'ws-1',
      title: '原题'
    });
    const firstId = created.activeThreadId!;

    await expect(
      h.service.renameThread({ ...EXAM_SCOPE, threadId: firstId, title: '  ' })
    ).rejects.toThrow('对话标题不能为空');
    await expect(
      h.service.renameThread({
        ...EXAM_SCOPE,
        threadId: firstId,
        title: 'a'.repeat(MAX_THREAD_TITLE_LENGTH + 1)
      })
    ).rejects.toThrow('对话标题不能超过 60 个字符');
    await expect(
      h.service.renameThread({ ...EXAM_SCOPE, threadId: 'missing', title: '新' })
    ).rejects.toThrow('对话线程不存在');
    await expect(
      h.service.renameThread({ ...EXAM_SCOPE, title: '新' })
    ).rejects.toThrow('对话线程不存在');
    await expect(
      h.service.renameThread({ ...EXAM_SCOPE, threadId: '   ', title: '新' })
    ).rejects.toThrow('对话线程不存在');
    await expect(
      h.service.selectThread({ ...EXAM_SCOPE, threadId: 'missing' })
    ).rejects.toThrow('对话线程不存在');
    await expect(
      h.service.deleteThread({ ...EXAM_SCOPE, threadId: 'missing' })
    ).rejects.toThrow('对话线程不存在');
    expect(h.repository.writes).toHaveLength(1);

    const renamed = await h.service.renameThread({
      ...EXAM_SCOPE,
      threadId: firstId,
      title: '  新标题  '
    });
    expect(renamed.threads[0]!.title).toBe('新标题');
    expect(renamed.threads[0]!.updatedAt > created.threads[0]!.updatedAt).toBe(true);
    expect(renamed.threads[0]!.createdAt).toBe(created.threads[0]!.createdAt);

    const second = await h.service.createThread({
      ...EXAM_SCOPE,
      title: '第二'
    });
    const secondId = second.threads[1]!.id;
    expect(second.activeThreadId).toBe(secondId);

    const selected = await h.service.selectThread({ ...EXAM_SCOPE, threadId: firstId });
    expect(selected.activeThreadId).toBe(firstId);
    expect(selected.threads[0]!.updatedAt).toBe(renamed.threads[0]!.updatedAt);

    const third = await h.service.createThread({ ...EXAM_SCOPE, title: '第三' });
    const thirdId = third.threads[2]!.id;
    expect(third.activeThreadId).toBe(thirdId);

    const afterDeleteInactive = await h.service.deleteThread({
      ...EXAM_SCOPE,
      threadId: secondId
    });
    expect(afterDeleteInactive.threads.map((thread) => thread.id)).toEqual([firstId, thirdId]);
    expect(afterDeleteInactive.activeThreadId).toBe(thirdId);

    const afterDeleteActive = await h.service.deleteThread({
      ...EXAM_SCOPE,
      threadId: thirdId
    });
    expect(afterDeleteActive.threads.map((thread) => thread.id)).toEqual([firstId]);
    expect(afterDeleteActive.activeThreadId).toBe(firstId);

    const afterDeleteLast = await h.service.deleteThread({
      ...EXAM_SCOPE,
      threadId: firstId
    });
    expect(afterDeleteLast.threads).toEqual([]);
    expect(afterDeleteLast.activeThreadId).toBeNull();
    expect(h.repository.getPersistedState(EXAM_SCOPE)).toEqual({
      threads: [],
      activeThreadId: null
    });
  });

  it('加载时规范化无效 activeThreadId 并立即持久化，之后命中缓存不再重写', async () => {
    const h = createChatHarness();
    const timestamp = '2026-01-01T00:00:00.000Z';
    const first: ChatThread = {
      id: 't1',
      title: '旧对话',
      createdAt: timestamp,
      updatedAt: timestamp,
      messages: []
    };
    const second: ChatThread = { ...first, id: 't2', title: '第二' };
    h.repository.seed(EXAM_SCOPE, { threads: [first, second], activeThreadId: 'ghost' });

    const snapshot = await h.service.getSnapshot(EXAM_SCOPE);
    expect(snapshot.activeThreadId).toBe('t1');
    expect(snapshot.threads.map((thread) => thread.id)).toEqual(['t1', 't2']);
    expect(h.repository.writes).toHaveLength(1);
    expect(h.repository.writes[0]!.state).toEqual({
      threads: snapshot.threads,
      activeThreadId: 't1'
    });

    await h.service.getSnapshot(EXAM_SCOPE);
    expect(h.repository.reads).toHaveLength(1);
    expect(h.repository.writes).toHaveLength(1);

    const renamed = await h.service.renameThread({
      ...EXAM_SCOPE,
      threadId: 't2',
      title: '改名'
    });
    expect(renamed.activeThreadId).toBe('t1');
    expect(h.repository.writes).toHaveLength(2);
    expect(h.repository.writes[1]!.state.activeThreadId).toBe('t1');
  });

  it('空线程或 activeThreadId 为 null 的状态加载后规范化并持久化', async () => {
    const h = createChatHarness();
    h.repository.seed(EXAM_SCOPE, { threads: [], activeThreadId: 'ghost' });
    expect((await h.service.getSnapshot(EXAM_SCOPE)).activeThreadId).toBeNull();
    expect(h.repository.getPersistedState(EXAM_SCOPE)).toEqual({
      threads: [],
      activeThreadId: null
    });

    const h2 = createChatHarness();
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
    expect(h2.repository.getPersistedState(EXAM_SCOPE).activeThreadId).toBe('only');

    const h3 = createChatHarness();
    const validThread: ChatThread = {
      id: 'kept',
      title: '保持',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
      messages: [] as ChatMessage[]
    };
    h3.repository.seed(EXAM_SCOPE, { threads: [validThread], activeThreadId: 'kept' });
    expect((await h3.service.getSnapshot(EXAM_SCOPE)).activeThreadId).toBe('kept');
    expect(h3.repository.writes).toEqual([]);
  });

  it('线程状态按模式与工作区严格隔离，跨作用域线程不可见', async () => {
    const h = createChatHarness({ explorationChat: true });
    const examA = await h.service.createThread({
      mode: 'exam',
      workspaceId: 'ws-1',
      title: '备考A'
    });
    const examB = await h.service.createThread({
      mode: 'exam',
      workspaceId: 'ws-2',
      title: '备考B'
    });
    const explorationA = await h.service.createThread({
      mode: 'exploration',
      workspaceId: 'ws-1',
      title: '探索A'
    });

    expect(examA.threads.map((thread) => thread.title)).toEqual(['备考A']);
    expect(examB.threads.map((thread) => thread.title)).toEqual(['备考B']);
    expect(explorationA.threads.map((thread) => thread.title)).toEqual(['探索A']);

    expect(
      (await h.service.getSnapshot({ mode: 'exam', workspaceId: 'ws-2' })).threads
    ).toHaveLength(1);
    expect(
      (await h.service.getSnapshot({ mode: 'exploration', workspaceId: 'ws-2' })).threads
    ).toEqual([]);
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

    const restricted = createChatHarness({
      resolveWorkspace: (mode, workspaceId) => mode === 'exam' && workspaceId === 'ws-1'
    });
    await restricted.service.createThread({ mode: 'exam', workspaceId: 'ws-1', title: '合法' });
    await expect(
      restricted.service.getSnapshot({ mode: 'exam', workspaceId: 'ws-2' })
    ).rejects.toThrow('工作区不存在');
    await expect(
      restricted.service.getSnapshot({ mode: 'exploration', workspaceId: 'ws-1' })
    ).rejects.toThrow(EXPLORATION_CHAT_UNAVAILABLE_REASON);
  });

  it('写入失败时拒绝且不污染内存缓存（创建、发送、选择、重命名、删除）', async () => {
    const h = createChatHarness();
    h.repository.failNextWrite = true;
    await expect(
      h.service.createThread({ mode: 'exam', workspaceId: 'ws-1', title: '失败' })
    ).rejects.toThrow('磁盘写入失败');
    expect(await h.getSnapshot()).toEqual({
      mode: 'exam',
      workspaceId: 'ws-1',
      threads: [],
      activeThreadId: null
    });
    expect(h.repository.writes).toEqual([]);
    expect(h.repository.writeAttempts).toHaveLength(1);

    const created = await h.service.createThread({
      ...EXAM_SCOPE,
      title: '成功'
    });
    const threadId = created.activeThreadId!;
    const second = await h.service.createThread({ ...EXAM_SCOPE, title: '第二' });
    const secondId = second.threads[1]!.id;
    const before = await h.getSnapshot();
    const persistedBefore = h.repository.getPersistedState(EXAM_SCOPE);
    expect(h.repository.writes).toHaveLength(2);

    h.repository.failNextWrite = true;
    await expect(
      h.service.sendMessage({ ...EXAM_SCOPE, threadId, content: '失败的消息' })
    ).rejects.toThrow('磁盘写入失败');
    expect(await h.getSnapshot()).toEqual(before);
    expect(h.runtime.requests).toHaveLength(0);
    expect(h.events.events).toEqual([]);

    h.repository.failNextWrite = true;
    await expect(
      h.service.selectThread({ ...EXAM_SCOPE, threadId })
    ).rejects.toThrow('磁盘写入失败');
    expect((await h.getSnapshot()).activeThreadId).toBe(secondId);

    h.repository.failNextWrite = true;
    await expect(
      h.service.renameThread({ ...EXAM_SCOPE, threadId, title: '改名' })
    ).rejects.toThrow('磁盘写入失败');
    expect((await h.getSnapshot()).threads[0]!.title).toBe('成功');

    h.repository.failNextWrite = true;
    await expect(
      h.service.deleteThread({ ...EXAM_SCOPE, threadId })
    ).rejects.toThrow('磁盘写入失败');
    expect((await h.getSnapshot()).threads.map((thread) => thread.id)).toEqual([
      threadId,
      secondId
    ]);
    expect(h.repository.writes).toHaveLength(2);
    expect(h.repository.getPersistedState(EXAM_SCOPE)).toEqual(persistedBefore);
  });
});
