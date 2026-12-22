import { openWorkbenchStore } from '../../src/main/backend/workbench-store';
import { registerWorkbenchIpc } from '../../src/main/backend/ipc';
import { InMemoryCredentialStore, type CredentialStore } from '../../src/main/backend/credentials';
import { createMockProviderAdapter } from '../../src/main/backend/mock-provider';
import type { ProviderAdapter } from '../../src/main/backend/provider-adapter';
import { createWorkbenchApi } from '../../src/preload/api';
import type { WorkbenchApi } from '../../src/shared/contract';
import { createFakeIpcMain } from './fake-ipc';
import { createTempDir, removeTempDir } from './temp-dir';

export interface WorkbenchHarness<TCredentialStore extends CredentialStore = InMemoryCredentialStore> {
  dataRoot: string;
  api: WorkbenchApi;
  credentialStore: TCredentialStore;
  providerAdapter: ProviderAdapter;
  restart(): Promise<void>;
  dispose(): Promise<void>;
}

export interface WorkbenchHarnessOptions<TCredentialStore extends CredentialStore = CredentialStore> {
  credentialStore?: TCredentialStore;
  providerAdapter?: ProviderAdapter;
  makeId?: () => string;
  now?: () => string;
}

/**
 * 把真实文件存储 + IPC 注册 + preload API 串起来，作为渲染层测试的后端替身：
 * 不 mock 领域逻辑，只绕开 Electron 进程本身。
 *
 * 默认注入内存凭据存储与 mock 提供者，且跨 restart() 复用，测试不会触碰真实
 * Windows 凭据管理器或网络。
 */
export async function createWorkbenchHarness<TCredentialStore extends CredentialStore = InMemoryCredentialStore>(
  existingDataRoot?: string,
  options: WorkbenchHarnessOptions<TCredentialStore> = {}
): Promise<WorkbenchHarness<TCredentialStore>> {
  const dataRoot = existingDataRoot ?? (await createTempDir());
  const credentialStore = (options.credentialStore ?? new InMemoryCredentialStore()) as TCredentialStore;
  const providerAdapter = options.providerAdapter ?? createMockProviderAdapter();
  const openOptions = {
    dataRoot,
    credentialStore,
    providerAdapter,
    ...(options.makeId ? { makeId: options.makeId } : {}),
    ...(options.now ? { now: options.now } : {})
  };

  let store = await openWorkbenchStore(openOptions);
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
    credentialStore,
    providerAdapter,
    restart: async () => {
      store = await openWorkbenchStore(openOptions);
      register();
    },
    dispose: async () => {
      await removeTempDir(dataRoot);
    }
  };
}
