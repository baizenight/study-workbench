import { IPC_CHANNELS } from '../../shared/contract';
import type {
  CreateWorkspaceInput,
  DeleteWorkspaceInput,
  RenameWorkspaceInput,
  SelectWorkspaceInput,
  SetActiveModeInput,
  SetThemeInput,
  WorkbenchStore
} from './workbench-store';

export interface IpcMainLike {
  handle(channel: string, listener: (event: unknown, ...args: unknown[]) => unknown): void;
}

/**
 * 把 WorkbenchStore 的口径暴露为固定 IPC 通道；不提供任何路径参数或通用文件读取能力。
 * 输入在存储层做运行时校验，渲染进程不能绕过领域规则。
 */
export function registerWorkbenchIpc(ipcMain: IpcMainLike, store: WorkbenchStore): void {
  ipcMain.handle(IPC_CHANNELS.getSnapshot, () => store.getSnapshot());
  ipcMain.handle(IPC_CHANNELS.createWorkspace, (_event, input) =>
    store.createWorkspace(input as CreateWorkspaceInput)
  );
  ipcMain.handle(IPC_CHANNELS.renameWorkspace, (_event, input) =>
    store.renameWorkspace(input as RenameWorkspaceInput)
  );
  ipcMain.handle(IPC_CHANNELS.deleteWorkspace, (_event, input) =>
    store.deleteWorkspace(input as DeleteWorkspaceInput)
  );
  ipcMain.handle(IPC_CHANNELS.selectWorkspace, (_event, input) =>
    store.selectWorkspace(input as SelectWorkspaceInput)
  );
  ipcMain.handle(IPC_CHANNELS.setActiveMode, (_event, input) =>
    store.setActiveMode(input as SetActiveModeInput)
  );
  ipcMain.handle(IPC_CHANNELS.setTheme, (_event, input) => store.setTheme(input as SetThemeInput));
}
