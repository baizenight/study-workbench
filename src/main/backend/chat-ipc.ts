import type { ChatStreamEvent } from '../../shared/chat';
import { IPC_CHANNELS } from '../../shared/contract';
import type { ChatService } from './chat-service';
import type { IpcMainLike } from './ipc';

export interface RegisterChatIpcOptions {
  /** 只接受来自可信主帧的调用；渲染进程内的子帧无权访问对话通道。 */
  isTrustedSender: (event: unknown) => boolean;
  /** 把流式增量与消息终态推送到固定主进程→渲染层事件通道。 */
  sendEvent: (event: ChatStreamEvent) => void;
}

/**
 * 把 ChatService 暴露为固定的对话 IPC 通道，并把流事件出口接到 sendEvent。
 * 输入在 ChatService 内做运行时校验，渲染进程不能绕过领域规则。
 */
export function registerChatIpc(
  ipcMain: IpcMainLike,
  service: ChatService,
  options: RegisterChatIpcOptions
): void {
  service.setEventSink(options.sendEvent);

  const handle = (channel: string, listener: (event: unknown, ...args: unknown[]) => unknown): void => {
    ipcMain.handle(channel, (event, ...args) => {
      if (!options.isTrustedSender(event)) {
        throw new Error('拒绝来自不受信任来源的请求');
      }
      return listener(event, ...args);
    });
  };

  handle(IPC_CHANNELS.getChatSnapshot, (_event, input) => service.getSnapshot(input));
  handle(IPC_CHANNELS.createChatThread, (_event, input) => service.createThread(input));
  handle(IPC_CHANNELS.renameChatThread, (_event, input) => service.renameThread(input));
  handle(IPC_CHANNELS.deleteChatThread, (_event, input) => service.deleteThread(input));
  handle(IPC_CHANNELS.selectChatThread, (_event, input) => service.selectThread(input));
  handle(IPC_CHANNELS.selectChatModel, (_event, input) => service.selectModel(input));
  handle(IPC_CHANNELS.sendChatMessage, (_event, input) => service.sendMessage(input));
  handle(IPC_CHANNELS.stopChatMessage, (_event, input) => service.stopMessage(input));
  handle(IPC_CHANNELS.retryChatMessage, (_event, input) => service.retryMessage(input));
  handle(IPC_CHANNELS.selectChatPreset, (_event, input) => service.selectPreset(input));
}
