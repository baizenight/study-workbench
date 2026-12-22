import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openWorkbenchStore } from '../../src/main/backend/workbench-store';
import { createIpcSenderGuard, registerWorkbenchIpc } from '../../src/main/backend/ipc';
import { createWorkbenchApi } from '../../src/preload/api';
import { IPC_CHANNELS } from '../../src/shared/contract';
import type { Snapshot } from '../../src/shared/domain';
import { createFakeIpcMain } from '../helpers/fake-ipc';
import { createTempDir, removeTempDir } from '../helpers/temp-dir';

const TRUST_ALL = { isTrustedSender: () => true };

describe('typed IPC 约定与 preload API', () => {
  let dataRoot: string;

  beforeEach(async () => {
    dataRoot = await createTempDir();
  });

  afterEach(async () => {
    await removeTempDir(dataRoot);
  });

  it('主进程注册全部工作台通道，preload API 通过通道驱动真实存储', async () => {
    const store = await openWorkbenchStore({ dataRoot });
    const { ipcMain, invoke, channels } = createFakeIpcMain();
    registerWorkbenchIpc(ipcMain, store, TRUST_ALL);

    expect(channels).toEqual(Object.values(IPC_CHANNELS));
    expect(new Set(channels).size).toBe(channels.length);

    const api = createWorkbenchApi(invoke);
    expect(Object.keys(api).sort()).toEqual(
      [
        'getSnapshot',
        'createWorkspace',
        'renameWorkspace',
        'deleteWorkspace',
        'selectWorkspace',
        'setActiveMode',
        'setTheme',
        'getTodos',
        'createTodo',
        'updateTodo',
        'setTodoCompleted',
        'deleteTodo',
        'getLibrary',
        'importLibraryFiles',
        'renameLibraryEntry',
        'deleteLibraryEntry',
        'retryLibraryDigest',
        'readLibrarySource',
        'readLibraryDigest',
        'readLibraryIndex',
        'openLibrarySource',
        'revealLibrarySource'
      ].sort()
    );

    const initial = await api.getSnapshot();
    expect(initial.workspaces.filter((workspace) => workspace.mode === 'exam')).toHaveLength(1);

    const withExploration = await api.createWorkspace({ mode: 'exploration', name: '论文阅读' });
    const exploration = withExploration.workspaces.find((workspace) => workspace.mode === 'exploration')!;
    expect(exploration.name).toBe('论文阅读');
    expect(withExploration.settings.selectedWorkspaceByMode.exploration).toBe(exploration.id);

    const renamed = await api.renameWorkspace({ mode: 'exploration', id: exploration.id, name: '文献综述' });
    expect(renamed.workspaces.find((workspace) => workspace.id === exploration.id)?.name).toBe('文献综述');

    const exam = renamed.workspaces.find((workspace) => workspace.mode === 'exam')!;
    const selected = await api.selectWorkspace({ mode: 'exam', id: exam.id });
    expect(selected.settings.selectedWorkspaceByMode.exam).toBe(exam.id);

    const explorationMode = await api.setActiveMode({ mode: 'exploration' });
    expect(explorationMode.settings.activeMode).toBe('exploration');

    const lightTheme = await api.setTheme({ theme: 'light' });
    expect(lightTheme.settings.theme).toBe('light');

    const deleted = await api.deleteWorkspace({ mode: 'exploration', id: exploration.id });
    expect(deleted.workspaces.some((workspace) => workspace.id === exploration.id)).toBe(false);
    expect(deleted.settings.selectedWorkspaceByMode.exploration).toBeUndefined();

    expect(await api.getTodos()).toEqual({ items: [] });
    const withTodo = await api.createTodo({ title: '  复习线代  ', date: '2026-12-22' });
    const todo = withTodo.items[0]!;
    expect(todo).toMatchObject({ title: '复习线代', createdOn: '2026-12-22', completed: false });

    const renamedTodo = await api.updateTodo({ id: todo.id, title: '复习线性代数' });
    expect(renamedTodo.items[0]?.title).toBe('复习线性代数');

    const completedTodo = await api.setTodoCompleted({ id: todo.id, completed: true, date: '2026-12-22' });
    expect(completedTodo.items[0]).toMatchObject({
      completed: true,
      completedOn: '2026-12-22'
    });

    const uncompletedTodo = await api.setTodoCompleted({ id: todo.id, completed: false });
    expect(uncompletedTodo.items[0]).toMatchObject({
      completed: false,
      completedOn: null,
      completedAt: null
    });

    const afterDeleteTodo = await api.deleteTodo({ id: todo.id });
    expect(afterDeleteTodo).toEqual({ items: [] });
  });

  it('通道拒绝非法输入时，渲染进程收到带领域错误信息的拒绝', async () => {
    const store = await openWorkbenchStore({ dataRoot });
    const { ipcMain, invoke } = createFakeIpcMain();
    registerWorkbenchIpc(ipcMain, store, TRUST_ALL);
    const api = createWorkbenchApi(invoke);

    await expect(api.createWorkspace({ mode: 'exam', name: '   ' })).rejects.toThrow('工作区名称不能为空');
    await expect(api.deleteWorkspace({ mode: 'exam', id: 'does-not-exist' })).rejects.toThrow('工作区不存在');
    await expect(api.createTodo({ title: '   ' })).rejects.toThrow('待办内容不能为空');
    await expect(api.deleteTodo({ id: 'does-not-exist' })).rejects.toThrow('待办不存在');
  });

  it('未注册的通道不会被 preload API 之外的方式暴露', async () => {
    const { invoke } = createFakeIpcMain();
    await expect(invoke('workbench:unknown')).rejects.toThrow('未注册的通道');
  });

  it('只信任主帧且地址通过导航白名单的 IPC 调用', async () => {
    const guard = createIpcSenderGuard({
      productionIndexUrl: 'file:///D:/app/dist/renderer/index.html'
    });

    expect(
      guard({
        senderFrame: { url: 'file:///D:/app/dist/renderer/index.html#/home', parent: null }
      })
    ).toBe(true);
    expect(
      guard({
        senderFrame: { url: 'file:///D:/app/dist/renderer/index.html', parent: { url: 'about:blank' } }
      })
    ).toBe(false);
    expect(guard({ senderFrame: { url: 'https://example.com/', parent: null } })).toBe(false);
    expect(guard({ senderFrame: null })).toBe(false);
    expect(guard({})).toBe(false);
    expect(guard(null)).toBe(false);
  });

  it('不受信任来源的调用在进入存储层前被拒绝', async () => {
    const store = await openWorkbenchStore({ dataRoot });
    const { ipcMain, invoke } = createFakeIpcMain();
    registerWorkbenchIpc(ipcMain, store, { isTrustedSender: () => false });
    const api = createWorkbenchApi(invoke);

    await expect(api.getSnapshot()).rejects.toThrow('拒绝来自不受信任来源的请求');
    await expect(api.createWorkspace({ mode: 'exam', name: '越权' })).rejects.toThrow('拒绝来自不受信任来源的请求');
    await expect(api.getTodos()).rejects.toThrow('拒绝来自不受信任来源的请求');
    await expect(api.createTodo({ title: '越权' })).rejects.toThrow('拒绝来自不受信任来源的请求');
    await expect(api.setTodoCompleted({ id: 'x', completed: true })).rejects.toThrow('拒绝来自不受信任来源的请求');
    await expect(api.deleteTodo({ id: 'x' })).rejects.toThrow('拒绝来自不受信任来源的请求');
  });

  it('每个成功返回快照的通道都会调用 onSnapshot，失败的调用与待办通道不调用', async () => {
    const store = await openWorkbenchStore({ dataRoot });
    const { ipcMain, invoke } = createFakeIpcMain();
    const received: Snapshot[] = [];
    registerWorkbenchIpc(ipcMain, store, {
      isTrustedSender: () => true,
      onSnapshot: (snapshot) => received.push(snapshot)
    });
    const api = createWorkbenchApi(invoke);

    const initial = await api.getSnapshot();
    expect(received).toEqual([initial]);

    const created = await api.createWorkspace({ mode: 'exploration', name: '论文阅读' });
    expect(received.at(-1)).toEqual(created);
    const workspace = created.workspaces.find((item) => item.mode === 'exploration')!;

    const renamed = await api.renameWorkspace({ mode: 'exploration', id: workspace.id, name: '文献综述' });
    expect(received.at(-1)).toEqual(renamed);

    const selected = await api.selectWorkspace({ mode: 'exploration', id: workspace.id });
    expect(received.at(-1)).toEqual(selected);

    const modeChanged = await api.setActiveMode({ mode: 'exploration' });
    expect(received.at(-1)).toEqual(modeChanged);

    const themeChanged = await api.setTheme({ theme: 'light' });
    expect(received.at(-1)).toEqual(themeChanged);

    const deleted = await api.deleteWorkspace({ mode: 'exploration', id: workspace.id });
    expect(received.at(-1)).toEqual(deleted);
    expect(received).toHaveLength(7);

    await expect(api.createWorkspace({ mode: 'exam', name: '   ' })).rejects.toThrow('工作区名称不能为空');
    expect(received).toHaveLength(7);

    const withTodo = await api.createTodo({ title: '复习线代' });
    await api.getTodos();
    await api.updateTodo({ id: withTodo.items[0]!.id, title: '复习线性代数' });
    await api.setTodoCompleted({ id: withTodo.items[0]!.id, completed: true });
    await api.deleteTodo({ id: withTodo.items[0]!.id });
    expect(received).toHaveLength(7);
  });

  it('不受信任来源即使配置了 onSnapshot 也不会触发回调', async () => {
    const store = await openWorkbenchStore({ dataRoot });
    const { ipcMain, invoke } = createFakeIpcMain();
    const onSnapshot = vi.fn();
    registerWorkbenchIpc(ipcMain, store, { isTrustedSender: () => false, onSnapshot });
    const api = createWorkbenchApi(invoke);

    await expect(api.setTheme({ theme: 'light' })).rejects.toThrow('拒绝来自不受信任来源的请求');
    expect(onSnapshot).not.toHaveBeenCalled();
    expect((await store.getSnapshot()).settings.theme).toBe('dark');
  });
});
