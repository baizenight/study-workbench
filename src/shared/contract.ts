import type { Mode, Snapshot, Theme } from './domain';
import type { ActiveTimerSession, TimerMode, TimerRecord, TimerSnapshot } from './timer';

export const IPC_CHANNELS = {
  getSnapshot: 'workbench:get-snapshot',
  createWorkspace: 'workbench:create-workspace',
  renameWorkspace: 'workbench:rename-workspace',
  deleteWorkspace: 'workbench:delete-workspace',
  selectWorkspace: 'workbench:select-workspace',
  setActiveMode: 'workbench:set-active-mode',
  setTheme: 'workbench:set-theme',
  getTimerSnapshot: 'timer:get-snapshot',
  addSubject: 'timer:add-subject',
  renameSubject: 'timer:rename-subject',
  deleteSubject: 'timer:delete-subject',
  updateTimerSettings: 'timer:update-settings',
  saveTimerSession: 'timer:save-session',
  commitTimerRecords: 'timer:commit-records',
  confirmAppClose: 'timer:confirm-close'
} as const;

/** 主进程 → 渲染进程（固定事件通道，不用于 invoke）；请求在关窗前暂停并落盘计时。 */
export const APP_CLOSE_REQUEST_EVENT = 'timer:app-close-request';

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
  getTimerSnapshot(): Promise<TimerSnapshot>;
  addSubject(input: AddSubjectRequest): Promise<TimerSnapshot>;
  renameSubject(input: RenameSubjectRequest): Promise<TimerSnapshot>;
  deleteSubject(input: DeleteSubjectRequest): Promise<TimerSnapshot>;
  updateTimerSettings(input: UpdateTimerSettingsRequest): Promise<TimerSnapshot>;
  saveTimerSession(input: SaveTimerSessionRequest): Promise<TimerSnapshot>;
  commitTimerRecords(input: CommitTimerRecordsRequest): Promise<TimerSnapshot>;
  /** 主进程关窗握手：渲染层完成暂停落盘后调用，主进程才销毁窗口。 */
  confirmAppClose(): Promise<void>;
  /**
   * 订阅主进程关窗请求事件（仅固定事件通道，不接受任意通道名）；返回取消订阅函数。
   * 非 Electron 环境（如测试 harness）下为空实现。
   */
  onAppCloseRequest(listener: () => void): () => void;
}
