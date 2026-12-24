import { IPC_CHANNELS } from '../../shared/contract';
import type { HomePresetEntryService } from './home-preset-entry';
import type { IpcMainLike } from './ipc';

export interface RegisterHomePresetIpcOptions {
  isTrustedSender: (event: unknown) => boolean;
}

export function registerHomePresetIpc(
  ipcMain: IpcMainLike,
  service: HomePresetEntryService,
  options: RegisterHomePresetIpcOptions
): void {
  const handle = (channel: string, listener: (event: unknown, payload: unknown) => unknown): void => {
    ipcMain.handle(channel, async (event, payload) => {
      if (!options.isTrustedSender(event)) {
        throw new Error('拒绝来自不受信任来源的请求');
      }
      return listener(event, payload);
    });
  };

  handle(IPC_CHANNELS.enterHomePreset, (_event, payload) => service.enterPreset(payload));
}
