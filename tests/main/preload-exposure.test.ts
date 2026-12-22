import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { APP_CLOSE_REQUEST_EVENT, IPC_CHANNELS } from '../../src/shared/contract';

interface MockIpcRenderer {
  invoke: ReturnType<typeof vi.fn>;
  on: ReturnType<typeof vi.fn>;
  removeListener: ReturnType<typeof vi.fn>;
}

vi.mock('electron', () => ({
  contextBridge: { exposeInMainWorld: vi.fn() },
  ipcRenderer: { invoke: vi.fn(), on: vi.fn(), removeListener: vi.fn() }
}));

interface MockElectron {
  contextBridge: { exposeInMainWorld: ReturnType<typeof vi.fn> };
  ipcRenderer: MockIpcRenderer;
}

function setPreloadMainFrame(value: boolean): void {
  (process as NodeJS.Process & { isMainFrame?: boolean }).isMainFrame = value;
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

  it('只暴露 workbench typed API，不向渲染进程暴露 Node 能力', async () => {
    const electron = (await import('electron')) as unknown as MockElectron;
    const invoke = vi.fn(async () => ({ settings: {}, workspaces: [] }));
    electron.ipcRenderer.invoke.mockImplementation(invoke);

    await import('../../src/preload/preload');

    expect(electron.contextBridge.exposeInMainWorld).toHaveBeenCalledTimes(1);
    const [exposedKey, exposedApi] = electron.contextBridge.exposeInMainWorld.mock.calls[0] as [
      string,
      Record<string, (...args: unknown[]) => unknown>
    ];
    expect(exposedKey).toBe('workbench');
    // 通道方法一一对应全部 IPC_CHANNELS；额外仅允许固定事件订阅器 onAppCloseRequest。
    expect(Object.keys(exposedApi).sort()).toEqual(
      [...Object.keys(IPC_CHANNELS), 'onAppCloseRequest'].sort()
    );

    for (const forbidden of ['require', 'process', 'Buffer', 'fs', 'ipcRenderer', 'shell']) {
      expect(exposedApi).not.toHaveProperty(forbidden);
    }

    await exposedApi.getSnapshot?.();
    expect(invoke).toHaveBeenCalledWith(IPC_CHANNELS.getSnapshot, undefined);
    await exposedApi.createWorkspace?.({ mode: 'exam', name: '测试' });
    expect(invoke).toHaveBeenCalledWith(IPC_CHANNELS.createWorkspace, { mode: 'exam', name: '测试' });
    await exposedApi.confirmAppClose?.();
    expect(invoke).toHaveBeenCalledWith(IPC_CHANNELS.confirmAppClose, undefined);
  });

  it('关窗请求订阅只监听固定事件通道，并返回取消订阅函数', async () => {
    const electron = (await import('electron')) as unknown as MockElectron;
    await import('../../src/preload/preload');

    const [, exposedApi] = electron.contextBridge.exposeInMainWorld.mock.calls[0] as [
      string,
      Record<string, (...args: unknown[]) => unknown>
    ];
    const listener = vi.fn();
    const unsubscribe = exposedApi.onAppCloseRequest?.(listener);
    expect(electron.ipcRenderer.on).toHaveBeenCalledTimes(1);
    const [channel, wrapped] = electron.ipcRenderer.on.mock.calls[0] as [string, () => void];
    expect(channel).toBe(APP_CLOSE_REQUEST_EVENT);
    expect(typeof wrapped).toBe('function');

    wrapped();
    expect(listener).toHaveBeenCalledTimes(1);

    expect(typeof unsubscribe).toBe('function');
    (unsubscribe as () => void)();
    expect(electron.ipcRenderer.removeListener).toHaveBeenCalledWith(APP_CLOSE_REQUEST_EVENT, wrapped);
  });

  it('子帧不会获得 workbench API', async () => {
    setPreloadMainFrame(false);
    const electron = (await import('electron')) as unknown as MockElectron;

    await import('../../src/preload/preload');

    expect(electron.contextBridge.exposeInMainWorld).not.toHaveBeenCalled();
  });
});
