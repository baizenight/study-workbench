// @vitest-environment jsdom
import { act, cleanup, render, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { WorkbenchApi } from '../../src/shared/contract';
import { createDefaultTimerSettings, type TimerSnapshot } from '../../src/shared/timer';
import {
  APP_CLOSE_HOLD_RENEW_INTERVAL_MS,
  APP_CLOSE_PAUSE_TIMEOUT_MS
} from '../../src/renderer/timer/app-close-coordinator';
import { TimerProvider, useTimerController } from '../../src/renderer/timer/TimerContext';
import {
  createUnsavedGuardRegistry,
  type UnsavedGuardRegistry
} from '../../src/renderer/unsaved-guard';

function deferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const SUBJECT_CREATED_AT = '2026-12-23T00:00:00.000Z';

function baseSnapshot(): TimerSnapshot {
  return {
    subjects: [
      {
        id: 'sub-1',
        name: '数学',
        createdAt: SUBJECT_CREATED_AT,
        updatedAt: SUBJECT_CREATED_AT
      }
    ],
    records: [],
    settings: { ...createDefaultTimerSettings(), selectedSubjectId: 'sub-1' },
    activeSession: null
  };
}

function createCloseApi() {
  let closeListener: (() => void) | null = null;
  const onAppCloseRequest = vi.fn((listener: () => void) => {
    closeListener = listener;
    return () => {
      if (closeListener === listener) closeListener = null;
    };
  });
  const holdAppClose = vi.fn(async () => undefined);
  const cancelAppClose = vi.fn(async () => undefined);
  const confirmAppClose = vi.fn(async () => undefined);
  const getTimerSnapshot = vi.fn(async () => baseSnapshot());
  const saveTimerSession = vi.fn(async (_input: unknown) => baseSnapshot());
  const commitTimerRecords = vi.fn(async (_input: unknown) => baseSnapshot());
  const renameSubject = vi.fn(async (_input: unknown) => baseSnapshot());
  const api = {
    getTimerSnapshot,
    saveTimerSession,
    commitTimerRecords,
    renameSubject,
    onAppCloseRequest,
    holdAppClose,
    cancelAppClose,
    confirmAppClose
  } as unknown as WorkbenchApi;
  return {
    api,
    triggerClose: () => closeListener?.(),
    holdAppClose,
    cancelAppClose,
    confirmAppClose,
    getTimerSnapshot,
    saveTimerSession,
    commitTimerRecords,
    renameSubject
  };
}

function mount(api: WorkbenchApi, registry: UnsavedGuardRegistry) {
  return render(
    <TimerProvider api={api} closeGuard={registry}>
      <div>timer-child</div>
    </TimerProvider>
  );
}

async function mountReady(fake: ReturnType<typeof createCloseApi>, registry: UnsavedGuardRegistry): Promise<void> {
  mount(fake.api, registry);
  await waitFor(() => expect(fake.getTimerSnapshot).toHaveBeenCalled());
  await act(async () => {
    await Promise.resolve();
  });
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('TimerProvider 关窗握手集成未保存修改守卫', () => {
  it('没有未保存修改时直接 confirm，不调用 hold/cancel', async () => {
    const fake = createCloseApi();
    const registry = createUnsavedGuardRegistry();
    await mountReady(fake, registry);
    await act(async () => {
      fake.triggerClose();
    });
    await waitFor(() => expect(fake.confirmAppClose).toHaveBeenCalledTimes(1));
    expect(fake.holdAppClose).not.toHaveBeenCalled();
    expect(fake.cancelAppClose).not.toHaveBeenCalled();
  });

  it('收到关窗请求时立即同步 hold（不等待串行队列），再询问守卫', async () => {
    const fake = createCloseApi();
    const registry = createUnsavedGuardRegistry();
    let resolveLeave: ((allowed: boolean) => void) | null = null;
    const handler = vi.fn(
      () =>
        new Promise<boolean>((resolve) => {
          resolveLeave = resolve;
        })
    );
    const unregister = registry.register(handler);
    await mountReady(fake, registry);

    act(() => {
      fake.triggerClose();
    });
    expect(fake.holdAppClose).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(handler).toHaveBeenCalledTimes(1));
    expect(handler).toHaveBeenCalledWith('close-app');
    expect(fake.confirmAppClose).not.toHaveBeenCalled();

    await act(async () => {
      resolveLeave?.(false);
    });
    await waitFor(() => expect(fake.cancelAppClose).toHaveBeenCalledTimes(1));
    expect(fake.confirmAppClose).not.toHaveBeenCalled();
    unregister();
  });

  it('hold 失败时不弹出未保存对话框，立即取消整个关窗握手且不确认关闭', async () => {
    const fake = createCloseApi();
    fake.holdAppClose.mockRejectedValueOnce(new Error('IPC 不可用'));
    const registry = createUnsavedGuardRegistry();
    const handler = vi.fn(async () => true);
    const unregister = registry.register(handler);
    await mountReady(fake, registry);

    await act(async () => {
      fake.triggerClose();
    });
    await waitFor(() => expect(fake.cancelAppClose).toHaveBeenCalledTimes(1));
    expect(handler).not.toHaveBeenCalled();
    expect(fake.confirmAppClose).not.toHaveBeenCalled();
    unregister();
  });

  it('hold 后暂停计时落盘失败时取消握手并恢复窗口，不留下半开握手', async () => {
    const fake = createCloseApi();
    const registry = createUnsavedGuardRegistry();
    const unregister = registry.register(async () => true);
    let controller: ReturnType<typeof useTimerController> | null = null;
    function CaptureController(): null {
      controller = useTimerController();
      return null;
    }
    render(
      <TimerProvider api={fake.api} closeGuard={registry}>
        <CaptureController />
      </TimerProvider>
    );
    await waitFor(() => expect(fake.getTimerSnapshot).toHaveBeenCalled());
    await act(async () => {
      await Promise.resolve();
    });
    expect(controller).not.toBeNull();
    fake.saveTimerSession.mockImplementationOnce(async (input: unknown) => {
      const session = (input as { session: TimerSnapshot['activeSession'] }).session;
      return { ...baseSnapshot(), activeSession: session };
    });
    await act(async () => {
      await controller!.start();
    });

    fake.saveTimerSession.mockRejectedValueOnce(new Error('磁盘写入失败'));
    await act(async () => {
      fake.triggerClose();
    });
    await waitFor(() => expect(fake.holdAppClose).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(fake.cancelAppClose).toHaveBeenCalledTimes(1));
    expect(fake.confirmAppClose).not.toHaveBeenCalled();

    fake.saveTimerSession.mockResolvedValueOnce(baseSnapshot());
    await act(async () => {
      fake.triggerClose();
    });
    await waitFor(() => expect(fake.confirmAppClose).toHaveBeenCalledTimes(1));
    unregister();
  });

  it('用户取消关闭：cancel 后恢复后续关窗能力', async () => {
    const fake = createCloseApi();
    const registry = createUnsavedGuardRegistry();
    let resolveLeave: ((allowed: boolean) => void) | null = null;
    const unregister = registry.register(
      () =>
        new Promise<boolean>((resolve) => {
          resolveLeave = resolve;
        })
    );
    await mountReady(fake, registry);

    await act(async () => {
      fake.triggerClose();
    });
    await waitFor(() => expect(fake.holdAppClose).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(resolveLeave).not.toBeNull());
    await act(async () => {
      resolveLeave?.(false);
    });
    await waitFor(() => expect(fake.cancelAppClose).toHaveBeenCalledTimes(1));
    expect(fake.confirmAppClose).not.toHaveBeenCalled();

    unregister();
    await act(async () => {
      fake.triggerClose();
    });
    await waitFor(() => expect(fake.confirmAppClose).toHaveBeenCalledTimes(1));
  });

  it('用户保存并关闭：hold 后守卫放行，再 confirm 关闭', async () => {
    const fake = createCloseApi();
    const registry = createUnsavedGuardRegistry();
    let resolveLeave: ((allowed: boolean) => void) | null = null;
    const unregister = registry.register(
      () =>
        new Promise<boolean>((resolve) => {
          resolveLeave = resolve;
        })
    );
    await mountReady(fake, registry);

    await act(async () => {
      fake.triggerClose();
    });
    await waitFor(() => expect(fake.holdAppClose).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(resolveLeave).not.toBeNull());
    // 重复关闭请求在活动握手期间被忽略，不重复弹框/cancel。
    await act(async () => {
      fake.triggerClose();
    });
    await sleep(APP_CLOSE_HOLD_RENEW_INTERVAL_MS * 2);
    expect(fake.holdAppClose.mock.calls.length).toBeGreaterThanOrEqual(2);
    await act(async () => {
      resolveLeave?.(true);
    });
    await waitFor(() => expect(fake.confirmAppClose).toHaveBeenCalledTimes(1));
    expect(fake.cancelAppClose).not.toHaveBeenCalled();
    unregister();
  });

  it('计时串行队列被永久挂起任务阻塞时，未保存提示仍立即出现且取消后可再次关闭', async () => {
    const fake = createCloseApi();
    const blockedLoad = deferred<TimerSnapshot>();
    fake.getTimerSnapshot.mockImplementationOnce(() => blockedLoad.promise);
    const registry = createUnsavedGuardRegistry();
    const handler = vi.fn(async () => false);
    registry.register(handler);
    mount(fake.api, registry);
    await act(async () => {
      await Promise.resolve();
    });

    // 初始 reload 正永久占用串行队列，此时关窗询问不得排队等待。
    await act(async () => {
      fake.triggerClose();
    });
    await waitFor(() => expect(handler).toHaveBeenCalledTimes(1));
    expect(handler).toHaveBeenCalledWith('close-app');
    await waitFor(() => expect(fake.cancelAppClose).toHaveBeenCalledTimes(1));
    expect(fake.confirmAppClose).not.toHaveBeenCalled();

    await act(async () => {
      fake.triggerClose();
    });
    await waitFor(() => expect(handler).toHaveBeenCalledTimes(2));
    expect(fake.holdAppClose.mock.calls.length).toBeGreaterThanOrEqual(2);
    await waitFor(() => expect(fake.cancelAppClose).toHaveBeenCalledTimes(2));
    expect(fake.confirmAppClose).not.toHaveBeenCalled();
    blockedLoad.resolve(baseSnapshot());
  });

  it('队列永久阻塞时守卫放行后的计时暂停有界超时并取消，窗口不永久卡死且可再次关闭', async () => {
    const fake = createCloseApi();
    const blockedLoad = deferred<TimerSnapshot>();
    fake.getTimerSnapshot.mockImplementationOnce(() => blockedLoad.promise);
    const registry = createUnsavedGuardRegistry();
    let handlerCalls = 0;
    registry.register(async () => {
      handlerCalls += 1;
      return true;
    });
    mount(fake.api, registry);
    await act(async () => {
      await Promise.resolve();
    });

    await act(async () => {
      fake.triggerClose();
    });
    await waitFor(() => expect(handlerCalls).toBe(1));
    expect(fake.confirmAppClose).not.toHaveBeenCalled();
    await waitFor(() => expect(fake.cancelAppClose).toHaveBeenCalledTimes(1), {
      timeout: APP_CLOSE_PAUSE_TIMEOUT_MS + 2500
    });
    expect(fake.confirmAppClose).not.toHaveBeenCalled();

    // 超时 cancel 后恢复可再次关闭；不再因永久阻塞队列处于半开。
    await act(async () => {
      fake.triggerClose();
    });
    await waitFor(() => expect(handlerCalls).toBe(2));
    expect(fake.holdAppClose.mock.calls.length).toBeGreaterThanOrEqual(2);
    blockedLoad.resolve(baseSnapshot());
  });

  it('守卫放行后暂停落盘超时取消，队列稍后恢复时过期关闭任务不会暂停仍在运行的计时', async () => {
    const fake = createCloseApi();
    const registry = createUnsavedGuardRegistry();
    let controller: ReturnType<typeof useTimerController> | null = null;
    function CaptureController(): null {
      controller = useTimerController();
      return null;
    }
    render(
      <TimerProvider api={fake.api} closeGuard={registry}>
        <CaptureController />
      </TimerProvider>
    );
    await waitFor(() => expect(fake.getTimerSnapshot).toHaveBeenCalledTimes(1));
    await act(async () => {
      await Promise.resolve();
    });
    fake.saveTimerSession.mockImplementation(async (input: unknown) => {
      const session = (input as { session: TimerSnapshot['activeSession'] }).session;
      return { ...baseSnapshot(), activeSession: session };
    });
    await act(async () => {
      await controller!.start();
    });
    expect(controller!.activeSession?.status).toBe('running');
    const saveCallsBeforeClose = fake.saveTimerSession.mock.calls.length;

    const blockedRename = deferred<TimerSnapshot>();
    fake.renameSubject.mockImplementationOnce(() => blockedRename.promise);
    const renamePromise = controller!.renameSubject('sub-1', '挂起任务');
    await waitFor(() => expect(fake.renameSubject).toHaveBeenCalledTimes(1));

    const unregister = registry.register(async () => true);
    await act(async () => {
      fake.triggerClose();
    });
    await waitFor(() => expect(fake.cancelAppClose).toHaveBeenCalledTimes(1), {
      timeout: APP_CLOSE_PAUSE_TIMEOUT_MS + 2500
    });
    expect(fake.confirmAppClose).not.toHaveBeenCalled();

    await act(async () => {
      blockedRename.resolve({ ...baseSnapshot(), activeSession: controller!.activeSession });
      await renamePromise;
      await sleep(30);
    });
    // 过期关闭任务排在阻塞队列后，队列恢复时不得暂停/写入仍在运行的会话。
    expect(fake.saveTimerSession.mock.calls.length).toBe(saveCallsBeforeClose);
    expect(controller!.activeSession?.status).toBe('running');
    expect(fake.cancelAppClose).toHaveBeenCalledTimes(1);
    unregister();
  });

  it('cancelAppClose 瞬时失败会重试并恢复，之后再次关闭成功', async () => {
    const fake = createCloseApi();
    fake.cancelAppClose
      .mockRejectedValueOnce(new Error('IPC 瞬时失败'))
      .mockRejectedValueOnce(new Error('IPC 瞬时失败'));
    const registry = createUnsavedGuardRegistry();
    let allow = false;
    const handler = vi.fn(async () => allow);
    registry.register(handler);
    await mountReady(fake, registry);

    await act(async () => {
      fake.triggerClose();
    });
    await waitFor(() => expect(handler).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(fake.cancelAppClose).toHaveBeenCalledTimes(3));
    expect(fake.confirmAppClose).not.toHaveBeenCalled();

    allow = true;
    await act(async () => {
      fake.triggerClose();
    });
    await waitFor(() => expect(handler).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(fake.confirmAppClose).toHaveBeenCalledTimes(1));
  });
});

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
