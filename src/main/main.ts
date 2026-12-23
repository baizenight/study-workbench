import { app, BrowserWindow, ipcMain, Menu, shell } from 'electron';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { APP_CLOSE_REQUEST_EVENT, CHAT_STREAM_EVENT, WINDOW_CONTROL_CHANNELS, type WindowState } from '../shared/contract';
import type { ChatStreamEvent } from '../shared/chat';
import type { Theme } from '../shared/domain';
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
import { openWorkbenchStore, type WorkbenchStore } from './backend/workbench-store';
import { ChatService } from './backend/chat-service';
import { registerChatIpc } from './backend/chat-ipc';
import { createMockAgentRuntime } from './backend/mock-agent-runtime';
import { FileThreadRepository } from './backend/thread-repository';
import { appShutdownCoordinator, registerShutdownTask } from './shutdown';
import { createQuitCoordinator } from './quit-coordinator';
import {
  createCloseHandshake,
  pauseRunningTimerForClose,
  type CloseHandshake
} from './timer-close';
import {
  bindWindowStateEvents,
  readWindowState,
  registerWindowControlIpc
} from './window-controls';
import { createWindowOptions, isAllowedNavigation } from './window-options';
import { waitForSmokeStartGate } from './startup-gate';

let mainWindow: BrowserWindow | null = null;
let store: WorkbenchStore | null = null;
let timerStore: TimerStore | null = null;
let chatService: ChatService | null = null;
let whiteNoiseStore: WhiteNoiseStore | null = null;
let ipcRegistered = false;
let libraryDisposeTaskRegistered = false;
let whiteNoiseDisposeTaskRegistered = false;
let activeCloseHandshake: CloseHandshake | null = null;
let currentTheme: Theme = 'dark';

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

function registerLibraryDisposeTask(workbenchStore: WorkbenchStore): void {
  if (libraryDisposeTaskRegistered) return;
  libraryDisposeTaskRegistered = true;
  registerShutdownTask({
    name: 'library-store-dispose',
    run: () => workbenchStore.dispose(),
    timeoutMs: 5000
  });
}

function createChatService(workbenchStore: WorkbenchStore): ChatService {
  const service = new ChatService({
    repository: new FileThreadRepository({
      dataRoot: resolveDataRoot(),
      onWarning: (warning) => console.warn(warning)
    }),
    runtime: createMockAgentRuntime(),
    resolveWorkspace: async (mode, workspaceId) => {
      const snapshot = await workbenchStore.getSnapshot();
      return snapshot.workspaces.some(
        (workspace) => workspace.id === workspaceId && workspace.mode === mode
      );
    },
    onWarning: (warning) => console.warn(warning)
  });
  registerShutdownTask({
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

function registerWhiteNoiseDisposeTask(noiseStore: WhiteNoiseStore): void {
  if (whiteNoiseDisposeTaskRegistered) return;
  whiteNoiseDisposeTaskRegistered = true;
  registerShutdownTask({
    name: 'white-noise-store-dispose',
    run: () => noiseStore.dispose(),
    timeoutMs: 5000
  });
}

async function ensureBackend(): Promise<WorkbenchStore> {
  let workbenchStore = store;
  let activeTimerStore = timerStore;
  let activeWhiteNoiseStore = whiteNoiseStore;
  if (!workbenchStore) {
    workbenchStore = await openWorkbenchStore({
      dataRoot: resolveDataRoot(),
      digestProcessors: createLocalDigestProcessors(),
      beforeWorkspaceDelete: async (workspace) => {
        await chatService?.discardWorkspaceScope(workspace.mode, workspace.id);
      }
    });
    store = workbenchStore;
    // 资料库存储一打开就登记退出清理，避免随后打开计时存储失败/退出时漏释放。
    registerLibraryDisposeTask(workbenchStore);
  }
  if (!chatService) {
    chatService = createChatService(workbenchStore);
  }
  if (!activeTimerStore) {
    activeTimerStore = await openTimerStore({ dataRoot: resolveDataRoot() });
    timerStore = activeTimerStore;
  }
  if (!activeWhiteNoiseStore) {
    activeWhiteNoiseStore = await openWhiteNoiseStore({ dataRoot: resolveDataRoot() });
    whiteNoiseStore = activeWhiteNoiseStore;
    registerWhiteNoiseDisposeTask(activeWhiteNoiseStore);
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
      onAppCloseConfirmed: () => {
        activeCloseHandshake?.confirm();
      }
    });
    registerWhiteNoiseIpc(ipcMain, activeWhiteNoiseStore, { isTrustedSender });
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

  // 正常关窗/退出握手：先让渲染层在退出时刻暂停并落盘，确认或超时兜底后再销毁窗口。
  const closeHandshake = createCloseHandshake({
    sendCloseRequest: () => {
      if (!window.isDestroyed()) {
        window.webContents.send(APP_CLOSE_REQUEST_EVENT);
      }
    },
    pauseStore: async () => {
      if (activeTimerStore) {
        await pauseRunningTimerForClose(activeTimerStore, Date.now());
      }
    },
    destroyWindow: () => {
      if (!window.isDestroyed()) {
        window.destroy();
      }
    }
  });
  activeCloseHandshake = closeHandshake;

  window.on('close', (event) => {
    // 始终先阻止默认关闭，由握手在渲染层暂停落盘（或超时兜底）后 destroy。
    event.preventDefault();
    closeHandshake.begin();
  });

  window.on('closed', () => {
    if (showFallbackTimer) {
      clearTimeout(showFallbackTimer);
      showFallbackTimer = null;
    }
    if (mainWindow === window) {
      mainWindow = null;
    }
    if (activeCloseHandshake === closeHandshake) {
      activeCloseHandshake = null;
    }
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

// 唯一退出入口：自定义标题栏关闭窗口经 window-all-closed、系统退出/Alt+F4、
// 启动失败等路径最终都会调用 app.quit() 并触发 before-quit。
// 首次事件先拦截退出，等待协调器完成所有清理任务（含独立超时与错误兜底），
// 完成后置位 quitAllowed 再调用 app.quit()，让第二次 before-quit 直接放行。
const quitCoordinator = createQuitCoordinator({
  runShutdown: () => appShutdownCoordinator.run(),
  quit: () => app.quit(),
  onError: (error: unknown) => {
    console.error('应用退出清理异常：', error);
  }
});

app.on('before-quit', (event) => {
  quitCoordinator.handleBeforeQuit(event);
});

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

  app.on('window-all-closed', () => {
    // macOS 普通关窗只隐藏应用；但退出协调器已放行（Cmd+Q/显式退出）时必须继续退出。
    if (process.platform !== 'darwin' || quitCoordinator.isQuitAllowed()) {
      app.quit();
    }
  });
}
