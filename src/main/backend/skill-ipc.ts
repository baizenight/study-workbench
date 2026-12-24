import { IPC_CHANNELS } from '../../shared/contract';
import type { IpcMainLike } from './ipc';
import type { SkillStore } from './skill-store';

export interface RegisterSkillIpcOptions {
  /** 只接受来自可信主帧的调用；渲染进程内的子帧无权访问技巧通道。 */
  isTrustedSender: (event: unknown) => boolean;
}

/**
 * 把 SkillStore 暴露为固定的技巧 IPC 通道；导入只接受文件内容字符串，
 * 不暴露任意脚本/代码执行或文件系统路径，渲染进程不能绕过领域校验。
 */
export function registerSkillIpc(
  ipcMain: IpcMainLike,
  store: SkillStore,
  options: RegisterSkillIpcOptions
): void {
  const handle = (channel: string, listener: (event: unknown, ...args: unknown[]) => unknown): void => {
    ipcMain.handle(channel, (event, ...args) => {
      if (!options.isTrustedSender(event)) {
        throw new Error('拒绝来自不受信任来源的请求');
      }
      return listener(event, ...args);
    });
  };

  handle(IPC_CHANNELS.getSkillSnapshot, () => store.getSnapshot());
  handle(IPC_CHANNELS.createSkill, (_event, input) => store.createSkill(input));
  handle(IPC_CHANNELS.updateSkill, (_event, input) => store.updateSkill(input));
  handle(IPC_CHANNELS.deleteSkill, (_event, input) => store.deleteSkill(input));
  handle(IPC_CHANNELS.restoreSkill, (_event, input) => store.restoreSkill(input));
  handle(IPC_CHANNELS.importSkill, (_event, input) => store.importSkill(input));
  handle(IPC_CHANNELS.exportSkill, (_event, input) => store.exportSkill(input));
}
