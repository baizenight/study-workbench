import { openWorkbenchStore, type WorkbenchStore } from '../../src/main/backend/workbench-store';
import type { DigestPipelineOptions, DigestProcessorRegistry } from '../../src/main/backend/digest';
import type { DigestModelClient } from '../../src/main/backend/digest/model-client';
import { createMockDigestModelClient } from '../../src/main/backend/digest/model-client';
import type {
  MediaAudioExtractor,
  ModelDigestRuntimeOptions
} from '../../src/main/backend/digest/model-processors';
import type { LibraryFileHooks } from '../../src/main/backend/library-store';
import {
  registerWorkbenchIpc,
  type WorkbenchShellLike
} from '../../src/main/backend/ipc';
import { InMemoryCredentialStore, type CredentialStore } from '../../src/main/backend/credentials';
import { createMockProviderAdapter } from '../../src/main/backend/mock-provider';
import type { ProviderAdapter } from '../../src/main/backend/provider-adapter';
import { openTimerStore, type TimerStore } from '../../src/main/backend/timer-store';
import { registerTimerIpc } from '../../src/main/backend/timer-ipc';
import { openWhiteNoiseStore, type WhiteNoiseStore } from '../../src/main/backend/white-noise-store';
import { registerWhiteNoiseIpc } from '../../src/main/backend/white-noise-ipc';
import { createWorkbenchApi } from '../../src/preload/api';
import type { WorkbenchApi } from '../../src/shared/contract';
import { createFakeIpcMain } from './fake-ipc';
import { createTempDir, removeTempDir } from './temp-dir';

export interface WorkbenchShellCall {
  action: 'open' | 'reveal';
  path: string;
}

export interface WorkbenchHarnessOptions<TCredentialStore extends CredentialStore = InMemoryCredentialStore> {
  credentialStore?: TCredentialStore;
  providerAdapter?: ProviderAdapter;
  makeId?: () => string;
  now?: () => string;
  digestProcessors?: DigestProcessorRegistry;
  /** 模型驱动消化的可注入客户端；缺省使用离线确定性 mock。 */
  digestModelClient?: DigestModelClient;
  mediaExtractor?: MediaAudioExtractor;
  /** 关闭模型驱动消化（仅保留显式 digestProcessors）。 */
  disableModelDigest?: boolean;
  shell?: WorkbenchShellLike;
  libraryHooks?: LibraryFileHooks;
  digestOptions?: DigestPipelineOptions;
  onWarning?: (warning: string) => void;
}

export interface WorkbenchHarness<TCredentialStore extends CredentialStore = InMemoryCredentialStore> {
  dataRoot: string;
  api: WorkbenchApi;
  credentialStore: TCredentialStore;
  providerAdapter: ProviderAdapter;
  shellCalls: WorkbenchShellCall[];
  restart(): Promise<void>;
  dispose(): Promise<void>;
}

/**
 * 把真实文件存储（工作台/资料库 + 计时）+ IPC 注册 + preload API 串起来，作为渲染层测试的后端替身。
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

  const modelDigest: ModelDigestRuntimeOptions | undefined = options.disableModelDigest
    ? undefined
    : {
        modelClient: options.digestModelClient ?? createMockDigestModelClient(),
        mediaExtractor: options.mediaExtractor
      };
  const openOptions = {
    dataRoot,
    credentialStore,
    providerAdapter,
    digestProcessors: options.digestProcessors,
    modelDigest,
    libraryHooks: options.libraryHooks,
    digestOptions: options.digestOptions,
    onWarning: options.onWarning,
    ...(options.makeId ? { makeId: options.makeId } : {}),
    ...(options.now ? { now: options.now } : {})
  };

  let store: WorkbenchStore;
  let timerStore: TimerStore;
  let whiteNoiseStore: WhiteNoiseStore;
  const ipc = createFakeIpcMain();

  const openStores = async (): Promise<void> => {
    store = await openWorkbenchStore(openOptions);
    timerStore = await openTimerStore({ dataRoot });
    whiteNoiseStore = await openWhiteNoiseStore({ dataRoot });
  };

  const register = (): void => {
    ipc.clear();
    registerWorkbenchIpc(ipc.ipcMain, store, {
      isTrustedSender: () => true,
      shell: recordingShell
    });
    registerTimerIpc(ipc.ipcMain, timerStore, { isTrustedSender: () => true });
    registerWhiteNoiseIpc(ipc.ipcMain, whiteNoiseStore, { isTrustedSender: () => true });
  };

  await openStores();
  register();
  const api = createWorkbenchApi(ipc.invoke);

  return {
    dataRoot,
    api,
    credentialStore,
    providerAdapter,
    shellCalls,
    restart: async () => {
      await store.dispose();
      await whiteNoiseStore.dispose();
      await openStores();
      register();
    },
    dispose: async () => {
      await store.dispose();
      await whiteNoiseStore.dispose();
      await removeTempDir(dataRoot);
    }
  };
}
