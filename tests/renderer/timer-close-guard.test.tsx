// @vitest-environment jsdom
import { act, cleanup, render, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { WorkbenchApi } from '../../src/shared/contract';
import { createDefaultTimerSettings } from '../../src/shared/timer';
import { TimerProvider } from '../../src/renderer/timer/TimerContext';
import {
  createUnsavedGuardRegistry,
  type UnsavedGuardRegistry
} from '../../src/renderer/unsaved-guard';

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
  const getTimerSnapshot = vi.fn(async () => ({
    subjects: [],
    records: [],
    settings: createDefaultTimerSettings(),
    activeSession: null
  }));
  const api = {
    getTimerSnapshot,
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
    confirmAppClose
  };
}

function mount(api: WorkbenchApi, registry: UnsavedGuardRegistry) {
  return render(
    <TimerProvider api={api} closeGuard={registry}>
      <div>timer-child</div>
    </TimerProvider>
  );
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('TimerProvider 关窗握手集成未保存修改守卫', () => {
  it('没有未保存修改时直接 confirm，不调用 hold/cancel', async () => {
    const fake = createCloseApi();
    const registry = createUnsavedGuardRegistry();
    mount(fake.api, registry);
    await waitFor(() => expect(fake.triggerClose).toBeDefined());
    // 等待初始快照加载完成
    await act(async () => {
      await Promise.resolve();
    });
    await act(async () => {
      fake.triggerClose();
    });
    await waitFor(() => expect(fake.confirmAppClose).toHaveBeenCalledTimes(1));
    expect(fake.holdAppClose).not.toHaveBeenCalled();
    expect(fake.cancelAppClose).not.toHaveBeenCalled();
  });

  it('用户取消关闭：hold 后不 confirm，调用 cancel 并恢复后续关窗能力', async () => {
    const fake = createCloseApi();
    const registry = createUnsavedGuardRegistry();
    let resolveLeave: ((allowed: boolean) => void) | null = null;
    const unregister = registry.register(
      () =>
        new Promise<boolean>((resolve) => {
          resolveLeave = resolve;
        })
    );
    mount(fake.api, registry);
    await act(async () => {
      await Promise.resolve();
    });

    await act(async () => {
      fake.triggerClose();
    });
    await waitFor(() => expect(fake.holdAppClose).toHaveBeenCalledTimes(1));
    expect(fake.confirmAppClose).not.toHaveBeenCalled();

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
    mount(fake.api, registry);
    await act(async () => {
      await Promise.resolve();
    });

    await act(async () => {
      fake.triggerClose();
    });
    await waitFor(() => expect(fake.holdAppClose).toHaveBeenCalledTimes(1));

    await act(async () => {
      resolveLeave?.(true);
    });
    await waitFor(() => expect(fake.confirmAppClose).toHaveBeenCalledTimes(1));
    expect(fake.cancelAppClose).not.toHaveBeenCalled();
    unregister();
  });
});
