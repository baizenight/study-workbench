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
let ipcRegistered = false;
let currentTheme: Theme = 'dark';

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
  artifacts: ArtifactService
): ChatService {
  const service = new ChatService({
    repository: new FileThreadRepository({
      dataRoot: resolveDataRoot(),
      onWarning: (warning) => console.warn(warning)
    }),
    modes: createDefaultModeRegistry({ examExecutor: createAiSdkAgentRuntime() }),
    resolveModel: (modelConfigId) => workbenchStore.resolveChatModel(modelConfigId),
    resolvePreset: (presetId) => activePresetStore.getPreset(presetId),
    resolveSkills: async () => (await activeSkillStore.getSnapshot()).skills,
    hasModelConfig: async (configId) => {
      const snapshot = await workbenchStore.getSnapshot();
      return snapshot.modelConfigs.some((config) => config.id === configId);
    },
    resolveWorkspace: createWorkspaceResolver(workbenchStore),
    artifactStore: artifacts,
    onWarning: (warning) => console.warn(warning)
  });
  shutdownCoordinator.register({
    name: 'chat-service-dispose',
    run: () => service.dispose(),
    timeoutMs: 5000
  });
  return service;
}

function sendChatStreamEvent(event: ChatStreamEvent): void {
  if (!mainWindow || mainWindow.isDestroyed() || mainWindow.webContents.isDestroyed()) return;
  mainWindow.webContents.send(CHAT_STREAM_EVENT, event);
}

function sendWorkspaceFilesChangedEvent(event: WorkspaceFilesChangedEvent): void {
  if (!mainWindow || mainWindow.isDestroyed() || mainWindow.webContents.isDestroyed()) return;
  mainWindow.webContents.send(WORKSPACE_FILES_CHANGED_EVENT, event);
}

async function ensureBackend(): Promise<WorkbenchStore> {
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
    // 资料库存储一打开就登记退出清理，避免随后打开计时存储失败/退出时漏释放。
    shutdownCoordinator.register({
      name: 'library-store-dispose',
      run: () => openedStore.dispose(),
      timeoutMs: 5000
    });
    workspaceFileService = new WorkspaceFileService({
      resolveWorkspaceRoot: (scope) => openedStore.resolveWorkspaceRoot(scope),
      onWarning: (warning) => console.warn(warning)
    });
    shutdownCoordinator.register({
      name: 'workspace-files-dispose',
      run: () => workspaceFileService?.dispose() ?? Promise.resolve(),
      timeoutMs: 5000
    });
  }
  if (!activePresetStore) {
    const openedPresetStore = await openPresetStore({
      dataRoot: resolveDataRoot(),
      onWarning: (warning) => console.warn(warning)
    });
    activePresetStore = openedPresetStore;
    presetStore = openedPresetStore;
    shutdownCoordinator.register({
      name: 'preset-store-dispose',
      run: () => openedPresetStore.dispose(),
      timeoutMs: 5000
    });
  }
  if (!activeSkillStore) {
    const openedSkillStore = await openSkillStore({
      dataRoot: resolveDataRoot(),
      onWarning: (warning) => console.warn(warning)
    });
    activeSkillStore = openedSkillStore;
    skillStore = openedSkillStore;
    shutdownCoordinator.register({
      name: 'skill-store-dispose',
      run: () => openedSkillStore.dispose(),
      timeoutMs: 5000
    });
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
      artifactService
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
    const openedInspiration = await openInspirationService({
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
    inspirationService = openedInspiration;
    shutdownCoordinator.register({
      name: 'inspiration-service-dispose',
      run: () => openedInspiration.dispose(),
      timeoutMs: 5000
    });
  }
  if (!activeWhiteNoiseStore) {
    const openedWhiteNoiseStore = await openWhiteNoiseStore({ dataRoot: resolveDataRoot() });
    activeWhiteNoiseStore = openedWhiteNoiseStore;
    whiteNoiseStore = openedWhiteNoiseStore;
    shutdownCoordinator.register({
      name: 'white-noise-store-dispose',
      run: () => openedWhiteNoiseStore.dispose(),
      timeoutMs: 5000
    });
  }
  if (!ipcRegistered) {
    const isTrustedSender = createIpcSenderGuard(navigationPolicy);
    const syncWindowBackground = createWindowBackgroundSync(() => mainWindow);
    registerWorkbenchIpc(ipcMain, workbenchStore, {
      isTrustedSender,
      shell: {
        openPath: (filePath) => shell.openPath(filePath),
        showItemInFolder: (filePath) => shell.showItemInFolder(filePath)
      },
      onSnapshot: (snapshot) => {
        currentTheme = snapshot.settings.theme;
        syncWindowBackground(snapshot);
      }
    });
    registerChatIpc(ipcMain, chatService, { isTrustedSender, sendEvent: sendChatStreamEvent });
    registerTimerIpc(ipcMain, activeTimerStore, {
      isTrustedSender,
      onAppCloseConfirmed: () => shutdownCoordinator.confirmActiveWindowClose(),
      onAppCloseHeld: () => shutdownCoordinator.holdActiveWindowClose(),
      onAppCloseCancelled: () => shutdownCoordinator.cancelActiveWindowClose()
    });
    registerWhiteNoiseIpc(ipcMain, activeWhiteNoiseStore, { isTrustedSender });
    registerArtifactIpc(ipcMain, artifactService, {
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
    registerPresetIpc(ipcMain, activePresetStore, { isTrustedSender });
    registerInspirationIpc(ipcMain, inspirationService, { isTrustedSender });
    registerSkillIpc(ipcMain, activeSkillStore, { isTrustedSender });
    if (workspaceFileService) {
      registerWorkspaceFilesIpc(ipcMain, workspaceFileService, {
        isTrustedSender,
        sendEvent: sendWorkspaceFilesChangedEvent
      });
    }
    registerHomePresetIpc(ipcMain, homePresetEntryService, { isTrustedSender });
    registerBootThemeIpc(ipcMain, () => currentTheme, { isTrustedSender });
    registerWindowControlIpc(ipcMain, () => mainWindow, { isTrustedSender });
    ipcRegistered = true;
  }
  return workbenchStore;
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
  const activeTimerStore = timerStore;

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
      if (activeTimerStore) {
        await pauseRunningTimerForClose(activeTimerStore, Date.now(), signal);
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
