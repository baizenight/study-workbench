import { app, BrowserWindow, dialog, ipcMain, Menu, shell } from 'electron';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  APP_CLOSE_REQUEST_EVENT,
  CHAT_STREAM_EVENT,
  WINDOW_CONTROL_CHANNELS,
  WORKSPACE_FILES_CHANGED_EVENT,
  type WindowState
} from '../shared/contract';
import type { ChatStreamEvent } from '../shared/chat';
import type { Mode, Theme } from '../shared/domain';
import type { WorkspaceFilesChangedEvent } from '../shared/workspace-files';
import { createLocalDigestProcessors } from './backend/digest/local-processors';
import { DataManagementService } from './backend/data-management';
import { registerDataManagementIpc } from './backend/data-management-ipc';
import { disposeBackendResources, performDataReset } from './backend/reset-lifecycle';
import { RuntimeIpcRegistry } from './backend/runtime-ipc-registry';
import {
  createIpcSenderGuard,
  createWindowBackgroundSync,
  registerBootThemeIpc,
  registerWorkbenchIpc
} from './backend/ipc';
import { registerTimerIpc } from './backend/timer-ipc';
import { openTimerStore, type TimerStore } from './backend/timer-store';
import { registerWhiteNoiseIpc } from './backend/white-noise-ipc';
import { openWhiteNoiseStore, type WhiteNoiseStore } from './backend/white-noise-store';
import { WorkspaceFileService } from './backend/workspace-files';
import { registerWorkspaceFilesIpc } from './backend/workspace-files-ipc';
import { openWorkbenchStore, type WorkbenchStore } from './backend/workbench-store';
import { ArtifactService } from './backend/artifact-service';
import { registerArtifactIpc } from './backend/artifact-ipc';
import { openPresetStore, type PresetStore } from './backend/preset-store';
import { registerPresetIpc } from './backend/preset-ipc';
import { openInspirationService, type InspirationService } from './backend/inspiration-service';
import {
  createInspirationModelResolver,
  createInspirationSourceResolver
} from './backend/inspiration-runtime';
import { createProviderInspirationModelClient } from './backend/inspiration-model-client';
import { registerInspirationIpc } from './backend/inspiration-ipc';
import { openSkillStore, type SkillStore } from './backend/skill-store';
import { registerSkillIpc } from './backend/skill-ipc';
import { ChatService } from './backend/chat-service';
import { registerChatIpc } from './backend/chat-ipc';
import { HomePresetEntryService } from './backend/home-preset-entry';
import { registerHomePresetIpc } from './backend/home-preset-ipc';
import { createAiSdkAgentRuntime } from './backend/ai-sdk-agent-runtime';
import { FileChatAttachmentStore } from './backend/attachment-store';
import { createDefaultModeRegistry } from './backend/mode-runtime';
import { FileThreadRepository } from './backend/thread-repository';
import { appShutdownCoordinator } from './shutdown';
import { createAppShutdownCoordinator } from './shutdown-coordinator';
import { pauseRunningTimerForClose } from './timer-close';
import {
  bindWindowStateEvents,
  readWindowState,
  registerWindowControlIpc
} from './window-controls';
import {
  createWindowOptions,
  isAllowedNavigation,
  isAllowedSubframeNavigation
} from './window-options';
import { waitForSmokeStartGate } from './startup-gate';

let mainWindow: BrowserWindow | null = null;
let store: WorkbenchStore | null = null;
let timerStore: TimerStore | null = null;
let chatService: ChatService | null = null;
let homePresetEntryService: HomePresetEntryService | null = null;
let artifactService: ArtifactService | null = null;
let presetStore: PresetStore | null = null;
let inspirationService: InspirationService | null = null;
let skillStore: SkillStore | null = null;
let whiteNoiseStore: WhiteNoiseStore | null = null;
let workspaceFileService: WorkspaceFileService | null = null;
let runtimeIpcRegistered = false;
let bootThemeRegistered = false;
let dataManagementIpcRegistered = false;
let dataManagementService: DataManagementService | null = null;
let shutdownTasksRegistered = false;
let resetInFlight: Promise<Awaited<ReturnType<WorkbenchStore['getSnapshot']>>> | null = null;
let currentTheme: Theme = 'dark';

