import { promises as fs } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openWorkbenchStore } from '../../src/main/backend/workbench-store';
import { TODO_DATA_VERSION, todosForDate } from '../../src/shared/todo';
import { createTempDir, pathExists, removeTempDir } from '../helpers/temp-dir';

function sequentialIds(prefix = 'ws'): () => string {
  let counter = 0;
  return () => `${prefix}-${(counter += 1)}`;
}

function createClock(initial: string): { now: () => string; set: (value: string) => void } {
  let current = initial;
  return {
    now: () => current,
    set: (value: string) => {
      current = value;
    }
  };
}

async function readTodosJson(dataRoot: string): Promise<{ version: unknown; items: unknown }> {
  return JSON.parse(await fs.readFile(path.join(dataRoot, 'todos.json'), 'utf8')) as {
    version: unknown;
    items: unknown;
  };
}

async function findFilesNamed(dir: string, name: string): Promise<string[]> {
  const found: string[] = [];
  const entries = await fs.readdir(dir, { withFileTypes: true });
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      found.push(...(await findFilesNamed(full, name)));
    } else if (entry.name === name) {
      found.push(full);
    }
  }
  return found;
}

describe('待办数据存储', () => {
  let dataRoot: string;

  beforeEach(async () => {
    dataRoot = await createTempDir();
  });

  afterEach(async () => {
    await removeTempDir(dataRoot);
  });

  it('首次启动时 todos.json 初始化为空且结构合法', async () => {
    const store = await openWorkbenchStore({ dataRoot, makeId: sequentialIds(), now: createClock('2026-12-22T09:00:00').now });

    expect(await store.getTodos()).toEqual({ items: [] });
    expect(await readTodosJson(dataRoot)).toEqual({ version: TODO_DATA_VERSION, items: [] });
  });

  it('增删改、勾选、取消勾选与删除后重启仍保留数据', async () => {
    const clock = createClock('2026-12-22T09:00:00');
    const first = await openWorkbenchStore({ dataRoot, makeId: sequentialIds(), now: clock.now });

    const createdA = await first.createTodo({ title: '  背单词  ' });
    const itemA = createdA.items.find((item) => item.title === '背单词')!;
    expect(itemA).toMatchObject({
      title: '背单词',
      createdOn: '2026-12-22',
      createdAt: '2026-12-22T09:00:00',
      completed: false,
      completedOn: null,
      completedAt: null,
      updatedAt: '2026-12-22T09:00:00'
    });

    clock.set('2026-12-22T10:00:00');
    const updatedA = await first.updateTodo({ id: itemA.id, title: '  背 50 个单词  ' });
    const renamedA = updatedA.items.find((item) => item.id === itemA.id)!;
    expect(renamedA.title).toBe('背 50 个单词');
    expect(renamedA.createdAt).toBe('2026-12-22T09:00:00');
    expect(renamedA.updatedAt).toBe('2026-12-22T10:00:00');

    clock.set('2026-12-22T11:00:00');
    const completedA = await first.setTodoCompleted({ id: itemA.id, completed: true });
    expect(completedA.items.find((item) => item.id === itemA.id)).toMatchObject({
      completed: true,
      completedOn: '2026-12-22',
      completedAt: '2026-12-22T11:00:00',
      updatedAt: '2026-12-22T11:00:00'
    });

    const createdB = await first.createTodo({ title: '整理错题' });
    const itemB = createdB.items.find((item) => item.title === '整理错题')!;

    clock.set('2026-12-22T12:00:00');
    const completedB = await first.setTodoCompleted({ id: itemB.id, completed: true });
    expect(completedB.items.find((item) => item.id === itemB.id)?.completed).toBe(true);

    clock.set('2026-12-22T13:00:00');
    const uncompletedB = await first.setTodoCompleted({ id: itemB.id, completed: false });
    expect(uncompletedB.items.find((item) => item.id === itemB.id)).toMatchObject({
      completed: false,
      completedOn: null,
      completedAt: null,
      updatedAt: '2026-12-22T13:00:00'
    });

    const createdC = await first.createTodo({ title: '临时任务' });
    const itemC = createdC.items.find((item) => item.title === '临时任务')!;
    const afterDelete = await first.deleteTodo({ id: itemC.id });
    expect(afterDelete.items.map((item) => item.id)).toEqual([itemA.id, itemB.id]);

    const saved = await readTodosJson(dataRoot);
    expect(saved.version).toBe(TODO_DATA_VERSION);
    expect(saved.items).toEqual(afterDelete.items);

    const restarted = await openWorkbenchStore({
      dataRoot,
      makeId: sequentialIds('unused'),
      now: clock.now
    });
    const reloaded = await restarted.getTodos();
    expect(reloaded).toEqual(afterDelete);
    expect(reloaded.items.find((item) => item.id === itemA.id)).toMatchObject({
      title: '背 50 个单词',
      completed: true,
      completedOn: '2026-12-22',
      completedAt: '2026-12-22T11:00:00'
    });
    expect(reloaded.items.find((item) => item.id === itemB.id)).toMatchObject({
      completed: false,
      completedOn: null,
      completedAt: null
    });
    expect((await restarted.getSnapshot()).workspaces.filter((workspace) => workspace.mode === 'exam')).toHaveLength(1);
  });

  it('待办保存在应用数据根目录，不写入任何工作区目录', async () => {
    const store = await openWorkbenchStore({ dataRoot, makeId: sequentialIds(), now: createClock('2026-12-22T09:00:00').now });
    await store.createTodo({ title: '全局待办' });

    expect(await pathExists(path.join(dataRoot, 'todos.json'))).toBe(true);
    const workspacesDir = path.join(dataRoot, 'workspaces');
    expect(await pathExists(workspacesDir)).toBe(true);
    expect(await findFilesNamed(workspacesDir, 'todos.json')).toEqual([]);
  });

  it('缺省日期按 now 的本地日历计算', async () => {
    const clock = createClock('2026-12-22T23:30:00');
    const store = await openWorkbenchStore({ dataRoot, makeId: sequentialIds(), now: clock.now });

    const lateNight = await store.createTodo({ title: '深夜任务' });
    expect(lateNight.items[0]).toMatchObject({
      createdOn: '2026-12-22',
      createdAt: '2026-12-22T23:30:00'
    });

    clock.set('2026-12-23T00:05:00');
    const afterMidnight = await store.createTodo({ title: '凌晨任务' });
    expect(afterMidnight.items.find((item) => item.title === '凌晨任务')).toMatchObject({
      createdOn: '2026-12-23',
      createdAt: '2026-12-23T00:05:00'
    });
  });

  it('支持指定日期创建与指定日期完成', async () => {
    const clock = createClock('2026-12-22T09:00:00');
    const store = await openWorkbenchStore({ dataRoot, makeId: sequentialIds(), now: clock.now });

    const created = await store.createTodo({ title: '补录待办', date: '2026-12-20' });
    const item = created.items[0]!;
    expect(item).toMatchObject({
      title: '补录待办',
      createdOn: '2026-12-20',
      createdAt: '2026-12-22T09:00:00',
      completed: false,
      completedOn: null,
      completedAt: null,
      updatedAt: '2026-12-22T09:00:00'
    });

    clock.set('2026-12-22T10:00:00');
    const completed = await store.setTodoCompleted({ id: item.id, completed: true, date: '2026-12-21' });
    expect(completed.items[0]).toMatchObject({
      completed: true,
      completedOn: '2026-12-21',
      completedAt: '2026-12-22T10:00:00',
      updatedAt: '2026-12-22T10:00:00'
    });

    const saved = await readTodosJson(dataRoot);
    expect(saved.items).toEqual(completed.items);
  });

  it('重启后保留 createdOn/completedOn/completedAt，顺延与按天视图计算正确', async () => {
    const clock = createClock('2026-12-22T09:00:00');
    const first = await openWorkbenchStore({ dataRoot, makeId: sequentialIds(), now: clock.now });

    const withPending = await first.createTodo({ title: '未完成项', date: '2026-12-20' });
    const pending = withPending.items.find((item) => item.title === '未完成项')!;
    const withDone = await first.createTodo({ title: '已完成项', date: '2026-12-20' });
    const done = withDone.items.find((item) => item.title === '已完成项')!;

    clock.set('2026-12-22T09:30:00');
    const before = await first.setTodoCompleted({ id: done.id, completed: true, date: '2026-12-21' });

    const restarted = await openWorkbenchStore({
      dataRoot,
      makeId: sequentialIds('unused'),
      now: clock.now
    });
    const after = await restarted.getTodos();
    expect(after).toEqual(before);

    const reloadedPending = after.items.find((item) => item.id === pending.id)!;
    const reloadedDone = after.items.find((item) => item.id === done.id)!;
    expect(reloadedPending).toMatchObject({
      createdOn: '2026-12-20',
      completed: false,
      completedOn: null,
      completedAt: null
    });
    expect(reloadedDone).toMatchObject({
      createdOn: '2026-12-20',
      completed: true,
      completedOn: '2026-12-21',
      completedAt: '2026-12-22T09:30:00'
    });

    const viewOn20 = todosForDate(after.items, '2026-12-20');
    expect(viewOn20.map((entry) => entry.todo.id).sort()).toEqual([pending.id, done.id].sort());
    expect(viewOn20.every((entry) => !entry.rolledOver && !entry.completedOnDay)).toBe(true);

    const viewOn21 = todosForDate(after.items, '2026-12-21');
    expect(viewOn21).toHaveLength(2);
    const pendingOn21 = viewOn21.find((entry) => entry.todo.id === pending.id)!;
    expect(pendingOn21.rolledOver).toBe(true);
    expect(pendingOn21.rolledOverFrom).toBe('2026-12-20');
    expect(pendingOn21.completedOnDay).toBe(false);
    const doneOn21 = viewOn21.find((entry) => entry.todo.id === done.id)!;
    expect(doneOn21.rolledOver).toBe(false);
    expect(doneOn21.completedOnDay).toBe(true);

    const viewOn22 = todosForDate(after.items, '2026-12-22');
    expect(viewOn22.map((entry) => entry.todo.id)).toEqual([pending.id]);
    expect(viewOn22[0]?.rolledOver).toBe(true);
    expect(viewOn22[0]?.rolledOverFrom).toBe('2026-12-20');
  });

  it('重复勾选与重复取消勾选保持幂等', async () => {
    const clock = createClock('2026-12-22T09:00:00');
    const store = await openWorkbenchStore({ dataRoot, makeId: sequentialIds(), now: clock.now });
    const created = await store.createTodo({ title: '幂等测试' });
    const id = created.items[0]!.id;

    clock.set('2026-12-22T10:00:00');
    const firstComplete = await store.setTodoCompleted({ id, completed: true });
    clock.set('2026-12-22T11:00:00');
    const secondComplete = await store.setTodoCompleted({ id, completed: true });
    expect(secondComplete).toEqual(firstComplete);
    expect(secondComplete.items[0]).toMatchObject({
      completedOn: '2026-12-22',
      completedAt: '2026-12-22T10:00:00',
      updatedAt: '2026-12-22T10:00:00'
    });

    clock.set('2026-12-22T12:00:00');
    const firstUncomplete = await store.setTodoCompleted({ id, completed: false });
    clock.set('2026-12-22T13:00:00');
    const secondUncomplete = await store.setTodoCompleted({ id, completed: false });
    expect(secondUncomplete).toEqual(firstUncomplete);
    expect(secondUncomplete.items[0]).toMatchObject({
      completed: false,
      completedOn: null,
      completedAt: null,
      updatedAt: '2026-12-22T12:00:00'
    });
  });

  it('非法标题、日期、状态、未知 id 与非法输入全部被拒绝且不破坏数据', async () => {
    const clock = createClock('2026-12-22T09:00:00');
    const store = await openWorkbenchStore({ dataRoot, makeId: sequentialIds(), now: clock.now });
    const seeded = await store.createTodo({ title: '原始待办' });
    const id = seeded.items[0]!.id;
    const beforeFile = await fs.readFile(path.join(dataRoot, 'todos.json'), 'utf8');

    for (const input of [null, undefined, 'text', [], 42]) {
      await expect(store.createTodo(input)).rejects.toThrow('参数无效');
    }
    await expect(store.createTodo({ title: 123 })).rejects.toThrow('待办内容必须是文本');
    await expect(store.createTodo({ title: '   ' })).rejects.toThrow('待办内容不能为空');
    await expect(store.createTodo({ title: 'a'.repeat(121) })).rejects.toThrow('待办内容不能超过 120 个字符');
    await expect(store.createTodo({ title: 'bad\u0000name' })).rejects.toThrow('待办内容不能包含控制字符');
    for (const date of ['2026-02-30', '2026-13-01', '2026-12-1', 'bad', 20261222, null]) {
      await expect(store.createTodo({ title: '合法标题', date })).rejects.toThrow('日期无效');
    }

    for (const input of [null, undefined, 'text', [], 42]) {
      await expect(store.updateTodo(input)).rejects.toThrow('参数无效');
    }
    await expect(store.updateTodo({ id: 'missing', title: '新标题' })).rejects.toThrow('待办不存在');
    await expect(store.updateTodo({ id: 123, title: '新标题' })).rejects.toThrow('待办不存在');
    await expect(store.updateTodo({ id, title: '' })).rejects.toThrow('待办内容不能为空');
    await expect(store.updateTodo({ id, title: 'a'.repeat(121) })).rejects.toThrow('待办内容不能超过 120 个字符');

    for (const input of [null, undefined, 'text', [], 42]) {
      await expect(store.setTodoCompleted(input)).rejects.toThrow('参数无效');
    }
    await expect(store.setTodoCompleted({ id: 'missing', completed: true })).rejects.toThrow('待办不存在');
    await expect(store.setTodoCompleted({ id, completed: 'yes' })).rejects.toThrow('完成状态无效');
    await expect(store.setTodoCompleted({ id, completed: 1 })).rejects.toThrow('完成状态无效');
    await expect(store.setTodoCompleted({ id })).rejects.toThrow('完成状态无效');
    await expect(store.setTodoCompleted({ id, completed: true, date: '2026-02-30' })).rejects.toThrow('日期无效');
    await expect(store.setTodoCompleted({ id, completed: false, date: 'bad' })).rejects.toThrow('日期无效');

    for (const input of [null, undefined, 'text', [], 42]) {
      await expect(store.deleteTodo(input)).rejects.toThrow('参数无效');
    }
    await expect(store.deleteTodo({ id: 'missing' })).rejects.toThrow('待办不存在');
    await expect(store.deleteTodo({ id: 42 })).rejects.toThrow('待办不存在');
    await expect(store.deleteTodo({})).rejects.toThrow('待办不存在');

    expect(await store.getTodos()).toEqual(seeded);
    expect(await fs.readFile(path.join(dataRoot, 'todos.json'), 'utf8')).toBe(beforeFile);
  });

  it('损坏或结构非法的 todos.json 回退为空并重写合法文件，不阻止启动', async () => {
    const todosPath = path.join(dataRoot, 'todos.json');
    await fs.writeFile(todosPath, '{ not json', 'utf8');

    const store = await openWorkbenchStore({ dataRoot, makeId: sequentialIds(), now: createClock('2026-12-22T09:00:00').now });
    expect(await store.getTodos()).toEqual({ items: [] });
    expect(await readTodosJson(dataRoot)).toEqual({ version: TODO_DATA_VERSION, items: [] });
    const snapshot = await store.getSnapshot();
    expect(snapshot.workspaces.filter((workspace) => workspace.mode === 'exam')).toHaveLength(1);
    expect(snapshot.settings.theme).toBe('dark');

    for (const invalid of [
      JSON.stringify([]),
      JSON.stringify({ version: 1, items: 'nope' }),
      JSON.stringify({ version: 2, items: [] }),
      JSON.stringify({ version: 1 })
    ]) {
      await fs.writeFile(todosPath, invalid, 'utf8');
      const reopened = await openWorkbenchStore({
        dataRoot,
        makeId: sequentialIds('unused'),
        now: createClock('2026-12-22T09:00:00').now
      });
      expect(await reopened.getTodos()).toEqual({ items: [] });
      expect(await readTodosJson(dataRoot)).toEqual({ version: TODO_DATA_VERSION, items: [] });
    }
  });

  it('载入时逐项校验，跳过非法项并重写为合法结构', async () => {
    const validItem = {
      id: 'keep-1',
      title: '保留项',
      createdOn: '2026-12-20',
      createdAt: '2026-12-20T09:00:00',
      completed: false,
      completedOn: null,
      completedAt: null,
      updatedAt: '2026-12-20T09:00:00'
    };
    const rawItems = [
      validItem,
      null,
      { ...validItem, id: 'bad-date', createdOn: '2026-02-30' },
      { ...validItem, id: 'bad-completed', completed: true, completedOn: null, completedAt: null },
      { ...validItem },
      { ...validItem, id: 'bad-title', title: '   ' }
    ];
    await fs.writeFile(
      path.join(dataRoot, 'todos.json'),
      JSON.stringify({ version: TODO_DATA_VERSION, items: rawItems }),
      'utf8'
    );

    const store = await openWorkbenchStore({ dataRoot, makeId: sequentialIds(), now: createClock('2026-12-22T09:00:00').now });
    expect(await store.getTodos()).toEqual({ items: [validItem] });
    expect(await readTodosJson(dataRoot)).toEqual({ version: TODO_DATA_VERSION, items: [validItem] });
  });

  it('快照是深拷贝，外部修改不影响内部状态与持久化文件', async () => {
    const store = await openWorkbenchStore({ dataRoot, makeId: sequentialIds(), now: createClock('2026-12-22T09:00:00').now });
    const created = await store.createTodo({ title: '原始内容' });
    const original = { ...created.items[0]! };

    created.items[0]!.title = '外部篡改';
    created.items[0]!.completed = true;
    created.items.push({ ...original, id: 'injected' });

    const fetched = await store.getTodos();
    expect(fetched.items).toHaveLength(1);
    expect(fetched.items[0]).toEqual(original);

    fetched.items[0]!.title = '再次篡改';
    fetched.items.length = 0;

    expect(await store.getTodos()).toEqual({ items: [original] });
    expect(await readTodosJson(dataRoot)).toEqual({ version: TODO_DATA_VERSION, items: [original] });
  });

  it('并发连续调用按队列串行执行且不丢写，失败不影响后续调用', async () => {
    const store = await openWorkbenchStore({ dataRoot, makeId: sequentialIds('todo'), now: createClock('2026-12-22T09:00:00').now });

    const settled = await Promise.allSettled([
      store.createTodo({ title: '并发 1' }),
      store.createTodo({ title: '   ' }),
      store.createTodo({ title: '并发 2' }),
      store.createTodo({ title: '并发 3' })
    ]);

    expect(settled[1]).toMatchObject({ status: 'rejected' });
    expect(settled.filter((result) => result.status === 'fulfilled')).toHaveLength(3);

    const finalSnapshot = await store.getTodos();
    expect(finalSnapshot.items.map((item) => item.title)).toEqual(['并发 1', '并发 2', '并发 3']);

    const restarted = await openWorkbenchStore({
      dataRoot,
      makeId: sequentialIds('unused'),
      now: createClock('2026-12-22T09:00:00').now
    });
    expect(await restarted.getTodos()).toEqual(finalSnapshot);
  });

  it('注入的 makeId 与已有待办重复时自动重试以保证唯一', async () => {
    const ids = ['ws-1', 't-1', 't-1', 't-2'];
    const makeId = (): string => ids.shift() ?? 'unexpected';
    const store = await openWorkbenchStore({ dataRoot, makeId, now: createClock('2026-12-22T09:00:00').now });

    await store.createTodo({ title: '第一条' });
    const afterSecond = await store.createTodo({ title: '第二条' });
    expect(afterSecond.items.map((item) => item.id)).toEqual(['t-1', 't-2']);
  });
});
