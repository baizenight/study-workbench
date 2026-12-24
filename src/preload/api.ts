import type { ConnectionTestResult, Snapshot } from '../shared/domain';
import type { ChatSnapshot, ChatStreamEvent } from '../shared/chat';
import type { InspirationResponse } from '../shared/inspiration';
import type { PresetExportFile, PresetSnapshot } from '../shared/presets';
import type { SkillExportFile, SkillSnapshot } from '../shared/skills';
import type { TimerSnapshot } from '../shared/timer';
import type { TodoSnapshot } from '../shared/todo';
import {
  IPC_CHANNELS,
  WINDOW_CONTROL_CHANNELS,
  type AddSubjectRequest,
  type ArtifactFileRequest,
  type ArtifactScopeRequest,
  type ChatScopeRequest,
  type ChatThreadRequest,
  type CommitTimerRecordsRequest,
  type CopyPresetRequest,
  type CreateChatThreadRequest,
  type CreateModelConfigRequest,
  type CreatePresetRequest,
  type CreateSkillRequest,
  type CreateTodoRequest,
  type CreateWorkspaceRequest,
  type DeleteModelConfigRequest,
  type DeletePresetRequest,
  type DeleteSkillRequest,
  type DeleteSubjectRequest,
  type DeleteTodoRequest,
  type DataManagementInfo,
  type DeleteWorkspaceRequest,
  type EnterHomePresetRequest,
  type EnterHomePresetResult,
  type ExportArtifactRequest,
  type ExportDataBackupResult,
  type ExportPresetRequest,
  type ExportSkillRequest,
  type ImportLibraryFilesRequest,
  type ImportPresetRequest,
  type ImportSkillRequest,
  type OpenDataFolderRequest,
  type LibraryEntryRequest,
  type LibraryScopeRequest,
  type RenameChatThreadRequest,
  type RenameLibraryEntryRequest,
  type RenameSubjectRequest,
  type RenameWorkspaceRequest,
  type RestorePresetRequest,
  type RestoreSkillRequest,
  type RetryChatMessageRequest,
  type SaveTimerSessionRequest,
  type SaveArtifactRequest,
  type SelectChatModelRequest,
  type SelectChatPresetRequest,
  type SelectWorkspaceRequest,
  type SendChatMessageRequest,
  type SetActiveModeRequest,
  type SetDefaultModelRequest,
  type SetPinnedPresetsRequest,
  type SetProfileAvatarRequest,
  type SetThemeRequest,
  type SetTodoCompletedRequest,
  type TestModelConnectionRequest,
  type UpdateModelConfigRequest,
  type UpdatePresetRequest,
  type UpdateSkillRequest,
  type UpdateProfileRequest,
  type UpdateTimerSettingsRequest,
  type UpdateTodoRequest,
  type WindowControlsApi,
  type WindowState,
  type WorkbenchApi
} from '../shared/contract';
import type {
  LibraryDigestContent,
  LibraryImportResult,
  LibraryIndexContent,
  LibrarySnapshot,
  LibrarySourceContent
} from '../shared/library';
import type {
  ArtifactContent,
  ArtifactSnapshot,
  ExportArtifactResult,
  SaveArtifactResult
} from '../shared/artifacts';
import type {
  DeleteWhiteNoiseTrackRequest,
  ImportWhiteNoiseFilesRequest,
  ReadWhiteNoiseAudioRequest,
  WhiteNoiseAudioContent,
  WhiteNoiseImportResult,
  WhiteNoiseSnapshot
} from '../shared/white-noise';
import type {
  CreateMarkdownFileRequest,
  MarkdownEditorFile,
  ReadMarkdownFileRequest,
  SaveMarkdownFileRequest
} from '../shared/markdown-editor';
import type {
  ReadWorkspaceFileRequest,
  WorkspaceFileContent,
  WorkspaceFilesChangedEvent,
  WorkspaceFilesScopeRequest,
  WorkspaceFilesSnapshot
} from '../shared/workspace-files';

export type InvokeFn = (channel: string, payload?: unknown) => Promise<unknown>;
export type SubscribeAppCloseRequestFn = (listener: () => void) => () => void;
export type SubscribeChatStreamFn = (listener: (event: ChatStreamEvent) => void) => () => void;
export type SubscribeWorkspaceFilesChangedFn = (
  listener: (event: WorkspaceFilesChangedEvent) => void
) => () => void;

/** 非 Electron 环境（如测试 harness）下的空订阅实现。 */
const noopSubscribeAppCloseRequest: SubscribeAppCloseRequestFn = () => () => undefined;
const noopSubscribeChatStream: SubscribeChatStreamFn = () => () => undefined;
const noopSubscribeWorkspaceFilesChanged: SubscribeWorkspaceFilesChangedFn = () => () => undefined;

