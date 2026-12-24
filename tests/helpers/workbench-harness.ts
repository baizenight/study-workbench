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
import { ArtifactService } from '../../src/main/backend/artifact-service';
import { registerArtifactIpc } from '../../src/main/backend/artifact-ipc';
import { openPresetStore, type PresetStore } from '../../src/main/backend/preset-store';
import { registerPresetIpc } from '../../src/main/backend/preset-ipc';
import {
  openInspirationService,
  type InspirationService,
  type InspirationServiceHooks
} from '../../src/main/backend/inspiration-service';
import { registerInspirationIpc } from '../../src/main/backend/inspiration-ipc';
import { createInspirationModelResolver, createInspirationSourceResolver } from '../../src/main/backend/inspiration-runtime';
import {
  createMockInspirationModelClient,
  type InspirationModelClient
} from '../../src/main/backend/inspiration-model-client';
import { openSkillStore, type SkillStore } from '../../src/main/backend/skill-store';
import { registerSkillIpc } from '../../src/main/backend/skill-ipc';
import { WorkspaceFileService } from '../../src/main/backend/workspace-files';
import { FileChatAttachmentStore } from '../../src/main/backend/attachment-store';
import { registerWorkspaceFilesIpc } from '../../src/main/backend/workspace-files-ipc';
import { DataManagementService } from '../../src/main/backend/data-management';
import { registerDataManagementIpc } from '../../src/main/backend/data-management-ipc';
import { disposeBackendResources, performDataReset } from '../../src/main/backend/reset-lifecycle';
import { RuntimeIpcRegistry } from '../../src/main/backend/runtime-ipc-registry';
import { createWorkbenchApi } from '../../src/preload/api';
import {
  CHAT_STREAM_EVENT,
  WORKSPACE_FILES_CHANGED_EVENT,
  type WorkbenchApi
} from '../../src/shared/contract';
import type { ChatStreamEvent } from '../../src/shared/chat';
import type { WorkspaceFilesChangedEvent } from '../../src/shared/workspace-files';
import type { AgentRuntime, ChatModelResolver } from '../../src/main/backend/agent-runtime';
import type { SystemPromptAssembler } from '../../src/main/backend/system-prompt';
import { createMockAgentRuntime } from '../../src/main/backend/mock-agent-runtime';
import { createDefaultModeRegistry } from '../../src/main/backend/mode-runtime';
import {
  FileThreadRepository,
  type FileThreadRepositoryHooks
} from '../../src/main/backend/thread-repository';
import { ChatService } from '../../src/main/backend/chat-service';
import { registerChatIpc } from '../../src/main/backend/chat-ipc';
import { HomePresetEntryService } from '../../src/main/backend/home-preset-entry';
import { registerHomePresetIpc } from '../../src/main/backend/home-preset-ipc';
import { createFakeIpcMain } from './fake-ipc';
import { createTempDir, removeTempDir } from './temp-dir';

export interface WorkbenchShellCall {
  action: 'open' | 'reveal';
  path: string;
}

export interface ArtifactExportCall {
  defaultFileName: string;
  destinationPath: string | null;
}

export interface BackupExportCall {
  defaultFileName: string;
  destinationPath: string | null;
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
  runtime?: AgentRuntime;
  /** 使用 WorkbenchStore.resolveChatModel 作为对话模型解析器（真实配置/凭据链路）。 */
  resolveModelFromStore?: boolean;
  resolveModel?: ChatModelResolver;
  systemPromptAssembler?: SystemPromptAssembler;
  chatMakeId?: () => string;
  chatNow?: () => string;
  chatRepositoryHooks?: FileThreadRepositoryHooks;
  /** 每日灵感模型客户端；缺省使用离线确定性 mock。 */
  inspirationModelClient?: InspirationModelClient;
  inspirationNow?: () => Date;
  inspirationHooks?: InspirationServiceHooks;
  /** 产物导出对话框返回的目标路径；省略/null 表示用户取消。 */
  artifactExportPath?:
    | string
    | null
    | ((defaultFileName: string) => string | null | Promise<string | null>);
  /** 数据备份保存对话框返回的目标路径；省略/null 表示用户取消。 */
  backupExportPath?:
    | string
    | null
    | ((defaultFileName: string) => string | null | Promise<string | null>);
}

