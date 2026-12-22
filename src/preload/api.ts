import type { Snapshot } from '../shared/domain';
import type { TodoSnapshot } from '../shared/todo';
import {
  IPC_CHANNELS,
  WINDOW_CONTROL_CHANNELS,
  type CreateTodoRequest,
  type CreateWorkspaceRequest,
  type DeleteTodoRequest,
  type DeleteWorkspaceRequest,
  type ImportLibraryFilesRequest,
  type LibraryEntryRequest,
  type LibraryScopeRequest,
  type RenameLibraryEntryRequest,
  type RenameWorkspaceRequest,
  type SelectWorkspaceRequest,
  type SetActiveModeRequest,
  type SetThemeRequest,
  type SetTodoCompletedRequest,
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

export type InvokeFn = (channel: string, payload?: unknown) => Promise<unknown>;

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
    getTodos: () => invoke(IPC_CHANNELS.getTodos) as Promise<TodoSnapshot>,
    createTodo: (input: CreateTodoRequest) => invoke(IPC_CHANNELS.createTodo, input) as Promise<TodoSnapshot>,
    updateTodo: (input: UpdateTodoRequest) => invoke(IPC_CHANNELS.updateTodo, input) as Promise<TodoSnapshot>,
    setTodoCompleted: (input: SetTodoCompletedRequest) =>
      invoke(IPC_CHANNELS.setTodoCompleted, input) as Promise<TodoSnapshot>,
    deleteTodo: (input: DeleteTodoRequest) => invoke(IPC_CHANNELS.deleteTodo, input) as Promise<TodoSnapshot>,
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
      invoke(IPC_CHANNELS.revealLibrarySource, input) as Promise<void>
  };
}
