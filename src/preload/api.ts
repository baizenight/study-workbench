import type { Snapshot } from '../shared/domain';
import type { TimerSnapshot } from '../shared/timer';
import {
  IPC_CHANNELS,
  type AddSubjectRequest,
  type CommitTimerRecordsRequest,
  type CreateWorkspaceRequest,
  type DeleteSubjectRequest,
  type DeleteWorkspaceRequest,
  type RenameSubjectRequest,
  type RenameWorkspaceRequest,
  type SaveTimerSessionRequest,
  type SelectWorkspaceRequest,
  type SetActiveModeRequest,
  type SetThemeRequest,
  type UpdateTimerSettingsRequest,
  type WorkbenchApi
} from '../shared/contract';

export type InvokeFn = (channel: string, payload?: unknown) => Promise<unknown>;
export type SubscribeAppCloseRequestFn = (listener: () => void) => () => void;

/** 非 Electron 环境（如测试 harness）下的空订阅实现。 */
const noopSubscribeAppCloseRequest: SubscribeAppCloseRequestFn = () => () => undefined;

/**
 * 构造 preload 暴露的 typed API。测试中注入假的 invoke，即可在不启动 Electron 的情况下
 * 验证渲染进程 → 通道 → 主进程存储的完整链路。
 */
export function createWorkbenchApi(
  invoke: InvokeFn,
  subscribeAppCloseRequest: SubscribeAppCloseRequestFn = noopSubscribeAppCloseRequest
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
    onAppCloseRequest: (listener: () => void) => subscribeAppCloseRequest(listener)
  };
}
