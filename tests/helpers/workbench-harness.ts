import { openWorkbenchStore } from '../../src/main/backend/workbench-store';
import { registerWorkbenchIpc } from '../../src/main/backend/ipc';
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
  let store = await openWorkbenchStore({ dataRoot });
  const ipc = createFakeIpcMain();

  const register = (): void => {
    ipc.clear();
    registerWorkbenchIpc(ipc.ipcMain, store, { isTrustedSender: () => true });
  };

  register();
  const api = createWorkbenchApi(ipc.invoke);

  return {
    dataRoot,
    api,
    restart: async () => {
      store = await openWorkbenchStore({ dataRoot });
      register();
    },
    dispose: async () => {
      await removeTempDir(dataRoot);
    }
  };
}