// 运行期 IPC 注册表（数据管理通道除外）：重置时先隔离门控、摘除旧 handler，
// 重开后再基于新 store/service 重新注册，避免闭包指向已关闭实例。
const runtimeIpc = new RuntimeIpcRegistry(ipcMain);

function syncWindowBackground(snapshot: Awaited<ReturnType<WorkbenchStore['getSnapshot']>>): void {
  createWindowBackgroundSync(() => mainWindow)(snapshot);
}

function handleSnapshotChanged(snapshot: Awaited<ReturnType<WorkbenchStore['getSnapshot']>>): void {
  currentTheme = snapshot.settings.theme;
  syncWindowBackground(snapshot);
}

// 唯一退出/关窗接线：before-quit 清理、window-all-closed 判定与活动窗口关窗握手统一在此协调。
// 首次 before-quit 拦截退出并等待清理任务（各自独立超时与错误兜底）完成后放行第二次 app.quit()。
const shutdownCoordinator = createAppShutdownCoordinator({
  app,
  shutdown: appShutdownCoordinator,
  onError: (error: unknown) => {
    console.error('应用退出清理异常：', error);
  }
});

const devServerUrl = process.env.ELECTRON_RENDERER_URL;
const isDev = Boolean(devServerUrl);
const preloadPath = path.join(__dirname, '../preload/preload.js');
const productionIndexPath = path.join(__dirname, '../../dist/renderer/index.html');
const navigationPolicy = {
  devServerUrl,
  productionIndexUrl: pathToFileURL(productionIndexPath).toString()
};

function resolveDataRoot(): string {
  const override = process.env.STUDY_WORKBENCH_DATA_DIR?.trim();
  if (override && override.length > 0) {
    return path.resolve(override);
  }
  return path.join(app.getPath('userData'), 'workbench-data');
}

function createWorkspaceResolver(
  workbenchStore: WorkbenchStore
): (mode: Mode, workspaceId: string) => Promise<boolean> {
  return async (mode, workspaceId) => {
    const snapshot = await workbenchStore.getSnapshot();
    return snapshot.workspaces.some(
      (workspace) => workspace.id === workspaceId && workspace.mode === mode
    );
  };
}

function createChatService(
  workbenchStore: WorkbenchStore,
  activePresetStore: PresetStore,
  activeSkillStore: SkillStore,
  artifacts: ArtifactService,
  workspaceFiles: WorkspaceFileService
): ChatService {
  return new ChatService({
    repository: new FileThreadRepository({
      dataRoot: resolveDataRoot(),
      onWarning: (warning) => console.warn(warning)
    }),
    modes: createDefaultModeRegistry({ examExecutor: createAiSdkAgentRuntime() }),
    resolveModel: (modelConfigId) => workbenchStore.resolveChatModel(modelConfigId),
    resolvePreset: (presetId) => activePresetStore.getPreset(presetId),
    resolveLibrary: {
      listEntries: async (scope) => {
        const library = await workbenchStore.getLibrary(scope);
        return library.entries;
      },
      readDigest: async (scope, entryId) => {
        const digest = await workbenchStore.readLibraryDigest({ ...scope, entryId });
        return digest.markdown;
      }
    },
    attachmentStore: new FileChatAttachmentStore({
      resolveWorkspaceRoot: (scope) => workbenchStore.resolveWorkspaceRoot(scope)
    }),
    resolveDossier: async (scope) => {
      const file = await workspaceFiles.readMarkdownFile({ ...scope, path: '学习档案.md' });
      return file.content;
    },
    resolveSkills: async () => (await activeSkillStore.getSnapshot()).skills,
    hasModelConfig: async (configId) => {
      const snapshot = await workbenchStore.getSnapshot();
      return snapshot.modelConfigs.some((config) => config.id === configId);
    },
    resolveWorkspace: createWorkspaceResolver(workbenchStore),
    artifactStore: artifacts,
    onWarning: (warning) => console.warn(warning)
  });
}

/**
 * 退出清理任务只登记一次并动态读取模块级当前实例，
 * 这样数据重置重开 store/service 后，退出时清理的仍是最新实例。
 */
