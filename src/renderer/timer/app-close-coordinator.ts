import type { UnsavedCloseGuard } from '../unsaved-guard';

/** 渲染层在 hold 等待确认框期间续租的间隔（需明显小于主进程租约有效期）。 */
export const APP_CLOSE_HOLD_RENEW_INTERVAL_MS = 400;

/** 守卫放行后等待计时串行队列暂停落盘的上限；超时则取消握手并恢复窗口。 */
export const APP_CLOSE_PAUSE_TIMEOUT_MS = 1200;

/** cancelAppClose IPC 失败时的重试次数，避免一次瞬时失败造成主/渲染状态脱节。 */
export const APP_CLOSE_CANCEL_ATTEMPTS = 3;

export interface AppCloseCoordinatorOptions {
  getGuard(): UnsavedCloseGuard | undefined;
  /** 串行执行计时暂停落盘（在计时队列内执行）；`isActive` 用于取消/超时后跳过已排队的过期任务。 */
  pauseTimer(isActive: () => boolean): Promise<void>;
  holdAppClose(): Promise<void>;
  cancelAppClose(): Promise<void>;
  confirmAppClose(): Promise<void>;
  /** closing 变化时通知计时器停止/恢复 tick。 */
  onClosingChange(closing: boolean): void;
  onError(message: string): void;
  onPauseError(error: unknown): void;
  holdRenewIntervalMs?: number;
  pauseTimeoutMs?: number;
  cancelAttempts?: number;
}

export interface AppCloseCoordinator {
  /** 收到主进程关窗请求：立即停 tick/hold/询问守卫，全部等待与耗时操作不阻塞主线程或计时队列。 */
  handleCloseRequest(): void;
  /** 组件卸载时清理续租与超时定时器，并使挂起流程失效。 */
  dispose(): void;
}

type CoordinatorState = 'idle' | 'active' | 'done';

type PauseOutcome =
  | { kind: 'ok' }
  | { kind: 'error'; error: unknown }
  | { kind: 'timeout' };

function invoke(action: () => Promise<void>): Promise<void> {
  try {
    return Promise.resolve(action());
  } catch (error) {
    return Promise.reject(error);
  }
}

/**
 * 主进程关窗握手在渲染层的协调状态机：
 * - 与计时串行队列解耦：hold 与未保存确认框询问在收到请求后立即发起，
 *   不等待队列中挂起的写盘/心跳；
 * - hold 期间按固定间隔续租主进程租约，守卫放行后才把计时暂停落盘排入串行队列；
 * - 计时队列有界超时、hold/保存/确认/取消失败都有明确恢复路径；
 * - cancel IPC 失败会重试，全部失败则停止续租交由主进程租约兜底回收，不留下半开握手。
 */
