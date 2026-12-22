import type { Snapshot } from '../shared/domain';
import {
  IPC_CHANNELS,
  type CreateWorkspaceRequest,
  type DeleteWorkspaceRequest,
  type RenameWorkspaceRequest,
  type SelectWorkspaceRequest,
  type SetActiveModeRequest,
  type SetThemeRequest,
  type WorkbenchApi
} from '../shared/contract';

export type InvokeFn = (channel: string, payload?: unknown) => Promise<unknown>;

/**
 * 构造 preload 暴露的 typed API。测试中注入假的 invoke，即可在不启动 Electron 的情况下
 * 验证渲染进程 → 通道 → 主进程存储的完整链路。
 */
export function createWorkbenchApi(invoke: InvokeFn): WorkbenchApi {
  return {
    getSnapshot: () => invoke(IPC_CHANNELS.getSnapshot) as Promise<Snapshot>,
    createWorkspace: (input: CreateWorkspaceRequest) =>
      invoke(IPC_CHANNELS.createWorkspace, input) as Promise<Snapshot>,
    renameWorkspace: (input: RenameWorkspaceRequest) =>
      invoke(IPC_CHANNELS.renameWorkspace, input) as Promise<Snapshot>,
    deleteWorkspace: (input: DeleteWorkspaceRequest) =>
      invoke(IPC_CHANNELS.deleteWorkspace, input) as Promise<Snapshot>,
    selectWorkspace: (input: SelectWorkspaceRequest) =>
      invoke(IPC_CHANNELS.selectWorkspace, input) as Promise<Snapshot>,
    setActiveMode: (input: SetActiveModeRequest) =>
      invoke(IPC_CHANNELS.setActiveMode, input) as Promise<Snapshot>,
    setTheme: (input: SetThemeRequest) => invoke(IPC_CHANNELS.setTheme, input) as Promise<Snapshot>
  };
}
