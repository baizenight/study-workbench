import { vi, type Mock } from 'vitest';
import type { WindowControlsApi, WindowState } from '../../src/shared/contract';

export type WindowStateListener = (state: WindowState) => void;

export interface WindowControlsStubOptions {
  /** 初始窗口状态；缺省为未最大化、非全屏。 */
  state?: Partial<WindowState>;
}

export interface WindowControlsCallCounts {
  minimize: number;
  toggleMaximize: number;
  close: number;
  getState: number;
  onStateChanged: number;
  unsubscribe: number;
}

/**
 * 可控的 window.windowControls 替身：
 * - 保留每个 API 方法的 vi.fn spy（可直接 mockResolvedValueOnce / mockRejectedValueOnce 或断言调用）；
 * - `state`、`setState`、`emit` 控制 getState 返回值与状态广播；
 * - `onStateChanged` 订阅的取消函数会调用 `unsubscribe` spy 并从 `listeners` 移除。
 *
 * 默认的 `toggleMaximize` 只按真实主进程的切换规则更新内部状态并返回新状态，不主动广播事件；
 * 需要模拟主进程推送时调用 `emit()`。
 */
export interface WindowControlsStub {
  api: WindowControlsApi;
  readonly state: WindowState;
  readonly listeners: WindowStateListener[];
  readonly calls: WindowControlsCallCounts;
  readonly minimize: Mock<WindowControlsApi['minimize']>;
  readonly toggleMaximize: Mock<WindowControlsApi['toggleMaximize']>;
  readonly close: Mock<WindowControlsApi['close']>;
  readonly getState: Mock<WindowControlsApi['getState']>;
  readonly onStateChanged: Mock<WindowControlsApi['onStateChanged']>;
  readonly unsubscribe: Mock<() => void>;
  /** 仅更新内部状态，不通知订阅者。 */
  setState(next: Partial<WindowState>): WindowState;
  /** 更新内部状态（可选）并把当前状态快照通知给所有订阅者。 */
  emit(next?: Partial<WindowState>): WindowState;
  /** 清空所有 spy 的调用记录（不清除实现、订阅者与内部状态）。 */
  resetCalls(): void;
}

export function createWindowControlsStub(options: WindowControlsStubOptions = {}): WindowControlsStub {
  const current: WindowState = {
    maximized: options.state?.maximized === true,
    fullscreen: options.state?.fullscreen === true
  };
  const listeners: WindowStateListener[] = [];

  const applyPartial = (next: Partial<WindowState>): WindowState => {
    if (next.maximized !== undefined) {
      current.maximized = next.maximized === true;
    }
    if (next.fullscreen !== undefined) {
      current.fullscreen = next.fullscreen === true;
    }
    return { ...current };
  };

  const minimize = vi.fn<WindowControlsApi['minimize']>(async () => {});
  const close = vi.fn<WindowControlsApi['close']>(async () => {});
  const getState = vi.fn<WindowControlsApi['getState']>(async () => ({ ...current }));
  const unsubscribe = vi.fn<() => void>();

  const toggleMaximize = vi.fn<WindowControlsApi['toggleMaximize']>(async () => {
    if (current.fullscreen) {
      current.fullscreen = false;
    } else if (current.maximized) {
      current.maximized = false;
    } else {
      current.maximized = true;
    }
    return { ...current };
  });

  const onStateChanged = vi.fn<WindowControlsApi['onStateChanged']>((listener) => {
    listeners.push(listener);
    let active = true;
    return () => {
      unsubscribe();
      if (!active) return;
      active = false;
      const index = listeners.indexOf(listener);
      if (index !== -1) {
        listeners.splice(index, 1);
      }
    };
  });

  const api: WindowControlsApi = {
    minimize,
    toggleMaximize,
    close,
    getState,
    onStateChanged
  };

  return {
    api,
    get state(): WindowState {
      return { ...current };
    },
    get listeners(): WindowStateListener[] {
      return listeners;
    },
    get calls(): WindowControlsCallCounts {
      return {
        minimize: minimize.mock.calls.length,
        toggleMaximize: toggleMaximize.mock.calls.length,
        close: close.mock.calls.length,
        getState: getState.mock.calls.length,
        onStateChanged: onStateChanged.mock.calls.length,
        unsubscribe: unsubscribe.mock.calls.length
      };
    },
    minimize,
    toggleMaximize,
    close,
    getState,
    onStateChanged,
    unsubscribe,
    setState: applyPartial,
    emit(next?: Partial<WindowState>): WindowState {
      if (next) {
        applyPartial(next);
      }
      const snapshot = { ...current };
      for (const listener of [...listeners]) {
        listener(snapshot);
      }
      return snapshot;
    },
    resetCalls(): void {
      minimize.mockClear();
      toggleMaximize.mockClear();
      close.mockClear();
      getState.mockClear();
      onStateChanged.mockClear();
      unsubscribe.mockClear();
    }
  };
}
