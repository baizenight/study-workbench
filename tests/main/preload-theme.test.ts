// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BOOT_THEME_CHANNEL } from '../../src/shared/contract';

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

describe('preload 首帧主题引导', () => {
  let originalArgv: string[];

  beforeEach(() => {
    vi.clearAllMocks();
    vi.resetModules();
    originalArgv = [...process.argv];
    setPreloadMainFrame(true);
    document.documentElement.removeAttribute('data-theme');
  });

  afterEach(() => {
    process.argv = originalArgv;
    Reflect.deleteProperty(process, 'isMainFrame');
    document.documentElement.removeAttribute('data-theme');
  });

  it('从主进程同步当前持久化主题并在页面脚本前写入 data-theme', async () => {
    const electron = (await import('electron')) as unknown as MockElectron;
    electron.ipcRenderer.sendSync.mockReturnValue('light');

    await import('../../src/preload/preload');

    expect(electron.ipcRenderer.sendSync).toHaveBeenCalledWith(BOOT_THEME_CHANNEL);
    expect(document.documentElement.dataset.theme).toBe('light');
  });

  it('同步值非法时回退到启动参数中的主题', async () => {
    process.argv = [...originalArgv, '--workbench-theme=light'];
    const electron = (await import('electron')) as unknown as MockElectron;
    electron.ipcRenderer.sendSync.mockReturnValue('sepia');

    await import('../../src/preload/preload');

    expect(document.documentElement.dataset.theme).toBe('light');
  });

  it('同步调用抛错时回退到启动参数，缺失时默认暗色', async () => {
    const electron = (await import('electron')) as unknown as MockElectron;
    electron.ipcRenderer.sendSync.mockImplementation(() => {
      throw new Error('IPC 不可用');
    });

    await import('../../src/preload/preload');

    expect(document.documentElement.dataset.theme).toBe('dark');
  });
});
