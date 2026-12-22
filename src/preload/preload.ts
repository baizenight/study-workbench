import { contextBridge, ipcRenderer } from 'electron';
import { createWorkbenchApi } from './api';

const preloadProcess = process as NodeJS.Process & { isMainFrame?: boolean };

// 只有主窗口主帧才暴露工作台 API；后续隔离的 HTML 预览等子帧无法访问写通道。
if (preloadProcess.isMainFrame === true) {
  const workbench = createWorkbenchApi((channel, payload) => ipcRenderer.invoke(channel, payload));
  contextBridge.exposeInMainWorld('workbench', workbench);
}
