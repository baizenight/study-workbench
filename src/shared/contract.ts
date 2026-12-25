import type { ConnectionTestResult, Mode, ModelCapability, Snapshot, Theme } from './domain';
import type { ChatReference, ChatSnapshot, ChatStreamEvent } from './chat';
import type { ChatAttachmentInput } from './attachments';
import type { PresetDraft, PresetExportFile, PresetSnapshot } from './presets';
import type { SkillDraft, SkillExportFile, SkillSnapshot } from './skills';
import type {
  ArtifactContent,
  ArtifactSnapshot,
  ArtifactKind,
  ExportArtifactResult,
  SaveArtifactResult
} from './artifacts';
import type {
  LibraryDigestContent,
  LibraryImportFile,
  LibraryImportResult,
  LibraryIndexContent,
  LibrarySnapshot,
  LibrarySourceContent
} from './library';
import type { InspirationResponse } from './inspiration';
import type { ProviderTemplateId } from './providers';
import type { ActiveTimerSession, TimerMode, TimerRecord, TimerSnapshot } from './timer';
import type { DateKey, TodoSnapshot } from './todo';
import type {
  DeleteWhiteNoiseTrackRequest,
  ImportWhiteNoiseFilesRequest,
  ReadWhiteNoiseAudioRequest,
  WhiteNoiseAudioContent,
  WhiteNoiseImportResult,
  WhiteNoiseSnapshot
} from './white-noise';
import type {
  CreateMarkdownFileRequest,
  MarkdownEditorFile,
  ReadMarkdownFileRequest,
  SaveMarkdownFileRequest
} from './markdown-editor';
import type {
  ReadWorkspaceFileRequest,
  WorkspaceFileContent,
  WorkspaceFilesChangedEvent,
  WorkspaceFilesScopeRequest,
  WorkspaceFilesSnapshot
} from './workspace-files';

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
  deleteTodo: 'workbench:delete-todo',
  getLibrary: 'workbench:get-library',
  importLibraryFiles: 'workbench:import-library-files',
  renameLibraryEntry: 'workbench:rename-library-entry',
  deleteLibraryEntry: 'workbench:delete-library-entry',
  retryLibraryDigest: 'workbench:retry-library-digest',
  readLibrarySource: 'workbench:read-library-source',
  readLibraryDigest: 'workbench:read-library-digest',
  readLibraryIndex: 'workbench:read-library-index',
  openLibrarySource: 'workbench:open-library-source',
  revealLibrarySource: 'workbench:reveal-library-source',
  getTimerSnapshot: 'timer:get-snapshot',
  addSubject: 'timer:add-subject',
  renameSubject: 'timer:rename-subject',
  deleteSubject: 'timer:delete-subject',
  updateTimerSettings: 'timer:update-settings',
  saveTimerSession: 'timer:save-session',
  commitTimerRecords: 'timer:commit-records',
  confirmAppClose: 'timer:confirm-close',
  holdAppClose: 'timer:hold-close',
  cancelAppClose: 'timer:cancel-close',
  getChatSnapshot: 'workbench:get-chat-snapshot',
  createChatThread: 'workbench:create-chat-thread',
  renameChatThread: 'workbench:rename-chat-thread',
  deleteChatThread: 'workbench:delete-chat-thread',
  selectChatThread: 'workbench:select-chat-thread',
  selectChatModel: 'workbench:select-chat-model',
  sendChatMessage: 'workbench:send-chat-message',
  stopChatMessage: 'workbench:stop-chat-message',
  retryChatMessage: 'workbench:retry-chat-message',
  selectChatPreset: 'workbench:select-chat-preset',
  getWhiteNoiseSnapshot: 'white-noise:get-snapshot',
  importWhiteNoiseFiles: 'white-noise:import-files',
  deleteWhiteNoiseTrack: 'white-noise:delete-track',
  readWhiteNoiseAudio: 'white-noise:read-audio',
  listArtifacts: 'workbench:list-artifacts',
  saveArtifact: 'workbench:save-artifact',
  readArtifact: 'workbench:read-artifact',
  openArtifact: 'workbench:open-artifact',
  exportArtifact: 'workbench:export-artifact',
  getPresetSnapshot: 'workbench:get-preset-snapshot',
  createPreset: 'workbench:create-preset',
  updatePreset: 'workbench:update-preset',
  copyPreset: 'workbench:copy-preset',
  deletePreset: 'workbench:delete-preset',
  restorePreset: 'workbench:restore-preset',
  setPinnedPresets: 'workbench:set-pinned-presets',
  importPreset: 'workbench:import-preset',
  exportPreset: 'workbench:export-preset',
  getSkillSnapshot: 'workbench:get-skill-snapshot',
  createSkill: 'workbench:create-skill',
  updateSkill: 'workbench:update-skill',
  deleteSkill: 'workbench:delete-skill',
  restoreSkill: 'workbench:restore-skill',
  importSkill: 'workbench:import-skill',
  exportSkill: 'workbench:export-skill',
  getWorkspaceFiles: 'workbench:get-workspace-files',
  readWorkspaceFile: 'workbench:read-workspace-file',
  watchWorkspaceFiles: 'workbench:watch-workspace-files',
  unwatchWorkspaceFiles: 'workbench:unwatch-workspace-files',
  readMarkdownFile: 'workbench:read-markdown-file',
  createMarkdownFile: 'workbench:create-markdown-file',
  saveMarkdownFile: 'workbench:save-markdown-file',
  getDailyInspiration: 'workbench:get-daily-inspiration',
  refreshDailyInspiration: 'workbench:refresh-daily-inspiration',
  cancelInspirationGeneration: 'workbench:cancel-inspiration-generation',
  enterHomePreset: 'workbench:enter-home-preset',
  getDataManagementInfo: 'workbench:get-data-management-info',
  openDataFolder: 'workbench:open-data-folder',
  exportDataBackup: 'workbench:export-data-backup',
  resetData: 'workbench:reset-data'
} as const;

