import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  IPC_CHANNELS,
  WINDOW_CONTROL_CHANNELS,
  type WindowControlsApi,
  type WindowState
} from '../../src/shared/contract';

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

    const workbench = exposed.workbench as Record<string, (...args: unknown[]) => Promise<unknown>>;
    expect(Object.keys(workbench).sort()).toEqual(Object.keys(IPC_CHANNELS).sort());

    const windowControls = exposed.windowControls as unknown as WindowControlsApi;
    expect(Object.keys(windowControls).sort()).toEqual(
      ['minimize', 'toggleMaximize', 'close', 'getState', 'onStateChanged'].sort()
    );

    for (const forbidden of ['require', 'process', 'Buffer', 'fs', 'ipcRenderer', 'shell']) {
      expect(workbench).not.toHaveProperty(forbidden);
      expect(windowControls).not.toHaveProperty(forbidden);
    }

    await workbench.getSnapshot?.();
    expect(invoke).toHaveBeenCalledWith(IPC_CHANNELS.getSnapshot, undefined);
    await workbench.createWorkspace?.({ mode: 'exam', name: '测试' });
    expect(invoke).toHaveBeenCalledWith(IPC_CHANNELS.createWorkspace, { mode: 'exam', name: '测试' });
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
