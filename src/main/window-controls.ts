import { WINDOW_CONTROL_CHANNELS, type WindowState } from '../shared/contract';
import type { IpcMainLike } from './backend/ipc';

export type WindowStateEvent = 'maximize' | 'unmaximize' | 'enter-full-screen' | 'leave-full-screen';

export const WINDOW_STATE_EVENTS: readonly WindowStateEvent[] = [
  'maximize',
  'unmaximize',
  'enter-full-screen',
  'leave-full-screen'
];

/** 窗口控制所需的最小 BrowserWindow 口径，便于在无 Electron 环境单测。 */
export interface WindowControlTarget {
  readonly webContents: unknown;
  isDestroyed(): boolean;
  isMaximized(): boolean;
  isFullScreen(): boolean;
  minimize(): void;
  maximize(): void;
  unmaximize(): void;
  setFullScreen(flag: boolean): void;
  close(): void;
  on(event: WindowStateEvent, listener: () => void): unknown;
}

export interface RegisterWindowControlIpcOptions {
  isTrustedSender: (event: unknown) => boolean;
  scheduleClose?: (task: () => void) => void;
}

export function readWindowState(win: WindowControlTarget): WindowState {
  return {
    maximized: win.isMaximized(),
    fullscreen: win.isFullScreen()
  };
}

export function toggleMaximizeWindow(win: WindowControlTarget): WindowState {
  if (win.isFullScreen()) {
    win.setFullScreen(false);
  } else if (win.isMaximized()) {
    win.unmaximize();
  } else {
    win.maximize();
  }
  return readWindowState(win);
}

function readEventSender(event: unknown): unknown {
  if (typeof event !== 'object' || event === null) return undefined;
  return (event as { sender?: unknown }).sender;
}

export function registerWindowControlIpc(
  ipcMain: IpcMainLike,
  getWindow: () => WindowControlTarget | null,
  options: RegisterWindowControlIpcOptions
): void {
  const scheduleClose =
    options.scheduleClose ??
    ((task: () => void): void => {
      setImmediate(task);
    });

  const handle = (channel: string, action: (win: WindowControlTarget) => unknown): void => {
    ipcMain.handle(channel, (event, ...args) => {
      if (!options.isTrustedSender(event)) {
        throw new Error('拒绝来自不受信任来源的请求');
      }
      const win = getWindow();
      if (!win || win.isDestroyed()) {
        throw new Error('窗口不可用');
      }
      const sender = readEventSender(event);
      if (sender === undefined || sender === null || sender !== win.webContents) {
        throw new Error('拒绝来自不受信任来源的请求');
      }
      if (args.some((arg) => arg !== undefined)) {
        throw new Error('窗口控制不接受参数');
      }
      return action(win);
    });
  };

  handle(WINDOW_CONTROL_CHANNELS.minimize, (win) => {
    win.minimize();
    return undefined;
  });

  handle(WINDOW_CONTROL_CHANNELS.toggleMaximize, (win) => toggleMaximizeWindow(win));

  handle(WINDOW_CONTROL_CHANNELS.close, (win) => {
    scheduleClose(() => {
      if (!win.isDestroyed()) {
        win.close();
      }
    });
    return undefined;
  });

  handle(WINDOW_CONTROL_CHANNELS.getState, (win) => readWindowState(win));
}

export function bindWindowStateEvents(
  win: WindowControlTarget,
  send: (state: WindowState) => void
): void {
  const notify = (): void => {
    if (win.isDestroyed()) return;
    send(readWindowState(win));
  };

  for (const event of WINDOW_STATE_EVENTS) {
    win.on(event, notify);
  }
}
