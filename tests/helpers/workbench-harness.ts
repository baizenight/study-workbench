import { openWorkbenchStore, type WorkbenchStore } from '../../src/main/backend/workbench-store';
import { registerWorkbenchIpc } from '../../src/main/backend/ipc';
import { openTimerStore, type TimerStore } from '../../src/main/backend/timer-store';
import { registerTimerIpc } from '../../src/main/backend/timer-ipc';
import { createWorkbenchApi } from '../../src/preload/api';
import type { WorkbenchApi } from '../../src/shared/contract';
import { createFakeIpcMain } from './fake-ipc';
import { createTempDir, removeTempDir } from './temp-dir';

export interface WorkbenchHarness {
  dataRoot: string;
  api: WorkbenchApi;
  restart(): Promise<void>;
  dispose(): Promise<void>;
}

/**
 * 把真实文件存储 + IPC 注册 + preload API 串起来，作为渲染层测试的后端替身：
 * 不 mock 领域逻辑，只绕开 Electron 进程本身。
 */
export async function createWorkbenchHarness(existingDataRoot?: string): Promise<WorkbenchHarness> {
  const dataRoot = existingDataRoot ?? (await createTempDir());
  let store: WorkbenchStore;
  let timerStore: TimerStore;
  const ipc = createFakeIpcMain();

  const openStores = async (): Promise<void> => {
    store = await openWorkbenchStore({ dataRoot });
    timerStore = await openTimerStore({ dataRoot });
  };

  const register = (): void => {
    ipc.clear();
    registerWorkbenchIpc(ipc.ipcMain, store, { isTrustedSender: () => true });
    registerTimerIpc(ipc.ipcMain, timerStore, { isTrustedSender: () => true });
  };

  await openStores();
  register();
  const api = createWorkbenchApi(ipc.invoke);

  return {
    dataRoot,
    api,
    restart: async () => {
      await openStores();
      register();
    },
    dispose: async () => {
      await removeTempDir(dataRoot);
    }
  };
}