function registerShutdownTasksOnce(): void {
  if (shutdownTasksRegistered) return;
  shutdownTasksRegistered = true;
  const register = (name: string, run: () => Promise<unknown> | unknown): void => {
    shutdownCoordinator.register({
      name,
      run: async () => {
        await run();
      },
      timeoutMs: 5000
    });
  };
  register('workspace-files-dispose', () => workspaceFileService?.dispose());
  register('home-preset-entry-service-dispose', () => homePresetEntryService?.dispose());
  register('chat-service-dispose', () => chatService?.dispose());
  register('inspiration-service-dispose', () => inspirationService?.dispose());
  register('timer-store-dispose', () => timerStore?.dispose());
  register('artifact-service-dispose', () => artifactService?.dispose());
  register('library-store-dispose', () => store?.dispose());
  register('preset-store-dispose', () => presetStore?.dispose());
  register('skill-store-dispose', () => skillStore?.dispose());
  register('white-noise-store-dispose', () => whiteNoiseStore?.dispose());
}

function sendChatStreamEvent(event: ChatStreamEvent): void {
  if (!mainWindow || mainWindow.isDestroyed() || mainWindow.webContents.isDestroyed()) return;
  mainWindow.webContents.send(CHAT_STREAM_EVENT, event);
}

function sendWorkspaceFilesChangedEvent(event: WorkspaceFilesChangedEvent): void {
  if (!mainWindow || mainWindow.isDestroyed() || mainWindow.webContents.isDestroyed()) return;
  mainWindow.webContents.send(WORKSPACE_FILES_CHANGED_EVENT, event);
}

async function openBackendResources(): Promise<WorkbenchStore> {
  registerShutdownTasksOnce();
  let workbenchStore = store;
  let activeTimerStore = timerStore;
  let activePresetStore = presetStore;
  let activeSkillStore = skillStore;
  let activeWhiteNoiseStore = whiteNoiseStore;
  if (!workbenchStore) {
    const openedStore = await openWorkbenchStore({
      dataRoot: resolveDataRoot(),
      digestProcessors: createLocalDigestProcessors(),
      // 启用图片/音视频/扫描 PDF 的模型消化（真实 provider 客户端，凭据来自用户 BYOK 配置）。
      modelDigest: {},
      beforeWorkspaceDelete: async (workspace) => {
        workspaceFileService?.releaseScope(workspace.mode, workspace.id);
        await chatService?.discardWorkspaceScope(workspace.mode, workspace.id);
      }
    });
    workbenchStore = openedStore;
    store = openedStore;
    workspaceFileService = new WorkspaceFileService({
      resolveWorkspaceRoot: (scope) => openedStore.resolveWorkspaceRoot(scope),
      onWarning: (warning) => console.warn(warning)
    });
  }
  if (!activePresetStore) {
    activePresetStore = await openPresetStore({
      dataRoot: resolveDataRoot(),
      onWarning: (warning) => console.warn(warning)
    });
    presetStore = activePresetStore;
  }
  if (!activeSkillStore) {
    activeSkillStore = await openSkillStore({
      dataRoot: resolveDataRoot(),
      onWarning: (warning) => console.warn(warning)
    });
    skillStore = activeSkillStore;
  }
  if (!artifactService) {
    artifactService = new ArtifactService({
      dataRoot: resolveDataRoot(),
      resolveWorkspace: createWorkspaceResolver(workbenchStore)
    });
  }
  if (!chatService) {
    chatService = createChatService(
      workbenchStore,
      activePresetStore,
      activeSkillStore,
      artifactService,
      workspaceFileService!
    );
  }
  if (!homePresetEntryService) {
    homePresetEntryService = new HomePresetEntryService({
      store: workbenchStore,
      presets: activePresetStore,
      chat: chatService
    });
  }
  if (!activeTimerStore) {
    activeTimerStore = await openTimerStore({ dataRoot: resolveDataRoot() });
    timerStore = activeTimerStore;
  }
  if (!inspirationService) {
    const dataRoot = resolveDataRoot();
    inspirationService = await openInspirationService({
      dataRoot,
      resolveModel: createInspirationModelResolver(workbenchStore),
      resolveSource: createInspirationSourceResolver({
        dataRoot,
        timerStore: activeTimerStore,
        presetStore: activePresetStore,
        onWarning: (warning) => console.warn(warning)
      }),
      modelClient: createProviderInspirationModelClient({ timeoutMs: 60_000 }),
      onWarning: (warning) => console.warn(warning)
    });
  }
  if (!activeWhiteNoiseStore) {
    activeWhiteNoiseStore = await openWhiteNoiseStore({ dataRoot: resolveDataRoot() });
    whiteNoiseStore = activeWhiteNoiseStore;
  }
  return workbenchStore;
}

