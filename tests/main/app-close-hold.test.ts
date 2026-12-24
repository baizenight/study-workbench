import { afterEach, describe, expect, it, vi } from 'vitest';
import { createAppShutdownCoordinator } from '../../src/main/shutdown-coordinator';
import { createCloseHandshake } from '../../src/main/timer-close';
import { registerTimerIpc } from '../../src/main/backend/timer-ipc';
import { IPC_CHANNELS } from '../../src/shared/contract';
import type { TimerStore } from '../../src/main/backend/timer-store';
import { createFakeIpcMain } from '../helpers/fake-ipc';

describe('关窗握手：hold / cancel 支持未保存保护', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('hold 暂停兜底定时器，用户确认后仍可销毁窗口', () => {
    vi.useFakeTimers();
    const sendCloseRequest = vi.fn();
    const pauseStore = vi.fn(async () => undefined);
    const destroyWindow = vi.fn();
    const handshake = createCloseHandshake({
      sendCloseRequest,
      pauseStore,
      destroyWindow,
      timeoutMs: 100,
      leaseTimeoutMs: 10_000
    });

    handshake.begin();
    handshake.hold();
    vi.advanceTimersByTime(5000);
    expect(destroyWindow).not.toHaveBeenCalled();
    expect(pauseStore).not.toHaveBeenCalled();
    expect(handshake.isClosing()).toBe(true);

    handshake.confirm();
    expect(destroyWindow).toHaveBeenCalledTimes(1);
  });

  it('cancel 取消本次关闭、不销毁窗口，并允许之后再次发起关闭握手', async () => {
    vi.useFakeTimers();
    const sendCloseRequest = vi.fn();
    const pauseStore = vi.fn(async () => undefined);
    const destroyWindow = vi.fn();
    const handshake = createCloseHandshake({
      sendCloseRequest,
      pauseStore,
      destroyWindow,
      timeoutMs: 100
    });

    handshake.begin();
    handshake.hold();
    handshake.cancel();
    expect(handshake.isClosing()).toBe(false);
    vi.advanceTimersByTime(5000);
    expect(destroyWindow).not.toHaveBeenCalled();
    expect(pauseStore).not.toHaveBeenCalled();

    handshake.begin();
    expect(sendCloseRequest).toHaveBeenCalledTimes(2);
    expect(handshake.isClosing()).toBe(true);
    await vi.advanceTimersByTimeAsync(150);
    expect(destroyWindow).toHaveBeenCalledTimes(1);
  });

  it('取消后迟到的 confirm 被忽略，不会误关窗口', () => {
    const sendCloseRequest = vi.fn();
    const pauseStore = vi.fn(async () => undefined);
    const destroyWindow = vi.fn();
    const handshake = createCloseHandshake({ sendCloseRequest, pauseStore, destroyWindow });
    handshake.begin();
    handshake.cancel();
    handshake.confirm();
    expect(destroyWindow).not.toHaveBeenCalled();
  });

  it('退出协调器暴露 hold/cancel 活动握手入口', () => {
    vi.useFakeTimers();
    const sendCloseRequest = vi.fn();
    const destroyWindow = vi.fn();
    const app = {
      on: vi.fn(),
      quit: vi.fn()
    };
    const coordinator = createAppShutdownCoordinator({ app, platform: 'win32', timeoutMs: 100 });
    coordinator.attachWindow({
      sendCloseRequest,
      pauseStore: async () => undefined,
      destroyWindow,
      timeoutMs: 100,
      leaseTimeoutMs: 10_000
    });
    coordinator.handleWindowClose({ preventDefault: vi.fn() });
    coordinator.holdActiveWindowClose();
    vi.advanceTimersByTime(5000);
    expect(destroyWindow).not.toHaveBeenCalled();
    coordinator.cancelActiveWindowClose();
    expect(destroyWindow).not.toHaveBeenCalled();
    coordinator.handleWindowClose({ preventDefault: vi.fn() });
    expect(sendCloseRequest).toHaveBeenCalledTimes(2);
    coordinator.confirmActiveWindowClose();
    expect(destroyWindow).toHaveBeenCalledTimes(1);
  });

  it('timer IPC 接线 confirm / hold / cancel 回调并拒绝不受信任来源', async () => {
    const fake = createFakeIpcMain();
    const onAppCloseConfirmed = vi.fn();
    const onAppCloseHeld = vi.fn();
    const onAppCloseCancelled = vi.fn();
    const trusted = { trusted: true };
    registerTimerIpc(fake.ipcMain, {} as TimerStore, {
      isTrustedSender: (event) => event === trusted,
      onAppCloseConfirmed,
      onAppCloseHeld,
      onAppCloseCancelled
    });

    await fake.invoke(IPC_CHANNELS.holdAppClose, undefined, trusted);
    await fake.invoke(IPC_CHANNELS.cancelAppClose, undefined, trusted);
    await fake.invoke(IPC_CHANNELS.confirmAppClose, undefined, trusted);
    expect(onAppCloseHeld).toHaveBeenCalledTimes(1);
    expect(onAppCloseCancelled).toHaveBeenCalledTimes(1);
    expect(onAppCloseConfirmed).toHaveBeenCalledTimes(1);

    await expect(
      fake.invoke(IPC_CHANNELS.holdAppClose, undefined, { trusted: false })
    ).rejects.toThrow('拒绝来自不受信任来源的请求');
    expect(onAppCloseHeld).toHaveBeenCalledTimes(1);
  });
});