export function createAppCloseCoordinator(options: AppCloseCoordinatorOptions): AppCloseCoordinator {
  const renewIntervalMs = options.holdRenewIntervalMs ?? APP_CLOSE_HOLD_RENEW_INTERVAL_MS;
  const pauseTimeoutMs = options.pauseTimeoutMs ?? APP_CLOSE_PAUSE_TIMEOUT_MS;
  const cancelAttempts = Math.max(1, options.cancelAttempts ?? APP_CLOSE_CANCEL_ATTEMPTS);

  let state: CoordinatorState = 'idle';
  let epoch = 0;
  let closing = false;
  let disposed = false;
  let renewTimer: ReturnType<typeof setInterval> | null = null;
  let pauseTimeoutTimer: ReturnType<typeof setTimeout> | null = null;

  const setClosing = (next: boolean): void => {
    if (closing === next) return;
    closing = next;
    options.onClosingChange(next);
  };

  const stopRenew = (): void => {
    if (renewTimer !== null) {
      clearInterval(renewTimer);
      renewTimer = null;
    }
  };

  const stopPauseTimeout = (): void => {
    if (pauseTimeoutTimer !== null) {
      clearTimeout(pauseTimeoutTimer);
      pauseTimeoutTimer = null;
    }
  };

  const isCurrent = (token: number): boolean =>
    !disposed && state === 'active' && epoch === token;

  const startRenew = (token: number): void => {
    stopRenew();
    const timer = setInterval(() => {
      if (!isCurrent(token)) {
        stopRenew();
        return;
      }
      void invoke(options.holdAppClose).catch(() => undefined);
    }, renewIntervalMs) as unknown as { unref?: () => void };
    timer.unref?.();
    renewTimer = timer as unknown as ReturnType<typeof setInterval>;
  };

  const cancelWithRetry = async (): Promise<boolean> => {
    for (let attempt = 0; attempt < cancelAttempts; attempt += 1) {
      try {
        await invoke(options.cancelAppClose);
        return true;
      } catch {
        // 继续重试；全部失败由调用方停止续租并交由主进程租约回收。
      }
    }
    return false;
  };

  const abortWithCancel = async (token: number, errorMessage: string | null): Promise<void> => {
    stopRenew();
    stopPauseTimeout();
    const cancelled = await cancelWithRetry();
    if (disposed || state !== 'active' || epoch !== token) return;
    if (cancelled) {
      epoch += 1;
      state = 'idle';
      setClosing(false);
      if (errorMessage !== null) options.onError(errorMessage);
    } else {
      // 主进程仍处于 closing/held：不再续租，让其租约到期后走有界兜底关闭，
      // 保证窗口最终可关闭且不会留下永久半开握手。
      options.onError('取消关闭失败，窗口将在稍后自动关闭');
    }
  };

  const runClose = async (token: number, held: boolean): Promise<void> => {
    if (!isCurrent(token)) return;
    stopPauseTimeout();
    const pausePromise = invoke(() => options.pauseTimer(() => isCurrent(token)));
    pausePromise.catch(() => undefined);
    const timeoutPromise = new Promise<PauseOutcome>((resolve) => {
      pauseTimeoutTimer = setTimeout(() => {
        pauseTimeoutTimer = null;
        resolve({ kind: 'timeout' });
      }, pauseTimeoutMs);
    });
    const outcome = await Promise.race<PauseOutcome>([
      pausePromise.then(
        () => ({ kind: 'ok' as const }),
        (error: unknown) => ({ kind: 'error' as const, error })
      ),
      timeoutPromise
    ]);
    stopPauseTimeout();
    if (!isCurrent(token)) return;

    if (outcome.kind === 'error') {
      options.onPauseError(outcome.error);
      if (held) await abortWithCancel(token, null);
      else stopRenew();
      return;
    }
    if (outcome.kind === 'timeout') {
      if (held) {
        options.onError('等待计时保存超时，已取消关闭窗口，请稍后重试');
        await abortWithCancel(token, null);
      } else {
        options.onError('等待计时保存超时，已交由主进程兜底关闭窗口');
        stopRenew();
      }
      return;
    }

    try {
      await invoke(options.confirmAppClose);
      if (!isCurrent(token)) return;
      stopRenew();
      epoch += 1;
      state = 'done';
    } catch {
      stopRenew();
      await abortWithCancel(token, '确认关闭失败，已取消关闭，请稍后重试');
    }
  };

  return {
    handleCloseRequest() {
      if (disposed || state !== 'idle') return;
      state = 'active';
      const token = ++epoch;
      setClosing(true);
      const guard = options.getGuard();
      if (!guard || !guard.isActive()) {
        void runClose(token, false);
        return;
      }

      let holdFailed = false;
      const firstHold = invoke(options.holdAppClose).catch(() => {
        holdFailed = true;
      });
      startRenew(token);
      void (async () => {
        await firstHold;
        if (!isCurrent(token)) return;
        if (holdFailed) {
          stopRenew();
          await abortWithCancel(token, '无法保护未保存的修改，已取消关闭窗口');
          return;
        }
        let allowed = false;
        try {
          allowed = await guard.confirmLeave('close-app');
        } catch {
          allowed = false;
        }
        if (!isCurrent(token)) return;
        if (!allowed) {
          stopRenew();
          await abortWithCancel(token, null);
          return;
        }
        await runClose(token, true);
      })();
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      epoch += 1;
      stopRenew();
      stopPauseTimeout();
      if (state === 'active') {
        state = 'idle';
        setClosing(false);
      }
    }
  };
}
