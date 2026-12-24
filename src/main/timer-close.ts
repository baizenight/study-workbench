import { pauseTimerSession } from '../shared/timer-engine';
import type { TimerStore } from './backend/timer-store';

/** 主进程关窗握手等待渲染层确认的最长时间；超时后主进程直接兜底暂停落盘并关窗。 */
export const APP_CLOSE_FALLBACK_TIMEOUT_MS = 1500;

/** 超时兜底中 `pauseStore()` 的独立短超时；即使它永不 resolve（串行队列被坏写盘阻塞）也必须关窗。 */
export const PAUSE_STORE_FALLBACK_TIMEOUT_MS = 500;

/**
 * 渲染层 hold（显示未保存确认框）后的租约有效期：渲染层需在有效期内续租 `hold()`，
 * 否则主进程按失活处理并走有界兜底关闭，避免渲染进程崩溃/卡死后窗口永久无法关闭。
 */
export const APP_CLOSE_HOLD_LEASE_MS = 2500;

type CloseTimerStore = Pick<TimerStore, 'getTimerSnapshot' | 'saveTimerSession'>;

/**
 * 正常关窗/退出：把当前 running 会话在退出时刻暂停并落盘（不写入记录），
 * 这样重开后显示已暂停，且不含关闭期间的时间。返回是否实际暂停了会话。
 */
export async function pauseRunningTimerForClose(
  timerStore: CloseTimerStore,
  nowMs: number,
  signal?: AbortSignal
): Promise<boolean> {
  if (signal?.aborted) return false;
  const snapshot = await timerStore.getTimerSnapshot();
  if (signal?.aborted) return false;
  const session = snapshot.activeSession;
  if (!session || session.status !== 'running') {
    return false;
  }
  const paused = pauseTimerSession(session, nowMs);
  if (signal?.aborted) return false;
  await timerStore.saveTimerSession({ session: paused });
  if (signal?.aborted) {
    // 取消与兜底落盘竞态：兜底在等待写盘期间被 cancel，恢复原始 running 会话，
    // 避免主存储已暂停而渲染层按 cancel 恢复继续运行造成状态脱节。
    try {
      await timerStore.saveTimerSession({ session });
    } catch {
      // 恢复失败时仍保持窗口保留，下一次退出/关闭会重新尝试暂停落盘。
    }
    return false;
  }
  return true;
}

export interface CloseHandshakeDeps {
  /** 通知渲染层“应用即将关闭，请暂停并落盘后确认”。 */
  sendCloseRequest(): void;
  /** 兜底：渲染层未在超时内确认时，由主进程直接暂停存储中的 running 会话；signal 在 cancel 时中止。 */
  pauseStore(signal?: AbortSignal): Promise<void>;
  /** 真正销毁主窗口（不再触发二次关闭握手）。 */
  destroyWindow(): void;
  timeoutMs?: number;
  /** 覆盖兜底中 pauseStore 的独立短超时（默认 PAUSE_STORE_FALLBACK_TIMEOUT_MS）。 */
  pauseStoreTimeoutMs?: number;
  /** hold 期间渲染层续租有效期（默认 APP_CLOSE_HOLD_LEASE_MS）。 */
  leaseTimeoutMs?: number;
}

export interface CloseHandshake {
  /** 第一次关闭请求触发握手；活动握手期间的重复调用为空操作。 */
  begin(): void;
  /** 渲染层确认已暂停落盘：取消定时器并销毁窗口。 */
  confirm(): void;
  /** 渲染层提示需要等待用户确认未保存修改：进入/续租 hold 租约，暂停兜底定时器。 */
  hold(): void;
  /** 渲染层/用户取消本次关闭：清除定时器并允许窗口保留、后续再次发起关闭。 */
  cancel(): void;
  /** 渲染进程丢失/无响应等恢复信号：若正在握手中，立即走有界兜底关闭。 */
  recover(): void;
  /** 窗口销毁/释放：清除所有定时器与活动状态，之后不再响应任何握手调用。 */
  dispose(): void;
  isClosing(): boolean;
}

type AttemptPhase = 'awaiting' | 'held' | 'falling';

interface CloseAttempt {
  id: number;
  phase: AttemptPhase;
  fallbackTimer: ReturnType<typeof setTimeout> | null;
  leaseTimer: ReturnType<typeof setTimeout> | null;
  pauseTimer: ReturnType<typeof setTimeout> | null;
  releaseFallbackWait: (() => void) | null;
  fallbackAbort: AbortController | null;
}

/**
 * 主进程窗口关闭握手状态机（纯逻辑，便于单测）：
 * - 每次 `begin()` 创建独立 attempt（代号）；活动握手期间重复关闭被忽略；
 * - `hold()` 清除兜底并进入可续租 lease 定时器：渲染层健康续租期间不会误关，
 *   丢失续租（渲染进程卡死/崩溃）时租约到期自动走有界兜底；
 * - `confirm()` 立即销毁当前 attempt；
 * - `cancel()` 仅取消当前 attempt，之后可重新 `begin()`，旧定时器/旧 fallback
 *   均捕获自己的 attempt，不会影响新握手；
 * - `recover()` 供渲染进程丢失/无响应事件调用，立即执行有界兜底关闭；
 * - `dispose()` 清理所有定时器并终止握手。
 */
