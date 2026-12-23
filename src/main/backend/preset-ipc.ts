import { IPC_CHANNELS } from '../../shared/contract';
import type { IpcMainLike } from './ipc';
import type { PresetStore } from './preset-store';

export interface RegisterPresetIpcOptions {
  /** 只接受来自可信主帧的调用；渲染进程内的子帧无权访问预设通道。 */
  isTrustedSender: (event: unknown) => boolean;
}

/**
 * 把 PresetStore 暴露为固定的预设 IPC 通道；导入只接受文件内容字符串，
 * 不暴露任意文件系统路径或读写能力，渲染进程不能绕过领域校验。
 */
export function registerPresetIpc(
  ipcMain: IpcMainLike,
  store: PresetStore,
  options: RegisterPresetIpcOptions
): void {
  const handle = (channel: string, listener: (event: unknown, ...args: unknown[]) => unknown): void => {
    ipcMain.handle(channel, (event, ...args) => {
      if (!options.isTrustedSender(event)) {
        throw new Error('拒绝来自不受信任来源的请求');
      }
      return listener(event, ...args);
    });
  };

  handle(IPC_CHANNELS.getPresetSnapshot, () => store.getSnapshot());
  handle(IPC_CHANNELS.createPreset, (_event, input) => store.createPreset(input));
  handle(IPC_CHANNELS.updatePreset, (_event, input) => store.updatePreset(input));
  handle(IPC_CHANNELS.copyPreset, (_event, input) => store.copyPreset(input));
  handle(IPC_CHANNELS.deletePreset, (_event, input) => store.deletePreset(input));
  handle(IPC_CHANNELS.restorePreset, (_event, input) => store.restorePreset(input));
  handle(IPC_CHANNELS.setPinnedPresets, (_event, input) => store.setPinnedPresets(input));
  handle(IPC_CHANNELS.importPreset, (_event, input) => store.importPreset(input));
  handle(IPC_CHANNELS.exportPreset, (_event, input) => store.exportPreset(input));
}
