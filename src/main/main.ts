import { app, BrowserWindow, ipcMain, Menu } from 'electron';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { APP_CLOSE_REQUEST_EVENT } from '../shared/contract';
import { createIpcSenderGuard, registerWorkbenchIpc } from './backend/ipc';
import { registerTimerIpc } from './backend/timer-ipc';
import { openTimerStore, type TimerStore } from './backend/timer-store';
import { openWorkbenchStore, type WorkbenchStore } from './backend/workbench-store';
import {
  createCloseHandshake,
  pauseRunningTimerForClose,
  type CloseHandshake
} from './timer-close';
import { createWindowOptions, isAllowedNavigation } from './window-options';

let mainWindow: BrowserWindow | null = null;
let store: WorkbenchStore | null = null;
let timerStore: TimerStore | null = null;
let ipcRegistered = false;
let activeCloseHandshake: CloseHandshake | null = null;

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
  let workbenchStore = store;
  let activeTimerStore = timerStore;
  if (!workbenchStore || !activeTimerStore) {
    const dataRoot = resolveDataRoot();
    workbenchStore ??= await openWorkbenchStore({ dataRoot });
    activeTimerStore ??= await openTimerStore({ dataRoot });
    store = workbenchStore;
    timerStore = activeTimerStore;
  }
  if (!ipcRegistered) {
    const isTrustedSender = createIpcSenderGuard(navigationPolicy);
    registerWorkbenchIpc(ipcMain, workbenchStore, { isTrustedSender });
    registerTimerIpc(ipcMain, activeTimerStore, {
      isTrustedSender,
      onAppCloseConfirmed: () => {
        activeCloseHandshake?.confirm();
      }
    });
    ipcRegistered = true;
  }
  return workbenchStore;
}

async function createMainWindow(workbenchStore: WorkbenchStore): Promise<void> {
  const snapshot = await workbenchStore.getSnapshot();
  const window = new BrowserWindow(createWindowOptions(preloadPath, isDev, snapshot.settings.theme));
  mainWindow = window;
  const activeTimerStore = timerStore;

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
    if (mainWindow === window) {
      mainWindow = null;
    }
    if (activeCloseHandshake === closeHandshake) {
      activeCloseHandshake = null;
    }
  });

  if (devServerUrl) {
    await window.loadURL(devServerUrl);
  } else {
    await window.loadFile(productionIndexPath);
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