function ensureDataManagementIpc(): void {
  if (dataManagementIpcRegistered) return;
  const isTrustedSender = createIpcSenderGuard(navigationPolicy);
  const service = new DataManagementService({ dataRoot: resolveDataRoot() });
  dataManagementService = service;
  // 数据管理通道使用真实 ipcMain 且只注册一次（不纳入 RuntimeIpcRegistry）：
  // 重置期间它会保持在线，用于驱动重置并最终把新快照交还渲染层。
  registerDataManagementIpc(ipcMain, service, {
    isTrustedSender,
    shell: { openPath: (filePath) => shell.openPath(filePath) },
    backupDialog: {
      chooseBackupPath: async (defaultFileName) => {
        // 真机验收专用主进程环境变量（渲染进程不可见/不可传）：给出固定保存路径以跳过原生对话框；
        // 正常启动不设置，始终通过系统保存对话框由用户选择目标路径。
        const verifySavePath = process.env.STUDY_WORKBENCH_BACKUP_SAVE_PATH?.trim();
        if (verifySavePath) return path.resolve(verifySavePath);
        const result = await dialog.showSaveDialog({
          title: '导出数据备份',
          defaultPath: path.join(app.getPath('documents'), defaultFileName),
          filters: [{ name: '备份归档', extensions: ['zip'] }]
        });
        return result.canceled || !result.filePath ? null : result.filePath;
      }
    },
    onReset: resetBackendData,
    onSnapshot: handleSnapshotChanged
  });
  dataManagementIpcRegistered = true;
}

function registerRuntimeIpcHandlers(): void {
  if (
    !store ||
    !chatService ||
    !timerStore ||
    !whiteNoiseStore ||
    !artifactService ||
    !presetStore ||
    !inspirationService ||
    !skillStore ||
    !workspaceFileService ||
    !homePresetEntryService
  ) {
    throw new Error('后端尚未就绪，无法注册运行期 IPC');
  }
  const isTrustedSender = createIpcSenderGuard(navigationPolicy);
  const handlerHost = runtimeIpc.ipcMain;
  registerWorkbenchIpc(handlerHost, store, {
    isTrustedSender,
    shell: {
      openPath: (filePath) => shell.openPath(filePath),
      showItemInFolder: (filePath) => shell.showItemInFolder(filePath)
    },
    onSnapshot: handleSnapshotChanged
  });
  registerChatIpc(handlerHost, chatService, { isTrustedSender, sendEvent: sendChatStreamEvent });
  registerTimerIpc(handlerHost, timerStore, {
    isTrustedSender,
    onAppCloseConfirmed: () => shutdownCoordinator.confirmActiveWindowClose(),
    onAppCloseHeld: () => shutdownCoordinator.holdActiveWindowClose(),
    onAppCloseCancelled: () => shutdownCoordinator.cancelActiveWindowClose()
  });
  registerWhiteNoiseIpc(handlerHost, whiteNoiseStore, { isTrustedSender });
  registerArtifactIpc(handlerHost, artifactService, {
    isTrustedSender,
    shell: { openPath: (filePath) => shell.openPath(filePath) },
    exportDialog: {
      chooseExportPath: async (defaultFileName) => {
        const result = await dialog.showSaveDialog({
          title: '导出产物文件',
          defaultPath: path.join(app.getPath('documents'), defaultFileName),
          filters: [{ name: '产物文件', extensions: ['md', 'mmd', 'svg', 'json'] }]
        });
        return result.canceled || !result.filePath ? null : result.filePath;
      }
    }
  });
  registerPresetIpc(handlerHost, presetStore, { isTrustedSender });
  registerInspirationIpc(handlerHost, inspirationService, { isTrustedSender });
  registerSkillIpc(handlerHost, skillStore, { isTrustedSender });
  registerWorkspaceFilesIpc(handlerHost, workspaceFileService, {
    isTrustedSender,
    sendEvent: sendWorkspaceFilesChangedEvent
  });
  registerHomePresetIpc(handlerHost, homePresetEntryService, { isTrustedSender });
  if (!bootThemeRegistered) {
    registerBootThemeIpc(ipcMain, () => currentTheme, { isTrustedSender });
    bootThemeRegistered = true;
  }
  registerWindowControlIpc(handlerHost, () => mainWindow, { isTrustedSender });
  runtimeIpcRegistered = true;
}

