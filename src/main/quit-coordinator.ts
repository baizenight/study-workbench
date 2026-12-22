export interface BeforeQuitEventLike {
  preventDefault(): void;
}

export interface QuitCoordinatorOptions {
  runShutdown: () => Promise<void>;
  quit: () => void;
  onError?: (error: unknown) => void;
}

export interface QuitCoordinator {
  handleBeforeQuit(event: BeforeQuitEventLike): void;
  /** 协同器已完成退出清理并放行第二次 `app.quit()` 后为 true。 */
  isQuitAllowed(): boolean;
}

/**
 * 统一处理 Electron `before-quit`：首次触发阻止默认退出并执行一次清理，
 * 清理成功、失败或超时后都保底调用 `quit()`；重复触发不会重入清理。
 */
export function createQuitCoordinator(options: QuitCoordinatorOptions): QuitCoordinator {
  let shutdownStarted = false;
  let quitAllowed = false;

  const reportError = (error: unknown): void => {
    try {
      options.onError?.(error);
    } catch {
      // 错误上报回调自身抛错也不能阻断保底退出。
    }
  };

  const finish = (): void => {
    quitAllowed = true;
    try {
      options.quit();
    } catch (error) {
      reportError(error);
    }
  };

  return {
    isQuitAllowed(): boolean {
      return quitAllowed;
    },
    handleBeforeQuit(event: BeforeQuitEventLike): void {
      if (quitAllowed) return;
      event.preventDefault();
      if (shutdownStarted) return;
      shutdownStarted = true;

      let result: Promise<void>;
      try {
        result = Promise.resolve(options.runShutdown());
      } catch (error) {
        reportError(error);
        finish();
        return;
      }
      void result.catch(reportError).finally(finish);
    }
  };
}