export function createCloseHandshake(deps: CloseHandshakeDeps): CloseHandshake {
  const timeoutMs = deps.timeoutMs ?? APP_CLOSE_FALLBACK_TIMEOUT_MS;
  const pauseStoreTimeoutMs = deps.pauseStoreTimeoutMs ?? PAUSE_STORE_FALLBACK_TIMEOUT_MS;
  const leaseTimeoutMs = deps.leaseTimeoutMs ?? APP_CLOSE_HOLD_LEASE_MS;
  let active: CloseAttempt | null = null;
  let nextAttemptId = 0;
  let disposed = false;

  const clearScheduledTimers = (attempt: CloseAttempt): void => {
    if (attempt.fallbackTimer !== null) {
      clearTimeout(attempt.fallbackTimer);
      attempt.fallbackTimer = null;
    }
    if (attempt.leaseTimer !== null) {
      clearTimeout(attempt.leaseTimer);
      attempt.leaseTimer = null;
    }
    if (attempt.pauseTimer !== null) {
      clearTimeout(attempt.pauseTimer);
      attempt.pauseTimer = null;
    }
    if (attempt.releaseFallbackWait !== null) {
      const release = attempt.releaseFallbackWait;
      attempt.releaseFallbackWait = null;
      release();
    }
  };

  const abortFallback = (attempt: CloseAttempt): void => {
    const controller = attempt.fallbackAbort;
    if (!controller) return;
    attempt.fallbackAbort = null;
    controller.abort();
  };

  const isCurrent = (attempt: CloseAttempt): boolean => !disposed && active === attempt;

  const runFallback = async (attempt: CloseAttempt): Promise<void> => {
    if (!isCurrent(attempt) || attempt.phase === 'falling') return;
    attempt.phase = 'falling';
    clearScheduledTimers(attempt);
    const controller = new AbortController();
    attempt.fallbackAbort = controller;

    let pausePromise: Promise<void>;
    try {
      pausePromise = Promise.resolve(deps.pauseStore(controller.signal)).catch(() => undefined);
    } catch {
      pausePromise = Promise.resolve();
    }
    const boundedPause = new Promise<void>((resolve) => {
      attempt.releaseFallbackWait = resolve;
      attempt.pauseTimer = setTimeout(() => {
        attempt.pauseTimer = null;
        resolve();
      }, pauseStoreTimeoutMs);
    });
    try {
      await Promise.race([pausePromise, boundedPause]);
    } finally {
      if (attempt.pauseTimer !== null) {
        clearTimeout(attempt.pauseTimer);
        attempt.pauseTimer = null;
      }
      attempt.releaseFallbackWait = null;
      if (attempt.fallbackAbort === controller) {
        attempt.fallbackAbort = null;
      }
    }
    if (!isCurrent(attempt)) return;
    active = null;
    deps.destroyWindow();
  };

  const armFallbackTimer = (attempt: CloseAttempt): void => {
    if (attempt.fallbackTimer !== null) clearTimeout(attempt.fallbackTimer);
    attempt.fallbackTimer = setTimeout(() => {
      attempt.fallbackTimer = null;
      if (!isCurrent(attempt) || attempt.phase === 'falling') return;
      void runFallback(attempt);
    }, timeoutMs);
  };

  const armLeaseTimer = (attempt: CloseAttempt): void => {
    if (attempt.leaseTimer !== null) clearTimeout(attempt.leaseTimer);
    attempt.leaseTimer = setTimeout(() => {
      attempt.leaseTimer = null;
      if (!isCurrent(attempt) || attempt.phase === 'falling') return;
      void runFallback(attempt);
    }, leaseTimeoutMs);
  };

  return {
    begin() {
      if (disposed || active !== null) return;
      nextAttemptId += 1;
      const attempt: CloseAttempt = {
        id: nextAttemptId,
        phase: 'awaiting',
        fallbackTimer: null,
        leaseTimer: null,
        pauseTimer: null,
        releaseFallbackWait: null,
        fallbackAbort: null
      };
      active = attempt;
      try {
        deps.sendCloseRequest();
      } catch {
        // 发送失败时交由兜底定时器暂停并关闭。
      }
      if (!isCurrent(attempt) || attempt.phase !== 'awaiting') return;
      armFallbackTimer(attempt);
    },
    confirm() {
      const attempt = active;
      if (disposed || !attempt || attempt.phase === 'falling') return;
      clearScheduledTimers(attempt);
      active = null;
      deps.destroyWindow();
    },
    hold() {
      const attempt = active;
      if (disposed || !attempt || attempt.phase === 'falling') return;
      attempt.phase = 'held';
      if (attempt.fallbackTimer !== null) {
        clearTimeout(attempt.fallbackTimer);
        attempt.fallbackTimer = null;
      }
      armLeaseTimer(attempt);
    },
    cancel() {
      const attempt = active;
      if (disposed || !attempt) return;
      abortFallback(attempt);
      clearScheduledTimers(attempt);
      active = null;
    },
    recover() {
      const attempt = active;
      if (disposed || !attempt) return;
      void runFallback(attempt);
    },
    dispose() {
      disposed = true;
      if (active) {
        abortFallback(active);
        clearScheduledTimers(active);
        active = null;
      }
    },
    isClosing() {
      return active !== null;
    }
  };
}
