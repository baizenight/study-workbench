import { pauseTimerSession } from '../shared/timer-engine';
import type { TimerStore } from './backend/timer-store';

/** 主进程关窗握手等待渲染层确认的最长时间；超时后主进程直接兜底暂停落盘并关窗。 */
export const APP_CLOSE_FALLBACK_TIMEOUT_MS = 1500;

type CloseTimerStore = Pick<TimerStore, 'getTimerSnapshot' | 'saveTimerSession'>;

/**
 * 正常关窗/退出：把当前 running 会话在退出时刻暂停并落盘（不写入记录），
 * 这样重开后显示已暂停，且不含关闭期间的时间。返回是否实际暂停了会话。
 */
export async function pauseRunningTimerForClose(
  timerStore: CloseTimerStore,
  nowMs: number
): Promise<boolean> {
  const snapshot = await timerStore.getTimerSnapshot();
  const session = snapshot.activeSession;
  if (!session || session.status !== 'running') {
    return false;
  }
  const paused = pauseTimerSession(session, nowMs);
  await timerStore.saveTimerSession({ session: paused });
  return true;
}

export interface CloseHandshakeDeps {
  /** 通知渲染层“应用即将关闭，请暂停并落盘后确认”。 */
  sendCloseRequest(): void;
  /** 兜底：渲染层未在超时内确认时，由主进程直接暂停存储中的 running 会话。 */
  pauseStore(): Promise<void>;
  /** 真正销毁主窗口（不再触发二次关闭握手）。 */
  destroyWindow(): void;
  timeoutMs?: number;
}

export interface CloseHandshake {
  /** 第一次关闭请求触发握手；重复调用为空操作。 */
  begin(): void;
  /** 渲染层确认已暂停落盘：取消兜底定时器并销毁窗口。 */
  confirm(): void;
  isClosing(): boolean;
}

/**
 * 主进程窗口关闭握手状态机（纯逻辑，便于单测）：
 * - `begin()`：仅一次，发关窗请求并启动兜底定时器；
 * - `confirm()`：渲染层已暂停落盘，立即销毁窗口；超时/重复确认被忽略；
 * - 超时：先尽力暂停 store 再销毁窗口；之后迟到的 confirm 不再重复销毁。
 */
export function createCloseHandshake(deps: CloseHandshakeDeps): CloseHandshake {
  const timeoutMs = deps.timeoutMs ?? APP_CLOSE_FALLBACK_TIMEOUT_MS;
  let closing = false;
  let finished = false;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const finish = (): void => {
    if (finished) return;
    finished = true;
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    deps.destroyWindow();
  };

  const fallback = async (): Promise<void> => {
    timer = null;
    if (finished) return;
    try {
      await deps.pauseStore();
    } catch {
      // 兜底失败仍要关闭窗口；异常退出恢复会按最后一次心跳/落盘状态折算为暂停。
    }
    finish();
  };

  return {
    begin() {
      if (closing) return;
      closing = true;
      try {
        deps.sendCloseRequest();
      } catch {
        // 发送失败时交由兜底定时器暂停并关闭。
      }
      timer = setTimeout(() => {
        void fallback();
      }, timeoutMs);
    },
    confirm() {
      if (!closing || finished) return;
      finish();
    },
    isClosing() {
      return closing;
    }
  };
}
