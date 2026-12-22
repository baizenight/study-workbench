import { openWorkbenchStore, type WorkbenchStore } from '../../src/main/backend/workbench-store';
import type {
  DigestPipelineOptions,
  DigestProcessorRegistry
} from '../../src/main/backend/digest';
import type { LibraryFileHooks } from '../../src/main/backend/library-store';
import {
  registerWorkbenchIpc,
  type WorkbenchShellLike
} from '../../src/main/backend/ipc';
import { openTimerStore, type TimerStore } from '../../src/main/backend/timer-store';
import { registerTimerIpc } from '../../src/main/backend/timer-ipc';
import { createWorkbenchApi } from '../../src/preload/api';
import type { WorkbenchApi } from '../../src/shared/contract';
import { createFakeIpcMain } from './fake-ipc';
import { createTempDir, removeTempDir } from './temp-dir';

export interface WorkbenchShellCall {
  action: 'open' | 'reveal';
  path: string;
}

export interface WorkbenchHarnessOptions {
  digestProcessors?: DigestProcessorRegistry;
  shell?: WorkbenchShellLike;
  libraryHooks?: LibraryFileHooks;
  digestOptions?: DigestPipelineOptions;
  onWarning?: (warning: string) => void;
}

export interface WorkbenchHarness {
  dataRoot: string;
  api: WorkbenchApi;
  shellCalls: WorkbenchShellCall[];
  restart(): Promise<void>;
  dispose(): Promise<void>;
}

/**
 * 把真实文件存储（工作台/资料库 + 计时）+ IPC 注册 + preload API 串起来，作为渲染层测试的后端替身。
 * 不 mock 领域逻辑，只绕开 Electron 进程本身。
 */
export async function createWorkbenchHarness(
  existingDataRoot?: string,
  options: WorkbenchHarnessOptions = {}
): Promise<WorkbenchHarness> {
  const dataRoot = existingDataRoot ?? (await createTempDir());
  const shellCalls: WorkbenchShellCall[] = [];
  const shell: WorkbenchShellLike = options.shell ?? {
    openPath: async () => '',
    showItemInFolder: () => undefined
  };
  const recordingShell: WorkbenchShellLike = {
    openPath: async (filePath) => {
      shellCalls.push({ action: 'open', path: filePath });
      return shell.openPath(filePath);
    },
    showItemInFolder: (filePath) => {
      shellCalls.push({ action: 'reveal', path: filePath });
      shell.showItemInFolder(filePath);
    }
  };

  let store: WorkbenchStore;
  let timerStore: TimerStore;
  const ipc = createFakeIpcMain();

  const openStores = async (): Promise<void> => {
    store = await openWorkbenchStore({
      dataRoot,
      digestProcessors: options.digestProcessors,
      libraryHooks: options.libraryHooks,
      digestOptions: options.digestOptions,
      onWarning: options.onWarning
    });
    timerStore = await openTimerStore({ dataRoot });
  };

  const register = (): void => {
    ipc.clear();
    registerWorkbenchIpc(ipc.ipcMain, store, {
      isTrustedSender: () => true,
      shell: recordingShell
    });
    registerTimerIpc(ipc.ipcMain, timerStore, { isTrustedSender: () => true });
  };

  await openStores();
  register();
  const api = createWorkbenchApi(ipc.invoke);

  return {
    dataRoot,
    api,
    shellCalls,
    restart: async () => {
      await store.dispose();
      await openStores();
      register();
    },
    dispose: async () => {
      await store.dispose();
      await removeTempDir(dataRoot);
    }
  };
}
