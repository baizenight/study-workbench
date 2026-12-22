import type { Mode, Snapshot, Theme } from './domain';
import type {
  LibraryDigestContent,
  LibraryImportFile,
  LibraryImportResult,
  LibraryIndexContent,
  LibrarySnapshot,
  LibrarySourceContent
} from './library';
import type { DateKey, TodoSnapshot } from './todo';

export const IPC_CHANNELS = {
  getSnapshot: 'workbench:get-snapshot',
  createWorkspace: 'workbench:create-workspace',
  renameWorkspace: 'workbench:rename-workspace',
  deleteWorkspace: 'workbench:delete-workspace',
  selectWorkspace: 'workbench:select-workspace',
  setActiveMode: 'workbench:set-active-mode',
  setTheme: 'workbench:set-theme',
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
  revealLibrarySource: 'workbench:reveal-library-source'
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
