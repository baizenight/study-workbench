import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { registerTimerIpc } from '../../src/main/backend/timer-ipc';
import { openTimerStore, type TimerStore } from '../../src/main/backend/timer-store';
import { createWorkbenchApi } from '../../src/preload/api';
import { IPC_CHANNELS } from '../../src/shared/contract';
import {
  createEmptyTimerSnapshot,
  toLocalDateKey,
  type ActiveTimerSession,
  type TimerRecord
} from '../../src/shared/timer';
import { createFakeIpcMain } from '../helpers/fake-ipc';
import { createTempDir, removeTempDir } from '../helpers/temp-dir';

const TIMER_CHANNELS = [
  IPC_CHANNELS.getTimerSnapshot,
  IPC_CHANNELS.addSubject,
  IPC_CHANNELS.renameSubject,
  IPC_CHANNELS.deleteSubject,
  IPC_CHANNELS.updateTimerSettings,
  IPC_CHANNELS.saveTimerSession,
  IPC_CHANNELS.commitTimerRecords,
  IPC_CHANNELS.confirmAppClose
] as const;

function sequentialIds(prefix = 'sub'): () => string {
  let counter = 0;
  return () => `${prefix}_${(counter += 1)}`;
}

function makeSession(overrides: Partial<ActiveTimerSession> = {}): ActiveTimerSession {
  return {
    mode: 'stopwatch',
    subjectId: 'sub_1',
    subjectName: '数学',
    status: 'running',
    startedAt: '2026-12-22T01:00:00.000Z',
    accumulatedMs: 0,
    runAnchorMs: Date.parse('2026-12-22T01:00:00.000Z'),
    countdownMs: 0,
    pomodoroFocusMs: 0,
    pomodoroRestMs: 0,
    phase: 'focus',
    phaseStartedAt: '2026-12-22T01:00:00.000Z',
    round: 0,
    ...overrides
  };
}

function makeRecord(overrides: Partial<TimerRecord> = {}): TimerRecord {
  return {
    id: 'rec-1',
    subjectId: 'sub_1',
    subjectName: '数学',
    mode: 'stopwatch',
    startedAt: '2026-12-22T01:00:00.000Z',
    endedAt: '2026-12-22T01:10:00.000Z',
    effectiveSeconds: 600,
    date: toLocalDateKey('2026-12-22T01:00:00.000Z'),
    ...overrides
  };
}

