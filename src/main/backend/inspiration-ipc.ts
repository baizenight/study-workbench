import { IPC_CHANNELS } from '../../shared/contract';
import type { IpcMainLike } from './ipc';
import type { InspirationService } from './inspiration-service';

export interface RegisterInspirationIpcOptions {
  /** 只接受来自可信主帧的调用；渲染进程内的子帧无权访问每日灵感通道。 */
  isTrustedSender: (event: unknown) => boolean;
}

/** 暴露每日灵感读取、手动换一批与取消生成三个固定通道。 */
export function registerInspirationIpc(
  ipcMain: IpcMainLike,
  service: InspirationService,
  options: RegisterInspirationIpcOptions
): void {
  const handle = (
    channel: string,
    listener: (event: unknown, ...args: unknown[]) => unknown
  ): void => {
    ipcMain.handle(channel, (event, ...args) => {
      if (!options.isTrustedSender(event)) {
        throw new Error('拒绝来自不受信任来源的请求');
      }
      return listener(event, ...args);
    });
  };

  handle(IPC_CHANNELS.getDailyInspiration, () => service.getDailyInspiration());
  handle(IPC_CHANNELS.refreshDailyInspiration, () => service.refreshDailyInspiration());
  handle(IPC_CHANNELS.cancelInspirationGeneration, () => service.cancelGeneration());
}
