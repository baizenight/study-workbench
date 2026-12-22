import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  appShutdownCoordinator,
  createShutdownCoordinator,
  registerShutdownTask
} from '../../src/main/shutdown';

describe('退出清理协调器', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('执行所有已注册任务并等待异步任务完成', async () => {
    const events: string[] = [];
    const coordinator = createShutdownCoordinator();
    coordinator.register({
      name: 'sync',
      run: () => {
        events.push('sync:start');
        events.push('sync:end');
      }
    });
    coordinator.register({
      name: 'async',
      run: async () => {
        events.push('async:start');
        await new Promise((resolve) => setTimeout(resolve, 5));
        events.push('async:end');
      }
    });

    await expect(coordinator.run()).resolves.toBeUndefined();
    expect(events).toEqual(['sync:start', 'sync:end', 'async:start', 'async:end']);
  });

  it('重复与并发调用 run 返回同一个 Promise，且任务不会重跑', async () => {
    const coordinator = createShutdownCoordinator();
    const run = vi.fn(async () => {});
    coordinator.register({ name: 'task', run });

    const first = coordinator.run();
    const second = coordinator.run();
    expect(second).toBe(first);
    await first;

    const third = coordinator.run();
    expect(third).toBe(first);
    await third;

    expect(run).toHaveBeenCalledTimes(1);
  });

  it('单个任务抛错或超时不会中止其他任务，最终仍正常完成', async () => {
    vi.useFakeTimers();
    const errors: string[] = [];
    const order: string[] = [];
    const coordinator = createShutdownCoordinator({
      defaultTimeoutMs: 5000,
      onError: (message) => {
        errors.push(message);
      }
    });
    const syncThrow = vi.fn((): void => {
      throw new Error('sync boom');
    });
    const asyncReject = vi.fn(async () => {
      throw new Error('async boom');
    });
    const hanging = vi.fn(() => new Promise<void>(() => {}));
    const healthy = vi.fn(async () => {
      order.push('healthy:done');
    });
    coordinator.register({ name: 'sync-throw', run: syncThrow });
    coordinator.register({ name: 'async-reject', run: asyncReject });
    coordinator.register({ name: 'hanging', run: hanging, timeoutMs: 50 });
    coordinator.register({ name: 'healthy', run: healthy });

    const promise = coordinator.run();
    let resolved = false;
    const completion = promise.then(() => {
      order.push('run-resolved');
    });
    void completion.then(() => {
      resolved = true;
    });

    await vi.advanceTimersByTimeAsync(49);
    expect(resolved).toBe(false);

    await vi.advanceTimersByTimeAsync(1);
    await completion;
    expect(resolved).toBe(true);

    expect(syncThrow).toHaveBeenCalledTimes(1);
    expect(asyncReject).toHaveBeenCalledTimes(1);
    expect(hanging).toHaveBeenCalledTimes(1);
    expect(healthy).toHaveBeenCalledTimes(1);
    expect(order).toEqual(['healthy:done', 'run-resolved']);
    expect(errors.some((message) => message.includes('sync-throw'))).toBe(true);
    expect(errors.some((message) => message.includes('async-reject'))).toBe(true);
    expect(errors.some((message) => message.includes('hanging') && message.includes('超时'))).toBe(true);
  });

  it('注销后的任务不会执行，重复注销安全', async () => {
    const coordinator = createShutdownCoordinator();
    const kept = vi.fn();
    const removed = vi.fn();
    coordinator.register({ name: 'kept', run: kept });
    const unregister = coordinator.register({ name: 'removed', run: removed });

    unregister();
    unregister();
    await coordinator.run();

    expect(kept).toHaveBeenCalledTimes(1);
    expect(removed).not.toHaveBeenCalled();
  });

  it('run 开始后新注册的任务不会执行，已进入执行的任务不受注销影响', async () => {
    const coordinator = createShutdownCoordinator();
    const started = vi.fn();
    const late = vi.fn();
    const unregister = coordinator.register({ name: 'started', run: started });

    const promise = coordinator.run();
    unregister();
    coordinator.register({ name: 'late', run: late });
    await promise;

    expect(started).toHaveBeenCalledTimes(1);
    expect(late).not.toHaveBeenCalled();
  });

  it('每个任务拥有独立超时，一个任务超时不会提前截断仍在运行的其他任务', async () => {
    vi.useFakeTimers();
    const errors: string[] = [];
    const coordinator = createShutdownCoordinator({
      defaultTimeoutMs: 100,
      onError: (message) => {
        errors.push(message);
      }
    });
    const fastTimeout = vi.fn(() => new Promise<void>(() => {}));
    const slowButOk = vi.fn(async () => {
      await new Promise((resolve) => setTimeout(resolve, 150));
    });
    coordinator.register({ name: 'fast-timeout', run: fastTimeout, timeoutMs: 20 });
    coordinator.register({ name: 'slow-ok', run: slowButOk, timeoutMs: 300 });

    const promise = coordinator.run();
    let resolved = false;
    void promise.then(() => {
      resolved = true;
    });

    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(20);
    expect(errors.some((message) => message.includes('fast-timeout'))).toBe(true);
    expect(resolved).toBe(false);

    await vi.advanceTimersByTimeAsync(129);
    expect(resolved).toBe(false);

    await vi.advanceTimersByTimeAsync(1);
    await promise;
    expect(resolved).toBe(true);
    expect(errors.filter((message) => message.includes('slow-ok'))).toEqual([]);
    expect(slowButOk).toHaveBeenCalledTimes(1);
  });

  it('未指定 timeoutMs 的任务使用协调器默认超时', async () => {
    vi.useFakeTimers();
    const errors: string[] = [];
    const coordinator = createShutdownCoordinator({
      defaultTimeoutMs: 30,
      onError: (message) => {
        errors.push(message);
      }
    });
    coordinator.register({ name: 'default-timeout', run: () => new Promise<void>(() => {}) });

    const promise = coordinator.run();
    let resolved = false;
    void promise.then(() => {
      resolved = true;
    });

    await vi.advanceTimersByTimeAsync(29);
    expect(resolved).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await promise;
    expect(resolved).toBe(true);
    expect(errors.some((message) => message.includes('default-timeout') && message.includes('30ms'))).toBe(true);
  });

  it('错误回调自身抛错也不会让 run reject', async () => {
    const coordinator = createShutdownCoordinator({
      onError: () => {
        throw new Error('onError boom');
      }
    });
    coordinator.register({
      name: 'bad',
      run: () => {
        throw new Error('task boom');
      }
    });

    await expect(coordinator.run()).resolves.toBeUndefined();
  });

  it('导出应用级默认协调器与快捷注册函数', () => {
    expect(typeof appShutdownCoordinator.run).toBe('function');
    const unregister = registerShutdownTask({ name: 'noop', run: () => {} });
    expect(typeof unregister).toBe('function');
    unregister();
  });
});
