import { IPC_CHANNELS } from '../../shared/contract';
import type {
  DeleteWhiteNoiseTrackRequest,
  ImportWhiteNoiseFilesRequest,
  ReadWhiteNoiseAudioRequest
} from '../../shared/white-noise';
import type { IpcMainLike } from './ipc';
import type { WhiteNoiseStore } from './white-noise-store';

export interface RegisterWhiteNoiseIpcOptions {
  /** 只接受来自可信主帧的调用；渲染进程内的子帧无权访问白噪音通道。 */
  isTrustedSender: (event: unknown) => boolean;
}

/**
 * 把 WhiteNoiseStore 的口径暴露为固定 IPC 通道；输入在存储层做运行时校验，渲染进程不能绕过领域规则。
 */
export function registerWhiteNoiseIpc(
  ipcMain: IpcMainLike,
  store: WhiteNoiseStore,
  options: RegisterWhiteNoiseIpcOptions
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

  handle(IPC_CHANNELS.getWhiteNoiseSnapshot, () => store.getWhiteNoiseSnapshot());
  handle(IPC_CHANNELS.importWhiteNoiseFiles, (_event, input) =>
    store.importWhiteNoiseFiles(input as ImportWhiteNoiseFilesRequest)
  );
  handle(IPC_CHANNELS.deleteWhiteNoiseTrack, (_event, input) =>
    store.deleteWhiteNoiseTrack(input as DeleteWhiteNoiseTrackRequest)
  );
  handle(IPC_CHANNELS.readWhiteNoiseAudio, (_event, input) =>
    store.readWhiteNoiseAudio(input as ReadWhiteNoiseAudioRequest)
  );
}
