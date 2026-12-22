import type { ConnectionTestResult, Snapshot } from '../shared/domain';
import type { TodoSnapshot } from '../shared/todo';
import {
  IPC_CHANNELS,
  type CreateModelConfigRequest,
  type CreateTodoRequest,
  type CreateWorkspaceRequest,
  type DeleteModelConfigRequest,
  type DeleteTodoRequest,
  type DeleteWorkspaceRequest,
  type RenameWorkspaceRequest,
  type SelectWorkspaceRequest,
  type SetActiveModeRequest,
  type SetDefaultModelRequest,
  type SetProfileAvatarRequest,
  type SetThemeRequest,
  type SetTodoCompletedRequest,
  type TestModelConnectionRequest,
  type UpdateModelConfigRequest,
  type UpdateProfileRequest,
  type UpdateTodoRequest,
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
    setTheme: (input: SetThemeRequest) => invoke(IPC_CHANNELS.setTheme, input) as Promise<Snapshot>,
    getProfileAvatar: () => invoke(IPC_CHANNELS.getProfileAvatar) as Promise<string | null>,
    updateProfile: (input: UpdateProfileRequest) =>
      invoke(IPC_CHANNELS.updateProfile, input) as Promise<Snapshot>,
    setProfileAvatar: (input: SetProfileAvatarRequest) =>
      invoke(IPC_CHANNELS.setProfileAvatar, input) as Promise<Snapshot>,
    createModelConfig: (input: CreateModelConfigRequest) =>
      invoke(IPC_CHANNELS.createModelConfig, input) as Promise<Snapshot>,
    updateModelConfig: (input: UpdateModelConfigRequest) =>
      invoke(IPC_CHANNELS.updateModelConfig, input) as Promise<Snapshot>,
    deleteModelConfig: (input: DeleteModelConfigRequest) =>
      invoke(IPC_CHANNELS.deleteModelConfig, input) as Promise<Snapshot>,
    setDefaultModel: (input: SetDefaultModelRequest) =>
      invoke(IPC_CHANNELS.setDefaultModel, input) as Promise<Snapshot>,
    testModelConnection: (input: TestModelConnectionRequest) =>
      invoke(IPC_CHANNELS.testModelConnection, input) as Promise<ConnectionTestResult>,
    getTodos: () => invoke(IPC_CHANNELS.getTodos) as Promise<TodoSnapshot>,
    createTodo: (input: CreateTodoRequest) =>
      invoke(IPC_CHANNELS.createTodo, input) as Promise<TodoSnapshot>,
    updateTodo: (input: UpdateTodoRequest) =>
      invoke(IPC_CHANNELS.updateTodo, input) as Promise<TodoSnapshot>,
    setTodoCompleted: (input: SetTodoCompletedRequest) =>
      invoke(IPC_CHANNELS.setTodoCompleted, input) as Promise<TodoSnapshot>,
    deleteTodo: (input: DeleteTodoRequest) =>
      invoke(IPC_CHANNELS.deleteTodo, input) as Promise<TodoSnapshot>
  };
}
