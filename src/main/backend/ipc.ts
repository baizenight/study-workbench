import { BOOT_THEME_CHANNEL, IPC_CHANNELS } from '../../shared/contract';
import type { Snapshot, Theme } from '../../shared/domain';
import { isAllowedNavigation, WINDOW_BACKGROUND_BY_THEME, type NavigationPolicy } from '../window-options';
import type { WorkbenchStore } from './workbench-store';

export interface IpcMainLike {
  handle(channel: string, listener: (event: unknown, ...args: unknown[]) => unknown): void;
}

export interface WorkbenchShellLike {
  openPath(filePath: string): Promise<string>;
  showItemInFolder(filePath: string): void;
}

export interface IpcMainEventLike {
  on(channel: string, listener: (event: { returnValue?: unknown }) => void): void;
}

export interface RegisterBootThemeIpcOptions {
  /** 只接受来自可信主帧的同步主题查询。 */
  isTrustedSender: (event: unknown) => boolean;
}

/**
 * 允许 preload 在首帧绘制前同步读取当前持久化主题；不可信来源不会拿到主题值。
 * 使用独立通道，不加入 IPC_CHANNELS，避免改变 window.workbench 的方法集合。
 */
export function registerBootThemeIpc(
  ipcMain: IpcMainEventLike,
  getTheme: () => Theme,
  options: RegisterBootThemeIpcOptions
): void {
  ipcMain.on(BOOT_THEME_CHANNEL, (event) => {
    if (!options.isTrustedSender(event)) {
      event.returnValue = undefined;
      return;
    }
    event.returnValue = getTheme();
  });
}

export interface RegisterWorkbenchIpcOptions {
  /** 只接受来自可信主帧的调用；渲染进程内的子帧（如后续的 HTML 预览）无权访问工作台通道。 */
  isTrustedSender: (event: unknown) => boolean;
  /** 系统文件操作（用默认应用打开 / 在资源管理器中定位）；路径始终由后端从资料库解析。 */
  shell?: WorkbenchShellLike;
  /** 每个成功返回 Snapshot 的通道完成后调用（失败与待办通道不调用）。 */
  onSnapshot?: (snapshot: Snapshot) => void;
}

/** 同步原生窗口底色所需的最小 BrowserWindow 口径，便于在无 Electron 环境单测。 */
export interface WindowBackgroundTarget {
  isDestroyed(): boolean;
  setBackgroundColor(color: string): void;
}

/**
 * 运行期主题切换后同步现有 BrowserWindow 的原生底色，避免窗口背景与渲染层主题不一致。
 * 窗口不存在或已销毁时安全跳过。
 */
export function createWindowBackgroundSync(
  getWindow: () => WindowBackgroundTarget | null
): (snapshot: Snapshot) => void {
  return (snapshot) => {
    const window = getWindow();
    if (!window || window.isDestroyed()) return;
    window.setBackgroundColor(WINDOW_BACKGROUND_BY_THEME[snapshot.settings.theme]);
  };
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

function requireShell(options: RegisterWorkbenchIpcOptions): WorkbenchShellLike {
  if (!options.shell) throw new Error('系统文件操作不可用');
  return options.shell;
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

  const handleSnapshot = (
    channel: string,
    listener: (event: unknown, ...args: unknown[]) => Promise<Snapshot>
  ): void => {
    handle(channel, async (event, ...args) => {
      const snapshot = await listener(event, ...args);
      options.onSnapshot?.(snapshot);
      return snapshot;
    });
  };

  handleSnapshot(IPC_CHANNELS.getSnapshot, () => store.getSnapshot());
  handleSnapshot(IPC_CHANNELS.createWorkspace, (_event, input) => store.createWorkspace(input));
  handleSnapshot(IPC_CHANNELS.renameWorkspace, (_event, input) => store.renameWorkspace(input));
  handleSnapshot(IPC_CHANNELS.deleteWorkspace, (_event, input) => store.deleteWorkspace(input));
  handleSnapshot(IPC_CHANNELS.selectWorkspace, (_event, input) => store.selectWorkspace(input));
  handleSnapshot(IPC_CHANNELS.setActiveMode, (_event, input) => store.setActiveMode(input));
  handleSnapshot(IPC_CHANNELS.setTheme, (_event, input) => store.setTheme(input));
  handle(IPC_CHANNELS.getProfileAvatar, () => store.getProfileAvatar());
  handleSnapshot(IPC_CHANNELS.updateProfile, (_event, input) => store.updateProfile(input));
  handleSnapshot(IPC_CHANNELS.setProfileAvatar, (_event, input) => store.setProfileAvatar(input));
  handleSnapshot(IPC_CHANNELS.createModelConfig, (_event, input) => store.createModelConfig(input));
  handleSnapshot(IPC_CHANNELS.updateModelConfig, (_event, input) => store.updateModelConfig(input));
  handleSnapshot(IPC_CHANNELS.deleteModelConfig, (_event, input) => store.deleteModelConfig(input));
  handleSnapshot(IPC_CHANNELS.setDefaultModel, (_event, input) => store.setDefaultModel(input));
  handle(IPC_CHANNELS.testModelConnection, (_event, input) => store.testModelConnection(input));
  handle(IPC_CHANNELS.getTodos, () => store.getTodos());
  handle(IPC_CHANNELS.createTodo, (_event, input) => store.createTodo(input));
  handle(IPC_CHANNELS.updateTodo, (_event, input) => store.updateTodo(input));
  handle(IPC_CHANNELS.setTodoCompleted, (_event, input) => store.setTodoCompleted(input));
  handle(IPC_CHANNELS.deleteTodo, (_event, input) => store.deleteTodo(input));
  handle(IPC_CHANNELS.getLibrary, (_event, input) => store.getLibrary(input));
  handle(IPC_CHANNELS.importLibraryFiles, (_event, input) => store.importLibraryFiles(input));
  handle(IPC_CHANNELS.renameLibraryEntry, (_event, input) => store.renameLibraryEntry(input));
  handle(IPC_CHANNELS.deleteLibraryEntry, (_event, input) => store.deleteLibraryEntry(input));
  handle(IPC_CHANNELS.retryLibraryDigest, (_event, input) => store.retryLibraryDigest(input));
  handle(IPC_CHANNELS.readLibrarySource, (_event, input) => store.readLibrarySource(input));
  handle(IPC_CHANNELS.readLibraryDigest, (_event, input) => store.readLibraryDigest(input));
  handle(IPC_CHANNELS.readLibraryIndex, (_event, input) => store.readLibraryIndex(input));
  handle(IPC_CHANNELS.openLibrarySource, async (_event, input) => {
    const shell = requireShell(options);
    const sourcePath = await store.resolveLibrarySourcePath(input);
    const failure = await shell.openPath(sourcePath);
    if (failure) throw new Error(`无法用系统默认应用打开该文件：${failure}`);
  });
  handle(IPC_CHANNELS.revealLibrarySource, async (_event, input) => {
    const shell = requireShell(options);
    const sourcePath = await store.resolveLibrarySourcePath(input);
    shell.showItemInFolder(sourcePath);
  });
}
