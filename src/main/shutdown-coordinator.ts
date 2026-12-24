import type { BeforeQuitEventLike } from './quit-coordinator';
import { createQuitCoordinator } from './quit-coordinator';
import {
  createShutdownCoordinator,
  type ShutdownCoordinator,
  type ShutdownTask
} from './shutdown';
import { createCloseHandshake, type CloseHandshake } from './timer-close';

export interface AppLifecycle {
  on(event: 'before-quit', listener: (event: BeforeQuitEventLike) => void): unknown;
  on(event: 'window-all-closed', listener: () => void): unknown;
  quit(): void;
}

export interface WindowCloseEventLike {
  preventDefault(): void;
}

export interface WindowCloseAttachmentOptions {
  sendCloseRequest(): void;
  pauseStore(signal?: AbortSignal): Promise<void>;
  destroyWindow(): void;
  timeoutMs?: number;
  pauseStoreTimeoutMs?: number;
  leaseTimeoutMs?: number;
}

export interface AppShutdownCoordinatorOptions {
  app: AppLifecycle;
  /** 默认使用内部创建的 ShutdownCoordinator；测试或主进程可注入共享实例。 */
  shutdown?: ShutdownCoordinator;
  platform?: NodeJS.Platform | string;
  onError?: (error: unknown) => void;
  /** 关窗握手兜底等待时间默认值，可被 attachWindow 单独覆盖。 */
  timeoutMs?: number;
  /** 兜底暂停 store 的独立短超时默认值，可被 attachWindow 单独覆盖。 */
  pauseStoreTimeoutMs?: number;
  /** hold 租约有效期默认值，可被 attachWindow 单独覆盖。 */
  leaseTimeoutMs?: number;
}

export interface WindowCloseAttachment {
  /** 窗口销毁后释放活动握手引用与定时器（仅释放本窗口对应的那个握手）。 */
  release(): void;
  /** 渲染进程丢失/无响应时按当前窗口握手立即恢复关闭。 */
  recover(): void;
}

export interface AppShutdownCoordinator {
  register(task: ShutdownTask): () => void;
  run(): Promise<void>;
  handleBeforeQuit(event: BeforeQuitEventLike): void;
  isQuitAllowed(): boolean;
  /** 将某个窗口的关窗握手注册为当前活动窗口，并返回仅释放该窗口的句柄。 */
  attachWindow(options: WindowCloseAttachmentOptions): WindowCloseAttachment;
  /** 窗口 close 事件入口：阻止默认关闭并启动一次握手。 */
  handleWindowClose(event: WindowCloseEventLike): void;
  /** 渲染层确认已暂停落盘后销毁活动窗口。 */
  confirmActiveWindowClose(): void;
  /** 渲染层需要等待用户决定未保存修改时暂停兜底关窗。 */
  holdActiveWindowClose(): void;
  /** 用户取消关闭时取消本次握手并保留窗口。 */
  cancelActiveWindowClose(): void;
  /** 渲染进程丢失/无响应时恢复关闭：活动握手立即走有界兜底销毁。 */
  recoverActiveWindowClose(): void;
}

/**
 * 主进程退出/关窗的唯一接线层：
 * - 只注册一个 `before-quit` 与一个 `window-all-closed` 监听；
 * - 复用 ShutdownCoordinator / QuitCoordinator 的单次执行、超时隔离与错误兜底语义；
 * - 统一托管当前窗口的关窗握手，供窗口 close 事件与渲染层确认共用。
 */
export function createAppShutdownCoordinator(
  options: AppShutdownCoordinatorOptions
): AppShutdownCoordinator {
  const shutdown = options.shutdown ?? createShutdownCoordinator();
  const quitCoordinator = createQuitCoordinator({
    runShutdown: () => shutdown.run(),
    quit: () => options.app.quit(),
    onError: options.onError
  });
  const platform = options.platform ?? process.platform;
  let activeHandshake: CloseHandshake | null = null;

  options.app.on('before-quit', (event) => {
    quitCoordinator.handleBeforeQuit(event);
  });
  options.app.on('window-all-closed', () => {
    if (platform !== 'darwin' || quitCoordinator.isQuitAllowed()) {
      options.app.quit();
    }
  });

  return {
    register(task: ShutdownTask): () => void {
      return shutdown.register(task);
    },
    run(): Promise<void> {
      return shutdown.run();
    },
    handleBeforeQuit(event: BeforeQuitEventLike): void {
      quitCoordinator.handleBeforeQuit(event);
    },
    isQuitAllowed(): boolean {
      return quitCoordinator.isQuitAllowed();
    },
    attachWindow(attachment: WindowCloseAttachmentOptions): WindowCloseAttachment {
      const handshake = createCloseHandshake({
        sendCloseRequest: attachment.sendCloseRequest,
        pauseStore: attachment.pauseStore,
        destroyWindow: attachment.destroyWindow,
        ...(attachment.timeoutMs !== undefined
          ? { timeoutMs: attachment.timeoutMs }
          : options.timeoutMs !== undefined
            ? { timeoutMs: options.timeoutMs }
            : {}),
        ...(attachment.pauseStoreTimeoutMs !== undefined
          ? { pauseStoreTimeoutMs: attachment.pauseStoreTimeoutMs }
          : options.pauseStoreTimeoutMs !== undefined
            ? { pauseStoreTimeoutMs: options.pauseStoreTimeoutMs }
            : {}),
        ...(attachment.leaseTimeoutMs !== undefined
          ? { leaseTimeoutMs: attachment.leaseTimeoutMs }
          : options.leaseTimeoutMs !== undefined
            ? { leaseTimeoutMs: options.leaseTimeoutMs }
            : {})
      });
      activeHandshake = handshake;
      return {
        release(): void {
          if (activeHandshake === handshake) {
            activeHandshake = null;
          }
          handshake.dispose();
        },
        recover(): void {
          handshake.recover();
        }
      };
    },
    handleWindowClose(event: WindowCloseEventLike): void {
      event.preventDefault();
      activeHandshake?.begin();
    },
    confirmActiveWindowClose(): void {
      activeHandshake?.confirm();
    },
    holdActiveWindowClose(): void {
      activeHandshake?.hold();
    },
    cancelActiveWindowClose(): void {
      activeHandshake?.cancel();
    },
    recoverActiveWindowClose(): void {
      activeHandshake?.recover();
    }
  };
}