function removeRuntimeIpcHandlers(): void {
  runtimeIpc.removeAll();
  runtimeIpcRegistered = false;
}

async function ensureBackend(): Promise<WorkbenchStore> {
  const workbenchStore = await openBackendResources();
  ensureDataManagementIpc();
  if (!runtimeIpcRegistered) {
    registerRuntimeIpcHandlers();
  }
  return workbenchStore;
}

async function closeBackendForReset(): Promise<void> {
  const resources = [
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
  ];
  try {
    await disposeBackendResources(resources);
  } finally {
    workspaceFileService = null;
    homePresetEntryService = null;
    chatService = null;
    inspirationService = null;
    timerStore = null;
    artifactService = null;
    store = null;
    presetStore = null;
    skillStore = null;
    whiteNoiseStore = null;
  }
}

function resetBackendData(): Promise<Awaited<ReturnType<WorkbenchStore['getSnapshot']>>> {
  if (!resetInFlight) {
    resetInFlight = (async () => {
      await performDataReset({
        beginIsolation: () => runtimeIpc.beginIsolation(),
        endIsolation: () => runtimeIpc.endIsolation(),
        removeRuntimeIpc: removeRuntimeIpcHandlers,
        closeBackend: closeBackendForReset,
        resetData: async () => {
          if (!dataManagementService) throw new Error('数据管理服务不可用');
          await dataManagementService.reset();
        },
        openBackend: async () => {
          await openBackendResources();
        },
        registerRuntimeIpc: registerRuntimeIpcHandlers,
        onRecoveryWarning: (message, error) => console.error(`${message}：`, error)
      });
      if (!store) throw new Error('数据重置后后端未就绪');
      return store.getSnapshot();
    })().finally(() => {
      resetInFlight = null;
    });
  }
  return resetInFlight;
}

function sendWindowState(window: BrowserWindow, state: WindowState): void {
  if (window.isDestroyed() || window.webContents.isDestroyed()) return;
  window.webContents.send(WINDOW_CONTROL_CHANNELS.stateChanged, state);
}

const SMOKE_START_GATE_ENV = 'STUDY_WORKBENCH_SMOKE_START_GATE';

function hasSmokeStartGate(env: NodeJS.ProcessEnv): boolean {
  return Boolean(env[SMOKE_START_GATE_ENV]?.trim());
}

