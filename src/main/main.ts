import { app, BrowserWindow, ipcMain, Menu, shell } from 'electron';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createIpcSenderGuard, registerWorkbenchIpc } from './backend/ipc';
import { openWorkbenchStore, type WorkbenchStore } from './backend/workbench-store';
import { appShutdownCoordinator, registerShutdownTask } from './shutdown';
import { createWindowOptions, isAllowedNavigation } from './window-options';

let mainWindow: BrowserWindow | null = null;
let store: WorkbenchStore | null = null;
let ipcRegistered = false;
let libraryDisposeTaskRegistered = false;
let quitShutdownStarted = false;
let quitAllowed = false;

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
    run: () => workbenchStore.dispose()
  });
}

async function ensureBackend(): Promise<WorkbenchStore> {
  if (!store) {
    const workbenchStore = await openWorkbenchStore({ dataRoot: resolveDataRoot() });
    store = workbenchStore;
    registerLibraryDisposeTask(workbenchStore);
  }
  if (!ipcRegistered) {
    registerWorkbenchIpc(ipcMain, store, {
      isTrustedSender: createIpcSenderGuard(navigationPolicy),
      shell: {
        openPath: (filePath) => shell.openPath(filePath),
        showItemInFolder: (filePath) => shell.showItemInFolder(filePath)
      }
    });
    ipcRegistered = true;
  }
  return store;
}

async function createMainWindow(workbenchStore: WorkbenchStore): Promise<void> {
  const snapshot = await workbenchStore.getSnapshot();
  const window = new BrowserWindow(createWindowOptions(preloadPath, isDev, snapshot.settings.theme));
  mainWindow = window;

  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', (event, url) => {
    if (!isAllowedNavigation(url, navigationPolicy)) {
      event.preventDefault();
    }
  });

  window.on('closed', () => {
    if (mainWindow === window) {
      mainWindow = null;
    }
  });

  if (devServerUrl) {
    await window.loadURL(devServerUrl);
  } else {
    await window.loadFile(productionIndexPath);
  }
}

// 唯一退出入口：自定义标题栏关闭窗口经 window-all-closed、系统退出/Alt+F4、
// 启动失败等路径最终都会调用 app.quit() 并触发 before-quit。
// 首次事件先拦截退出，等待协调器完成所有清理任务（含独立超时与错误兜底），
// 完成后置位 quitAllowed 再调用 app.quit()，让第二次 before-quit 直接放行。
app.on('before-quit', (event) => {
  if (quitAllowed) {
    return;
  }
  event.preventDefault();
  if (quitShutdownStarted) {
    return;
  }
  quitShutdownStarted = true;
  void appShutdownCoordinator
    .run()
    .catch((error: unknown) => {
      console.error('应用退出清理异常：', error);
    })
    .finally(() => {
      quitAllowed = true;
      app.quit();
    });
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
    if (process.platform !== 'darwin') {
      app.quit();
    }
  });
}