/** 主进程 → 渲染进程（固定事件通道，不用于 invoke）；请求在关窗前暂停并落盘计时。 */
export const APP_CLOSE_REQUEST_EVENT = 'timer:app-close-request';

/** 主进程 → 渲染进程（固定事件通道，不用于 invoke）；推送对话流式增量与消息终态。 */
export const CHAT_STREAM_EVENT = 'workbench:chat-stream';

/** 主进程 → 渲染进程（固定事件通道，不用于 invoke）；推送右侧栏工作区文件变化后的最新快照。 */
export const WORKSPACE_FILES_CHANGED_EVENT = 'workbench:workspace-files-changed';

/** preload 只允许订阅的固定主进程事件，键为 WorkbenchApi 上的监听方法名。 */
export const WORKBENCH_EVENT_LISTENERS = {
  onAppCloseRequest: APP_CLOSE_REQUEST_EVENT,
  onChatStream: CHAT_STREAM_EVENT,
  onWorkspaceFilesChanged: WORKSPACE_FILES_CHANGED_EVENT
} as const;

/** 主进程同步读取当前持久化主题的专用通道（不放入 IPC_CHANNELS，避免改变工作台 API 集合）。 */
export const BOOT_THEME_CHANNEL = 'workbench:get-boot-theme';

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
  /** 模型能力声明；省略视为未启用视觉/音频消化能力。 */
  capabilities?: ModelCapability[];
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
  /** 省略表示保留已有能力声明；显式传入则整体替换。 */
  capabilities?: ModelCapability[];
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

/** 资料库操作始终显式携带模式与工作区标识，后端校验工作区归属，避免跨工作区/跨模式误操作。 */
export interface LibraryScopeRequest {
  mode: Mode;
  workspaceId: string;
}

export interface LibraryEntryRequest extends LibraryScopeRequest {
  entryId: string;
}

export interface ImportLibraryFilesRequest extends LibraryScopeRequest {
  files: LibraryImportFile[];
}

export interface RenameLibraryEntryRequest extends LibraryEntryRequest {
  title: string;
}

export interface ChatScopeRequest {
  mode: Mode;
  workspaceId: string;
}