describe('计时器 IPC 注册与信任边界', () => {
  let dataRoot: string;
  let store: TimerStore;

  beforeEach(async () => {
    dataRoot = await createTempDir();
    store = await openTimerStore({ dataRoot, makeId: sequentialIds('sub') });
  });

  afterEach(async () => {
    await removeTempDir(dataRoot);
  });

  it('不受信任来源的调用在进入存储层前被全部计时通道拒绝', async () => {
    const { ipcMain, invoke } = createFakeIpcMain();
    registerTimerIpc(ipcMain, store, { isTrustedSender: () => false });

    for (const channel of TIMER_CHANNELS) {
      await expect(invoke(channel, { name: '越权' })).rejects.toThrow('拒绝来自不受信任来源的请求');
    }

    const api = createWorkbenchApi(invoke);
    await expect(api.getTimerSnapshot()).rejects.toThrow('拒绝来自不受信任来源的请求');
    await expect(api.addSubject({ name: '越权' })).rejects.toThrow('拒绝来自不受信任来源的请求');
    await expect(api.renameSubject({ id: 'sub_1', name: '越权' })).rejects.toThrow(
      '拒绝来自不受信任来源的请求'
    );
    await expect(api.deleteSubject({ id: 'sub_1' })).rejects.toThrow('拒绝来自不受信任来源的请求');
    await expect(api.updateTimerSettings({ mode: 'countdown' })).rejects.toThrow(
      '拒绝来自不受信任来源的请求'
    );
    await expect(api.saveTimerSession({ session: null })).rejects.toThrow('拒绝来自不受信任来源的请求');
    await expect(api.commitTimerRecords({ records: [], session: null })).rejects.toThrow(
      '拒绝来自不受信任来源的请求'
    );
    await expect(api.confirmAppClose()).rejects.toThrow('拒绝来自不受信任来源的请求');

    expect(await store.getTimerSnapshot()).toEqual(createEmptyTimerSnapshot());
  });

  it('可信来源可经全部计时通道驱动真实存储并返回快照', async () => {
    const { ipcMain, invoke } = createFakeIpcMain();
    const onAppCloseConfirmed = vi.fn();
    registerTimerIpc(ipcMain, store, { isTrustedSender: () => true, onAppCloseConfirmed });
    const api = createWorkbenchApi(invoke);

    expect(await api.getTimerSnapshot()).toEqual(createEmptyTimerSnapshot());

    const withSubject = await api.addSubject({ name: '  数学  ' });
    const subject = withSubject.subjects[0]!;
    expect(subject).toMatchObject({ id: 'sub_1', name: '数学' });
    expect(withSubject.settings.selectedSubjectId).toBeNull();

    const configured = await api.updateTimerSettings({
      mode: 'countdown',
      countdownMinutes: 40,
      selectedSubjectId: subject.id
    });
    expect(configured.settings).toMatchObject({
      mode: 'countdown',
      countdownMinutes: 40,
      selectedSubjectId: subject.id
    });

    const session = makeSession({
      subjectId: subject.id,
      subjectName: '旧名称',
      mode: 'countdown',
      countdownMs: 40 * 60 * 1000
    });
    const saved = await api.saveTimerSession({ session });
    expect(saved.activeSession).toEqual({ ...session, subjectName: '数学' });

    const record = makeRecord({
      id: 'rec-1',
      subjectId: subject.id,
      subjectName: '数学',
      mode: 'countdown',
      effectiveSeconds: 600,
      endedAt: '2026-12-22T01:10:00.000Z'
    });
    const committed = await api.commitTimerRecords({ records: [record], session: null });
    expect(committed.records).toEqual([record]);
    expect(committed.activeSession).toBeNull();

    const renamed = await api.renameSubject({ id: subject.id, name: '高数' });
    expect(renamed.subjects[0]?.name).toBe('高数');
    expect(renamed.records[0]?.subjectName).toBe('高数');

    const deleted = await api.deleteSubject({ id: subject.id });
    expect(deleted.subjects).toEqual([]);
    expect(deleted.records).toHaveLength(1);
    expect(deleted.settings.selectedSubjectId).toBeNull();
    expect(await api.confirmAppClose()).toBeUndefined();
    expect(onAppCloseConfirmed).toHaveBeenCalledTimes(1);
  });

  it('存储层校验错误经 IPC 原样拒绝且不改变快照', async () => {
    const { ipcMain, invoke } = createFakeIpcMain();
    registerTimerIpc(ipcMain, store, { isTrustedSender: () => true });
    const api = createWorkbenchApi(invoke);

    await api.addSubject({ name: '数学' });
    await api.addSubject({ name: '英语' });
    await expect(api.updateTimerSettings({ mode: 'invalid' as never })).rejects.toThrow('计时模式无效');
    await api.saveTimerSession({ session: makeSession({ subjectId: 'sub_1', subjectName: '数学' }) });
    const before = await api.getTimerSnapshot();

    await expect(api.addSubject({ name: '数学' })).rejects.toThrow('已存在同名科目');
    await expect(api.renameSubject({ id: 'missing', name: '新名字' })).rejects.toThrow('科目不存在');
    await expect(api.deleteSubject({ id: 'sub_1' })).rejects.toThrow('该科目正在计时中，无法删除');
    await expect(api.deleteSubject({ id: 'missing' })).rejects.toThrow('科目不存在');
    await expect(api.updateTimerSettings({ mode: 'countdown' })).rejects.toThrow('计时进行中，无法修改设置');
    await expect(
      api.saveTimerSession({ session: makeSession({ subjectId: 'ghost', subjectName: '数学' }) })
    ).rejects.toThrow('科目不存在');
    await expect(
      api.commitTimerRecords({
        records: [makeRecord({ id: 'dup' }), makeRecord({ id: 'dup' })],
        session: null
      })
    ).rejects.toThrow('计时记录已存在');

    expect(await api.getTimerSnapshot()).toEqual(before);
  });

  it('getTimerSnapshot 忽略调用方传来的负载', async () => {
    const { ipcMain, invoke } = createFakeIpcMain();
    registerTimerIpc(ipcMain, store, { isTrustedSender: () => true });
    await store.addSubject({ name: '数学' });

    const withoutPayload = await invoke(IPC_CHANNELS.getTimerSnapshot);
    const withGarbage = await invoke(IPC_CHANNELS.getTimerSnapshot, { unexpected: true });
    expect(withoutPayload).toEqual(await store.getTimerSnapshot());
    expect(withGarbage).toEqual(withoutPayload);
  });

  it('信任守卫收到原始事件对象', async () => {
    const seen: unknown[] = [];
    const { ipcMain, invoke } = createFakeIpcMain();
    registerTimerIpc(ipcMain, store, {
      isTrustedSender: (event) => {
        seen.push(event);
        return true;
      }
    });

    const event = { senderFrame: { url: 'file:///app/index.html', parent: null } };
    await invoke(IPC_CHANNELS.getTimerSnapshot, undefined, event);
    expect(seen).toEqual([event]);
  });
});
