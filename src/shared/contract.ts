import type { ConnectionTestResult, Mode, Snapshot, Theme } from './domain';
import type { ProviderTemplateId } from './providers';
import type { DateKey, TodoSnapshot } from './todo';

export const IPC_CHANNELS = {
  getSnapshot: 'workbench:get-snapshot',
  createWorkspace: 'workbench:create-workspace',
  renameWorkspace: 'workbench:rename-workspace',
  deleteWorkspace: 'workbench:delete-workspace',
  selectWorkspace: 'workbench:select-workspace',
  setActiveMode: 'workbench:set-active-mode',
  setTheme: 'workbench:set-theme',
  getProfileAvatar: 'workbench:get-profile-avatar',
  updateProfile: 'workbench:update-profile',
  setProfileAvatar: 'workbench:set-profile-avatar',
  createModelConfig: 'workbench:create-model-config',
  updateModelConfig: 'workbench:update-model-config',
  deleteModelConfig: 'workbench:delete-model-config',
  setDefaultModel: 'workbench:set-default-model',
  testModelConnection: 'workbench:test-model-connection',
  getTodos: 'workbench:get-todos',
  createTodo: 'workbench:create-todo',
  updateTodo: 'workbench:update-todo',
  setTodoCompleted: 'workbench:set-todo-completed',
  deleteTodo: 'workbench:delete-todo'
} as const;

export interface CreateWorkspaceRequest {
  mode: Mode;
  name: string;
}

export interface RenameWorkspaceRequest {
  mode: Mode;
  id: string;
  name: string;
}

export interface DeleteWorkspaceRequest {
  mode: Mode;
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

export interface UpdateProfileRequest {
  nickname: string;
}

export interface SetProfileAvatarRequest {
  /** 图片 data URL（png/jpeg/webp/gif，≤1 MiB）；传 null 表示移除头像。 */
  dataUrl: string | null;
}

export interface CreateModelConfigRequest {
  name: string;
  providerTemplateId: ProviderTemplateId;
  baseUrl: string;
  model: string;
  apiKey?: string;
}

export interface UpdateModelConfigRequest {
  id: string;
  name: string;
  providerTemplateId: ProviderTemplateId;
  baseUrl: string;
  model: string;
  /** 省略或留空表示保留已有 Key（修改服务商/Base URL 时由后端拒绝或清理旧 Key）；填写则替换。 */
  apiKey?: string;
  /** 显式清除已保存的 API Key；不能与 apiKey 同时提供。 */
  clearApiKey?: boolean;
}

export interface DeleteModelConfigRequest {
  id: string;
}

export interface SetDefaultModelRequest {
  id: string;
}

export interface TestModelConnectionRequest {
  /** 编辑已有配置时可提供，用于在 apiKey 留空时从凭据存储读取已保存的 Key。 */
  configId?: string;
  providerTemplateId: ProviderTemplateId;
  baseUrl: string;
  model: string;
  /** 未提供或留空时，若提供 configId 则使用已保存 Key；否则视为无 Key。 */
  apiKey?: string;
}

export interface CreateTodoRequest {
  title: string;
  /** 指定待办归属日期（YYYY-MM-DD，本地日历）；缺省为今天。 */
  date?: DateKey;
}

export interface UpdateTodoRequest {
  id: string;
  title: string;
}

export interface SetTodoCompletedRequest {
  id: string;
  completed: boolean;
  /** 在查看哪一天时勾选/取消；完成日按该日期记录，缺省为今天。 */
  date?: DateKey;
}

export interface DeleteTodoRequest {
  id: string;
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
  getProfileAvatar(): Promise<string | null>;
  updateProfile(input: UpdateProfileRequest): Promise<Snapshot>;
  setProfileAvatar(input: SetProfileAvatarRequest): Promise<Snapshot>;
  createModelConfig(input: CreateModelConfigRequest): Promise<Snapshot>;
  updateModelConfig(input: UpdateModelConfigRequest): Promise<Snapshot>;
  deleteModelConfig(input: DeleteModelConfigRequest): Promise<Snapshot>;
  setDefaultModel(input: SetDefaultModelRequest): Promise<Snapshot>;
  testModelConnection(input: TestModelConnectionRequest): Promise<ConnectionTestResult>;
  getTodos(): Promise<TodoSnapshot>;
  createTodo(input: CreateTodoRequest): Promise<TodoSnapshot>;
  updateTodo(input: UpdateTodoRequest): Promise<TodoSnapshot>;
  setTodoCompleted(input: SetTodoCompletedRequest): Promise<TodoSnapshot>;
  deleteTodo(input: DeleteTodoRequest): Promise<TodoSnapshot>;
}
