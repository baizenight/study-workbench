import { promises as fs } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openWorkbenchStore } from '../../src/main/backend/workbench-store';
import { TODO_DATA_VERSION } from '../../src/shared/todo';
import { createTempDir, removeTempDir } from '../helpers/temp-dir';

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

async function listBackupFiles(dataRoot: string): Promise<string[]> {
  const entries = await fs.readdir(dataRoot, { withFileTypes: true });
  return entries
    .filter((entry) => entry.isFile() && /^todos\.json\.bak-/.test(entry.name))
    .map((entry) => entry.name)
    .sort();
}

describe('待办返工缺陷（缺陷 2/3/4/5）存储层', () => {
  let dataRoot: string;

  beforeEach(async () => {
    dataRoot = await createTempDir();
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await removeTempDir(dataRoot);
  });

  it('缺陷2：已完成待办回填更早完成日被拒绝，相同或更晚完成日保持幂等且不改磁盘', async () => {
    const clock = createClock('2026-12-22T09:00:00');
    const store = await openWorkbenchStore({ dataRoot, makeId: sequentialIds(), now: clock.now });
    const todosPath = path.join(dataRoot, 'todos.json');

    const created = await store.createTodo({ title: '跨日完成待办', date: '2026-12-20' });
    const id = created.items[0]!.id;

    clock.set('2026-12-22T10:00:00');
    await store.setTodoCompleted({ id, completed: true, date: '2026-12-22' });
    const before = await store.getTodos();
    const beforeText = await fs.readFile(todosPath, 'utf8');
    expect(before.items.find((item) => item.id === id)).toMatchObject({
      completed: true,
      completedOn: '2026-12-22'
    });

    await expect(
      store.setTodoCompleted({ id, completed: true, date: '2026-12-21' })
    ).rejects.toThrow(/完成日.*早于|早于.*完成日/);
    expect(await store.getTodos()).toEqual(before);
    expect(await fs.readFile(todosPath, 'utf8')).toBe(beforeText);

    await expect(
      store.setTodoCompleted({ id, completed: true, date: '2026-12-22' })
    ).resolves.toEqual(before);
    expect(await fs.readFile(todosPath, 'utf8')).toBe(beforeText);

    await expect(
      store.setTodoCompleted({ id, completed: true, date: '2026-12-23' })
    ).resolves.toEqual(before);
    expect(await store.getTodos()).toEqual(before);
    expect(await fs.readFile(todosPath, 'utf8')).toBe(beforeText);
  });

  it('缺陷3：指定完成日早于创建日被拒绝且不改动数据或磁盘', async () => {
    const clock = createClock('2026-12-22T09:00:00');
    const store = await openWorkbenchStore({ dataRoot, makeId: sequentialIds(), now: clock.now });
    const todosPath = path.join(dataRoot, 'todos.json');

    const created = await store.createTodo({ title: '当天待办', date: '2026-12-22' });
    const id = created.items[0]!.id;
    const before = await store.getTodos();
    const beforeText = await fs.readFile(todosPath, 'utf8');

    await expect(
      store.setTodoCompleted({ id, completed: true, date: '2026-12-21' })
    ).rejects.toThrow(/完成日?.*早于.*创建日|不能早于创建日/);
    expect(await store.getTodos()).toEqual(before);
    expect(await fs.readFile(todosPath, 'utf8')).toBe(beforeText);
  });

  it('缺陷3：缺省完成日早于未来待办创建日时被拒绝且不改动数据或磁盘', async () => {
    const clock = createClock('2026-12-22T09:00:00');
    const store = await openWorkbenchStore({ dataRoot, makeId: sequentialIds(), now: clock.now });
    const todosPath = path.join(dataRoot, 'todos.json');

    const created = await store.createTodo({ title: '未来待办', date: '2026-12-25' });
    const id = created.items[0]!.id;
    const before = await store.getTodos();
    const beforeText = await fs.readFile(todosPath, 'utf8');

    await expect(store.setTodoCompleted({ id, completed: true })).rejects.toThrow(/创建日/);
    expect(await store.getTodos()).toEqual(before);
    expect(await fs.readFile(todosPath, 'utf8')).toBe(beforeText);
  });

  it('缺陷4：写盘失败时新增、修改、完成、删除均被拒绝且内存与磁盘保持不变，恢复后可正常写入', async () => {
    const clock = createClock('2026-12-22T09:00:00');
    const store = await openWorkbenchStore({ dataRoot, makeId: sequentialIds(), now: clock.now });
    const todosPath = path.join(dataRoot, 'todos.json');

    const seeded = await store.createTodo({ title: '原始待办' });
    const id = seeded.items[0]!.id;
    const baseline = await store.getTodos();
    const baselineText = await fs.readFile(todosPath, 'utf8');

    const blockingPath = `${todosPath}.${process.pid}.tmp`;
    await fs.mkdir(blockingPath, { recursive: true });

    const operations: Array<{ name: string; run: () => Promise<unknown> }> = [
      { name: '新增', run: () => store.createTodo({ title: '失败新增' }) },
      { name: '修改', run: () => store.updateTodo({ id, title: '失败修改' }) },
      { name: '完成', run: () => store.setTodoCompleted({ id, completed: true }) },
      { name: '删除', run: () => store.deleteTodo({ id }) }
    ];

    try {
      for (const operation of operations) {
        await expect(operation.run(), `${operation.name}应当因写盘失败而被拒绝`).rejects.toThrow();
        expect(await store.getTodos(), `${operation.name}失败后内存快照不应改变`).toEqual(baseline);
        expect(await fs.readFile(todosPath, 'utf8'), `${operation.name}失败后磁盘内容不应改变`).toBe(
          baselineText
        );

        const reopened = await openWorkbenchStore({
          dataRoot,
          makeId: sequentialIds('unused'),
          now: clock.now
        });
        expect(await reopened.getTodos(), `${operation.name}失败后重开 store 应仍为基线`).toEqual(baseline);
      }
    } finally {
      await fs.rm(blockingPath, { recursive: true, force: true });
    }

    const recovered = await store.createTodo({ title: '恢复新增' });
    expect(recovered.items.map((item) => item.title)).toEqual(['原始待办', '恢复新增']);
    expect(recovered.items.find((item) => item.id === id)).toEqual(baseline.items[0]);

    const memorySnapshot = await store.getTodos();
    const reopenedAfterRecovery = await openWorkbenchStore({
      dataRoot,
      makeId: sequentialIds('unused'),
      now: clock.now
    });
    expect(await reopenedAfterRecovery.getTodos()).toEqual(memorySnapshot);
    expect(await readTodosJson(dataRoot)).toEqual({
      version: TODO_DATA_VERSION,
      items: memorySnapshot.items
    });
  });

  it('缺陷5：损坏 JSON 打开时先备份原始文本再规范化为空待办', async () => {
    const todosPath = path.join(dataRoot, 'todos.json');
    const raw = '{ not json';
    await fs.writeFile(todosPath, raw, 'utf8');

    const store = await openWorkbenchStore({
      dataRoot,
      makeId: sequentialIds(),
      now: createClock('2026-12-22T09:00:00').now
    });
    expect(await store.getTodos()).toEqual({ items: [] });

    const backups = await listBackupFiles(dataRoot);
    expect(backups.length).toBeGreaterThan(0);
    const backupContents = await Promise.all(
      backups.map((name) => fs.readFile(path.join(dataRoot, name), 'utf8'))
    );
    expect(backupContents).toContain(raw);
    expect(await readTodosJson(dataRoot)).toEqual({ version: TODO_DATA_VERSION, items: [] });
  });

  it('缺陷5：未知数据版本打开时先备份原始文本再规范化为空待办', async () => {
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
    const todosPath = path.join(dataRoot, 'todos.json');
    const raw = JSON.stringify({ version: 99, items: [validItem] });
    await fs.writeFile(todosPath, raw, 'utf8');

    const store = await openWorkbenchStore({
      dataRoot,
      makeId: sequentialIds(),
      now: createClock('2026-12-22T09:00:00').now
    });
    expect(await store.getTodos()).toEqual({ items: [] });

    const backups = await listBackupFiles(dataRoot);
    expect(backups.length).toBeGreaterThan(0);
    const backupContents = await Promise.all(
      backups.map((name) => fs.readFile(path.join(dataRoot, name), 'utf8'))
    );
    expect(backupContents).toContain(raw);
    expect(await readTodosJson(dataRoot)).toEqual({ version: TODO_DATA_VERSION, items: [] });
  });

  it('缺陷5：部分非法条目打开时先备份原始文本再仅保留合法条目', async () => {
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
      { ...validItem, id: 'bad-date', title: '非法创建日', createdOn: '2026-02-30' },
      {
        ...validItem,
        id: 'bad-order',
        title: '完成日早于创建日',
        createdOn: '2026-12-20',
        completed: true,
        completedOn: '2026-12-19',
        completedAt: '2026-12-22T09:00:00',
        updatedAt: '2026-12-22T09:00:00'
      },
      {
        id: 'missing-completed',
        title: '缺少完成字段',
        createdOn: '2026-12-20',
        createdAt: '2026-12-20T09:00:00',
        completedOn: null,
        completedAt: null,
        updatedAt: '2026-12-20T09:00:00'
      }
    ];
    const raw = JSON.stringify({ version: TODO_DATA_VERSION, items: rawItems });
    const todosPath = path.join(dataRoot, 'todos.json');
    await fs.writeFile(todosPath, raw, 'utf8');

    const store = await openWorkbenchStore({
      dataRoot,
      makeId: sequentialIds(),
      now: createClock('2026-12-22T09:00:00').now
    });
    expect(await store.getTodos()).toEqual({ items: [validItem] });

    const backups = await listBackupFiles(dataRoot);
    expect(backups.length).toBeGreaterThan(0);
    const backupContents = await Promise.all(
      backups.map((name) => fs.readFile(path.join(dataRoot, name), 'utf8'))
    );
    expect(backupContents).toContain(raw);
    expect(await readTodosJson(dataRoot)).toEqual({ version: TODO_DATA_VERSION, items: [validItem] });
  });

  it('缺陷5：备份写入失败时打开失败且不覆盖原始 todos.json、不残留备份文件', async () => {
    const todosPath = path.join(dataRoot, 'todos.json');
    const raw = '{ not json';
    await fs.writeFile(todosPath, raw, 'utf8');

    const originalWriteFile = fs.writeFile.bind(fs) as (
      file: unknown,
      data: unknown,
      options?: unknown
    ) => Promise<void>;
    const writeFileSpy = vi.spyOn(fs, 'writeFile').mockImplementation((async (
      file: unknown,
      data: unknown,
      options?: unknown
    ) => {
      if (typeof file === 'string' && path.basename(file).includes('todos.json.bak-')) {
        const error = new Error('EACCES: permission denied, backup write failed') as NodeJS.ErrnoException;
        error.code = 'EACCES';
        throw error;
      }
      return originalWriteFile(file, data, options);
    }) as unknown as typeof fs.writeFile);

    try {
      await expect(
        openWorkbenchStore({
          dataRoot,
          makeId: sequentialIds(),
          now: createClock('2026-12-22T09:00:00').now
        })
      ).rejects.toThrow();
      expect(await fs.readFile(todosPath, 'utf8')).toBe(raw);
      expect(await listBackupFiles(dataRoot)).toEqual([]);
    } finally {
      writeFileSpy.mockRestore();
    }
  });

  it('缺陷5：备份文件名冲突时不覆盖已有备份并另存原始文本', async () => {
    const clock = createClock('2026-12-22T09:00:00');
    const todosPath = path.join(dataRoot, 'todos.json');
    const existingBackupName = 'todos.json.bak-2026-12-22T09-00-00';
    const existingBackupPath = path.join(dataRoot, existingBackupName);
    await fs.writeFile(existingBackupPath, '已有备份', 'utf8');
    const raw = '{ not json';
    await fs.writeFile(todosPath, raw, 'utf8');

    const store = await openWorkbenchStore({ dataRoot, makeId: sequentialIds(), now: clock.now });
    expect(await store.getTodos()).toEqual({ items: [] });
    expect(await fs.readFile(existingBackupPath, 'utf8')).toBe('已有备份');

    const backups = await listBackupFiles(dataRoot);
    expect(backups).toContain(existingBackupName);
    expect(backups.length).toBeGreaterThanOrEqual(2);
    const otherBackups = backups.filter((name) => name !== existingBackupName);
    const backupContents = await Promise.all(
      otherBackups.map((name) => fs.readFile(path.join(dataRoot, name), 'utf8'))
    );
    expect(backupContents).toContain(raw);
    expect(await readTodosJson(dataRoot)).toEqual({ version: TODO_DATA_VERSION, items: [] });
  });
});
