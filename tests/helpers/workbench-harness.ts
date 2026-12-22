import { openWorkbenchStore, type WorkbenchStore } from '../../src/main/backend/workbench-store';
import { registerWorkbenchIpc, type IpcMainLike } from '../../src/main/backend/ipc';
import { createWorkbenchApi } from '../../src/preload/api';
import type { WorkbenchApi } from '../../src/shared/contract';
import { createTempDir, removeTempDir } from './temp-dir';

type Handler = (event: unknown, ...args: unknown[]) => unknown;

export interface WorkbenchHarness {
  dataRoot: string;
  api: WorkbenchApi;
  getStore(): WorkbenchStore;
  restart(): Promise<WorkbenchApi>;
  dispose(): Promise<void>;
}

/**
 * 把真实文件存储 + IPC 注册 + preload API 串起来，作为渲染层测试的后端替身：
 * 不 mock 领域逻辑，只绕开 Electron 进程本身。
 */
export async function createWorkbenchHarness(existingDataRoot?: string): Promise<WorkbenchHarness> {
  const dataRoot = existingDataRoot ?? (await createTempDir());
  let store = await openWorkbenchStore({ dataRoot });
  const handlers = new Map<string, Handler>();

  const ipcMain: IpcMainLike = {
    handle(channel, listener) {
      handlers.set(channel, listener);
    }
  };

  const register = (): void => {
    handlers.clear();
    registerWorkbenchIpc(ipcMain, store);
  };

  const invoke = async (channel: string, payload?: unknown): Promise<unknown> => {
    const handler = handlers.get(channel);
    if (!handler) throw new Error(`未注册的通道：${channel}`);
    return handler({}, payload);
  };

  register();
  const api = createWorkbenchApi(invoke);

  return {
    dataRoot,
    api,
    getStore: () => store,
    restart: async () => {
      store = await openWorkbenchStore({ dataRoot });
      register();
      return api;
    },
    dispose: async () => {
      await removeTempDir(dataRoot);
    }
  };
}
