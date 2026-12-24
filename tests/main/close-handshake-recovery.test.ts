import { afterEach, describe, expect, it, vi } from 'vitest';
import { createAppShutdownCoordinator } from '../../src/main/shutdown-coordinator';
import { APP_CLOSE_HOLD_LEASE_MS, createCloseHandshake } from '../../src/main/timer-close';

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function deferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe('关窗握手恢复与营约活口（P1-1）', () => {
  it('健康渲染层持续营约 hold 时等待超过兜底/租约仍不误关，confirm 后销毁一次', async () => {
    vi.useFakeTimers();
    const sendCloseRequest = vi.fn();
    const pauseStore = vi.fn(async () => undefined);
    const destroyWindow = vi.fn();
    const handshake = createCloseHandshake({
      sendCloseRequest,
      pauseStore,
      destroyWindow,
      timeoutMs: 100,
      leaseTimeoutMs: 200,
      pauseStoreTimeoutMs: 50
    });

    handshake.begin();
    handshake.hold();
    for (let index = 0; index < 10; index += 1) {
      await vi.advanceTimersByTimeAsync(150);
      handshake.hold();
    }
    expect(pauseStore).not.toHaveBeenCalled();
    expect(destroyWindow).not.toHaveBeenCalled();
    expect(handshake.isClosing()).toBe(true);

    handshake.confirm();
    expect(destroyWindow).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(5000);
    expect(pauseStore).toHaveBeenCalledTimes(0);
    expect(destroyWindow).toHaveBeenCalledTimes(1);
  });

  it('hold 后失去续租（渲染层卡死/失联）在租约到期后走有界兜底销毁', async () => {
    vi.useFakeTimers();
    const sendCloseRequest = vi.fn();
    const pauseStore = vi.fn(() => new Promise<void>(() => undefined));
    const destroyWindow = vi.fn();
    const handshake = createCloseHandshake({
      sendCloseRequest,
      pauseStore,
      destroyWindow,
      timeoutMs: 100,
      leaseTimeoutMs: 200,
      pauseStoreTimeoutMs: 50
    });

    handshake.begin();
    handshake.hold();
    await vi.advanceTimersByTimeAsync(199);
    expect(pauseStore).not.toHaveBeenCalled();
    expect(destroyWindow).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1);
    expect(pauseStore).toHaveBeenCalledTimes(1);
    expect(destroyWindow).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(50);
    expect(destroyWindow).toHaveBeenCalledTimes(1);
  });

  it('续租会重置租约到期时间：最后一次 hold 后重新计时', async () => {
    vi.useFakeTimers();
    const sendCloseRequest = vi.fn();
    const pauseStore = vi.fn(async () => undefined);
    const destroyWindow = vi.fn();
    const handshake = createCloseHandshake({
      sendCloseRequest,
      pauseStore,
      destroyWindow,
      timeoutMs: 100,
      leaseTimeoutMs: 200,
      pauseStoreTimeoutMs: 50
    });
    handshake.begin();
    handshake.hold();
    await vi.advanceTimersByTimeAsync(150);
    handshake.hold();
    await vi.advanceTimersByTimeAsync(100);
    expect(pauseStore).not.toHaveBeenCalled();
    expect(destroyWindow).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(100);
    expect(pauseStore).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(50);
    expect(destroyWindow).toHaveBeenCalledTimes(1);
  });

  it('渲染进程丢失/无响应恢复信号立即执行有界兜底并销毁窗口，而非等待租约', async () => {
    vi.useFakeTimers();
    const sendCloseRequest = vi.fn();
    const pauseStore = vi.fn(() => new Promise<void>(() => undefined));
    const destroyWindow = vi.fn();
    const handshake = createCloseHandshake({
      sendCloseRequest,
      pauseStore,
      destroyWindow,
      timeoutMs: 100,
      leaseTimeoutMs: 5000,
      pauseStoreTimeoutMs: 50
    });
    handshake.begin();
    handshake.hold();
    handshake.recover();
    expect(pauseStore).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(50);
    expect(destroyWindow).toHaveBeenCalledTimes(1);

    // 非关窗期间的 recover 不应销毁窗口。
    const idleDestroy = vi.fn();
    const idle = createCloseHandshake({
      sendCloseRequest: vi.fn(),
      pauseStore: vi.fn(async () => undefined),
      destroyWindow: idleDestroy
    });
    idle.recover();
    await vi.advanceTimersByTimeAsync(1000);
    expect(idleDestroy).not.toHaveBeenCalled();
  });

  it('退出协调器提供 recoverActiveWindowClose，release 清理定时器防止泄漏', async () => {
    vi.useFakeTimers();
    const sendCloseRequest = vi.fn();
    const pauseStore = vi.fn(async () => undefined);
    const destroyWindow = vi.fn();
    const app = { on: vi.fn(), quit: vi.fn() };
    const coordinator = createAppShutdownCoordinator({
      app,
      platform: 'win32',
      timeoutMs: 50,
      leaseTimeoutMs: 500
    });
    const attachment = coordinator.attachWindow({
      sendCloseRequest,
      pauseStore,
      destroyWindow,
      timeoutMs: 50,
      leaseTimeoutMs: 500
    });
    coordinator.handleWindowClose({ preventDefault: vi.fn() });
    coordinator.holdActiveWindowClose();
    await vi.advanceTimersByTimeAsync(300);
    expect(destroyWindow).not.toHaveBeenCalled();
    coordinator.recoverActiveWindowClose();
    await vi.advanceTimersByTimeAsync(0);
    expect(destroyWindow).toHaveBeenCalledTimes(1);
    attachment.release();

    // 第二个窗口：release 必须清掉未触发定时器。
    const destroySecond = vi.fn();
    const pauseSecond = vi.fn(async () => undefined);
    const secondAttachment = coordinator.attachWindow({
      sendCloseRequest: vi.fn(),
      pauseStore: pauseSecond,
      destroyWindow: destroySecond
    });
    coordinator.handleWindowClose({ preventDefault: vi.fn() });
    coordinator.holdActiveWindowClose();
    secondAttachment.release();
    await vi.advanceTimersByTimeAsync(10000);
    expect(destroySecond).not.toHaveBeenCalled();
  });

  it('旧 handshake fallback 在 cancel/re-begin 后不得销毁新握手', async () => {
    vi.useFakeTimers();
    const sendCloseRequest = vi.fn();
    const pendingPause = deferred();
    const pauseStore = vi.fn(() => pendingPause.promise);
    const destroyWindow = vi.fn();
    const handshake = createCloseHandshake({
      sendCloseRequest,
      pauseStore,
      destroyWindow,
      timeoutMs: 50,
      leaseTimeoutMs: 500,
      pauseStoreTimeoutMs: 500
    });

    handshake.begin();
    await vi.advanceTimersByTimeAsync(50);
    expect(pauseStore).toHaveBeenCalledTimes(1);

    // 旧 fallback 还卡在 pauseStore 时取消并重新发起关闭。
    handshake.cancel();
    handshake.begin();
    expect(sendCloseRequest).toHaveBeenCalledTimes(2);
    pendingPause.resolve();
    await Promise.resolve();
    await Promise.resolve();
    expect(destroyWindow).not.toHaveBeenCalled();

    handshake.confirm();
    expect(destroyWindow).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1000);
    expect(destroyWindow).toHaveBeenCalledTimes(1);
  });

  it('fallback 等待 pauseStore 期间 cancel 后不销毁窗口，并允许再次关闭', async () => {
    vi.useFakeTimers();
    const sendCloseRequest = vi.fn();
    const pendingPause = deferred();
    let pauseSignal: AbortSignal | undefined;
    const pauseStore = vi
      .fn()
      .mockImplementationOnce((signal?: AbortSignal) => {
        pauseSignal = signal;
        return pendingPause.promise;
      })
      .mockResolvedValue(undefined);
    const destroyWindow = vi.fn();
    const handshake = createCloseHandshake({
      sendCloseRequest,
      pauseStore,
      destroyWindow,
      timeoutMs: 50,
      leaseTimeoutMs: 500,
      pauseStoreTimeoutMs: 500
    });
    handshake.begin();
    await vi.advanceTimersByTimeAsync(50);
    expect(pauseSignal?.aborted).toBe(false);
    handshake.cancel();
    expect(pauseSignal?.aborted).toBe(true);
    pendingPause.resolve();
    await Promise.resolve();
    await Promise.resolve();
    expect(destroyWindow).not.toHaveBeenCalled();
    expect(handshake.isClosing()).toBe(false);

    handshake.begin();
    handshake.confirm();
    expect(destroyWindow).toHaveBeenCalledTimes(1);
  });

  it('重复 begin 在活动握手期间被忽略；dispose 清理所有定时器且不再响应 confirm/hold', async () => {
    vi.useFakeTimers();
    const sendCloseRequest = vi.fn();
    const pauseStore = vi.fn(async () => undefined);
    const destroyWindow = vi.fn();
    const handshake = createCloseHandshake({
      sendCloseRequest,
      pauseStore,
      destroyWindow,
      timeoutMs: 50,
      leaseTimeoutMs: 200
    });
    handshake.begin();
    handshake.begin();
    handshake.hold();
    handshake.hold();
    expect(sendCloseRequest).toHaveBeenCalledTimes(1);

    handshake.dispose();
    expect(handshake.isClosing()).toBe(false);
    handshake.confirm();
    handshake.hold();
    await vi.advanceTimersByTimeAsync(10000);
    expect(destroyWindow).not.toHaveBeenCalled();
    expect(pauseStore).not.toHaveBeenCalled();
  });

  it('fallback 等待 pauseStore 期间 dispose 会中止信号并清空全部定时器', async () => {
    vi.useFakeTimers();
    let pauseSignal: AbortSignal | undefined;
    const pauseStore = vi.fn((signal?: AbortSignal) => {
      pauseSignal = signal;
      return new Promise<void>(() => undefined);
    });
    const destroyWindow = vi.fn();
    const handshake = createCloseHandshake({
      sendCloseRequest: vi.fn(),
      pauseStore,
      destroyWindow,
      timeoutMs: 50,
      leaseTimeoutMs: 500,
      pauseStoreTimeoutMs: 500
    });
    handshake.begin();
    await vi.advanceTimersByTimeAsync(50);
    expect(pauseStore).toHaveBeenCalledTimes(1);
    expect(pauseSignal?.aborted).toBe(false);
    expect(vi.getTimerCount()).toBeGreaterThan(0);
    handshake.dispose();
    expect(pauseSignal?.aborted).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(1000);
    expect(destroyWindow).not.toHaveBeenCalled();
  });

  it('默认租约常量高于真机 1900ms 健康等待并由渲染层定期续租', () => {
    expect(APP_CLOSE_HOLD_LEASE_MS).toBeGreaterThan(1900);
    expect(APP_CLOSE_HOLD_LEASE_MS).toBeLessThanOrEqual(5000);
  });
});
