import { IPC_CHANNELS } from '../../shared/contract';
import type { WorkspaceFilesChangedEvent } from '../../shared/workspace-files';
import type { IpcMainLike } from './ipc';
import type { WorkspaceFileService } from './workspace-files';

export interface RegisterWorkspaceFilesIpcOptions {
  /** 只接受来自可信主帧的调用；渲染进程内的子帧无权访问工作区文件通道。 */
  isTrustedSender: (event: unknown) => boolean;
  /** 把右侧栏工作区文件变化后的最新快照推送到固定主进程→渲染层事件通道。 */
  sendEvent?: (event: WorkspaceFilesChangedEvent) => void;
}

/**
 * 把 WorkspaceFileService 暴露为固定的工作区文件 IPC 通道，并接线事件出口。
 * 输入在 WorkspaceFileService 内做运行时校验，渲染进程不能绕过路径白名单。
 */
export function registerWorkspaceFilesIpc(
  ipcMain: IpcMainLike,
  service: Pick<
    WorkspaceFileService,
    | 'getSnapshot'
    | 'readFile'
    | 'watch'
    | 'unwatch'
    | 'setEventSink'
    | 'readMarkdownFile'
    | 'createMarkdownFile'
    | 'saveMarkdownFile'
  >,
  options: RegisterWorkspaceFilesIpcOptions
): void {
  service.setEventSink(options.sendEvent ?? null);

  const handle = (channel: string, listener: (event: unknown, ...args: unknown[]) => unknown): void => {
    ipcMain.handle(channel, (event, ...args) => {
      if (!options.isTrustedSender(event)) {
        throw new Error('拒绝来自不受信任来源的请求');
      }
      return listener(event, ...args);
    });
  };

  handle(IPC_CHANNELS.getWorkspaceFiles, (_event, input) => service.getSnapshot(input));
  handle(IPC_CHANNELS.readWorkspaceFile, (_event, input) => service.readFile(input));
  handle(IPC_CHANNELS.watchWorkspaceFiles, (_event, input) => service.watch(input));
  handle(IPC_CHANNELS.unwatchWorkspaceFiles, async (_event, input) => {
    await service.unwatch(input);
    return undefined;
  });
  handle(IPC_CHANNELS.readMarkdownFile, (_event, input) => service.readMarkdownFile(input));
  handle(IPC_CHANNELS.createMarkdownFile, (_event, input) => service.createMarkdownFile(input));
  handle(IPC_CHANNELS.saveMarkdownFile, (_event, input) => service.saveMarkdownFile(input));
}