export interface CreateChatThreadRequest extends ChatScopeRequest {
  title?: string;
}

export interface ChatThreadRequest extends ChatScopeRequest {
  threadId: string;
}

export interface RenameChatThreadRequest extends ChatThreadRequest {
  title: string;
}

export interface SendChatMessageRequest extends ChatThreadRequest {
  content: string;
  references?: ChatReference[];
  /** 随消息发送的附件内容（最多 5 个，由主进程校验后落盘到当前工作区）。有附件时允许正文为空。 */
  attachments?: ChatAttachmentInput[];
  /** 本次发送手动调用的技巧标识；null/省略表示不调用技巧。 */
  skillId?: string | null;
}

export interface RetryChatMessageRequest extends ChatThreadRequest {
  messageId: string;
}

export interface SelectChatModelRequest extends ChatThreadRequest {
  /** null 表示跟随应用默认模型。 */
  modelConfigId: string | null;
}

/** 产物文件操作始终携带模式与工作区标识；文件名由后端校验，绝不接受任意路径。 */
export interface ArtifactScopeRequest {
  mode: Mode;
  workspaceId: string;
}

export interface SaveArtifactRequest extends ArtifactScopeRequest {
  title: string;
  kind: ArtifactKind;
  content: string;
}

export interface ArtifactFileRequest extends ArtifactScopeRequest {
  fileName: string;
}

export interface ExportArtifactRequest extends ArtifactFileRequest {}

export interface SelectChatPresetRequest extends ChatThreadRequest {
  presetId: string;
}

/** 主页进入预设：presetId 省略/null 表示「快速开始」（最近一次使用的备考预设）。 */
export interface EnterHomePresetRequest {
  presetId?: string | null;
}

export interface EnterHomePresetQuickStart {
  kind: 'recent' | 'default';
  skippedPresetIds: string[];
}

export interface EnterHomePresetResult {
  snapshot: Snapshot;
  chat: ChatSnapshot;
  presetId: string;
  workspaceId: string;
  threadId: string;
  createdWorkspace: boolean;
  createdThread: boolean;
  quickStart: EnterHomePresetQuickStart | null;
}

export interface CreatePresetRequest extends PresetDraft {}

export interface UpdatePresetRequest extends PresetDraft {
  id: string;
}

export interface CopyPresetRequest {
  id: string;
}

export interface DeletePresetRequest {
  id: string;
}

export interface RestorePresetRequest {
  id: string;
}

export interface SetPinnedPresetsRequest {
  pinnedPresetIds: string[];
}

export interface ImportPresetRequest {
  /** 本地预设 JSON 文件内容；由后端校验格式与字段。 */
  content: string;
}

export interface ExportPresetRequest {
  id: string;
}

export interface CreateSkillRequest extends SkillDraft {}

export interface UpdateSkillRequest extends SkillDraft {
  id: string;
}

export interface DeleteSkillRequest {
  id: string;
}

export interface RestoreSkillRequest {
  id: string;
}

export interface ImportSkillRequest {
  /** 本地技巧 JSON 文件内容；由后端校验格式与字段。 */
  content: string;
}

export interface ExportSkillRequest {
  id: string;
}

export interface AddSubjectRequest {
  name: string;
}

export interface RenameSubjectRequest {
  id: string;
  name: string;
}

export interface DeleteSubjectRequest {
  id: string;
}

export interface UpdateTimerSettingsRequest {
  mode?: TimerMode;
  countdownMinutes?: number;
  pomodoroFocusMinutes?: number;
  pomodoroRestMinutes?: number;
  selectedSubjectId?: string | null;
}

export interface SaveTimerSessionRequest {
  session: ActiveTimerSession | null;
}

export interface CommitTimerRecordsRequest {
  records: TimerRecord[];
  session: ActiveTimerSession | null;
}

/** 数据管理只允许打开后端计算的固定目录，不接受渲染进程传入任意路径。 */
export type DataFolderTarget = 'data' | 'workspaces';

export interface DataManagementInfo {
  dataRoot: string;
  workspaceRoot: string;
}

