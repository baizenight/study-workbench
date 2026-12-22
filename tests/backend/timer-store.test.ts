import { promises as fs } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openTimerStore } from '../../src/main/backend/timer-store';
import {
  createEmptyTimerSnapshot,
  summarizeBySubject,
  type ActiveTimerSession,
  type TimerRecord
} from '../../src/shared/timer';
import { createTempDir, pathExists, removeTempDir } from '../helpers/temp-dir';

function sequentialIds(prefix = 'sub'): () => string {
  let counter = 0;
  return () => `${prefix}_${(counter += 1)}`;
}

function tickingNow(startIso = '2026-12-22T01:00:00.000Z'): () => Date {
  const start = Date.parse(startIso);
  let tick = 0;
  return () => new Date(start + tick++ * 1000);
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
    countdownMs: 25 * 60 * 1000,
    pomodoroFocusMs: 25 * 60 * 1000,
    pomodoroRestMs: 5 * 60 * 1000,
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
    date: '2026-12-22',
    ...overrides
  };
}

describe('计时器与科目数据存储', () => {
  let dataRoot: string;

  beforeEach(async () => {
    dataRoot = await createTempDir();
  });

  afterEach(async () => {
    await removeTempDir(dataRoot);
  });

  it('初始为空快照，首次写入才创建 timer.json，返回快照为独立副本', async () => {
    const store = await openTimerStore({ dataRoot, makeId: sequentialIds('sub'), now: tickingNow() });
    const empty = await store.getTimerSnapshot();
    expect(empty).toEqual(createEmptyTimerSnapshot());
    expect(empty.settings).toEqual({
      mode: 'stopwatch',
      countdownMinutes: 25,
      pomodoroFocusMinutes: 25,
      pomodoroRestMinutes: 5,
      selectedSubjectId: null
    });

    const timerFile = path.join(dataRoot, 'timer.json');
    expect(await pathExists(timerFile)).toBe(false);

    const afterAdd = await store.addSubject({ name: '数学' });
    expect(afterAdd.subjects).toEqual([
      {
        id: 'sub_1',
        name: '数学',
        createdAt: '2026-12-22T01:00:00.000Z',
        updatedAt: '2026-12-22T01:00:00.000Z'
      }
    ]);
    expect(afterAdd.settings.selectedSubjectId).toBeNull();
    expect(await pathExists(timerFile)).toBe(true);

    const raw = JSON.parse(await fs.readFile(timerFile, 'utf8'));
    expect(raw).toEqual({
      version: 1,
      subjects: afterAdd.subjects,
      records: [],
      settings: createEmptyTimerSnapshot().settings,
      activeSession: null
    });

    afterAdd.subjects[0]!.name = '外部篡改';
    afterAdd.settings.mode = 'countdown';
    const fresh = await store.getTimerSnapshot();
    expect(fresh.subjects[0]?.name).toBe('数学');
    expect(fresh.settings.mode).toBe('stopwatch');
  });

  it('拒绝无效的数据目录', async () => {
    await expect(openTimerStore({ dataRoot: '   ' })).rejects.toThrow('数据目录无效');
    await expect(openTimerStore(null as never)).rejects.toThrow('数据目录无效');
  });

  it('默认科目标识使用 sub_ 前缀且保证唯一；makeId 冲突时继续尝试', async () => {
    const defaultStore = await openTimerStore({ dataRoot });
    const first = await defaultStore.addSubject({ name: '数学' });
    const second = await defaultStore.addSubject({ name: '英语' });
    const idPattern = /^sub_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
    expect(second.subjects[0]?.id).toMatch(idPattern);
    expect(second.subjects[1]?.id).toMatch(idPattern);
    expect(first.subjects[0]?.id).not.toBe(second.subjects[1]?.id);

    const otherRoot = await createTempDir();
    try {
      const ids = ['sub_1', 'sub_1', 'sub_2'];
      let index = 0;
      const colliding = await openTimerStore({
        dataRoot: otherRoot,
        makeId: () => ids[Math.min(index++, ids.length - 1)]!
      });
      await colliding.addSubject({ name: '数学' });
      const after = await colliding.addSubject({ name: '英语' });
      expect(after.subjects.map((subject) => subject.id)).toEqual(['sub_1', 'sub_2']);
    } finally {
      await removeTempDir(otherRoot);
    }
  });

  it('新增科目会裁剪名称、不自动选中，并拒绝非法或重复名称', async () => {
    const store = await openTimerStore({ dataRoot, makeId: sequentialIds('sub'), now: tickingNow() });

    const snapshot = await store.addSubject({ name: '  数学  ' });
    expect(snapshot.subjects).toHaveLength(1);
    expect(snapshot.subjects[0]?.name).toBe('数学');
    expect(snapshot.settings.selectedSubjectId).toBeNull();

    await store.addSubject({ name: 'Math' });
    await store.addSubject({ name: 'math' });
    expect((await store.getTimerSnapshot()).subjects.map((subject) => subject.name)).toEqual(['数学', 'Math', 'math']);

    await expect(store.addSubject({ name: '  数学 ' })).rejects.toThrow('已存在同名科目');
    await expect(store.addSubject({ name: '   ' })).rejects.toThrow('科目名称不能为空');
    await expect(store.addSubject({ name: 'a'.repeat(31) })).rejects.toThrow('科目名称不能超过 30 个字符');
    await expect(store.addSubject({ name: 'bad\u0000name' })).rejects.toThrow('科目名称不能包含控制字符');
    await expect(store.addSubject({ name: 123 as unknown as string })).rejects.toThrow('科目名称必须是文本');
    await expect(store.addSubject(null as never)).rejects.toThrow('科目名称必须是文本');

    expect((await store.getTimerSnapshot()).subjects).toHaveLength(3);
  });

  it('重命名同步更新科目、历史记录快照与进行中会话，并校验重名与不存在', async () => {
    const store = await openTimerStore({ dataRoot, makeId: sequentialIds('sub'), now: tickingNow() });
    await store.addSubject({ name: '数学' });
    await store.addSubject({ name: '英语' });

    const session = makeSession({ subjectId: 'sub_1', subjectName: '数学' });
    const records = [
      makeRecord({ id: 'r1', subjectId: 'sub_1', subjectName: '数学' }),
      makeRecord({ id: 'r2', subjectId: 'sub_2', subjectName: '英语' })
    ];
    await store.commitTimerRecords({ records, session });

    const renamed = await store.renameSubject({ id: 'sub_1', name: '  高等数学  ' });
    const renamedSubject = renamed.subjects.find((subject) => subject.id === 'sub_1');
    expect(renamedSubject).toMatchObject({ name: '高等数学' });
    expect(renamedSubject?.updatedAt).not.toBe(renamedSubject?.createdAt);
    expect(renamed.records.find((record) => record.id === 'r1')?.subjectName).toBe('高等数学');
    expect(renamed.records.find((record) => record.id === 'r2')?.subjectName).toBe('英语');
    expect(renamed.activeSession?.subjectName).toBe('高等数学');

    await expect(store.renameSubject({ id: 'missing', name: '新名字' })).rejects.toThrow('科目不存在');
    await expect(store.renameSubject({ id: 'sub_1', name: '英语' })).rejects.toThrow('已存在同名科目');
    await expect(store.renameSubject({ id: 'sub_1', name: '' })).rejects.toThrow('科目名称不能为空');
    await expect(store.renameSubject({ id: 123 as never, name: '新名字' })).rejects.toThrow('科目不存在');
    await expect(store.renameSubject(null as never)).rejects.toThrow('科目名称必须是文本');

    const untouched = await store.getTimerSnapshot();
    expect(untouched.subjects.find((subject) => subject.id === 'sub_1')?.name).toBe('高等数学');
    expect(untouched.subjects.find((subject) => subject.id === 'sub_2')?.name).toBe('英语');
    expect(untouched.records.find((record) => record.id === 'r1')?.subjectName).toBe('高等数学');
    expect(untouched.activeSession?.subjectName).toBe('高等数学');

    const sameName = await store.renameSubject({ id: 'sub_1', name: '高等数学' });
    expect(sameName.subjects.find((subject) => subject.id === 'sub_1')?.name).toBe('高等数学');

    const reopened = await openTimerStore({ dataRoot });
    const persisted = await reopened.getTimerSnapshot();
    expect(persisted.records.find((record) => record.id === 'r1')?.subjectName).toBe('高等数学');
    expect(persisted.activeSession?.subjectName).toBe('高等数学');
  });

  it('删除科目会清空选中项但保留历史记录；进行中的科目不可删除；统计保留已删除科目口径', async () => {
    const store = await openTimerStore({ dataRoot, makeId: sequentialIds('sub'), now: tickingNow() });
    await store.addSubject({ name: '数学' });
    await store.addSubject({ name: '英语' });
    await store.updateTimerSettings({ selectedSubjectId: 'sub_1' });

    await store.commitTimerRecords({
      records: [
        makeRecord({
          id: 'r1',
          subjectId: 'sub_1',
          subjectName: '数学',
          startedAt: '2026-12-22T00:50:00.000Z',
          endedAt: '2026-12-22T01:00:00.000Z',
          effectiveSeconds: 300
        }),
        makeRecord({
          id: 'r2',
          subjectId: 'sub_1',
          subjectName: '数学',
          startedAt: '2026-12-22T01:50:00.000Z',
          endedAt: '2026-12-22T02:00:00.000Z',
          effectiveSeconds: 200
        })
      ],
      session: null
    });

    await store.saveTimerSession({ session: makeSession({ subjectId: 'sub_2', subjectName: '英语' }) });
    await expect(store.deleteSubject({ id: 'sub_2' })).rejects.toThrow('该科目正在计时中，无法删除');
    const blocked = await store.getTimerSnapshot();
    expect(blocked.subjects).toHaveLength(2);
    expect(blocked.activeSession?.subjectId).toBe('sub_2');

    await store.saveTimerSession({ session: null });
    const deleted = await store.deleteSubject({ id: 'sub_1' });
    expect(deleted.subjects.map((subject) => subject.id)).toEqual(['sub_2']);
    expect(deleted.settings.selectedSubjectId).toBeNull();
    expect(deleted.records).toHaveLength(2);
    expect(deleted.records.every((record) => record.subjectId === 'sub_1')).toBe(true);
    expect(deleted.records.map((record) => record.id)).toEqual(['r2', 'r1']);
    expect(deleted.records[0]?.subjectName).toBe('数学');

    const summaries = summarizeBySubject(deleted.records, deleted.subjects);
    expect(summaries).toEqual([
      {
        subjectId: 'sub_1',
        label: '数学（已删除）',
        deleted: true,
        effectiveSeconds: 500,
        recordCount: 2
      }
    ]);

    await expect(store.deleteSubject({ id: 'unknown' })).rejects.toThrow('科目不存在');
    await expect(store.deleteSubject(null as never)).rejects.toThrow('科目不存在');

    const reopened = await openTimerStore({ dataRoot });
    expect(await reopened.getTimerSnapshot()).toEqual(deleted);
  });

  it('更新计时设置会校验各字段、支持部分更新、允许计时中修改并持久化', async () => {
    const store = await openTimerStore({ dataRoot, makeId: sequentialIds('sub'), now: tickingNow() });
    await store.addSubject({ name: '数学' });
    await store.addSubject({ name: '英语' });
    const initial = createEmptyTimerSnapshot().settings;

    await expect(store.updateTimerSettings(null as never)).rejects.toThrow('计时设置无效');
    await expect(store.updateTimerSettings([] as never)).rejects.toThrow('计时设置无效');
    await expect(store.updateTimerSettings('x' as never)).rejects.toThrow('计时设置无效');
    await expect(store.updateTimerSettings({ mode: 'other' as never })).rejects.toThrow('计时模式无效');
    await expect(store.updateTimerSettings({ countdownMinutes: 0 })).rejects.toThrow(
      '倒计时时长必须在 1–600 分钟之间'
    );
    await expect(store.updateTimerSettings({ countdownMinutes: 601 })).rejects.toThrow(
      '倒计时时长必须在 1–600 分钟之间'
    );
    await expect(store.updateTimerSettings({ countdownMinutes: 1.5 })).rejects.toThrow(
      '倒计时时长必须是整数分钟'
    );
    await expect(store.updateTimerSettings({ countdownMinutes: Number.NaN })).rejects.toThrow(
      '倒计时时长必须是整数分钟'
    );
    await expect(store.updateTimerSettings({ pomodoroFocusMinutes: 0 })).rejects.toThrow(
      '专注时长必须在 1–600 分钟之间'
    );
    await expect(store.updateTimerSettings({ pomodoroRestMinutes: 601 })).rejects.toThrow(
      '休息时长必须在 1–600 分钟之间'
    );
    await expect(store.updateTimerSettings({ pomodoroRestMinutes: '5' as never })).rejects.toThrow(
      '休息时长必须是整数分钟'
    );
    await expect(store.updateTimerSettings({ selectedSubjectId: 'ghost' })).rejects.toThrow('科目不存在');
    await expect(store.updateTimerSettings({ selectedSubjectId: 123 as never })).rejects.toThrow('科目选择无效');
    expect((await store.getTimerSnapshot()).settings).toEqual(initial);

    const afterCountdown = await store.updateTimerSettings({ countdownMinutes: 45 });
    expect(afterCountdown.settings).toEqual({ ...initial, countdownMinutes: 45 });

    const afterAll = await store.updateTimerSettings({
      mode: 'pomodoro',
      pomodoroFocusMinutes: 50,
      pomodoroRestMinutes: 10,
      selectedSubjectId: 'sub_1'
    });
    expect(afterAll.settings).toEqual({
      mode: 'pomodoro',
      countdownMinutes: 45,
      pomodoroFocusMinutes: 50,
      pomodoroRestMinutes: 10,
      selectedSubjectId: 'sub_1'
    });

    const cleared = await store.updateTimerSettings({ selectedSubjectId: null });
    expect(cleared.settings.selectedSubjectId).toBeNull();
    expect(cleared.settings.mode).toBe('pomodoro');

    await store.saveTimerSession({ session: makeSession({ subjectId: 'sub_1', subjectName: '数学' }) });
    const whileActive = await store.updateTimerSettings({ countdownMinutes: 30, selectedSubjectId: 'sub_2' });
    expect(whileActive.activeSession?.subjectId).toBe('sub_1');
    expect(whileActive.settings.countdownMinutes).toBe(30);
    expect(whileActive.settings.selectedSubjectId).toBe('sub_2');

    await expect(
      store.updateTimerSettings({ countdownMinutes: 50, selectedSubjectId: 'ghost' })
    ).rejects.toThrow('科目不存在');
    await expect(store.updateTimerSettings({ countdownMinutes: 50, mode: 'bad' as never })).rejects.toThrow(
      '计时模式无效'
    );
    expect((await store.getTimerSnapshot()).settings).toEqual(whileActive.settings);

    const reopened = await openTimerStore({ dataRoot });
    const persisted = await reopened.getTimerSnapshot();
    expect(persisted.settings).toEqual(whileActive.settings);
    expect(persisted.activeSession).toEqual(whileActive.activeSession);
  });

  it('保存计时会话支持运行/暂停与 null 清除，并严格校验字段与科目', async () => {
    const store = await openTimerStore({ dataRoot, makeId: sequentialIds('sub'), now: tickingNow() });
    await store.addSubject({ name: '数学' });

    const running = makeSession({ subjectId: 'sub_1', subjectName: '旧名称' });
    const saved = await store.saveTimerSession({ session: running });
    expect(saved.activeSession).toEqual({ ...running, subjectName: '数学' });

    const paused = { ...running, status: 'paused' as const, runAnchorMs: null };
    const pausedSnapshot = await store.saveTimerSession({ session: paused });
    const normalizedPaused = { ...paused, subjectName: '数学' };
    expect(pausedSnapshot.activeSession).toEqual(normalizedPaused);

    const invalidSessions: Array<{ session: unknown; message: string }> = [
      { session: 123, message: '计时会话无效' },
      { session: undefined, message: '计时会话无效' },
      { session: [], message: '计时会话无效' },
      { session: {}, message: '计时会话无效' },
      { session: { ...running, subjectId: '' }, message: '计时会话无效' },
      { session: { ...running, subjectId: 'ghost' }, message: '科目不存在' },
      { session: { ...running, subjectName: 123 }, message: '计时会话无效' },
      { session: { ...running, mode: 'bad' }, message: '计时会话无效' },
      { session: { ...running, status: 'idle' }, message: '计时会话无效' },
      { session: { ...running, startedAt: 'not-a-date' }, message: '计时会话无效' },
      { session: { ...running, phaseStartedAt: '' }, message: '计时会话无效' },
      { session: { ...running, runAnchorMs: null }, message: '计时会话无效' },
      { session: { ...running, status: 'paused', runAnchorMs: 123 }, message: '计时会话无效' },
      { session: { ...running, status: 'paused', runAnchorMs: undefined }, message: '计时会话无效' },
      { session: { ...running, accumulatedMs: -1 }, message: '计时会话无效' },
      { session: { ...running, accumulatedMs: Number.POSITIVE_INFINITY }, message: '计时会话无效' },
      { session: { ...running, countdownMs: -1 }, message: '计时会话无效' },
      { session: { ...running, countdownMs: Number.NaN }, message: '计时会话无效' },
      { session: { ...running, pomodoroFocusMs: -1 }, message: '计时会话无效' },
      { session: { ...running, pomodoroRestMs: Number.POSITIVE_INFINITY }, message: '计时会话无效' },
      { session: { ...running, phase: 'sleep' }, message: '计时会话无效' },
      { session: { ...running, round: -1 }, message: '计时会话无效' },
      { session: { ...running, round: 1.5 }, message: '计时会话无效' },
      { session: { ...running, round: Number.NaN }, message: '计时会话无效' }
    ];

    for (const { session, message } of invalidSessions) {
      await expect(store.saveTimerSession({ session: session as never })).rejects.toThrow(message);
    }

    await expect(store.saveTimerSession(null as never)).rejects.toThrow('计时会话无效');
    await expect(store.saveTimerSession({} as never)).rejects.toThrow('计时会话无效');
    expect((await store.getTimerSnapshot()).activeSession).toEqual(normalizedPaused);

    const reopenedWithSession = await openTimerStore({ dataRoot });
    expect((await reopenedWithSession.getTimerSnapshot()).activeSession).toEqual(normalizedPaused);

    const cleared = await store.saveTimerSession({ session: null });
    expect(cleared.activeSession).toBeNull();
    const reopenedCleared = await openTimerStore({ dataRoot });
    expect((await reopenedCleared.getTimerSnapshot()).activeSession).toBeNull();
  });

  it('提交记录与会话原子更新、按结束时间倒序（同时间按 id 倒序）并持久化', async () => {
    const store = await openTimerStore({ dataRoot, makeId: sequentialIds('sub'), now: tickingNow() });
    await store.addSubject({ name: '数学' });

    const recOld = makeRecord({
      id: 'r-old',
      startedAt: '2026-12-22T00:50:00.000Z',
      endedAt: '2026-12-22T01:00:00.000Z',
      effectiveSeconds: 600
    });
    const recTieA = makeRecord({
      id: 'r-a',
      startedAt: '2026-12-22T02:50:00.000Z',
      endedAt: '2026-12-22T03:00:00.000Z',
      effectiveSeconds: 600
    });
    const recTieB = makeRecord({
      id: 'r-b',
      startedAt: '2026-12-22T02:55:00.000Z',
      endedAt: '2026-12-22T03:00:00.000Z',
      effectiveSeconds: 300
    });
    const recNewest = makeRecord({
      id: 'r-newest',
      startedAt: '2026-12-22T03:50:00.000Z',
      endedAt: '2026-12-22T04:00:00.000Z',
      effectiveSeconds: 600
    });
    const session = makeSession({ subjectId: 'sub_1', subjectName: '数学', status: 'paused', runAnchorMs: null });

    const committed = await store.commitTimerRecords({
      records: [recOld, recTieA, recTieB, recNewest],
      session
    });
    expect(committed.records.map((record) => record.id)).toEqual(['r-newest', 'r-b', 'r-a', 'r-old']);
    expect(committed.activeSession).toEqual(session);
    expect(committed.records).toContainEqual(recOld);

    const reopenedAfterFirst = await openTimerStore({ dataRoot });
    expect(await reopenedAfterFirst.getTimerSnapshot()).toEqual(committed);

    const recMid = makeRecord({
      id: 'r-mid',
      startedAt: '2026-12-22T01:50:00.000Z',
      endedAt: '2026-12-22T02:00:00.000Z',
      effectiveSeconds: 600
    });
    const secondCommit = await store.commitTimerRecords({ records: [recMid], session: null });
    expect(secondCommit.records.map((record) => record.id)).toEqual([
      'r-newest',
      'r-b',
      'r-a',
      'r-mid',
      'r-old'
    ]);
    expect(secondCommit.activeSession).toBeNull();

    const reopenedAfterSecond = await openTimerStore({ dataRoot });
    expect(await reopenedAfterSecond.getTimerSnapshot()).toEqual(secondCommit);

    secondCommit.records[0]!.id = '篡改';
    secondCommit.subjects[0]!.name = '篡改';
    const fresh = await store.getTimerSnapshot();
    expect(fresh.records[0]?.id).toBe('r-newest');
    expect(fresh.subjects[0]?.name).toBe('数学');
  });

  it('提交计时记录会拒绝非法记录字段且不修改状态或文件', async () => {
    const store = await openTimerStore({ dataRoot, makeId: sequentialIds('sub'), now: tickingNow() });
    await store.addSubject({ name: '数学' });
    const validSession = makeSession({ subjectId: 'sub_1', subjectName: '数学' });
    await store.saveTimerSession({ session: validSession });

    const before = await store.getTimerSnapshot();
    const timerFile = path.join(dataRoot, 'timer.json');
    const fileBefore = await fs.readFile(timerFile, 'utf8');

    const badPayloads: Array<{ payload: unknown; message: string }> = [
      { payload: null, message: '计时记录无效' },
      { payload: [], message: '计时记录无效' },
      { payload: { records: 'nope', session: null }, message: '计时记录无效' },
      { payload: { records: [null], session: null }, message: '计时记录无效' },
      { payload: { records: [makeRecord({ id: '  ' })], session: null }, message: '计时记录标识无效' },
      { payload: { records: [makeRecord({ subjectId: '' })], session: null }, message: '计时记录科目无效' },
      { payload: { records: [makeRecord({ subjectName: '' })], session: null }, message: '计时记录科目名称无效' },
      { payload: { records: [makeRecord({ mode: 'bad' as never })], session: null }, message: '计时模式无效' },
      {
        payload: { records: [makeRecord({ startedAt: 'not-a-date' })], session: null },
        message: '计时记录时间无效'
      },
      {
        payload: { records: [makeRecord({ endedAt: 'bad' })], session: null },
        message: '计时记录时间无效'
      },
      {
        payload: {
          records: [
            makeRecord({
              startedAt: '2026-12-22T02:00:00.000Z',
              endedAt: '2026-12-22T01:00:00.000Z'
            })
          ],
          session: null
        },
        message: '计时记录结束时间不能早于开始时间'
      },
      {
        payload: { records: [makeRecord({ effectiveSeconds: -1 })], session: null },
        message: '计时记录有效时长无效'
      },
      {
        payload: { records: [makeRecord({ effectiveSeconds: 1.5 })], session: null },
        message: '计时记录有效时长无效'
      },
      {
        payload: { records: [makeRecord({ effectiveSeconds: Number.NaN })], session: null },
        message: '计时记录有效时长无效'
      },
      {
        payload: { records: [makeRecord({ date: '2026/12/22' })], session: null },
        message: '计时记录日期无效'
      },
      {
        payload: { records: [makeRecord({ date: '20261222' })], session: null },
        message: '计时记录日期无效'
      },
      { payload: { records: [], session: undefined }, message: '计时会话无效' },
      {
        payload: { records: [], session: { ...validSession, subjectId: 'ghost' } },
        message: '科目不存在'
      },
      {
        payload: { records: [makeRecord()], session: { ...validSession, runAnchorMs: null } },
        message: '计时会话无效'
      }
    ];

    for (const { payload, message } of badPayloads) {
      await expect(store.commitTimerRecords(payload as never)).rejects.toThrow(message);
    }

    expect(await store.getTimerSnapshot()).toEqual(before);
    expect(await fs.readFile(timerFile, 'utf8')).toBe(fileBefore);
  });

  it('提交计时记录拒绝载荷内重复或与已有记录重复的 id，且不产生半写入', async () => {
    const store = await openTimerStore({ dataRoot, makeId: sequentialIds('sub'), now: tickingNow() });
    await store.addSubject({ name: '数学' });
    await store.commitTimerRecords({ records: [makeRecord({ id: 'r-1' })], session: null });
    const before = await store.getTimerSnapshot();

    await expect(
      store.commitTimerRecords({
        records: [makeRecord({ id: 'r-2' }), makeRecord({ id: 'r-2' })],
        session: makeSession({ subjectId: 'sub_1', subjectName: '数学' })
      })
    ).rejects.toThrow('计时记录已存在');
    expect(await store.getTimerSnapshot()).toEqual(before);

    await expect(
      store.commitTimerRecords({
        records: [makeRecord({ id: 'r-1' }), makeRecord({ id: 'r-3' })],
        session: null
      })
    ).rejects.toThrow('计时记录已存在');

    const after = await store.getTimerSnapshot();
    expect(after).toEqual(before);
    expect(after.records.map((record) => record.id)).toEqual(['r-1']);
    expect(after.activeSession).toBeNull();
  });

  it('提交计时记录接受已删除科目的历史名称快照并保留统计口径', async () => {
    const store = await openTimerStore({ dataRoot, makeId: sequentialIds('sub'), now: tickingNow() });
    await store.addSubject({ name: '数学' });
    const deleted = await store.deleteSubject({ id: 'sub_1' });
    expect(deleted.subjects).toEqual([]);

    const record = makeRecord({ subjectId: 'sub_1', subjectName: '数学' });
    const committed = await store.commitTimerRecords({ records: [record], session: null });
    expect(committed.records).toEqual([record]);

    const summaries = summarizeBySubject(committed.records, committed.subjects);
    expect(summaries).toEqual([
      {
        subjectId: 'sub_1',
        label: '数学（已删除）',
        deleted: true,
        effectiveSeconds: 600,
        recordCount: 1
      }
    ]);
  });

  it('并发写入按队列串行执行，不丢失数据', async () => {
    const store = await openTimerStore({ dataRoot, makeId: sequentialIds('sub'), now: tickingNow() });
    const names = Array.from({ length: 25 }, (_, index) => `科目${index + 1}`);
    const snapshots = await Promise.all(names.map((name) => store.addSubject({ name })));
    const last = snapshots[snapshots.length - 1]!;
    expect(last.subjects).toHaveLength(25);
    expect(new Set(last.subjects.map((subject) => subject.name)).size).toBe(25);
    expect(new Set(last.subjects.map((subject) => subject.id)).size).toBe(25);

    const commits = await Promise.all(
      Array.from({ length: 10 }, (_, index) =>
        store.commitTimerRecords({
          records: [
            makeRecord({
              id: `r-${index}`,
              subjectId: 'sub_1',
              subjectName: '科目1',
              startedAt: '2026-12-22T00:00:00.000Z',
              endedAt: `2026-12-22T${String(index).padStart(2, '0')}:30:00.000Z`,
              effectiveSeconds: 600
            })
          ],
          session: null
        })
      )
    );
    expect(commits[commits.length - 1]!.records).toHaveLength(10);

    const reopened = await openTimerStore({ dataRoot });
    const persisted = await reopened.getTimerSnapshot();
    expect(persisted.subjects).toHaveLength(25);
    expect(persisted.records).toHaveLength(10);
  });

  it('timer.json 缺失或损坏时回退为默认快照，恢复后可正常写入', async () => {
    const missing = await openTimerStore({ dataRoot });
    expect(await missing.getTimerSnapshot()).toEqual(createEmptyTimerSnapshot());

    const timerFile = path.join(dataRoot, 'timer.json');
    await fs.writeFile(timerFile, '{ not valid json', 'utf8');
    const corrupt = await openTimerStore({ dataRoot });
    expect(await corrupt.getTimerSnapshot()).toEqual(createEmptyTimerSnapshot());

    const recovered = await corrupt.addSubject({ name: '数学' });
    expect(recovered.subjects).toHaveLength(1);
    const persisted = JSON.parse(await fs.readFile(timerFile, 'utf8'));
    expect(persisted.version).toBe(1);
    expect(persisted.subjects).toHaveLength(1);

    await fs.writeFile(timerFile, JSON.stringify(['not', 'an', 'object']), 'utf8');
    const wrongShape = await openTimerStore({ dataRoot });
    expect(await wrongShape.getTimerSnapshot()).toEqual(createEmptyTimerSnapshot());
  });

  it('加载时清洗非法科目/记录与设置，并清空失效的选中项与进行中会话', async () => {
    const payload = {
      version: 1,
      subjects: [
        {
          id: 's1',
          name: '  数学  ',
          createdAt: '2026-12-01T00:00:00.000Z',
          updatedAt: '2026-12-01T00:00:00.000Z'
        },
        { id: 'bad-name', name: '', createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z' },
        { id: '', name: '无标识', createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z' },
        { id: 's1', name: '重复标识', createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z' },
        { id: 'bad-ts', name: '坏时间', createdAt: '', updatedAt: '' },
        {
          id: 's2',
          name: '英语',
          createdAt: '2026-12-02T00:00:00.000Z',
          updatedAt: '2026-12-02T00:00:00.000Z'
        },
        'not-an-object'
      ],
      records: [
        makeRecord({
          id: 'rec-old',
          startedAt: '2026-12-22T00:50:00.000Z',
          endedAt: '2026-12-22T01:00:00.000Z'
        }),
        makeRecord({
          id: 'rec-a',
          startedAt: '2026-12-22T02:50:00.000Z',
          endedAt: '2026-12-22T03:00:00.000Z'
        }),
        makeRecord({
          id: 'rec-b',
          startedAt: '2026-12-22T02:55:00.000Z',
          endedAt: '2026-12-22T03:00:00.000Z'
        }),
        makeRecord({
          id: 'rec-a',
          startedAt: '2026-12-22T01:50:00.000Z',
          endedAt: '2026-12-22T02:00:00.000Z'
        }),
        makeRecord({ id: 'rec-bad-mode', mode: 'bad' as never }),
        makeRecord({ id: 'rec-bad-date', date: '2026/12/22' }),
        null
      ],
      settings: {
        mode: 'invalid',
        countdownMinutes: 0,
        pomodoroFocusMinutes: 45,
        pomodoroRestMinutes: 'ten',
        selectedSubjectId: 'ghost'
      },
      activeSession: makeSession({ subjectId: 'ghost', subjectName: '不存在' })
    };

    await fs.writeFile(path.join(dataRoot, 'timer.json'), JSON.stringify(payload), 'utf8');
    const store = await openTimerStore({ dataRoot });
    const snapshot = await store.getTimerSnapshot();

    expect(snapshot.subjects).toEqual([
      {
        id: 's1',
        name: '数学',
        createdAt: '2026-12-01T00:00:00.000Z',
        updatedAt: '2026-12-01T00:00:00.000Z'
      },
      {
        id: 's2',
        name: '英语',
        createdAt: '2026-12-02T00:00:00.000Z',
        updatedAt: '2026-12-02T00:00:00.000Z'
      }
    ]);
    expect(snapshot.records.map((record) => record.id)).toEqual(['rec-b', 'rec-a', 'rec-old']);
    expect(snapshot.settings).toEqual({
      mode: 'stopwatch',
      countdownMinutes: 25,
      pomodoroFocusMinutes: 45,
      pomodoroRestMinutes: 5,
      selectedSubjectId: null
    });
    expect(snapshot.activeSession).toBeNull();
  });

  it('加载时规范化有效的进行中会话并丢弃字段损坏的会话', async () => {
    const subject = {
      id: 's1',
      name: '数学',
      createdAt: '2026-12-01T00:00:00.000Z',
      updatedAt: '2026-12-01T00:00:00.000Z'
    };
    const timerFile = path.join(dataRoot, 'timer.json');

    await fs.writeFile(
      timerFile,
      JSON.stringify({
        version: 1,
        subjects: [subject],
        records: [],
        settings: { selectedSubjectId: 's1' },
        activeSession: makeSession({ subjectId: 's1', subjectName: '旧名称' })
      }),
      'utf8'
    );
    const store = await openTimerStore({ dataRoot });
    const snapshot = await store.getTimerSnapshot();
    expect(snapshot.settings.selectedSubjectId).toBe('s1');
    expect(snapshot.settings.mode).toBe('stopwatch');
    expect(snapshot.activeSession).toEqual(makeSession({ subjectId: 's1', subjectName: '数学' }));

    await fs.writeFile(
      timerFile,
      JSON.stringify({
        version: 1,
        subjects: [subject],
        records: [],
        settings: { selectedSubjectId: 's1' },
        activeSession: { ...makeSession({ subjectId: 's1', subjectName: '数学' }), runAnchorMs: null }
      }),
      'utf8'
    );
    const storeWithBadSession = await openTimerStore({ dataRoot });
    const snapshotWithBadSession = await storeWithBadSession.getTimerSnapshot();
    expect(snapshotWithBadSession.activeSession).toBeNull();
    expect(snapshotWithBadSession.settings.selectedSubjectId).toBe('s1');
  });
});
