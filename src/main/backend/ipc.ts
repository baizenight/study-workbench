import { IPC_CHANNELS } from '../../shared/contract';
import { isAllowedNavigation, type NavigationPolicy } from '../window-options';
import type { WorkbenchStore } from './workbench-store';

export interface IpcMainLike {
  handle(channel: string, listener: (event: unknown, ...args: unknown[]) => unknown): void;
}

export interface RegisterWorkbenchIpcOptions {
  /** 只接受来自可信主帧的调用；渲染进程内的子帧（如后续的 HTML 预览）无权访问工作台通道。 */
  isTrustedSender: (event: unknown) => boolean;
}

/**
 * 只信任主窗口主帧，且该帧地址必须通过导航白名单（开发为 Vite 同源，生产为本地入口文件）。
 */
export function createIpcSenderGuard(policy: NavigationPolicy): (event: unknown) => boolean {
  return (event) => {
    if (typeof event !== 'object' || event === null) return false;
    const frame = (event as { senderFrame?: { url?: unknown; parent?: unknown } | null }).senderFrame;
    if (!frame || typeof frame.url !== 'string' || frame.parent) return false;
    return isAllowedNavigation(frame.url, policy);
  };
}

/**
 * 把 WorkbenchStore 的口径暴露为固定 IPC 通道；不提供任何路径参数或通用文件读取能力。
 * 输入在存储层做运行时校验，渲染进程不能绕过领域规则。
 */
export function registerWorkbenchIpc(
  ipcMain: IpcMainLike,
  store: WorkbenchStore,
  options: RegisterWorkbenchIpcOptions
): void {
  const handle = (channel: string, listener: (event: unknown, ...args: unknown[]) => unknown): void => {
    ipcMain.handle(channel, (event, ...args) => {
      if (!options.isTrustedSender(event)) {
        throw new Error('拒绝来自不受信任来源的请求');
      }
      return listener(event, ...args);
    });
  };

  handle(IPC_CHANNELS.getSnapshot, () => store.getSnapshot());
  handle(IPC_CHANNELS.createWorkspace, (_event, input) => store.createWorkspace(input));
  handle(IPC_CHANNELS.renameWorkspace, (_event, input) => store.renameWorkspace(input));
  handle(IPC_CHANNELS.deleteWorkspace, (_event, input) => store.deleteWorkspace(input));
  handle(IPC_CHANNELS.selectWorkspace, (_event, input) => store.selectWorkspace(input));
  handle(IPC_CHANNELS.setActiveMode, (_event, input) => store.setActiveMode(input));
  handle(IPC_CHANNELS.setTheme, (_event, input) => store.setTheme(input));
  handle(IPC_CHANNELS.getProfileAvatar, () => store.getProfileAvatar());
  handle(IPC_CHANNELS.updateProfile, (_event, input) => store.updateProfile(input));
  handle(IPC_CHANNELS.setProfileAvatar, (_event, input) => store.setProfileAvatar(input));
  handle(IPC_CHANNELS.createModelConfig, (_event, input) => store.createModelConfig(input));
  handle(IPC_CHANNELS.updateModelConfig, (_event, input) => store.updateModelConfig(input));
  handle(IPC_CHANNELS.deleteModelConfig, (_event, input) => store.deleteModelConfig(input));
  handle(IPC_CHANNELS.setDefaultModel, (_event, input) => store.setDefaultModel(input));
  handle(IPC_CHANNELS.testModelConnection, (_event, input) => store.testModelConnection(input));
  handle(IPC_CHANNELS.getTodos, () => store.getTodos());
  handle(IPC_CHANNELS.createTodo, (_event, input) => store.createTodo(input));
  handle(IPC_CHANNELS.updateTodo, (_event, input) => store.updateTodo(input));
  handle(IPC_CHANNELS.setTodoCompleted, (_event, input) => store.setTodoCompleted(input));
  handle(IPC_CHANNELS.deleteTodo, (_event, input) => store.deleteTodo(input));
}
