import { app, BrowserWindow, ipcMain, Menu } from 'electron';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { registerWorkbenchIpc } from './backend/ipc';
import { openWorkbenchStore, type WorkbenchStore } from './backend/workbench-store';
import { createWindowOptions, isAllowedNavigation } from './window-options';

let mainWindow: BrowserWindow | null = null;
let store: WorkbenchStore | null = null;
let ipcRegistered = false;

const devServerUrl = process.env.ELECTRON_RENDERER_URL;
const isDev = Boolean(devServerUrl);
const preloadPath = path.join(__dirname, '../preload/preload.js');
const productionIndexPath = path.join(__dirname, '../../dist/renderer/index.html');

function resolveDataRoot(): string {
  const override = process.env.STUDY_WORKBENCH_DATA_DIR?.trim();
  if (override && override.length > 0) {
    return path.resolve(override);
  }
  return path.join(app.getPath('userData'), 'workbench-data');
}

async function ensureBackend(): Promise<void> {
  if (!store) {
    store = await openWorkbenchStore({ dataRoot: resolveDataRoot() });
  }
  if (!ipcRegistered) {
    registerWorkbenchIpc(ipcMain, store);
    ipcRegistered = true;
  }
}

function createMainWindow(): void {
  const window = new BrowserWindow(createWindowOptions(preloadPath, isDev));
  mainWindow = window;

  const policy = {
    devServerUrl,
    productionIndexUrl: pathToFileURL(productionIndexPath).toString()
  };

  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', (event, url) => {
    if (!isAllowedNavigation(url, policy)) {
      event.preventDefault();
    }
  });

  window.on('closed', () => {
    if (mainWindow === window) {
      mainWindow = null;
    }
  });

  if (devServerUrl) {
    void window.loadURL(devServerUrl);
  } else {
    void window.loadFile(productionIndexPath);
  }
}

app
  .whenReady()
  .then(async () => {
    Menu.setApplicationMenu(null);
    await ensureBackend();
    createMainWindow();

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) {
        createMainWindow();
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
