import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openWorkbenchStore } from '../../src/main/backend/workbench-store';
import { registerWorkbenchIpc, type IpcMainLike } from '../../src/main/backend/ipc';
import { createWorkbenchApi } from '../../src/preload/api';
import { IPC_CHANNELS } from '../../src/shared/contract';
import { createTempDir, removeTempDir } from '../helpers/temp-dir';

type Handler = (event: unknown, ...args: unknown[]) => unknown;

function createFakeIpcMain(): { ipcMain: IpcMainLike; invoke: (channel: string, payload?: unknown) => Promise<unknown>; channels: string[] } {
  const handlers = new Map<string, Handler>();
  const channels: string[] = [];
  return {
    channels,
    ipcMain: {
      handle(channel, listener) {
        channels.push(channel);
        handlers.set(channel, listener);
      }
    },
    invoke: async (channel, payload) => {
      const handler = handlers.get(channel);
      if (!handler) throw new Error(`未注册的通道：${channel}`);
      return handler({}, payload);
    }
  };
}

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
    registerWorkbenchIpc(ipcMain, store);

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
        'setTheme'
      ].sort()
    );

    const initial = await api.getSnapshot();
    expect(initial.workspaces.filter((workspace) => workspace.mode === 'exam')).toHaveLength(1);

    const withExploration = await api.createWorkspace({ mode: 'exploration', name: '论文阅读' });
    const exploration = withExploration.workspaces.find((workspace) => workspace.mode === 'exploration')!;
    expect(exploration.name).toBe('论文阅读');
    expect(withExploration.settings.selectedWorkspaceByMode.exploration).toBe(exploration.id);

    const renamed = await api.renameWorkspace({ id: exploration.id, name: '文献综述' });
    expect(renamed.workspaces.find((workspace) => workspace.id === exploration.id)?.name).toBe('文献综述');

    const exam = renamed.workspaces.find((workspace) => workspace.mode === 'exam')!;
    const selected = await api.selectWorkspace({ mode: 'exam', id: exam.id });
    expect(selected.settings.selectedWorkspaceByMode.exam).toBe(exam.id);

    const explorationMode = await api.setActiveMode({ mode: 'exploration' });
    expect(explorationMode.settings.activeMode).toBe('exploration');

    const lightTheme = await api.setTheme({ theme: 'light' });
    expect(lightTheme.settings.theme).toBe('light');

    const deleted = await api.deleteWorkspace({ id: exploration.id });
    expect(deleted.workspaces.some((workspace) => workspace.id === exploration.id)).toBe(false);
    expect(deleted.settings.selectedWorkspaceByMode.exploration).toBeUndefined();
  });

  it('通道拒绝非法输入时，渲染进程收到带领域错误信息的拒绝', async () => {
    const store = await openWorkbenchStore({ dataRoot });
    const { ipcMain, invoke } = createFakeIpcMain();
    registerWorkbenchIpc(ipcMain, store);
    const api = createWorkbenchApi(invoke);

    await expect(api.createWorkspace({ mode: 'exam', name: '   ' })).rejects.toThrow('工作区名称不能为空');
    await expect(api.deleteWorkspace({ id: 'does-not-exist' })).rejects.toThrow('工作区不存在');
  });

  it('未注册的通道不会被 preload API 之外的方式暴露', async () => {
    const { invoke } = createFakeIpcMain();
    await expect(invoke('workbench:unknown')).rejects.toThrow('未注册的通道');
  });
});
