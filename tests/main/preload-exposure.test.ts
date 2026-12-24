import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  APP_CLOSE_REQUEST_EVENT,
  CHAT_STREAM_EVENT,
  IPC_CHANNELS,
  WINDOW_CONTROL_CHANNELS,
  WORKBENCH_EVENT_LISTENERS,
  WORKSPACE_FILES_CHANGED_EVENT,
  type WindowControlsApi,
  type WindowState,
  type WorkbenchApi
} from '../../src/shared/contract';
import type { ChatStreamEvent } from '../../src/shared/chat';
import type { WorkspaceFilesChangedEvent } from '../../src/shared/workspace-files';

vi.mock('electron', () => ({
  contextBridge: { exposeInMainWorld: vi.fn() },
  ipcRenderer: {
    invoke: vi.fn(),
    sendSync: vi.fn(),
    on: vi.fn(),
    removeListener: vi.fn()
  }
}));

interface MockElectron {
  contextBridge: { exposeInMainWorld: ReturnType<typeof vi.fn> };
  ipcRenderer: {
    invoke: ReturnType<typeof vi.fn>;
    sendSync: ReturnType<typeof vi.fn>;
    on: ReturnType<typeof vi.fn>;
    removeListener: ReturnType<typeof vi.fn>;
  };
}

function setPreloadMainFrame(value: boolean): void {
  (process as NodeJS.Process & { isMainFrame?: boolean }).isMainFrame = value;
}

function exposedApis(electron: MockElectron): Record<string, unknown> {
  const calls = electron.contextBridge.exposeInMainWorld.mock.calls as Array<[string, unknown]>;
  return Object.fromEntries(calls);
}

