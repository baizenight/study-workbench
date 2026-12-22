import { promises as fs } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openTimerStore } from '../../src/main/backend/timer-store';
import {
  APP_CLOSE_FALLBACK_TIMEOUT_MS,
  createCloseHandshake,
  pauseRunningTimerForClose,
  PAUSE_STORE_FALLBACK_TIMEOUT_MS
} from '../../src/main/timer-close';
import { createTimerSession } from '../../src/shared/timer-engine';
import { createDefaultTimerSettings } from '../../src/shared/timer';
import { createTempDir, pathExists, removeTempDir } from '../helpers/temp-dir';

describe('关窗暂停落盘与主进程关窗握手', () => {
  let dataRoot: string;

  beforeEach(async () => {
    dataRoot = await createTempDir();
  });

  afterEach(async () => {
    await removeTempDir(dataRoot);
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('正常关闭时把 running 会话在退出时刻暂停并落盘，重开显示已暂停且不含关闭期间', async () => {
    const store = await openTimerStore({ dataRoot, makeId: () => 'sub_1' });
    await store.addSubject({ name: '数学' });
    const startedMs = Date.parse('2026-12-22T01:00:00.000Z');
    const session = createTimerSession({
      mode: 'stopwatch',
      subject: { id: 'sub_1', name: '数学' },
      settings: createDefaultTimerSettings(),
      nowMs: startedMs
    });
    await store.saveTimerSession({ session });

    const closeAtMs = startedMs + 7_500;
    expect(await pauseRunningTimerForClose(store, closeAtMs)).toBe(true);

    const closed = await store.getTimerSnapshot();
    expect(closed.activeSession).toMatchObject({
      status: 'paused',
      accumulatedMs: 7_500,
      runAnchorMs: null
    });
    expect(closed.records).toEqual([]);

    // 关闭期间过去很久（超过任何倒计时/番茄钟时长），重开仍是退出时刻的暂停状态、无补写记录。
    const reopened = await openTimerStore({ dataRoot });
    const afterReopen = await reopened.getTimerSnapshot();
    expect(afterReopen.activeSession).toMatchObject({
      status: 'paused',
      accumulatedMs: 7_500,
      runAnchorMs: null
    });
    expect(afterReopen.records).toEqual([]);
  });

  it('空闲或已暂停时关闭不改写会话', async () => {
    const store = await openTimerStore({ dataRoot, makeId: () => 'sub_1' });
    expect(await pauseRunningTimerForClose(store, Date.now())).toBe(false);
    expect(await store.getTimerSnapshot()).toEqual({
      subjects: [],
      records: [],
      settings: createDefaultTimerSettings(),
      activeSession: null
    });

    await store.addSubject({ name: '数学' });
    await store.updateTimerSettings({ countdownMinutes: 1 });
    const startedMs = Date.parse('2026-12-22T01:00:00.000Z');
    const session = createTimerSession({
      mode: 'countdown',
      subject: { id: 'sub_1', name: '数学' },
      settings: { ...createDefaultTimerSettings(), countdownMinutes: 1 },
      nowMs: startedMs
    });
    const paused = { ...session, status: 'paused' as const, accumulatedMs: 1000, runAnchorMs: null };
    await store.saveTimerSession({ session: paused });
    const before = await fs.readFile(path.join(dataRoot, 'timer.json'), 'utf8');

    expect(await pauseRunningTimerForClose(store, startedMs + 10 * 60_000)).toBe(false);
    expect(await fs.readFile(path.join(dataRoot, 'timer.json'), 'utf8')).toBe(before);
    expect((await store.getTimerSnapshot()).activeSession).toMatchObject({
      status: 'paused',
      accumulatedMs: 1000
    });
  });

  it('关窗握手：发送一次请求，渲染层确认后销毁窗口并取消兜底', () => {
    vi.useFakeTimers();
    const sendCloseRequest = vi.fn();
    const pauseStore = vi.fn(async () => undefined);
    const destroyWindow = vi.fn();
    const handshake = createCloseHandshake({ sendCloseRequest, pauseStore, destroyWindow });

    expect(handshake.isClosing()).toBe(false);
    handshake.begin();
    handshake.begin();
    expect(handshake.isClosing()).toBe(true);
    expect(sendCloseRequest).toHaveBeenCalledTimes(1);
    expect(destroyWindow).not.toHaveBeenCalled();

    handshake.confirm();
    expect(destroyWindow).toHaveBeenCalledTimes(1);
    handshake.confirm();
    expect(destroyWindow).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(APP_CLOSE_FALLBACK_TIMEOUT_MS + 100);
    expect(pauseStore).not.toHaveBeenCalled();
    expect(destroyWindow).toHaveBeenCalledTimes(1);
  });

  it('关窗握手：渲染层未确认时超时兜底暂停 store 后销毁窗口', async () => {
    vi.useFakeTimers();
    const sendCloseRequest = vi.fn();
    const pauseStore = vi.fn(async () => undefined);
    const destroyWindow = vi.fn();
    const handshake = createCloseHandshake({
      sendCloseRequest,
      pauseStore,
      destroyWindow,
      timeoutMs: 500
    });

    handshake.begin();
    vi.advanceTimersByTime(499);
    expect(pauseStore).not.toHaveBeenCalled();
    expect(destroyWindow).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1);
    expect(pauseStore).toHaveBeenCalledTimes(1);
    expect(destroyWindow).toHaveBeenCalledTimes(1);

    handshake.confirm();
    expect(destroyWindow).toHaveBeenCalledTimes(1);
  });

  it('关窗握手：兜底 pauseStore 永不 resolve 时仍会在独立短超时后销毁窗口', async () => {
    vi.useFakeTimers();
    const pauseStore = vi.fn(() => new Promise<void>(() => undefined));
    const destroyWindow = vi.fn();
    const handshake = createCloseHandshake({
      sendCloseRequest: vi.fn(),
      pauseStore,
      destroyWindow,
      timeoutMs: 500
    });

    handshake.begin();
    await vi.advanceTimersByTimeAsync(500);
    expect(pauseStore).toHaveBeenCalledTimes(1);
    expect(destroyWindow).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(PAUSE_STORE_FALLBACK_TIMEOUT_MS);
    expect(destroyWindow).toHaveBeenCalledTimes(1);

    handshake.confirm();
    expect(destroyWindow).toHaveBeenCalledTimes(1);
  });

  it('关窗握手：兜底暂停失败仍销毁窗口，且不会重复销毁', async () => {
    vi.useFakeTimers();
    const pauseStore = vi.fn(async () => {
      throw new Error('disk busy');
    });
    const destroyWindow = vi.fn();
    const handshake = createCloseHandshake({
      sendCloseRequest: vi.fn(),
      pauseStore,
      destroyWindow,
      timeoutMs: 100
    });

    handshake.begin();
    await vi.advanceTimersByTimeAsync(100);
    expect(pauseStore).toHaveBeenCalledTimes(1);
    expect(destroyWindow).toHaveBeenCalledTimes(1);
  });

  it('关窗请求发送失败时仍走超时兜底', async () => {
    vi.useFakeTimers();
    const pauseStore = vi.fn(async () => undefined);
    const destroyWindow = vi.fn();
    const handshake = createCloseHandshake({
      sendCloseRequest: () => {
        throw new Error('webContents destroyed');
      },
      pauseStore,
      destroyWindow,
      timeoutMs: 50
    });

    handshake.begin();
    await vi.advanceTimersByTimeAsync(50);
    expect(pauseStore).toHaveBeenCalledTimes(1);
    expect(destroyWindow).toHaveBeenCalledTimes(1);
    expect(await pathExists(path.join(dataRoot, 'timer.json'))).toBe(false);
  });
});
