import { contextBridge, ipcRenderer } from 'electron';
import { createWorkbenchApi } from './api';

const workbench = createWorkbenchApi((channel, payload) => ipcRenderer.invoke(channel, payload));

contextBridge.exposeInMainWorld('workbench', workbench);
