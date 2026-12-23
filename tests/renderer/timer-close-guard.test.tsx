// @vitest-environment jsdom
import { act, cleanup, render, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { WorkbenchApi } from '../../src/shared/contract';
import { createDefaultTimerSettings, type TimerSnapshot } from '../../src/shared/timer';
import { TimerProvider, useTimerController } from '../../src/renderer/timer/TimerContext';
import {
  createUnsavedGuardRegistry,
  type UnsavedGuardRegistry
} from '../../src/renderer/unsaved-guard';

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
  const api = {
    getTimerSnapshot,
    saveTimerSession,
    commitTimerRecords,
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
    commitTimerRecords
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
    await act(async () => {
      resolveLeave?.(true);
    });
    await waitFor(() => expect(fake.confirmAppClose).toHaveBeenCalledTimes(1));
    expect(fake.cancelAppClose).not.toHaveBeenCalled();
    unregister();
  });
});