async function createMainWindow(workbenchStore: WorkbenchStore): Promise<void> {
  const snapshot = await workbenchStore.getSnapshot();
  currentTheme = snapshot.settings.theme;
  const window = new BrowserWindow(createWindowOptions(preloadPath, isDev, snapshot.settings.theme));
  mainWindow = window;

  let shown = false;
  let showFallbackTimer: ReturnType<typeof setTimeout> | null = null;
  const showOnce = (): void => {
    if (shown || window.isDestroyed()) return;
    shown = true;
    if (showFallbackTimer) {
      clearTimeout(showFallbackTimer);
      showFallbackTimer = null;
    }
    window.show();
  };

  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', (event, url) => {
    if (!isAllowedNavigation(url, navigationPolicy)) {
      event.preventDefault();
    }
  });
  // 子帧只允许 about:blank / about:srcdoc 或应用页直接创建的同源 blob: 预览（PDF），
  // 禁止沙箱 HTML 的 meta refresh、链接或外部资源把子帧导航到外部/本地文件。
  window.webContents.on('will-frame-navigate', (event) => {
    if (event.isMainFrame) return;
    const parentUrl = event.frame?.parent?.url ?? null;
    if (!isAllowedSubframeNavigation(event.url, parentUrl, navigationPolicy)) {
      event.preventDefault();
    }
  });

  // 正常关窗/退出握手：先让渲染层在退出时刻暂停并落盘，确认或超时兜底后再销毁窗口。
  const windowClose = shutdownCoordinator.attachWindow({
    sendCloseRequest: () => {
      if (!window.isDestroyed()) {
        window.webContents.send(APP_CLOSE_REQUEST_EVENT);
      }
    },
    pauseStore: async (signal) => {
      // 数据重置会重开计时存储，关窗握手时始终读取模块级当前实例。
      if (timerStore) {
        await pauseRunningTimerForClose(timerStore, Date.now(), signal);
      }
    },
    destroyWindow: () => {
      if (!window.isDestroyed()) {
        window.destroy();
      }
    }
  });

  window.on('close', (event) => {
    // 始终先阻止默认关闭，由握手在渲染层暂停落盘（或超时兜底）后 destroy。
    shutdownCoordinator.handleWindowClose(event);
  });

  // 渲染进程崩溃/无响应/销毁时若正处于关窗握手（尤其 hold 等待确认框），
  // 立即触发主进程有界兜底关闭，避免活动握手失去活性后窗口永久无法关闭。
  const recoverCloseHandshake = (): void => {
    windowClose.recover();
  };
  window.webContents.on('render-process-gone', recoverCloseHandshake);
  window.webContents.on('unresponsive', recoverCloseHandshake);
  window.webContents.on('destroyed', recoverCloseHandshake);

  window.on('closed', () => {
    if (showFallbackTimer) {
      clearTimeout(showFallbackTimer);
      showFallbackTimer = null;
    }
    try {
      window.webContents.removeListener('render-process-gone', recoverCloseHandshake);
      window.webContents.removeListener('unresponsive', recoverCloseHandshake);
      window.webContents.removeListener('destroyed', recoverCloseHandshake);
    } catch {
      // webContents 已随窗口销毁时监听器随之释放。
    }
    workspaceFileService?.releaseAll();
    if (mainWindow === window) {
      mainWindow = null;
    }
    windowClose.release();
  });

  bindWindowStateEvents(window, (state) => {
    if (mainWindow !== window) return;
    sendWindowState(window, state);
  });
  sendWindowState(window, readWindowState(window));

  if (hasSmokeStartGate(process.env)) {
    // 冒烟专用：先让渲染器在 about:blank 就绪（隐藏且不触发 show），等待冒烟侧通过页面级 CDP
    // 注入首次文档脚本并写入门闩文件；随后才加载真正的业务页面，正常启动（无门闩环境变量）不经过此分支。
    try {
      await window.loadURL('about:blank');
      await waitForSmokeStartGate(process.env);
    } catch (error) {
      if (!window.isDestroyed()) window.destroy();
      throw error;
    }
  }

  window.once('ready-to-show', showOnce);
  window.webContents.once('did-fail-load', showOnce);
  showFallbackTimer = setTimeout(showOnce, 3000);
  showFallbackTimer.unref?.();

  try {
    if (devServerUrl) {
      await window.loadURL(devServerUrl);
    } else {
      await window.loadFile(productionIndexPath);
    }
  } catch (error) {
    showOnce();
    throw error;
  }
}

const hasSingleInstanceLock = app.requestSingleInstanceLock();

if (!hasSingleInstanceLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) {
      mainWindow.restore();
    }
    mainWindow.show();
    mainWindow.focus();
  });

  app
    .whenReady()
    .then(async () => {
      Menu.setApplicationMenu(null);
      const workbenchStore = await ensureBackend();
      await createMainWindow(workbenchStore);

      app.on('activate', () => {
        if (BrowserWindow.getAllWindows().length === 0 && store) {
          void createMainWindow(store).catch((error: unknown) => {
            console.error('重建学习工作台窗口失败：', error);
          });
        }
      });
    })
    .catch((error: unknown) => {
      console.error('启动学习工作台失败：', error);
      app.quit();
    });
}
