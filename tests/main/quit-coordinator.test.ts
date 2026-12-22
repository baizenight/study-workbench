import { describe, expect, it, vi } from 'vitest';
import {
  createQuitCoordinator,
  type BeforeQuitEventLike
} from '../../src/main/quit-coordinator';

function makeEvent() {
  return { preventDefault: vi.fn() } satisfies BeforeQuitEventLike;
}

const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

describe('应用退出协调器（before-quit 接线）', () => {
  it('第一次退出阻止默认并只执行一次清理，清理完成后退出；重复触发不重入', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const runShutdown = vi.fn(() => gate);
    const quit = vi.fn();
    const coordinator = createQuitCoordinator({ runShutdown, quit });

    expect(coordinator.isQuitAllowed()).toBe(false);
    const first = makeEvent();
    coordinator.handleBeforeQuit(first);
    expect(first.preventDefault).toHaveBeenCalledTimes(1);
    expect(runShutdown).toHaveBeenCalledTimes(1);
    expect(quit).not.toHaveBeenCalled();

    const repeated = makeEvent();
    coordinator.handleBeforeQuit(repeated);
    expect(repeated.preventDefault).toHaveBeenCalledTimes(1);
    expect(runShutdown).toHaveBeenCalledTimes(1);
    expect(quit).not.toHaveBeenCalled();

    release();
    await flush();
    expect(quit).toHaveBeenCalledTimes(1);
    expect(coordinator.isQuitAllowed()).toBe(true);

    const afterQuit = makeEvent();
    coordinator.handleBeforeQuit(afterQuit);
    expect(afterQuit.preventDefault).not.toHaveBeenCalled();
    expect(runShutdown).toHaveBeenCalledTimes(1);
    expect(quit).toHaveBeenCalledTimes(1);
  });

  it('清理 Promise 拒绝时上报错误并仍然退出，不会重入', async () => {
    const onError = vi.fn();
    const runShutdown = vi.fn(() => Promise.reject(new Error('清理失败')));
    const quit = vi.fn();
    const coordinator = createQuitCoordinator({ runShutdown, quit, onError });

    const event = makeEvent();
    coordinator.handleBeforeQuit(event);
    await flush();

    expect(event.preventDefault).toHaveBeenCalledTimes(1);
    expect(onError).toHaveBeenCalledTimes(1);
    expect(quit).toHaveBeenCalledTimes(1);

    const after = makeEvent();
    coordinator.handleBeforeQuit(after);
    expect(after.preventDefault).not.toHaveBeenCalled();
    expect(quit).toHaveBeenCalledTimes(1);
  });

  it('清理同步抛错时同样上报并退出', async () => {
    const onError = vi.fn();
    const quit = vi.fn();
    const coordinator = createQuitCoordinator({
      runShutdown: () => {
        throw new Error('同步异常');
      },
      quit,
      onError
    });

    coordinator.handleBeforeQuit(makeEvent());
    await flush();
    expect(onError).toHaveBeenCalledTimes(1);
    expect(quit).toHaveBeenCalledTimes(1);
  });

  it('错误上报回调自身抛错不影响保底退出', async () => {
    const quit = vi.fn();
    const coordinator = createQuitCoordinator({
      runShutdown: () => Promise.reject(new Error('清理失败')),
      quit,
      onError: () => {
        throw new Error('上报也失败');
      }
    });

    coordinator.handleBeforeQuit(makeEvent());
    await flush();
    expect(quit).toHaveBeenCalledTimes(1);
  });

  it('quit 自身抛错不会让后续重复触发重新执行清理', async () => {
    const onError = vi.fn();
    const runShutdown = vi.fn(() => Promise.resolve());
    const quit = vi.fn(() => {
      throw new Error('退出失败');
    });
    const coordinator = createQuitCoordinator({ runShutdown, quit, onError });

    coordinator.handleBeforeQuit(makeEvent());
    await flush();
    expect(quit).toHaveBeenCalledTimes(1);
    expect(onError).toHaveBeenCalledTimes(1);

    const after = makeEvent();
    coordinator.handleBeforeQuit(after);
    expect(after.preventDefault).not.toHaveBeenCalled();
    expect(runShutdown).toHaveBeenCalledTimes(1);
  });
});
