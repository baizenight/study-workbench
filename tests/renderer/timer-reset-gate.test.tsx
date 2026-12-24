// @vitest-environment jsdom
import { act, cleanup, render, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { WorkbenchApi } from '../../src/shared/contract';
import {
  createDefaultTimerSettings,
  type TimerRecord,
  type TimerSnapshot
} from '../../src/shared/timer';
import { createDataResetGate } from '../../src/renderer/data-reset-gate';
import { TimerProvider, useTimerController } from '../../src/renderer/timer/TimerContext';

const SUBJECT_CREATED_AT = '2026-12-23T00:00:00.000Z';
const BASE_NOW = Date.parse('2026-12-23T08:00:00.000Z');

function deferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function baseSnapshot(overrides: Partial<TimerSnapshot> = {}): TimerSnapshot {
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
    activeSession: null,
    ...overrides
  };
}

function createFakeTimerApi(initial: TimerSnapshot) {
  let snapshot = initial;
  const getTimerSnapshot = vi.fn(async () => snapshot);
  const saveTimerSession = vi.fn(async (input: unknown) => {
    const session = (input as { session: TimerSnapshot['activeSession'] }).session;
    snapshot = { ...snapshot, activeSession: session ? { ...session } : null };
    return snapshot;
  });
  const commitTimerRecords = vi.fn(async (input: unknown) => {
    const payload = input as { records: TimerRecord[]; session: TimerSnapshot['activeSession'] };
    snapshot = {
      ...snapshot,
      records: [...snapshot.records, ...payload.records],
      activeSession: payload.session ? { ...payload.session } : null
    };
    return snapshot;
  });
  const addSubject = vi.fn(async (input: unknown) => {
    const name = (input as { name: string }).name;
    snapshot = {
      ...snapshot,
      subjects: [
        ...snapshot.subjects,
        {
          id: `sub-${snapshot.subjects.length + 1}`,
          name,
          createdAt: SUBJECT_CREATED_AT,
          updatedAt: SUBJECT_CREATED_AT
        }
      ]
    };
    return snapshot;
  });
  const api = {
    getTimerSnapshot,
    saveTimerSession,
    commitTimerRecords,
    addSubject,
    onAppCloseRequest: () => () => undefined,
    holdAppClose: vi.fn(async () => undefined),
    cancelAppClose: vi.fn(async () => undefined),
    confirmAppClose: vi.fn(async () => undefined)
  } as unknown as WorkbenchApi;
  return { api, getTimerSnapshot, saveTimerSession, commitTimerRecords, addSubject };
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('TimerProvider 数据重置门控', () => {
  it('门控挂起后停止运行中心跳与阶段边界写盘，恢复后继续推进', async () => {
    let nowMs = BASE_NOW;
    const fake = createFakeTimerApi(
      baseSnapshot({
        settings: {
          ...createDefaultTimerSettings(),
          mode: 'pomodoro',
          pomodoroFocusMinutes: 1,
          pomodoroRestMinutes: 1,
          selectedSubjectId: 'sub-1'
        }
      })
    );
    const resetGate = createDataResetGate();
    let controller: ReturnType<typeof useTimerController> | null = null;
    function Capture(): null {
      controller = useTimerController();
      return null;
    }
    render(
      <TimerProvider api={fake.api} now={() => nowMs} tickMs={15} resetGate={resetGate}>
        <Capture />
      </TimerProvider>
    );
    await waitFor(() => expect(fake.getTimerSnapshot).toHaveBeenCalledTimes(1));
    await act(async () => {
      await Promise.resolve();
    });
    expect(controller).not.toBeNull();
    await act(async () => {
      await controller!.start();
    });
    expect(fake.saveTimerSession).toHaveBeenCalledTimes(1);
    const saveCallsAfterStart = fake.saveTimerSession.mock.calls.length;
    const commitCallsAfterStart = fake.commitTimerRecords.mock.calls.length;

    resetGate.suspend();
    // 推进超过心跳阈值与番茄钟阶段时长，等待多个 tick 周期；门控期间不得写入。
    nowMs = BASE_NOW + 70_000;
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 90));
    });
    expect(fake.saveTimerSession).toHaveBeenCalledTimes(saveCallsAfterStart);
    expect(fake.commitTimerRecords).toHaveBeenCalledTimes(commitCallsAfterStart);

    // 恢复门控后（例如重置失败）旧 Provider 仍可继续正常推进并写盘。
    resetGate.resume();
    await waitFor(() => expect(fake.commitTimerRecords.mock.calls.length).toBeGreaterThan(commitCallsAfterStart), {
      timeout: 1500
    });
  });

  it('挂起前已入队但尚未开始的任务在真正执行前被二次拦下', async () => {
    const fake = createFakeTimerApi(baseSnapshot());
    const loadGate = deferred<TimerSnapshot>();
    fake.getTimerSnapshot.mockImplementationOnce(() => loadGate.promise);
    const resetGate = createDataResetGate();
    let controller: ReturnType<typeof useTimerController> | null = null;
    function Capture(): null {
      controller = useTimerController();
      return null;
    }
    render(
      <TimerProvider api={fake.api} now={() => BASE_NOW} tickMs={15} resetGate={resetGate}>
        <Capture />
      </TimerProvider>
    );
    expect(controller).not.toBeNull();
    // 初始加载占住串行队列：addSubject 此时只是入队，尚未执行。
    const queued = controller!.addSubject('物理');
    resetGate.suspend();
    loadGate.resolve(baseSnapshot());
    await expect(queued).rejects.toThrow('正在重置数据');
    expect(fake.addSubject).not.toHaveBeenCalled();
  });

  it('门控挂起期间用户计时操作也不会发往后端', async () => {
    let nowMs = BASE_NOW;
    const fake = createFakeTimerApi(baseSnapshot());
    const resetGate = createDataResetGate();
    let controller: ReturnType<typeof useTimerController> | null = null;
    function Capture(): null {
      controller = useTimerController();
      return null;
    }
    render(
      <TimerProvider api={fake.api} now={() => nowMs} tickMs={15} resetGate={resetGate}>
        <Capture />
      </TimerProvider>
    );
    await waitFor(() => expect(fake.getTimerSnapshot).toHaveBeenCalledTimes(1));
    await act(async () => {
      await Promise.resolve();
    });
    resetGate.suspend();
    await expect(controller!.addSubject('物理')).rejects.toThrow('正在重置数据');
    expect(fake.saveTimerSession).not.toHaveBeenCalled();
    nowMs = BASE_NOW + 20_000;
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 60));
    });
    expect(fake.saveTimerSession).not.toHaveBeenCalled();
    expect(fake.commitTimerRecords).not.toHaveBeenCalled();
  });
});