export type OnFn = (
  channel: string,
  listener: (event: unknown, ...args: unknown[]) => void
) => () => void;

export function toWindowState(value: unknown): WindowState {
  const source =
    typeof value === 'object' && value !== null
      ? (value as { maximized?: unknown; fullscreen?: unknown })
      : {};
  return {
    maximized: source.maximized === true,
    fullscreen: source.fullscreen === true
  };
}

export function createWindowControlsApi(invoke: InvokeFn, on: OnFn): WindowControlsApi {
  return {
    minimize: async () => {
      await invoke(WINDOW_CONTROL_CHANNELS.minimize);
    },
    toggleMaximize: async () =>
      toWindowState(await invoke(WINDOW_CONTROL_CHANNELS.toggleMaximize)),
    close: async () => {
      await invoke(WINDOW_CONTROL_CHANNELS.close);
    },
    getState: async () => toWindowState(await invoke(WINDOW_CONTROL_CHANNELS.getState)),
    onStateChanged: (listener) =>
      on(WINDOW_CONTROL_CHANNELS.stateChanged, (_event, state) => {
        listener(toWindowState(state));
      })
  };
}

/**
 * 构造 preload 暴露的 typed API。测试中注入假的 invoke，即可在不启动 Electron 的情况下
 * 验证渲染进程 → 通道 → 主进程存储的完整链路。
 */
