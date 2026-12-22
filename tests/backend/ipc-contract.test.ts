import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openWorkbenchStore } from '../../src/main/backend/workbench-store';
import { createIpcSenderGuard, registerWorkbenchIpc } from '../../src/main/backend/ipc';
import { openTimerStore } from '../../src/main/backend/timer-store';
import { registerTimerIpc } from '../../src/main/backend/timer-ipc';
import { createWorkbenchApi } from '../../src/preload/api';
import { IPC_CHANNELS } from '../../src/shared/contract';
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

  it('主进程注册全部工作台与计时通道，preload API 通过通道驱动真实存储', async () => {
    const store = await openWorkbenchStore({ dataRoot });
    const timerStore = await openTimerStore({ dataRoot });
    const { ipcMain, invoke, channels } = createFakeIpcMain();
    registerWorkbenchIpc(ipcMain, store, TRUST_ALL);
    registerTimerIpc(ipcMain, timerStore, TRUST_ALL);

    expect(channels).toEqual(Object.values(IPC_CHANNELS));
    expect(channels).toHaveLength(15);
    expect(new Set(channels).size).toBe(channels.length);

    const api = createWorkbenchApi(invoke);
    expect(Object.keys(api).sort()).toEqual([...Object.keys(IPC_CHANNELS), 'onAppCloseRequest'].sort());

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

    const emptyTimer = await api.getTimerSnapshot();
    expect(emptyTimer.subjects).toEqual([]);
    expect(emptyTimer.records).toEqual([]);
    expect(emptyTimer.activeSession).toBeNull();
    expect(emptyTimer.settings.mode).toBe('stopwatch');

    const withSubject = await api.addSubject({ name: '  高等数学  ' });
    const subject = withSubject.subjects[0]!;
    expect(subject.name).toBe('高等数学');
    expect(withSubject.settings.selectedSubjectId).toBeNull();

    const timerSettings = await api.updateTimerSettings({
      mode: 'pomodoro',
      pomodoroFocusMinutes: 30,
      selectedSubjectId: subject.id
    });
    expect(timerSettings.settings).toMatchObject({
      mode: 'pomodoro',
      pomodoroFocusMinutes: 30,
      selectedSubjectId: subject.id
    });

    const renamedSubject = await api.renameSubject({ id: subject.id, name: '高数' });
    expect(renamedSubject.subjects[0]?.name).toBe('高数');

    const deletedSubject = await api.deleteSubject({ id: subject.id });
    expect(deletedSubject.subjects).toEqual([]);
    expect(deletedSubject.settings.selectedSubjectId).toBeNull();
  });

  it('通道拒绝非法输入时，渲染进程收到带领域错误信息的拒绝', async () => {
    const store = await openWorkbenchStore({ dataRoot });
    const { ipcMain, invoke } = createFakeIpcMain();
    registerWorkbenchIpc(ipcMain, store, TRUST_ALL);
    const api = createWorkbenchApi(invoke);

    await expect(api.createWorkspace({ mode: 'exam', name: '   ' })).rejects.toThrow('工作区名称不能为空');
    await expect(api.deleteWorkspace({ mode: 'exam', id: 'does-not-exist' })).rejects.toThrow('工作区不存在');
  });

  it('未注册的通道不会被 preload API 之外的方式暴露', async () => {
    const { invoke } = createFakeIpcMain();
    await expect(invoke('workbench:unknown')).rejects.toThrow('未注册的通道');
  });

  it('关窗确认通道仅在可信来源下触发主进程回调', async () => {
    const store = await openTimerStore({ dataRoot });
    const onAppCloseConfirmed = vi.fn();
    const trusted = createFakeIpcMain();
    registerTimerIpc(trusted.ipcMain, store, {
      isTrustedSender: () => true,
      onAppCloseConfirmed
    });
    const trustedApi = createWorkbenchApi(trusted.invoke);
    await trustedApi.confirmAppClose();
    expect(onAppCloseConfirmed).toHaveBeenCalledTimes(1);

    const untrusted = createFakeIpcMain();
    const onUntrustedConfirm = vi.fn();
    registerTimerIpc(untrusted.ipcMain, store, {
      isTrustedSender: () => false,
      onAppCloseConfirmed: onUntrustedConfirm
    });
    const untrustedApi = createWorkbenchApi(untrusted.invoke);
    await expect(untrustedApi.confirmAppClose()).rejects.toThrow('拒绝来自不受信任来源的请求');
    expect(onUntrustedConfirm).not.toHaveBeenCalled();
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
  });
});
