import { contextBridge, ipcRenderer } from 'electron';
import {
  APP_CLOSE_REQUEST_EVENT,
  BOOT_THEME_CHANNEL,
  CHAT_STREAM_EVENT,
  WORKSPACE_FILES_CHANGED_EVENT,
  type WorkbenchApi
} from '../shared/contract';
import type { ChatStreamEvent } from '../shared/chat';
import type { WorkspaceFilesChangedEvent } from '../shared/workspace-files';
import { isTheme } from '../shared/domain';
import { applyBootThemeToDocument, parseThemeArgument } from '../shared/theme-bootstrap';
import { createWindowControlsApi, createWorkbenchApi, type OnFn } from './api';

const preloadProcess = process as NodeJS.Process & { isMainFrame?: boolean };

function resolveBootTheme(): ReturnType<typeof parseThemeArgument> {
  const fromArgv = parseThemeArgument(preloadProcess.argv);
  try {
    const persisted = ipcRenderer.sendSync(BOOT_THEME_CHANNEL);
    return isTheme(persisted) ? persisted : fromArgv;
  } catch {
    return fromArgv;
  }
}

// 只有主窗口主帧才暴露工作台 API；后续隔离的 HTML 预览等子帧无法访问写通道，也不注册任何监听。
if (preloadProcess.isMainFrame === true) {
  const bootTheme = resolveBootTheme();
  if (typeof document !== 'undefined') {
    applyBootThemeToDocument(bootTheme, document);
  }

  const workbench: WorkbenchApi = createWorkbenchApi(
    (channel, payload) => ipcRenderer.invoke(channel, payload),
    (listener) => {
      const wrapped = (): void => listener();
      ipcRenderer.on(APP_CLOSE_REQUEST_EVENT, wrapped);
      return () => {
        ipcRenderer.removeListener(APP_CLOSE_REQUEST_EVENT, wrapped);
      };
    },
    (listener) => {
      const wrapped = (_event: unknown, payload: ChatStreamEvent): void => listener(payload);
      ipcRenderer.on(CHAT_STREAM_EVENT, wrapped);
      return () => {
        ipcRenderer.removeListener(CHAT_STREAM_EVENT, wrapped);
      };
    },
    (listener) => {
      const wrapped = (_event: unknown, payload: WorkspaceFilesChangedEvent): void =>
        listener(payload);
      ipcRenderer.on(WORKSPACE_FILES_CHANGED_EVENT, wrapped);
      return () => {
        ipcRenderer.removeListener(WORKSPACE_FILES_CHANGED_EVENT, wrapped);
      };
    }
  );
  contextBridge.exposeInMainWorld('workbench', workbench);

  const on: OnFn = (channel, listener) => {
    ipcRenderer.on(channel, listener);
    return () => {
      ipcRenderer.removeListener(channel, listener);
    };
  };
  const windowControls = createWindowControlsApi((channel) => ipcRenderer.invoke(channel), on);
  contextBridge.exposeInMainWorld('windowControls', windowControls);
}