export interface WorkbenchHarness<TCredentialStore extends CredentialStore = InMemoryCredentialStore> {
  dataRoot: string;
  api: WorkbenchApi;
  credentialStore: TCredentialStore;
  providerAdapter: ProviderAdapter;
  runtime: AgentRuntime;
  shellCalls: WorkbenchShellCall[];
  artifactExportCalls: ArtifactExportCall[];
  backupExportCalls: BackupExportCall[];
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
  const runtime = options.runtime ?? createMockAgentRuntime();
  const shellCalls: WorkbenchShellCall[] = [];
  const artifactExportCalls: ArtifactExportCall[] = [];
  const backupExportCalls: BackupExportCall[] = [];
  const dataManagementService = new DataManagementService({ dataRoot });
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
  let chatService!: ChatService;
  let workspaceFileService!: WorkspaceFileService;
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
    ...(options.now ? { now: options.now } : {}),
    beforeWorkspaceDelete: async (workspace: {
      id: string;
      mode: 'exam' | 'exploration';
    }) => {
      workspaceFileService?.releaseScope(workspace.mode, workspace.id);
      await chatService?.discardWorkspaceScope(workspace.mode, workspace.id);
    }
  };

  let store: WorkbenchStore;
  let timerStore: TimerStore;
  let presetStore: PresetStore;
  let inspirationService: InspirationService;
  let skillStore: SkillStore;
  let whiteNoiseStore: WhiteNoiseStore;
  let artifactService: ArtifactService;
  let homePresetEntryService: HomePresetEntryService;
  const ipc = createFakeIpcMain();
  const resolveWorkspace = async (
    mode: 'exam' | 'exploration',
    workspaceId: string
  ): Promise<boolean> => {
    const snapshot = await store.getSnapshot();
    return snapshot.workspaces.some(
      (workspace) => workspace.id === workspaceId && workspace.mode === mode
    );
  };

  const openStores = async (): Promise<void> => {
    store = await openWorkbenchStore(openOptions);
    workspaceFileService = new WorkspaceFileService({
      resolveWorkspaceRoot: (scope) => store.resolveWorkspaceRoot(scope),
      debounceMs: 30,
      pollIntervalMs: 120,
      onWarning: options.onWarning
    });
    timerStore = await openTimerStore({ dataRoot });
    artifactService = new ArtifactService({ dataRoot, resolveWorkspace });
    presetStore = await openPresetStore({
      dataRoot,
      ...(options.onWarning ? { onWarning: options.onWarning } : {})
    });
    skillStore = await openSkillStore({
      dataRoot,
      ...(options.onWarning ? { onWarning: options.onWarning } : {})
    });
    const repository = new FileThreadRepository({
      dataRoot,
      onWarning: options.onWarning,
      hooks: options.chatRepositoryHooks,
      ...(options.chatNow ? { now: options.chatNow } : {})
    });
    const resolveModel =
      options.resolveModel ??
      (options.resolveModelFromStore ? (id) => store.resolveChatModel(id) : undefined);
    chatService = new ChatService({
      repository,
      modes: createDefaultModeRegistry({ examExecutor: runtime }),
      resolveWorkspace,
      artifactStore: artifactService,
      ...(resolveModel ? { resolveModel } : {}),
      resolvePreset: (presetId) => presetStore.getPreset(presetId),
      resolveLibrary: {
        listEntries: async (scope) => (await store.getLibrary(scope)).entries,
        readDigest: async (scope, entryId) =>
          (await store.readLibraryDigest({ ...scope, entryId })).markdown
      },
      attachmentStore: new FileChatAttachmentStore({
        resolveWorkspaceRoot: (scope) => store.resolveWorkspaceRoot(scope),
        ...(options.chatMakeId ? { makeId: options.chatMakeId } : {})
      }),
      resolveDossier: async (scope) =>
        (await workspaceFileService.readMarkdownFile({ ...scope, path: '学习档案.md' })).content,
      resolveSkills: async () => (await skillStore.getSnapshot()).skills,
      ...(options.resolveModelFromStore
        ? {
            hasModelConfig: async (configId: string) => {
              const snapshot = await store.getSnapshot();
              return snapshot.modelConfigs.some((config) => config.id === configId);
            }
          }
        : {}),
      ...(options.systemPromptAssembler
        ? { systemPromptAssembler: options.systemPromptAssembler }
        : {}),
      onWarning: options.onWarning,
      ...(options.chatMakeId ? { makeId: options.chatMakeId } : {}),
      ...(options.chatNow ? { now: options.chatNow } : {})
    });
    homePresetEntryService = new HomePresetEntryService({
      store,
      presets: presetStore,
      chat: chatService
    });
    whiteNoiseStore = await openWhiteNoiseStore({ dataRoot });
    inspirationService = await openInspirationService({
      dataRoot,
      resolveModel: createInspirationModelResolver(store),
      resolveSource: createInspirationSourceResolver({
        dataRoot,
        timerStore,
        presetStore,
        ...(options.inspirationNow ? { now: options.inspirationNow } : {}),
        ...(options.onWarning ? { onWarning: options.onWarning } : {})
      }),
      modelClient: options.inspirationModelClient ?? createMockInspirationModelClient(),
      ...(options.inspirationNow ? { now: options.inspirationNow } : {}),
      ...(options.onWarning ? { onWarning: options.onWarning } : {}),
      ...(options.inspirationHooks ? { hooks: options.inspirationHooks } : {})
    });
  };

  const runtimeIpc = new RuntimeIpcRegistry(ipc.ipcMain);

  async function closeStores(): Promise<void> {
    await disposeBackendResources([
      { name: 'workspaceFileService', resource: workspaceFileService },
      { name: 'homePresetEntryService', resource: homePresetEntryService },
      { name: 'chatService', resource: chatService },
      { name: 'inspirationService', resource: inspirationService },
      { name: 'timerStore', resource: timerStore },
      { name: 'artifactService', resource: artifactService },
      { name: 'store', resource: store },
      { name: 'presetStore', resource: presetStore },
      { name: 'skillStore', resource: skillStore },
      { name: 'whiteNoiseStore', resource: whiteNoiseStore }
    ]);
  }

  function registerRuntimeHandlers(): void {
    registerWorkbenchIpc(runtimeIpc.ipcMain, store, {
      isTrustedSender: () => true,
      shell: recordingShell
    });
    registerTimerIpc(runtimeIpc.ipcMain, timerStore, { isTrustedSender: () => true });
    registerChatIpc(runtimeIpc.ipcMain, chatService, {
      isTrustedSender: () => true,
      sendEvent: (event: ChatStreamEvent) => {
        ipc.emit(CHAT_STREAM_EVENT, event);
      }
    });
    registerWhiteNoiseIpc(runtimeIpc.ipcMain, whiteNoiseStore, { isTrustedSender: () => true });
    registerArtifactIpc(runtimeIpc.ipcMain, artifactService, {
      isTrustedSender: () => true,
      shell: {
        openPath: async (filePath) => recordingShell.openPath(filePath)
      },
      exportDialog: {
        chooseExportPath: async (defaultFileName) => {
          const configured = options.artifactExportPath;
          const destination =
            typeof configured === 'function'
              ? await configured(defaultFileName)
              : configured ?? null;
          artifactExportCalls.push({ defaultFileName, destinationPath: destination });
          return destination;
        }
      }
    });
    registerPresetIpc(runtimeIpc.ipcMain, presetStore, { isTrustedSender: () => true });
    registerInspirationIpc(runtimeIpc.ipcMain, inspirationService, { isTrustedSender: () => true });
    registerSkillIpc(runtimeIpc.ipcMain, skillStore, { isTrustedSender: () => true });
    registerWorkspaceFilesIpc(runtimeIpc.ipcMain, workspaceFileService, {
      isTrustedSender: () => true,
      sendEvent: (event: WorkspaceFilesChangedEvent) => {
        ipc.emit(WORKSPACE_FILES_CHANGED_EVENT, event);
      }
    });
    registerHomePresetIpc(runtimeIpc.ipcMain, homePresetEntryService, { isTrustedSender: () => true });
  }

  async function resetAll(): Promise<Awaited<ReturnType<WorkbenchStore['getSnapshot']>>> {
    await performDataReset({
      beginIsolation: () => runtimeIpc.beginIsolation(),
      endIsolation: () => runtimeIpc.endIsolation(),
      removeRuntimeIpc: () => runtimeIpc.removeAll(),
      closeBackend: closeStores,
      resetData: async () => {
        await dataManagementService.reset();
      },
      openBackend: async () => {
        await openStores();
      },
      registerRuntimeIpc: registerRuntimeHandlers,
      onRecoveryWarning: (message, error) => options.onWarning?.(`${message}：${String(error)}`)
    });
    return store.getSnapshot();
  }

  await openStores();
  registerRuntimeHandlers();
  // 与生产主进程一致：数据管理通道不纳入运行期 IPC 注册表，重置期间保持在线。
  registerDataManagementIpc(ipc.ipcMain, dataManagementService, {
    isTrustedSender: () => true,
    shell: recordingShell,
    backupDialog: {
      chooseBackupPath: async (defaultFileName) => {
        const configured = options.backupExportPath;
        const destination =
          typeof configured === 'function'
            ? await configured(defaultFileName)
            : configured ?? null;
        backupExportCalls.push({ defaultFileName, destinationPath: destination });
        return destination;
      }
    },
    onReset: resetAll
  });
  const api = createWorkbenchApi(
    ipc.invoke,
    undefined,
    (listener) =>
      ipc.subscribe(CHAT_STREAM_EVENT, (payload) => listener(payload as ChatStreamEvent)),
    (listener) =>
      ipc.subscribe(WORKSPACE_FILES_CHANGED_EVENT, (payload) =>
        listener(payload as WorkspaceFilesChangedEvent)
      )
  );

  return {
    dataRoot,
    api,
    credentialStore,
    providerAdapter,
    runtime,
    shellCalls,
    artifactExportCalls,
    backupExportCalls,
    restart: async () => {
      runtimeIpc.removeAll();
      await closeStores();
      await openStores();
      registerRuntimeHandlers();
    },
    dispose: async () => {
      await closeStores();
      await removeTempDir(dataRoot);
    }
  };
}
