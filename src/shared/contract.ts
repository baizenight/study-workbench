import type { Mode, Snapshot, Theme } from './domain';

export const IPC_CHANNELS = {
  getSnapshot: 'workbench:get-snapshot',
  createWorkspace: 'workbench:create-workspace',
  renameWorkspace: 'workbench:rename-workspace',
  deleteWorkspace: 'workbench:delete-workspace',
  selectWorkspace: 'workbench:select-workspace',
  setActiveMode: 'workbench:set-active-mode',
  setTheme: 'workbench:set-theme'
} as const;

export type IpcChannel = (typeof IPC_CHANNELS)[keyof typeof IPC_CHANNELS];

export interface CreateWorkspaceRequest {
  mode: Mode;
  name: string;
}

export interface RenameWorkspaceRequest {
  id: string;
  name: string;
}

export interface DeleteWorkspaceRequest {
  id: string;
}

export interface SelectWorkspaceRequest {
  mode: Mode;
  id: string;
}

export interface SetActiveModeRequest {
  mode: Mode;
}

export interface SetThemeRequest {
  theme: Theme;
}

/**
 * 渲染进程可见的全部后端口径。与 preload 暴露的 `window.workbench` 一一对应，
 * 不包含任何任意文件系统路径或 Node 能力。
 */
export interface WorkbenchApi {
  getSnapshot(): Promise<Snapshot>;
  createWorkspace(input: CreateWorkspaceRequest): Promise<Snapshot>;
  renameWorkspace(input: RenameWorkspaceRequest): Promise<Snapshot>;
  deleteWorkspace(input: DeleteWorkspaceRequest): Promise<Snapshot>;
  selectWorkspace(input: SelectWorkspaceRequest): Promise<Snapshot>;
  setActiveMode(input: SetActiveModeRequest): Promise<Snapshot>;
  setTheme(input: SetThemeRequest): Promise<Snapshot>;
}

export type WorkbenchMethodName = keyof WorkbenchApi;
