import { afterEach, describe, expect, it, vi } from 'vitest';
import { createUnsavedGuardRegistry } from '../../src/renderer/unsaved-guard';
import {
  APP_CLOSE_HOLD_RENEW_INTERVAL_MS,
  APP_CLOSE_PAUSE_TIMEOUT_MS,
  createAppCloseCoordinator,
  type AppCloseCoordinatorOptions
} from '../../src/renderer/timer/app-close-coordinator';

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

async function flush(times = 4): Promise<void> {
  for (let index = 0; index < times; index += 1) {
    await Promise.resolve();
  }
}

function createHarness(overrides: Partial<AppCloseCoordinatorOptions> = {}) {
  vi.useFakeTimers();
  const registry = createUnsavedGuardRegistry();
  const calls: string[] = [];
  const holdAppClose = vi.fn(async () => {
    calls.push('hold');
  });
  const cancelAppClose = vi.fn(async () => {
    calls.push('cancel');
  });
  const confirmAppClose = vi.fn(async () => {
    calls.push('confirm');
  });
  const pauseTimer = vi.fn<(isActive: () => boolean) => Promise<void>>(async () => {
    calls.push('pause');
  });
  const onClosingChange = vi.fn((closing: boolean) => {
    calls.push(`closing:${closing}`);
  });
  const onError = vi.fn((message: string) => {
    calls.push(`error:${message}`);
  });
  const onPauseError = vi.fn((_error: unknown) => {
    calls.push('pause-error');
  });
  const coordinator = createAppCloseCoordinator({
    getGuard: () => registry,
    pauseTimer,
    holdAppClose,
    cancelAppClose,
    confirmAppClose,
    onClosingChange,
    onError,
    onPauseError,
    ...overrides
  });
  return {
    coordinator,
    registry,
    calls,
    holdAppClose,
    cancelAppClose,
    confirmAppClose,
    pauseTimer,
    onClosingChange,
    onError,
    onPauseError
  };
}

