import type { WindowControlTarget, WindowStateEvent } from '../../src/main/window-controls';

export interface FakeWindow extends WindowControlTarget {
  readonly webContents: { id: string };
  destroyed: boolean;
  maximized: boolean;
  fullscreen: boolean;
  minimizeCalls: number;
  maximizeCalls: number;
  unmaximizeCalls: number;
  setFullScreenCalls: boolean[];
  closeCalls: number;
  emit(event: WindowStateEvent): void;
  listenerCount(event: WindowStateEvent): number;
}

export function createFakeWindow(
  overrides: Partial<Pick<FakeWindow, 'destroyed' | 'maximized' | 'fullscreen'>> = {}
): FakeWindow {
  const listeners = new Map<WindowStateEvent, Set<() => void>>();

  const win: FakeWindow = {
    webContents: { id: 'main-web-contents' },
    destroyed: overrides.destroyed ?? false,
    maximized: overrides.maximized ?? false,
    fullscreen: overrides.fullscreen ?? false,
    minimizeCalls: 0,
    maximizeCalls: 0,
    unmaximizeCalls: 0,
    setFullScreenCalls: [],
    closeCalls: 0,
    isDestroyed: () => win.destroyed,
    isMaximized: () => win.maximized,
    isFullScreen: () => win.fullscreen,
    minimize: () => {
      win.minimizeCalls += 1;
    },
    maximize: () => {
      win.maximizeCalls += 1;
      win.maximized = true;
    },
    unmaximize: () => {
      win.unmaximizeCalls += 1;
      win.maximized = false;
    },
    setFullScreen: (flag) => {
      win.setFullScreenCalls.push(flag);
      win.fullscreen = flag;
    },
    close: () => {
      win.closeCalls += 1;
    },
    on: (event, listener) => {
      const set = listeners.get(event) ?? new Set<() => void>();
      set.add(listener);
      listeners.set(event, set);
      return win;
    },
    emit: (event) => {
      for (const listener of [...(listeners.get(event) ?? [])]) {
        listener();
      }
    },
    listenerCount: (event) => listeners.get(event)?.size ?? 0
  };

  return win;
}
