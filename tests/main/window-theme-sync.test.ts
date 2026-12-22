import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createWindowBackgroundSync,
  registerWorkbenchIpc,
  type WindowBackgroundTarget
} from '../../src/main/backend/ipc';
import { openWorkbenchStore } from '../../src/main/backend/workbench-store';
import { WINDOW_BACKGROUND_BY_THEME } from '../../src/main/window-options';
import { createWorkbenchApi } from '../../src/preload/api';
import { createFakeIpcMain } from '../helpers/fake-ipc';
import { createTempDir, removeTempDir } from '../helpers/temp-dir';

interface FakeBrowserWindow extends WindowBackgroundTarget {
  destroyed: boolean;
  setBackgroundColor: ReturnType<typeof vi.fn<(color: string) => void>>;
}

function createFakeBrowserWindow(): FakeBrowserWindow {
  const win: FakeBrowserWindow = {
    destroyed: false,
    setBackgroundColor: vi.fn<(color: string) => void>(),
    isDestroyed: () => win.destroyed
  };
  return win;
}

describe('运行期主题切换同步原生窗口底色', () => {
  let dataRoot: string;

  beforeEach(async () => {
    dataRoot = await createTempDir();
  });

  afterEach(async () => {
    await removeTempDir(dataRoot);
  });

  it('setTheme 成功后调用 setBackgroundColor 同步为新主题底色', async () => {
    const store = await openWorkbenchStore({ dataRoot });
    const { ipcMain, invoke } = createFakeIpcMain();
    const win = createFakeBrowserWindow();
    registerWorkbenchIpc(ipcMain, store, {
      isTrustedSender: () => true,
      onSnapshot: createWindowBackgroundSync(() => win)
    });
    const api = createWorkbenchApi(invoke);

    await api.setTheme({ theme: 'light' });
    expect(win.setBackgroundColor).toHaveBeenLastCalledWith(WINDOW_BACKGROUND_BY_THEME.light);

    await api.setTheme({ theme: 'dark' });
    expect(win.setBackgroundColor).toHaveBeenLastCalledWith(WINDOW_BACKGROUND_BY_THEME.dark);

    await expect(api.setTheme({ theme: 'sepia' as never })).rejects.toThrow('主题无效');
    expect(win.setBackgroundColor).toHaveBeenCalledTimes(2);
  });

  it('窗口不存在或已销毁时安全跳过，不抛错也不调用 setBackgroundColor', async () => {
    const store = await openWorkbenchStore({ dataRoot });
    const { ipcMain, invoke } = createFakeIpcMain();
    const win = createFakeBrowserWindow();
    let current: FakeBrowserWindow | null = null;
    registerWorkbenchIpc(ipcMain, store, {
      isTrustedSender: () => true,
      onSnapshot: createWindowBackgroundSync(() => current)
    });
    const api = createWorkbenchApi(invoke);

    await expect(api.setTheme({ theme: 'light' })).resolves.toMatchObject({
      settings: { theme: 'light' }
    });
    expect(win.setBackgroundColor).not.toHaveBeenCalled();

    current = win;
    win.destroyed = true;
    await expect(api.setTheme({ theme: 'dark' })).resolves.toMatchObject({
      settings: { theme: 'dark' }
    });
    expect(win.setBackgroundColor).not.toHaveBeenCalled();
  });
});
