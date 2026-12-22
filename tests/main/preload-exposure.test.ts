import { beforeEach, describe, expect, it, vi } from 'vitest';
import { IPC_CHANNELS } from '../../src/shared/contract';

vi.mock('electron', () => ({
  contextBridge: { exposeInMainWorld: vi.fn() },
  ipcRenderer: { invoke: vi.fn() }
}));

interface MockElectron {
  contextBridge: { exposeInMainWorld: ReturnType<typeof vi.fn> };
  ipcRenderer: { invoke: ReturnType<typeof vi.fn> };
}

describe('preload 暴露边界', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.resetModules();
  });

  it('只暴露 workbench typed API，不向渲染进程暴露 Node 能力', async () => {
    const electron = (await import('electron')) as unknown as MockElectron;
    const invoke = vi.fn(async () => ({ settings: {}, workspaces: [] }));
    electron.ipcRenderer.invoke.mockImplementation(invoke);

    await import('../../src/preload/preload');

    expect(electron.contextBridge.exposeInMainWorld).toHaveBeenCalledTimes(1);
    const [exposedKey, exposedApi] = electron.contextBridge.exposeInMainWorld.mock.calls[0] as [
      string,
      Record<string, (...args: unknown[]) => Promise<unknown>>
    ];
    expect(exposedKey).toBe('workbench');
    expect(Object.keys(exposedApi).sort()).toEqual(Object.keys(IPC_CHANNELS).sort());

    for (const forbidden of ['require', 'process', 'Buffer', 'fs', 'ipcRenderer', 'shell']) {
      expect(exposedApi).not.toHaveProperty(forbidden);
    }

    await exposedApi.getSnapshot?.();
    expect(invoke).toHaveBeenCalledWith(IPC_CHANNELS.getSnapshot, undefined);
    await exposedApi.createWorkspace?.({ mode: 'exam', name: '测试' });
    expect(invoke).toHaveBeenCalledWith(IPC_CHANNELS.createWorkspace, { mode: 'exam', name: '测试' });
  });
});