describe('preload 暴露边界', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.resetModules();
    setPreloadMainFrame(true);
  });

  afterEach(() => {
    Reflect.deleteProperty(process, 'isMainFrame');
  });

  it('只暴露 workbench 与 windowControls typed API，不向渲染进程暴露 Node 能力', async () => {
    const electron = (await import('electron')) as unknown as MockElectron;
    const invoke = vi.fn(async () => ({ settings: {}, workspaces: [] }));
    electron.ipcRenderer.invoke.mockImplementation(invoke);

    await import('../../src/preload/preload');

    expect(electron.contextBridge.exposeInMainWorld).toHaveBeenCalledTimes(2);
    const exposed = exposedApis(electron);
    expect(Object.keys(exposed)).toEqual(['workbench', 'windowControls']);

    const workbench = exposed.workbench as unknown as WorkbenchApi;
    // 工作台 API 与 IPC_CHANNELS 一一对应，额外仅允许 WORKBENCH_EVENT_LISTENERS 中列出的固定事件订阅器。
    const eventListenerKeys = Object.keys(WORKBENCH_EVENT_LISTENERS);
    expect(Object.keys(workbench).sort()).toEqual(
      [...Object.keys(IPC_CHANNELS), ...eventListenerKeys].sort()
    );
    expect(Object.keys(workbench)).toHaveLength(
      Object.keys(IPC_CHANNELS).length + eventListenerKeys.length
    );
    for (const channel of Object.values(WORKBENCH_EVENT_LISTENERS)) {
      expect(Object.values(IPC_CHANNELS)).not.toContain(channel);
    }

    const windowControls = exposed.windowControls as unknown as WindowControlsApi;
    // 窗口控制 API 键由 WINDOW_CONTROL_CHANNELS 动态派生，stateChanged 事件映射为 onStateChanged。
    expect(Object.keys(windowControls).sort()).toEqual(
      Object.keys(WINDOW_CONTROL_CHANNELS)
        .map((key) => (key === 'stateChanged' ? 'onStateChanged' : key))
        .sort()
    );
    for (const channel of Object.values(WINDOW_CONTROL_CHANNELS)) {
      expect(Object.values(IPC_CHANNELS)).not.toContain(channel);
    }

    for (const forbidden of ['require', 'process', 'Buffer', 'fs', 'ipcRenderer', 'shell']) {
      expect(workbench).not.toHaveProperty(forbidden);
      expect(windowControls).not.toHaveProperty(forbidden);
    }

    await workbench.getSnapshot();
    expect(invoke).toHaveBeenCalledWith(IPC_CHANNELS.getSnapshot, undefined);
    await workbench.createWorkspace({ mode: 'exam', name: '测试' });
    expect(invoke).toHaveBeenCalledWith(IPC_CHANNELS.createWorkspace, { mode: 'exam', name: '测试' });
    await workbench.confirmAppClose();
    expect(invoke).toHaveBeenCalledWith(IPC_CHANNELS.confirmAppClose, undefined);
    await workbench.getDataManagementInfo();
    expect(invoke).toHaveBeenCalledWith(IPC_CHANNELS.getDataManagementInfo, undefined);
    await workbench.openDataFolder({ target: 'workspaces' });
    expect(invoke).toHaveBeenCalledWith(IPC_CHANNELS.openDataFolder, { target: 'workspaces' });
    await workbench.exportDataBackup();
    expect(invoke).toHaveBeenCalledWith(IPC_CHANNELS.exportDataBackup, undefined);
    await workbench.resetData();
    expect(invoke).toHaveBeenCalledWith(IPC_CHANNELS.resetData, undefined);
  });

  it('关窗请求订阅只监听固定事件通道，并返回取消订阅函数', async () => {
    const electron = (await import('electron')) as unknown as MockElectron;
    await import('../../src/preload/preload');

    const workbench = exposedApis(electron).workbench as unknown as WorkbenchApi;
    expect(electron.ipcRenderer.on).not.toHaveBeenCalled();

    const listener = vi.fn();
    const unsubscribe = workbench.onAppCloseRequest(listener);
    expect(electron.ipcRenderer.on).toHaveBeenCalledTimes(1);
    const [channel, wrapped] = electron.ipcRenderer.on.mock.calls[0] as [string, () => void];
    expect(channel).toBe(APP_CLOSE_REQUEST_EVENT);
    expect(typeof wrapped).toBe('function');

    wrapped();
    expect(listener).toHaveBeenCalledTimes(1);

    expect(typeof unsubscribe).toBe('function');
    unsubscribe();
    expect(electron.ipcRenderer.removeListener).toHaveBeenCalledWith(APP_CLOSE_REQUEST_EVENT, wrapped);
  });

  it('对话流事件订阅只监听固定事件通道，剥离 event 并返回取消订阅函数', async () => {
    const electron = (await import('electron')) as unknown as MockElectron;
    await import('../../src/preload/preload');

    const workbench = exposedApis(electron).workbench as unknown as WorkbenchApi;
    expect(electron.ipcRenderer.on).not.toHaveBeenCalled();

    const listener = vi.fn<(event: ChatStreamEvent) => void>();
    const unsubscribe = workbench.onChatStream(listener);
    expect(electron.ipcRenderer.on).toHaveBeenCalledTimes(1);
    const [channel, wrapped] = electron.ipcRenderer.on.mock.calls[0] as [
      string,
      (event: unknown, ...args: unknown[]) => void
    ];
    expect(channel).toBe(CHAT_STREAM_EVENT);
    expect(WORKBENCH_EVENT_LISTENERS.onChatStream).toBe(CHAT_STREAM_EVENT);

    const event: ChatStreamEvent = {
      type: 'message-delta',
      mode: 'exam',
      workspaceId: 'ws-1',
      threadId: 't-1',
      messageId: 'm-1',
      delta: '片段'
    };
    wrapped({ sender: { id: 'event' } }, event);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(listener).toHaveBeenCalledWith(event);
    expect(listener.mock.calls[0]).toHaveLength(1);

    expect(typeof unsubscribe).toBe('function');
    unsubscribe();
    expect(electron.ipcRenderer.removeListener).toHaveBeenCalledWith(CHAT_STREAM_EVENT, wrapped);
  });

  it('工作区文件变化订阅只监听固定事件通道，剥离 event 并返回取消订阅函数', async () => {
    const electron = (await import('electron')) as unknown as MockElectron;
    await import('../../src/preload/preload');

    const workbench = exposedApis(electron).workbench as unknown as WorkbenchApi;
    expect(electron.ipcRenderer.on).not.toHaveBeenCalled();

    const listener = vi.fn<(event: WorkspaceFilesChangedEvent) => void>();
    const unsubscribe = workbench.onWorkspaceFilesChanged(listener);
    expect(electron.ipcRenderer.on).toHaveBeenCalledTimes(1);
    const [channel, wrapped] = electron.ipcRenderer.on.mock.calls[0] as [
      string,
      (event: unknown, ...args: unknown[]) => void
    ];
    expect(channel).toBe(WORKSPACE_FILES_CHANGED_EVENT);
    expect(WORKBENCH_EVENT_LISTENERS.onWorkspaceFilesChanged).toBe(
      WORKSPACE_FILES_CHANGED_EVENT
    );

    const event: WorkspaceFilesChangedEvent = {
      mode: 'exam',
      workspaceId: 'ws-1',
      snapshot: { mode: 'exam', workspaceId: 'ws-1', files: [] }
    };
    wrapped({ sender: { id: 'event' } }, event);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(listener).toHaveBeenCalledWith(event);
    expect(listener.mock.calls[0]).toHaveLength(1);

    unsubscribe();
    expect(electron.ipcRenderer.removeListener).toHaveBeenCalledWith(
      WORKSPACE_FILES_CHANGED_EVENT,
      wrapped
    );
  });

  it('windowControls 调用映射到固定通道且不带参数，返回的 WindowState 会被规范化', async () => {
    const electron = (await import('electron')) as unknown as MockElectron;
    const invoke = vi.fn(async (channel: string) => {
      if (channel === WINDOW_CONTROL_CHANNELS.toggleMaximize) return { maximized: 1, fullscreen: true };
      if (channel === WINDOW_CONTROL_CHANNELS.getState) return { maximized: true, fullscreen: 'yes' };
      return undefined;
    });
    electron.ipcRenderer.invoke.mockImplementation(invoke);

    await import('../../src/preload/preload');
    const { windowControls } = exposedApis(electron) as unknown as {
      windowControls: WindowControlsApi;
    };

    await expect(windowControls.minimize()).resolves.toBeUndefined();
    expect(invoke).toHaveBeenCalledWith(WINDOW_CONTROL_CHANNELS.minimize);
    expect(invoke.mock.calls[0]).toHaveLength(1);

    await expect(windowControls.toggleMaximize()).resolves.toEqual({
      maximized: false,
      fullscreen: true
    });
    expect(invoke).toHaveBeenCalledWith(WINDOW_CONTROL_CHANNELS.toggleMaximize);

    await expect(windowControls.getState()).resolves.toEqual({
      maximized: true,
      fullscreen: false
    });
    expect(invoke).toHaveBeenCalledWith(WINDOW_CONTROL_CHANNELS.getState);

    await expect(windowControls.close()).resolves.toBeUndefined();
    expect(invoke).toHaveBeenCalledWith(WINDOW_CONTROL_CHANNELS.close);
  });

  it('onStateChanged 惰性订阅 stateChanged，剥离 event 并支持取消订阅', async () => {
    const electron = (await import('electron')) as unknown as MockElectron;
    await import('../../src/preload/preload');
    const { windowControls } = exposedApis(electron) as unknown as {
      windowControls: WindowControlsApi;
    };

    expect(electron.ipcRenderer.on).not.toHaveBeenCalled();

    const listener = vi.fn<(state: WindowState) => void>();
    const unsubscribe = windowControls.onStateChanged(listener);

    expect(electron.ipcRenderer.on).toHaveBeenCalledTimes(1);
    const [channel, rawListener] = electron.ipcRenderer.on.mock.calls[0] as [
      string,
      (event: unknown, ...args: unknown[]) => void
    ];
    expect(channel).toBe(WINDOW_CONTROL_CHANNELS.stateChanged);

    rawListener({ sender: { id: 'event' } }, { maximized: true, fullscreen: 0 });
    expect(listener).toHaveBeenCalledTimes(1);
    expect(listener).toHaveBeenLastCalledWith({ maximized: true, fullscreen: false });
    expect(listener.mock.calls[0]).toHaveLength(1);

    rawListener({ sender: { id: 'event' } }, null);
    expect(listener).toHaveBeenLastCalledWith({ maximized: false, fullscreen: false });

    unsubscribe();
    expect(electron.ipcRenderer.removeListener).toHaveBeenCalledWith(
      WINDOW_CONTROL_CHANNELS.stateChanged,
      rawListener
    );
  });

  it('子帧不会获得任何 API，也不注册任何监听', async () => {
    setPreloadMainFrame(false);
    const electron = (await import('electron')) as unknown as MockElectron;

    await import('../../src/preload/preload');

    expect(electron.contextBridge.exposeInMainWorld).not.toHaveBeenCalled();
    expect(electron.ipcRenderer.sendSync).not.toHaveBeenCalled();
    expect(electron.ipcRenderer.on).not.toHaveBeenCalled();
    expect(electron.ipcRenderer.invoke).not.toHaveBeenCalled();
    expect(electron.ipcRenderer.removeListener).not.toHaveBeenCalled();
  });

  it('主帧在暴露 API 前按 argv 主题引导首帧', async () => {
    const originalArgv = process.argv;
    process.argv = [...originalArgv, '--workbench-theme=light'];
    const dataset: Record<string, string | undefined> = {};
    const fakeDocument = {
      documentElement: { dataset },
      addEventListener: vi.fn(),
      removeEventListener: vi.fn()
    };
    Object.defineProperty(globalThis, 'document', {
      value: fakeDocument,
      configurable: true,
      writable: true
    });
    let themeWhenExposed: string | undefined;

    try {
      const electron = (await import('electron')) as unknown as MockElectron;
      electron.contextBridge.exposeInMainWorld.mockImplementationOnce(() => {
        themeWhenExposed = dataset.theme;
      });

      await import('../../src/preload/preload');

      expect(dataset.theme).toBe('light');
      expect(themeWhenExposed).toBe('light');
      expect(electron.contextBridge.exposeInMainWorld).toHaveBeenCalledTimes(2);
    } finally {
      process.argv = originalArgv;
      Reflect.deleteProperty(globalThis, 'document');
    }
  });
});
