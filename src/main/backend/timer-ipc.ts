import {
  IPC_CHANNELS,
  type AddSubjectRequest,
  type CommitTimerRecordsRequest,
  type DeleteSubjectRequest,
  type RenameSubjectRequest,
  type SaveTimerSessionRequest,
  type UpdateTimerSettingsRequest
} from '../../shared/contract';
import type { IpcMainLike } from './ipc';
import type { TimerStore } from './timer-store';

export interface RegisterTimerIpcOptions {
  /** 只接受来自可信主帧的调用；渲染进程内的子帧无权访问计时通道。 */
  isTrustedSender: (event: unknown) => boolean;
  /** 渲染层完成关窗前暂停落盘后确认；主进程据此销毁主窗口。 */
  onAppCloseConfirmed?: () => void;
  /** 渲染层需要等待用户确认未保存修改时暂停兜底关窗定时器。 */
  onAppCloseHeld?: () => void;
  /** 用户取消关闭时取消本次关窗握手。 */
  onAppCloseCancelled?: () => void;
}

/**
 * 把 TimerStore 的口径暴露为固定 IPC 通道；输入在存储层做运行时校验，渲染进程不能绕过领域规则。
 */
export function registerTimerIpc(
  ipcMain: IpcMainLike,
  store: TimerStore,
  options: RegisterTimerIpcOptions
): void {
  const handle = (channel: string, listener: (event: unknown, ...args: unknown[]) => unknown): void => {
    ipcMain.handle(channel, (event, ...args) => {
      if (!options.isTrustedSender(event)) {
        throw new Error('拒绝来自不受信任来源的请求');
      }
      return listener(event, ...args);
    });
  };

  handle(IPC_CHANNELS.getTimerSnapshot, () => store.getTimerSnapshot());
  handle(IPC_CHANNELS.addSubject, (_event, input) => store.addSubject(input as AddSubjectRequest));
  handle(IPC_CHANNELS.renameSubject, (_event, input) => store.renameSubject(input as RenameSubjectRequest));
  handle(IPC_CHANNELS.deleteSubject, (_event, input) => store.deleteSubject(input as DeleteSubjectRequest));
  handle(IPC_CHANNELS.updateTimerSettings, (_event, input) =>
    store.updateTimerSettings(input as UpdateTimerSettingsRequest)
  );
  handle(IPC_CHANNELS.saveTimerSession, (_event, input) =>
    store.saveTimerSession(input as SaveTimerSessionRequest)
  );
  handle(IPC_CHANNELS.commitTimerRecords, (_event, input) =>
    store.commitTimerRecords(input as CommitTimerRecordsRequest)
  );
  handle(IPC_CHANNELS.confirmAppClose, () => {
    options.onAppCloseConfirmed?.();
  });
  handle(IPC_CHANNELS.holdAppClose, () => {
    options.onAppCloseHeld?.();
  });
  handle(IPC_CHANNELS.cancelAppClose, () => {
    options.onAppCloseCancelled?.();
  });
}
