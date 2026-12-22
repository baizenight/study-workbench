import { describe, expect, it, vi } from 'vitest';
import { createIpcSenderGuard } from '../../src/main/backend/ipc';
import {
  bindWindowStateEvents,
  readWindowState,
  registerWindowControlIpc,
  toggleMaximizeWindow,
  WINDOW_STATE_EVENTS
} from '../../src/main/window-controls';
import { WINDOW_CONTROL_CHANNELS, type WindowState } from '../../src/shared/contract';
import { createFakeIpcMain } from '../helpers/fake-ipc';
import { createFakeWindow, type FakeWindow } from '../helpers/fake-window';

const TRUST_ALL = { isTrustedSender: () => true };

function trustedEvent(win: FakeWindow): {
  sender: FakeWindow['webContents'];
  senderFrame: { url: string; parent: null };
} {
  return {
    sender: win.webContents,
    senderFrame: {
      url: 'file:///D:/app/dist/renderer/index.html#/home',
      parent: null
    }
  };
}

describe('窗口控制 IPC', () => {
  it('只注册 4 个窗口控制 invoke 通道，不注册 stateChanged', () => {
    const win = createFakeWindow();
    const { ipcMain, channels } = createFakeIpcMain();

    registerWindowControlIpc(ipcMain, () => win, TRUST_ALL);

    expect(channels).toEqual([
      WINDOW_CONTROL_CHANNELS.minimize,
      WINDOW_CONTROL_CHANNELS.toggleMaximize,
      WINDOW_CONTROL_CHANNELS.close,
      WINDOW_CONTROL_CHANNELS.getState
    ]);
    expect(new Set(channels).size).toBe(4);
    expect(channels).not.toContain(WINDOW_CONTROL_CHANNELS.stateChanged);
  });

  it('minimize 与 getState 正确执行并返回窗口状态', async () => {
    const win = createFakeWindow();
    const { ipcMain, invoke } = createFakeIpcMain();
    registerWindowControlIpc(ipcMain, () => win, TRUST_ALL);

    await expect(invoke(WINDOW_CONTROL_CHANNELS.minimize, undefined, trustedEvent(win))).resolves.toBeUndefined();
    expect(win.minimizeCalls).toBe(1);

    win.maximized = true;
    win.fullscreen = false;
    await expect(invoke(WINDOW_CONTROL_CHANNELS.getState, undefined, trustedEvent(win))).resolves.toEqual({
      maximized: true,
      fullscreen: false
    });
  });

  it('toggleMaximize 处理普通、最大化与全屏退出三种情况', async () => {
    const win = createFakeWindow();
    const { ipcMain, invoke } = createFakeIpcMain();
    registerWindowControlIpc(ipcMain, () => win, TRUST_ALL);
    const event = trustedEvent(win);

    await expect(invoke(WINDOW_CONTROL_CHANNELS.toggleMaximize, undefined, event)).resolves.toEqual({
      maximized: true,
      fullscreen: false
    });
    expect(win.maximizeCalls).toBe(1);

    await expect(invoke(WINDOW_CONTROL_CHANNELS.toggleMaximize, undefined, event)).resolves.toEqual({
      maximized: false,
      fullscreen: false
    });
    expect(win.unmaximizeCalls).toBe(1);

    win.fullscreen = true;
    await expect(invoke(WINDOW_CONTROL_CHANNELS.toggleMaximize, undefined, event)).resolves.toEqual({
      maximized: false,
      fullscreen: false
    });
    expect(win.setFullScreenCalls).toEqual([false]);
    expect(win.maximizeCalls).toBe(1);
  });

  it('readWindowState / toggleMaximizeWindow 可独立复用', () => {
    const win = createFakeWindow({ maximized: true });
    expect(readWindowState(win)).toEqual({ maximized: true, fullscreen: false });
    expect(toggleMaximizeWindow(win)).toEqual({ maximized: false, fullscreen: false });
    expect(win.unmaximizeCalls).toBe(1);
  });

  it('close 延迟执行，且窗口已销毁时跳过关闭', async () => {
    const win = createFakeWindow();
    const { ipcMain, invoke } = createFakeIpcMain();
    const scheduled: Array<() => void> = [];
    registerWindowControlIpc(ipcMain, () => win, {
      isTrustedSender: () => true,
      scheduleClose: (task) => {
        scheduled.push(task);
      }
    });
    const event = trustedEvent(win);

    await expect(invoke(WINDOW_CONTROL_CHANNELS.close, undefined, event)).resolves.toBeUndefined();
    expect(win.closeCalls).toBe(0);
    expect(scheduled).toHaveLength(1);
    scheduled[0]!();
    expect(win.closeCalls).toBe(1);

    await invoke(WINDOW_CONTROL_CHANNELS.close, undefined, event);
    expect(scheduled).toHaveLength(2);
    win.destroyed = true;
    scheduled[1]!();
    expect(win.closeCalls).toBe(1);
  });

  it('close 默认通过 setImmediate 延迟到 invoke 回复之后', async () => {
    const win = createFakeWindow();
    const { ipcMain, invoke } = createFakeIpcMain();
    registerWindowControlIpc(ipcMain, () => win, TRUST_ALL);

    await invoke(WINDOW_CONTROL_CHANNELS.close, undefined, trustedEvent(win));
    expect(win.closeCalls).toBe(0);
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(win.closeCalls).toBe(1);
  });

  it('拒绝不受信任来源、缺失 sender 或 sender 身份不匹配的调用', async () => {
    const win = createFakeWindow();
    const { ipcMain, invoke } = createFakeIpcMain();
    let trusted = false;
    registerWindowControlIpc(ipcMain, () => win, { isTrustedSender: () => trusted });
    const channel = WINDOW_CONTROL_CHANNELS.getState;

    await expect(invoke(channel, undefined, trustedEvent(win))).rejects.toThrow('拒绝来自不受信任来源的请求');

    trusted = true;
    await expect(invoke(channel, undefined, { sender: { id: 'other' } })).rejects.toThrow(
      '拒绝来自不受信任来源的请求'
    );
    await expect(
      invoke(channel, undefined, { senderFrame: { url: 'file:///D:/app/dist/renderer/index.html' } })
    ).rejects.toThrow('拒绝来自不受信任来源的请求');
    await expect(invoke(channel, undefined, null)).rejects.toThrow('拒绝来自不受信任来源的请求');
  });

  it('窗口不存在或已销毁时抛出窗口不可用', async () => {
    const win = createFakeWindow();
    const { ipcMain, invoke } = createFakeIpcMain();
    let current: FakeWindow | null = null;
    registerWindowControlIpc(ipcMain, () => current, TRUST_ALL);

    await expect(invoke(WINDOW_CONTROL_CHANNELS.minimize, undefined, trustedEvent(win))).rejects.toThrow('窗口不可用');

    current = win;
    win.destroyed = true;
    await expect(
      invoke(WINDOW_CONTROL_CHANNELS.getState, undefined, trustedEvent(win))
    ).rejects.toThrow('窗口不可用');
  });

  it('拒绝任何携带参数的控制调用', async () => {
    const win = createFakeWindow();
    const { ipcMain, invoke } = createFakeIpcMain();
    registerWindowControlIpc(ipcMain, () => win, TRUST_ALL);
    const event = trustedEvent(win);

    for (const payload of [{}, 'close', 1, [], { id: 'main' }]) {
      await expect(invoke(WINDOW_CONTROL_CHANNELS.minimize, payload, event)).rejects.toThrow(
        '窗口控制不接受参数'
      );
      await expect(invoke(WINDOW_CONTROL_CHANNELS.toggleMaximize, payload, event)).rejects.toThrow(
        '窗口控制不接受参数'
      );
      await expect(invoke(WINDOW_CONTROL_CHANNELS.close, payload, event)).rejects.toThrow(
        '窗口控制不接受参数'
      );
      await expect(invoke(WINDOW_CONTROL_CHANNELS.getState, payload, event)).rejects.toThrow(
        '窗口控制不接受参数'
      );
    }

    expect(win.minimizeCalls).toBe(0);
    expect(win.maximizeCalls).toBe(0);
    expect(win.closeCalls).toBe(0);
  });

  it('与真实 sender guard 联动，只放行导航白名单内的主帧', async () => {
    const win = createFakeWindow();
    const { ipcMain, invoke } = createFakeIpcMain();
    const isTrustedSender = createIpcSenderGuard({
      productionIndexUrl: 'file:///D:/app/dist/renderer/index.html'
    });
    registerWindowControlIpc(ipcMain, () => win, { isTrustedSender });

    await expect(
      invoke(WINDOW_CONTROL_CHANNELS.getState, undefined, trustedEvent(win))
    ).resolves.toEqual({ maximized: false, fullscreen: false });
    await expect(
      invoke(WINDOW_CONTROL_CHANNELS.getState, undefined, {
        sender: win.webContents,
        senderFrame: { url: 'https://evil.example/', parent: null }
      })
    ).rejects.toThrow('拒绝来自不受信任来源的请求');
  });

  it('广播 maximize/unmaximize/enter-full-screen/leave-full-screen 状态变化', () => {
    const win = createFakeWindow();
    const sent: WindowState[] = [];
    bindWindowStateEvents(win, (state) => sent.push(state));

    expect(WINDOW_STATE_EVENTS).toEqual([
      'maximize',
      'unmaximize',
      'enter-full-screen',
      'leave-full-screen'
    ]);
    for (const event of WINDOW_STATE_EVENTS) {
      expect(win.listenerCount(event)).toBe(1);
    }

    win.maximized = true;
    win.emit('maximize');
    expect(sent.at(-1)).toEqual({ maximized: true, fullscreen: false });

    win.maximized = false;
    win.emit('unmaximize');
    expect(sent.at(-1)).toEqual({ maximized: false, fullscreen: false });

    win.fullscreen = true;
    win.emit('enter-full-screen');
    expect(sent.at(-1)).toEqual({ maximized: false, fullscreen: true });

    win.fullscreen = false;
    win.emit('leave-full-screen');
    expect(sent.at(-1)).toEqual({ maximized: false, fullscreen: false });
    expect(sent).toHaveLength(4);
  });

  it('窗口销毁后不再广播状态变化', () => {
    const win = createFakeWindow();
    const send = vi.fn();
    bindWindowStateEvents(win, send);

    win.destroyed = true;
    win.emit('maximize');
    expect(send).not.toHaveBeenCalled();
  });
});
