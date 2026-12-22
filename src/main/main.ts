import { app, BrowserWindow, ipcMain, Menu } from 'electron';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { WINDOW_CONTROL_CHANNELS, type WindowState } from '../shared/contract';
import type { Theme } from '../shared/domain';
import {
  createIpcSenderGuard,
  createWindowBackgroundSync,
  registerBootThemeIpc,
  registerWorkbenchIpc
} from './backend/ipc';
import { openWorkbenchStore, type WorkbenchStore } from './backend/workbench-store';
import {
  bindWindowStateEvents,
  readWindowState,
  registerWindowControlIpc
} from './window-controls';
import { createWindowOptions, isAllowedNavigation } from './window-options';
import { waitForSmokeStartGate } from './startup-gate';

let mainWindow: BrowserWindow | null = null;
let store: WorkbenchStore | null = null;
let ipcRegistered = false;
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

async function ensureBackend(): Promise<WorkbenchStore> {
  store ??= await openWorkbenchStore({ dataRoot: resolveDataRoot() });
  if (!ipcRegistered) {
    const isTrustedSender = createIpcSenderGuard(navigationPolicy);
    const syncWindowBackground = createWindowBackgroundSync(() => mainWindow);
    registerWorkbenchIpc(ipcMain, store, {
      isTrustedSender,
      onSnapshot: (snapshot) => {
        currentTheme = snapshot.settings.theme;
        syncWindowBackground(snapshot);
      }
    });
    registerBootThemeIpc(ipcMain, () => currentTheme, { isTrustedSender });
    registerWindowControlIpc(ipcMain, () => mainWindow, { isTrustedSender });
    ipcRegistered = true;
  }
  return store;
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

  window.on('closed', () => {
    if (showFallbackTimer) {
      clearTimeout(showFallbackTimer);
      showFallbackTimer = null;
    }
    if (mainWindow === window) {
      mainWindow = null;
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
    if (process.platform !== 'darwin') {
      app.quit();
    }
  });
}
