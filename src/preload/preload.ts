import { contextBridge, ipcRenderer } from 'electron';
import { APP_CLOSE_REQUEST_EVENT } from '../shared/contract';
import { createWorkbenchApi } from './api';

const preloadProcess = process as NodeJS.Process & { isMainFrame?: boolean };

// 只有主窗口主帧才暴露工作台 API；后续隔离的 HTML 预览等子帧无法访问写通道。
if (preloadProcess.isMainFrame === true) {
  const workbench = createWorkbenchApi(
    (channel, payload) => ipcRenderer.invoke(channel, payload),
    (listener) => {
      const wrapped = (): void => listener();
      ipcRenderer.on(APP_CLOSE_REQUEST_EVENT, wrapped);
      return () => {
        ipcRenderer.removeListener(APP_CLOSE_REQUEST_EVENT, wrapped);
      };
    }
  );
  contextBridge.exposeInMainWorld('workbench', workbench);
}