describe('应用关窗协调器（与计时串行队列解耦）', () => {
  it('无未保存守卫时正常关窗：先串行暂停落盘再 confirm，不调用 hold/cancel', async () => {
    const h = createHarness();
    h.coordinator.handleCloseRequest();
    await flush();
    expect(h.calls).toEqual(['closing:true', 'pause', 'confirm']);
    expect(h.holdAppClose).not.toHaveBeenCalled();
    expect(h.cancelAppClose).not.toHaveBeenCalled();

    // 活动关窗期间重复请求被忽略。
    h.coordinator.handleCloseRequest();
    await flush();
    expect(h.pauseTimer).toHaveBeenCalledTimes(1);
    expect(h.confirmAppClose).toHaveBeenCalledTimes(1);
  });

  it('存在未保存守卫时立即 hold 并立即询问（不等待 pauseTimer），放行后才串行暂停并 confirm', async () => {
    const h = createHarness();
    const leave = deferred<boolean>();
    const handler = vi.fn(() => leave.promise);
    h.registry.register(handler);

    h.coordinator.handleCloseRequest();
    // hold 在收到请求的同步栈内即发起。
    expect(h.holdAppClose).toHaveBeenCalledTimes(1);
    await flush();
    expect(handler).toHaveBeenCalledTimes(1);
    expect(handler).toHaveBeenCalledWith('close-app');
    expect(h.pauseTimer).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(APP_CLOSE_HOLD_RENEW_INTERVAL_MS * 2);
    expect(h.holdAppClose.mock.calls.length).toBeGreaterThanOrEqual(3);
    expect(h.confirmAppClose).not.toHaveBeenCalled();

    leave.resolve(true);
    await flush(8);
    expect(h.pauseTimer).toHaveBeenCalledTimes(1);
    expect(h.confirmAppClose).toHaveBeenCalledTimes(1);
    expect(h.cancelAppClose).not.toHaveBeenCalled();

    const holdCountAfterConfirm = h.holdAppClose.mock.calls.length;
    await vi.advanceTimersByTimeAsync(APP_CLOSE_HOLD_RENEW_INTERVAL_MS * 3);
    expect(h.holdAppClose.mock.calls.length).toBe(holdCountAfterConfirm);
  });

  it('守卫取消时立即 cancel 并恢复可再次关闭；重复关闭请求期间不重入', async () => {
    const h = createHarness();
    const first = deferred<boolean>();
    const handler = vi.fn<() => Promise<boolean>>().mockReturnValueOnce(first.promise).mockResolvedValueOnce(true);
    h.registry.register(handler);

    h.coordinator.handleCloseRequest();
    await flush();
    expect(handler).toHaveBeenCalledTimes(1);
    h.coordinator.handleCloseRequest();
    await flush();
    expect(handler).toHaveBeenCalledTimes(1);

    first.resolve(false);
    await flush(8);
    expect(h.cancelAppClose).toHaveBeenCalledTimes(1);
    expect(h.confirmAppClose).not.toHaveBeenCalled();
    expect(h.onClosingChange).toHaveBeenLastCalledWith(false);

    h.coordinator.handleCloseRequest();
    await flush(8);
    expect(h.holdAppClose).toHaveBeenCalledTimes(2);
    expect(handler).toHaveBeenCalledTimes(2);
    expect(h.confirmAppClose).toHaveBeenCalledTimes(1);
  });

  it('hold 失败时不询问守卫、立即 cancel 并恢复关闭能力', async () => {
    const h = createHarness();
    h.holdAppClose.mockRejectedValueOnce(new Error('IPC 不可用'));
    const handler = vi.fn(async () => true);
    h.registry.register(handler);

    h.coordinator.handleCloseRequest();
    await flush(8);
    expect(handler).not.toHaveBeenCalled();
    expect(h.cancelAppClose).toHaveBeenCalledTimes(1);
    expect(h.onClosingChange).toHaveBeenLastCalledWith(false);
    expect(h.onError).toHaveBeenCalledWith('无法保护未保存的修改，已取消关闭窗口');

    h.coordinator.handleCloseRequest();
    await flush(8);
    expect(handler).toHaveBeenCalledTimes(1);
    expect(h.confirmAppClose).toHaveBeenCalledTimes(1);
  });

  it('取消 IPC 失败会重试；重试成功后恢复，之后再次关闭成功', async () => {
    const h = createHarness();
    h.cancelAppClose
      .mockRejectedValueOnce(new Error('临时失败'))
      .mockRejectedValueOnce(new Error('临时失败'))
      .mockResolvedValue(undefined);
    let handlerCalls = 0;
    h.registry.register(async () => {
      handlerCalls += 1;
      return false;
    });
    h.coordinator.handleCloseRequest();
    await flush(12);
    expect(h.cancelAppClose).toHaveBeenCalledTimes(3);
    expect(h.onClosingChange).toHaveBeenLastCalledWith(false);
    expect(h.confirmAppClose).not.toHaveBeenCalled();

    h.coordinator.handleCloseRequest();
    await flush(12);
    expect(handlerCalls).toBe(2);
    expect(h.confirmAppClose).not.toHaveBeenCalled();
    expect(h.cancelAppClose).toHaveBeenCalledTimes(4);
  });

  it('取消重试全部失败时停止续租并报错，不再向半开握手续命', async () => {
    const h = createHarness();
    h.cancelAppClose.mockRejectedValue(new Error('IPC 断开'));
    h.registry.register(async () => false);
    h.coordinator.handleCloseRequest();
    await flush(12);
    expect(h.cancelAppClose).toHaveBeenCalledTimes(3);
    expect(h.onError).toHaveBeenCalledWith('取消关闭失败，窗口将在稍后自动关闭');
    const holdCalls = h.holdAppClose.mock.calls.length;
    await vi.advanceTimersByTimeAsync(APP_CLOSE_HOLD_RENEW_INTERVAL_MS * 4);
    expect(h.holdAppClose.mock.calls.length).toBe(holdCalls);
    h.coordinator.dispose();
  });

  it('守卫放行后计时队列永久阻塞：有界超时取消并恢复，不留在无兜底半开状态', async () => {
    const h = createHarness();
    const pendingPause = deferred<void>();
    const pauseControl: { isActive: (() => boolean) | null } = { isActive: null };
    h.pauseTimer.mockImplementationOnce((isActive) => {
      pauseControl.isActive = isActive;
      return pendingPause.promise;
    });
    const handler = vi.fn(async () => true);
    h.registry.register(handler);

    h.coordinator.handleCloseRequest();
    await flush(12);
    expect(h.pauseTimer).toHaveBeenCalledTimes(1);
    expect(h.confirmAppClose).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(APP_CLOSE_PAUSE_TIMEOUT_MS - 1);
    expect(h.cancelAppClose).not.toHaveBeenCalled();
    expect(pauseControl.isActive?.()).toBe(true);
    await vi.advanceTimersByTimeAsync(1);
    await flush(8);
    expect(pauseControl.isActive?.()).toBe(false);
    expect(h.cancelAppClose).toHaveBeenCalledTimes(1);
    expect(h.confirmAppClose).not.toHaveBeenCalled();
    expect(h.onClosingChange).toHaveBeenLastCalledWith(false);
    expect(h.onError).toHaveBeenCalledWith('等待计时保存超时，已取消关闭窗口，请稍后重试');

    // 超时后旧队列任务迟到完成，不得影响后续关闭。
    pendingPause.resolve();
    await flush(4);
    expect(h.confirmAppClose).not.toHaveBeenCalled();

    // 直接再次关闭应成功（同一守卫仍返回 true）。
    h.coordinator.handleCloseRequest();
    await flush(12);
    expect(h.confirmAppClose).toHaveBeenCalledTimes(1);
  });

  it('守卫等待期间计时队列阻塞不影响提示出现时机；hold 续租独立于 pauseTimer', async () => {
    const h = createHarness();
    const pendingPause = deferred<void>();
    h.pauseTimer.mockImplementationOnce(() => pendingPause.promise);
    const leave = deferred<boolean>();
    const handler = vi.fn(() => leave.promise);
    h.registry.register(handler);

    h.coordinator.handleCloseRequest();
    await flush();
    expect(handler).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(APP_CLOSE_HOLD_RENEW_INTERVAL_MS);
    expect(h.holdAppClose.mock.calls.length).toBeGreaterThanOrEqual(2);
    expect(h.pauseTimer).not.toHaveBeenCalled();

    leave.resolve(false);
    await flush(8);
    expect(h.cancelAppClose).toHaveBeenCalledTimes(1);
    pendingPause.resolve();
    expect(h.confirmAppClose).not.toHaveBeenCalled();
  });

  it('hold 后计时落盘失败：显示可读错误、cancel 恢复，并可再次关窗', async () => {
    const h = createHarness();
    h.pauseTimer.mockRejectedValueOnce(new Error('磁盘写入失败'));
    const handler = vi.fn(async () => true);
    h.registry.register(handler);

    h.coordinator.handleCloseRequest();
    await flush(12);
    expect(h.onPauseError).toHaveBeenCalledTimes(1);
    expect(h.cancelAppClose).toHaveBeenCalledTimes(1);
    expect(h.confirmAppClose).not.toHaveBeenCalled();
    expect(h.onClosingChange).toHaveBeenLastCalledWith(false);

    h.coordinator.handleCloseRequest();
    await flush(12);
    expect(h.confirmAppClose).toHaveBeenCalledTimes(1);
  });

  it('无守卫时计时落盘失败保持主进程兜底语义：不 confirm、不 cancel、不再续租', async () => {
    const h = createHarness();
    h.pauseTimer.mockRejectedValueOnce(new Error('磁盘写入失败'));
    h.coordinator.handleCloseRequest();
    await flush(8);
    expect(h.onPauseError).toHaveBeenCalledTimes(1);
    expect(h.confirmAppClose).not.toHaveBeenCalled();
    expect(h.cancelAppClose).not.toHaveBeenCalled();
    expect(h.holdAppClose).not.toHaveBeenCalled();
  });

  it('hold 后确认关闭失败：取消握手恢复窗口并报可读错误', async () => {
    const h = createHarness();
    h.confirmAppClose.mockRejectedValueOnce(new Error('IPC 失败'));
    h.registry.register(async () => true);
    h.coordinator.handleCloseRequest();
    await flush(12);
    expect(h.cancelAppClose).toHaveBeenCalledTimes(1);
    expect(h.onError).toHaveBeenCalledWith('确认关闭失败，已取消关闭，请稍后重试');
    expect(h.onClosingChange).toHaveBeenLastCalledWith(false);
  });

  it('守卫抛错视为取消，不暂停也不确认', async () => {
    const h = createHarness();
    h.registry.register(async () => {
      throw new Error('对话框异常');
    });
    h.coordinator.handleCloseRequest();
    await flush(12);
    expect(h.pauseTimer).not.toHaveBeenCalled();
    expect(h.confirmAppClose).not.toHaveBeenCalled();
    expect(h.cancelAppClose).toHaveBeenCalledTimes(1);
  });

  it(' dispose 清理续租/超时定时器，迟到的守卫结果不再触发任何 IPC', async () => {
    const h = createHarness();
    const leave = deferred<boolean>();
    h.registry.register(() => leave.promise);
    h.coordinator.handleCloseRequest();
    await flush();
    const holdCalls = h.holdAppClose.mock.calls.length;
    h.coordinator.dispose();
    await vi.advanceTimersByTimeAsync(10000);
    expect(h.holdAppClose.mock.calls.length).toBe(holdCalls);
    leave.resolve(true);
    await flush(8);
    expect(h.pauseTimer).not.toHaveBeenCalled();
    expect(h.confirmAppClose).not.toHaveBeenCalled();
    expect(h.cancelAppClose).not.toHaveBeenCalled();
  });

  it('导出默认续租与超时常量满足健康等待和快速恢复', () => {
    expect(APP_CLOSE_HOLD_RENEW_INTERVAL_MS).toBeGreaterThan(0);
    expect(APP_CLOSE_HOLD_RENEW_INTERVAL_MS).toBeLessThan(1900);
    expect(APP_CLOSE_PAUSE_TIMEOUT_MS).toBeGreaterThan(0);
    expect(APP_CLOSE_PAUSE_TIMEOUT_MS).toBeLessThan(5000);
  });
});