export interface OpenDataFolderRequest {
  target: DataFolderTarget;
}

export interface ExportDataBackupResult {
  exported: boolean;
  filePath?: string;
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
  getLibrary(input: LibraryScopeRequest): Promise<LibrarySnapshot>;
  importLibraryFiles(input: ImportLibraryFilesRequest): Promise<LibraryImportResult>;
  renameLibraryEntry(input: RenameLibraryEntryRequest): Promise<LibrarySnapshot>;
  deleteLibraryEntry(input: LibraryEntryRequest): Promise<LibrarySnapshot>;
  retryLibraryDigest(input: LibraryEntryRequest): Promise<LibrarySnapshot>;
  readLibrarySource(input: LibraryEntryRequest): Promise<LibrarySourceContent>;
  readLibraryDigest(input: LibraryEntryRequest): Promise<LibraryDigestContent>;
  readLibraryIndex(input: LibraryScopeRequest): Promise<LibraryIndexContent>;
  openLibrarySource(input: LibraryEntryRequest): Promise<void>;
  revealLibrarySource(input: LibraryEntryRequest): Promise<void>;
  getTimerSnapshot(): Promise<TimerSnapshot>;
  addSubject(input: AddSubjectRequest): Promise<TimerSnapshot>;
  renameSubject(input: RenameSubjectRequest): Promise<TimerSnapshot>;
  deleteSubject(input: DeleteSubjectRequest): Promise<TimerSnapshot>;
  updateTimerSettings(input: UpdateTimerSettingsRequest): Promise<TimerSnapshot>;
  saveTimerSession(input: SaveTimerSessionRequest): Promise<TimerSnapshot>;
  commitTimerRecords(input: CommitTimerRecordsRequest): Promise<TimerSnapshot>;
  getChatSnapshot(input: ChatScopeRequest): Promise<ChatSnapshot>;
  createChatThread(input: CreateChatThreadRequest): Promise<ChatSnapshot>;
  renameChatThread(input: RenameChatThreadRequest): Promise<ChatSnapshot>;
  deleteChatThread(input: ChatThreadRequest): Promise<ChatSnapshot>;
  selectChatThread(input: ChatThreadRequest): Promise<ChatSnapshot>;
  selectChatModel(input: SelectChatModelRequest): Promise<ChatSnapshot>;
  selectChatPreset(input: SelectChatPresetRequest): Promise<ChatSnapshot>;
  sendChatMessage(input: SendChatMessageRequest): Promise<ChatSnapshot>;
  stopChatMessage(input: ChatThreadRequest): Promise<ChatSnapshot>;
  retryChatMessage(input: RetryChatMessageRequest): Promise<ChatSnapshot>;
  getPresetSnapshot(): Promise<PresetSnapshot>;
  createPreset(input: CreatePresetRequest): Promise<PresetSnapshot>;
  updatePreset(input: UpdatePresetRequest): Promise<PresetSnapshot>;
  copyPreset(input: CopyPresetRequest): Promise<PresetSnapshot>;
  deletePreset(input: DeletePresetRequest): Promise<PresetSnapshot>;
  restorePreset(input: RestorePresetRequest): Promise<PresetSnapshot>;
  setPinnedPresets(input: SetPinnedPresetsRequest): Promise<PresetSnapshot>;
  importPreset(input: ImportPresetRequest): Promise<PresetSnapshot>;
  exportPreset(input: ExportPresetRequest): Promise<PresetExportFile>;
  getSkillSnapshot(): Promise<SkillSnapshot>;
  createSkill(input: CreateSkillRequest): Promise<SkillSnapshot>;
  updateSkill(input: UpdateSkillRequest): Promise<SkillSnapshot>;
  deleteSkill(input: DeleteSkillRequest): Promise<SkillSnapshot>;
  restoreSkill(input: RestoreSkillRequest): Promise<SkillSnapshot>;
  importSkill(input: ImportSkillRequest): Promise<SkillSnapshot>;
  exportSkill(input: ExportSkillRequest): Promise<SkillExportFile>;
  /** 主进程关窗握手：渲染层完成暂停落盘后调用，主进程才销毁窗口。 */
  confirmAppClose(): Promise<void>;
  /** 渲染层需要用户确认未保存修改时暂停关窗兜底定时器，防止等待期间被强制关窗。 */
  holdAppClose(): Promise<void>;
  /** 用户取消关闭时由渲染层调用，主进程取消本次关窗握手并保留窗口。 */
  cancelAppClose(): Promise<void>;
  getWhiteNoiseSnapshot(): Promise<WhiteNoiseSnapshot>;
  importWhiteNoiseFiles(input: ImportWhiteNoiseFilesRequest): Promise<WhiteNoiseImportResult>;
  deleteWhiteNoiseTrack(input: DeleteWhiteNoiseTrackRequest): Promise<WhiteNoiseSnapshot>;
  readWhiteNoiseAudio(input: ReadWhiteNoiseAudioRequest): Promise<WhiteNoiseAudioContent>;
  listArtifacts(input: ArtifactScopeRequest): Promise<ArtifactSnapshot>;
  saveArtifact(input: SaveArtifactRequest): Promise<SaveArtifactResult>;
  readArtifact(input: ArtifactFileRequest): Promise<ArtifactContent>;
  openArtifact(input: ArtifactFileRequest): Promise<void>;
  exportArtifact(input: ExportArtifactRequest): Promise<ExportArtifactResult>;
  getWorkspaceFiles(input: WorkspaceFilesScopeRequest): Promise<WorkspaceFilesSnapshot>;
  readWorkspaceFile(input: ReadWorkspaceFileRequest): Promise<WorkspaceFileContent>;
  watchWorkspaceFiles(input: WorkspaceFilesScopeRequest): Promise<WorkspaceFilesSnapshot>;
  unwatchWorkspaceFiles(input: WorkspaceFilesScopeRequest): Promise<void>;
  readMarkdownFile(input: ReadMarkdownFileRequest): Promise<MarkdownEditorFile>;
  createMarkdownFile(input: CreateMarkdownFileRequest): Promise<MarkdownEditorFile>;
  saveMarkdownFile(input: SaveMarkdownFileRequest): Promise<MarkdownEditorFile>;
  getDailyInspiration(): Promise<InspirationResponse>;
  refreshDailyInspiration(): Promise<InspirationResponse>;
  cancelInspirationGeneration(): Promise<void>;
  enterHomePreset(input: EnterHomePresetRequest): Promise<EnterHomePresetResult>;
  getDataManagementInfo(): Promise<DataManagementInfo>;
  openDataFolder(input: OpenDataFolderRequest): Promise<void>;
  exportDataBackup(): Promise<ExportDataBackupResult>;
  resetData(): Promise<Snapshot>;
  /**
   * 订阅主进程关窗请求事件（仅固定事件通道，不接受任意通道名）；返回取消订阅函数。
   * 非 Electron 环境（如测试 harness）下为空实现。
   */
  onAppCloseRequest(listener: () => void): () => void;
  /** 订阅固定对话流事件通道（不接受任意通道名）；返回取消订阅函数。 */
  onChatStream(listener: (event: ChatStreamEvent) => void): () => void;
  /** 订阅固定工作区文件变化事件通道（不接受任意通道名）；返回取消订阅函数。 */
  onWorkspaceFilesChanged(listener: (event: WorkspaceFilesChangedEvent) => void): () => void;
}

export const WINDOW_CONTROL_CHANNELS = {
  minimize: 'window:minimize',
  toggleMaximize: 'window:toggle-maximize',
  close: 'window:close',
  getState: 'window:get-state',
  stateChanged: 'window:state-changed'
} as const;

export interface WindowState {
  maximized: boolean;
  fullscreen: boolean;
}

export interface WindowControlsApi {
  minimize(): Promise<void>;
  toggleMaximize(): Promise<WindowState>;
  close(): Promise<void>;
  getState(): Promise<WindowState>;
  onStateChanged(listener: (state: WindowState) => void): () => void;
}