export function createWorkbenchApi(
  invoke: InvokeFn,
  subscribeAppCloseRequest: SubscribeAppCloseRequestFn = noopSubscribeAppCloseRequest,
  subscribeChatStream: SubscribeChatStreamFn = noopSubscribeChatStream,
  subscribeWorkspaceFilesChanged: SubscribeWorkspaceFilesChangedFn = noopSubscribeWorkspaceFilesChanged
): WorkbenchApi {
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
      invoke(IPC_CHANNELS.deleteTodo, input) as Promise<TodoSnapshot>,
    getLibrary: (input: LibraryScopeRequest) =>
      invoke(IPC_CHANNELS.getLibrary, input) as Promise<LibrarySnapshot>,
    importLibraryFiles: (input: ImportLibraryFilesRequest) =>
      invoke(IPC_CHANNELS.importLibraryFiles, input) as Promise<LibraryImportResult>,
    renameLibraryEntry: (input: RenameLibraryEntryRequest) =>
      invoke(IPC_CHANNELS.renameLibraryEntry, input) as Promise<LibrarySnapshot>,
    deleteLibraryEntry: (input: LibraryEntryRequest) =>
      invoke(IPC_CHANNELS.deleteLibraryEntry, input) as Promise<LibrarySnapshot>,
    retryLibraryDigest: (input: LibraryEntryRequest) =>
      invoke(IPC_CHANNELS.retryLibraryDigest, input) as Promise<LibrarySnapshot>,
    readLibrarySource: (input: LibraryEntryRequest) =>
      invoke(IPC_CHANNELS.readLibrarySource, input) as Promise<LibrarySourceContent>,
    readLibraryDigest: (input: LibraryEntryRequest) =>
      invoke(IPC_CHANNELS.readLibraryDigest, input) as Promise<LibraryDigestContent>,
    readLibraryIndex: (input: LibraryScopeRequest) =>
      invoke(IPC_CHANNELS.readLibraryIndex, input) as Promise<LibraryIndexContent>,
    openLibrarySource: (input: LibraryEntryRequest) =>
      invoke(IPC_CHANNELS.openLibrarySource, input) as Promise<void>,
    revealLibrarySource: (input: LibraryEntryRequest) =>
      invoke(IPC_CHANNELS.revealLibrarySource, input) as Promise<void>,
    getTimerSnapshot: () => invoke(IPC_CHANNELS.getTimerSnapshot) as Promise<TimerSnapshot>,
    addSubject: (input: AddSubjectRequest) =>
      invoke(IPC_CHANNELS.addSubject, input) as Promise<TimerSnapshot>,
    renameSubject: (input: RenameSubjectRequest) =>
      invoke(IPC_CHANNELS.renameSubject, input) as Promise<TimerSnapshot>,
    deleteSubject: (input: DeleteSubjectRequest) =>
      invoke(IPC_CHANNELS.deleteSubject, input) as Promise<TimerSnapshot>,
    updateTimerSettings: (input: UpdateTimerSettingsRequest) =>
      invoke(IPC_CHANNELS.updateTimerSettings, input) as Promise<TimerSnapshot>,
    saveTimerSession: (input: SaveTimerSessionRequest) =>
      invoke(IPC_CHANNELS.saveTimerSession, input) as Promise<TimerSnapshot>,
    commitTimerRecords: (input: CommitTimerRecordsRequest) =>
      invoke(IPC_CHANNELS.commitTimerRecords, input) as Promise<TimerSnapshot>,
    confirmAppClose: () => invoke(IPC_CHANNELS.confirmAppClose) as Promise<void>,
    holdAppClose: () => invoke(IPC_CHANNELS.holdAppClose) as Promise<void>,
    cancelAppClose: () => invoke(IPC_CHANNELS.cancelAppClose) as Promise<void>,
    getChatSnapshot: (input: ChatScopeRequest) =>
      invoke(IPC_CHANNELS.getChatSnapshot, input) as Promise<ChatSnapshot>,
    createChatThread: (input: CreateChatThreadRequest) =>
      invoke(IPC_CHANNELS.createChatThread, input) as Promise<ChatSnapshot>,
    renameChatThread: (input: RenameChatThreadRequest) =>
      invoke(IPC_CHANNELS.renameChatThread, input) as Promise<ChatSnapshot>,
    deleteChatThread: (input: ChatThreadRequest) =>
      invoke(IPC_CHANNELS.deleteChatThread, input) as Promise<ChatSnapshot>,
    selectChatThread: (input: ChatThreadRequest) =>
      invoke(IPC_CHANNELS.selectChatThread, input) as Promise<ChatSnapshot>,
    selectChatModel: (input: SelectChatModelRequest) =>
      invoke(IPC_CHANNELS.selectChatModel, input) as Promise<ChatSnapshot>,
    selectChatPreset: (input: SelectChatPresetRequest) =>
      invoke(IPC_CHANNELS.selectChatPreset, input) as Promise<ChatSnapshot>,
    sendChatMessage: (input: SendChatMessageRequest) =>
      invoke(IPC_CHANNELS.sendChatMessage, input) as Promise<ChatSnapshot>,
    stopChatMessage: (input: ChatThreadRequest) =>
      invoke(IPC_CHANNELS.stopChatMessage, input) as Promise<ChatSnapshot>,
    retryChatMessage: (input: RetryChatMessageRequest) =>
      invoke(IPC_CHANNELS.retryChatMessage, input) as Promise<ChatSnapshot>,
    getPresetSnapshot: () =>
      invoke(IPC_CHANNELS.getPresetSnapshot) as Promise<PresetSnapshot>,
    createPreset: (input: CreatePresetRequest) =>
      invoke(IPC_CHANNELS.createPreset, input) as Promise<PresetSnapshot>,
    updatePreset: (input: UpdatePresetRequest) =>
      invoke(IPC_CHANNELS.updatePreset, input) as Promise<PresetSnapshot>,
    copyPreset: (input: CopyPresetRequest) =>
      invoke(IPC_CHANNELS.copyPreset, input) as Promise<PresetSnapshot>,
    deletePreset: (input: DeletePresetRequest) =>
      invoke(IPC_CHANNELS.deletePreset, input) as Promise<PresetSnapshot>,
    restorePreset: (input: RestorePresetRequest) =>
      invoke(IPC_CHANNELS.restorePreset, input) as Promise<PresetSnapshot>,
    setPinnedPresets: (input: SetPinnedPresetsRequest) =>
      invoke(IPC_CHANNELS.setPinnedPresets, input) as Promise<PresetSnapshot>,
    importPreset: (input: ImportPresetRequest) =>
      invoke(IPC_CHANNELS.importPreset, input) as Promise<PresetSnapshot>,
    exportPreset: (input: ExportPresetRequest) =>
      invoke(IPC_CHANNELS.exportPreset, input) as Promise<PresetExportFile>,
    getSkillSnapshot: () =>
      invoke(IPC_CHANNELS.getSkillSnapshot) as Promise<SkillSnapshot>,
    createSkill: (input: CreateSkillRequest) =>
      invoke(IPC_CHANNELS.createSkill, input) as Promise<SkillSnapshot>,
    updateSkill: (input: UpdateSkillRequest) =>
      invoke(IPC_CHANNELS.updateSkill, input) as Promise<SkillSnapshot>,
    deleteSkill: (input: DeleteSkillRequest) =>
      invoke(IPC_CHANNELS.deleteSkill, input) as Promise<SkillSnapshot>,
    restoreSkill: (input: RestoreSkillRequest) =>
      invoke(IPC_CHANNELS.restoreSkill, input) as Promise<SkillSnapshot>,
    importSkill: (input: ImportSkillRequest) =>
      invoke(IPC_CHANNELS.importSkill, input) as Promise<SkillSnapshot>,
    exportSkill: (input: ExportSkillRequest) =>
      invoke(IPC_CHANNELS.exportSkill, input) as Promise<SkillExportFile>,
    getWhiteNoiseSnapshot: () =>
      invoke(IPC_CHANNELS.getWhiteNoiseSnapshot) as Promise<WhiteNoiseSnapshot>,
    importWhiteNoiseFiles: (input: ImportWhiteNoiseFilesRequest) =>
      invoke(IPC_CHANNELS.importWhiteNoiseFiles, input) as Promise<WhiteNoiseImportResult>,
    deleteWhiteNoiseTrack: (input: DeleteWhiteNoiseTrackRequest) =>
      invoke(IPC_CHANNELS.deleteWhiteNoiseTrack, input) as Promise<WhiteNoiseSnapshot>,
    readWhiteNoiseAudio: (input: ReadWhiteNoiseAudioRequest) =>
      invoke(IPC_CHANNELS.readWhiteNoiseAudio, input) as Promise<WhiteNoiseAudioContent>,
    listArtifacts: (input: ArtifactScopeRequest) =>
      invoke(IPC_CHANNELS.listArtifacts, input) as Promise<ArtifactSnapshot>,
    saveArtifact: (input: SaveArtifactRequest) =>
      invoke(IPC_CHANNELS.saveArtifact, input) as Promise<SaveArtifactResult>,
    readArtifact: (input: ArtifactFileRequest) =>
      invoke(IPC_CHANNELS.readArtifact, input) as Promise<ArtifactContent>,
    openArtifact: (input: ArtifactFileRequest) =>
      invoke(IPC_CHANNELS.openArtifact, input) as Promise<void>,
    exportArtifact: (input: ExportArtifactRequest) =>
      invoke(IPC_CHANNELS.exportArtifact, input) as Promise<ExportArtifactResult>,
    getWorkspaceFiles: (input: WorkspaceFilesScopeRequest) =>
      invoke(IPC_CHANNELS.getWorkspaceFiles, input) as Promise<WorkspaceFilesSnapshot>,
    readWorkspaceFile: (input: ReadWorkspaceFileRequest) =>
      invoke(IPC_CHANNELS.readWorkspaceFile, input) as Promise<WorkspaceFileContent>,
    watchWorkspaceFiles: (input: WorkspaceFilesScopeRequest) =>
      invoke(IPC_CHANNELS.watchWorkspaceFiles, input) as Promise<WorkspaceFilesSnapshot>,
    unwatchWorkspaceFiles: (input: WorkspaceFilesScopeRequest) =>
      invoke(IPC_CHANNELS.unwatchWorkspaceFiles, input) as Promise<void>,
    readMarkdownFile: (input: ReadMarkdownFileRequest) =>
      invoke(IPC_CHANNELS.readMarkdownFile, input) as Promise<MarkdownEditorFile>,
    createMarkdownFile: (input: CreateMarkdownFileRequest) =>
      invoke(IPC_CHANNELS.createMarkdownFile, input) as Promise<MarkdownEditorFile>,
    saveMarkdownFile: (input: SaveMarkdownFileRequest) =>
      invoke(IPC_CHANNELS.saveMarkdownFile, input) as Promise<MarkdownEditorFile>,
    getDailyInspiration: () =>
      invoke(IPC_CHANNELS.getDailyInspiration) as Promise<InspirationResponse>,
    refreshDailyInspiration: () =>
      invoke(IPC_CHANNELS.refreshDailyInspiration) as Promise<InspirationResponse>,
    cancelInspirationGeneration: () =>
      invoke(IPC_CHANNELS.cancelInspirationGeneration) as Promise<void>,
    enterHomePreset: (input: EnterHomePresetRequest) =>
      invoke(IPC_CHANNELS.enterHomePreset, input) as Promise<EnterHomePresetResult>,
    getDataManagementInfo: () =>
      invoke(IPC_CHANNELS.getDataManagementInfo) as Promise<DataManagementInfo>,
    openDataFolder: (input: OpenDataFolderRequest) =>
      invoke(IPC_CHANNELS.openDataFolder, input) as Promise<void>,
    exportDataBackup: () =>
      invoke(IPC_CHANNELS.exportDataBackup) as Promise<ExportDataBackupResult>,
    resetData: () => invoke(IPC_CHANNELS.resetData) as Promise<Snapshot>,
    onAppCloseRequest: (listener: () => void) => subscribeAppCloseRequest(listener),
    onChatStream: (listener: (event: ChatStreamEvent) => void) =>
      subscribeChatStream(listener),
    onWorkspaceFilesChanged: (listener: (event: WorkspaceFilesChangedEvent) => void) =>
      subscribeWorkspaceFilesChanged(listener)
  };
}
