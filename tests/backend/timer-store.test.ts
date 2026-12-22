import { promises as fs } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openTimerStore, type TimerStoreHooks } from '../../src/main/backend/timer-store';
import {
  createDefaultTimerSettings,
  createEmptyTimerSnapshot,
  summarizeBySubject,
  toLocalDateKey,
  type ActiveTimerSession,
  type TimerRecord,
  type TimerSettings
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

function fixedNow(iso = '2026-12-22T01:02:03.000Z'): () => Date {
  const value = Date.parse(iso);
  return () => new Date(value);
}

function fullSettings(overrides: Partial<TimerSettings> = {}): TimerSettings {
  return { ...createDefaultTimerSettings(), ...overrides };
}

function makeSession(overrides: Partial<ActiveTimerSession> = {}): ActiveTimerSession {
  const mode = overrides.mode ?? 'stopwatch';
  const base: ActiveTimerSession = {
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
    round: 0
  };
  const modeFields: Partial<ActiveTimerSession> =
    mode === 'countdown'
      ? { countdownMs: 25 * 60 * 1000 }
      : mode === 'pomodoro'
        ? {
            pomodoroFocusMs: 25 * 60 * 1000,
            pomodoroRestMs: 5 * 60 * 1000,
            round: 1
          }
        : {};
  return { ...base, ...modeFields, ...overrides, mode };
}

function makeRecord(overrides: Partial<TimerRecord> = {}): TimerRecord {
  const startedAt = overrides.startedAt ?? '2026-12-22T01:00:00.000Z';
  const endedAt = overrides.endedAt ?? '2026-12-22T01:10:00.000Z';
  const base: TimerRecord = {
    id: 'rec-1',
    subjectId: 'sub_1',
    subjectName: '数学',
    mode: 'stopwatch',
    startedAt,
    endedAt,
    effectiveSeconds: 600,
    date: toLocalDateKey(startedAt)
  };
  return { ...base, ...overrides };
}

function timerFilePath(root: string): string {
  return path.join(root, 'timer.json');
}

async function writeRawTimerFile(root: string, raw: string): Promise<void> {
  await fs.mkdir(root, { recursive: true });
  await fs.writeFile(timerFilePath(root), raw, 'utf8');
}

async function writeTimerData(root: string, data: unknown): Promise<string> {
  const raw = JSON.stringify(data);
  await writeRawTimerFile(root, raw);
  return raw;
}

async function listBackupNames(root: string): Promise<string[]> {
  const entries = await fs.readdir(root);
  return entries.filter((name) => name.startsWith('timer.json.bak-')).sort();
}

describe('计时器与科目数据存储', () => {
  let dataRoot: string;

  beforeEach(async () => {
    dataRoot = await createTempDir();
  });

  afterEach(async () => {
    await removeTempDir(dataRoot);
  });

  it('初始为空快照，缺失文件不备份不写盘，首次写入才创建 timer.json，返回快照为独立副本', async () => {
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

    const timerFile = timerFilePath(dataRoot);
    expect(await pathExists(timerFile)).toBe(false);
    expect(await listBackupNames(dataRoot)).toEqual([]);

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
    expect(await listBackupNames(dataRoot)).toEqual([]);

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
    expect(await listBackupNames(dataRoot)).toEqual([]);
  });

  it('更新计时设置会校验各字段、支持部分更新、计时中拒绝修改并在结束后恢复', async () => {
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
    const beforeActive = await store.getTimerSnapshot();
    const fileBeforeActive = await fs.readFile(timerFilePath(dataRoot), 'utf8');

    await expect(store.updateTimerSettings({ countdownMinutes: 30 })).rejects.toThrow('计时进行中，无法修改设置');
    await expect(store.updateTimerSettings({ selectedSubjectId: 'sub_2' })).rejects.toThrow(
      '计时进行中，无法修改设置'
    );
    await expect(store.updateTimerSettings({ mode: 'countdown' })).rejects.toThrow('计时进行中，无法修改设置');
    await expect(store.updateTimerSettings({ mode: 'bad' as never })).rejects.toThrow('计时进行中，无法修改设置');
    await expect(store.updateTimerSettings({ selectedSubjectId: 'ghost' })).rejects.toThrow(
      '计时进行中，无法修改设置'
    );
    await expect(store.updateTimerSettings(null as never)).rejects.toThrow('计时进行中，无法修改设置');
    expect(await store.getTimerSnapshot()).toEqual(beforeActive);
    expect(await fs.readFile(timerFilePath(dataRoot), 'utf8')).toBe(fileBeforeActive);
    expect(await listBackupNames(dataRoot)).toEqual([]);

    await store.saveTimerSession({ session: null });
    const afterIdle = await store.updateTimerSettings({ countdownMinutes: 30, selectedSubjectId: 'sub_2' });
    expect(afterIdle.settings).toEqual({
      mode: 'pomodoro',
      countdownMinutes: 30,
      pomodoroFocusMinutes: 50,
      pomodoroRestMinutes: 10,
      selectedSubjectId: 'sub_2'
    });
    expect(afterIdle.activeSession).toBeNull();

    const reopened = await openTimerStore({ dataRoot });
    expect(await reopened.getTimerSnapshot()).toEqual(afterIdle);
  });

  it('保存计时会话支持运行/暂停与 null 清除，并按模式校验字段一致性与最后活跃时间', async () => {
    const store = await openTimerStore({ dataRoot, makeId: sequentialIds('sub'), now: tickingNow() });
    await store.addSubject({ name: '数学' });

    const running = makeSession({ subjectId: 'sub_1', subjectName: '旧名称' });
    const saved = await store.saveTimerSession({ session: running });
    expect(saved.activeSession).toEqual({ ...running, subjectName: '数学' });

    const paused = { ...running, status: 'paused' as const, runAnchorMs: null };
    const pausedSnapshot = await store.saveTimerSession({ session: paused });
    const normalizedPaused = { ...paused, subjectName: '数学' };
    expect(pausedSnapshot.activeSession).toEqual(normalizedPaused);

    const countdownSession = makeSession({
      mode: 'countdown',
      subjectId: 'sub_1',
      subjectName: '数学',
      lastActiveAtMs: Date.parse('2026-12-22T01:00:00.000Z')
    });
    expect((await store.saveTimerSession({ session: countdownSession })).activeSession).toEqual(countdownSession);

    const pomoFocus = makeSession({
      mode: 'pomodoro',
      subjectId: 'sub_1',
      subjectName: '数学',
      status: 'paused',
      runAnchorMs: null,
      phase: 'focus',
      round: 1
    });
    expect((await store.saveTimerSession({ session: pomoFocus })).activeSession).toEqual(pomoFocus);

    const pomoRest = makeSession({
      mode: 'pomodoro',
      subjectId: 'sub_1',
      subjectName: '数学',
      status: 'running',
      phase: 'rest',
      round: 2
    });
    const savedPomoRest = await store.saveTimerSession({ session: pomoRest });
    expect(savedPomoRest.activeSession).toEqual(pomoRest);

    const beforeInvalid = await store.getTimerSnapshot();
    const fileBeforeInvalid = await fs.readFile(timerFilePath(dataRoot), 'utf8');

    const countdownBase = makeSession({ mode: 'countdown', subjectId: 'sub_1', subjectName: '数学' });
    const pomoBase = makeSession({ mode: 'pomodoro', subjectId: 'sub_1', subjectName: '数学', round: 1 });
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
      { session: { ...running, phaseStartedAt: '2026-12-21T23:59:59.000Z' }, message: '计时会话无效' },
      { session: { ...running, runAnchorMs: null }, message: '计时会话无效' },
      { session: { ...running, runAnchorMs: Number.NaN }, message: '计时会话无效' },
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
      { session: { ...running, round: Number.NaN }, message: '计时会话无效' },
      // lastActiveAtMs 校验
      { session: { ...running, lastActiveAtMs: -1 }, message: '计时会话无效' },
      { session: { ...running, lastActiveAtMs: Number.NaN }, message: '计时会话无效' },
      { session: { ...running, lastActiveAtMs: Number.POSITIVE_INFINITY }, message: '计时会话无效' },
      { session: { ...running, lastActiveAtMs: null }, message: '计时会话无效' },
      { session: { ...running, lastActiveAtMs: '1700000000000' }, message: '计时会话无效' },
      // 正计时模式字段必须全为零/focus/round 0
      { session: { ...running, countdownMs: 1000 }, message: '计时会话无效' },
      { session: { ...running, pomodoroFocusMs: 1000 }, message: '计时会话无效' },
      { session: { ...running, pomodoroRestMs: 1000 }, message: '计时会话无效' },
      { session: { ...running, phase: 'rest' }, message: '计时会话无效' },
      { session: { ...running, round: 1 }, message: '计时会话无效' },
      // 倒计时一致性
      { session: { ...countdownBase, countdownMs: 0 }, message: '计时会话无效' },
      { session: { ...countdownBase, round: 1 }, message: '计时会话无效' },
      { session: { ...countdownBase, phase: 'rest' }, message: '计时会话无效' },
      { session: { ...countdownBase, pomodoroFocusMs: 1000 }, message: '计时会话无效' },
      { session: { ...countdownBase, pomodoroRestMs: 1000 }, message: '计时会话无效' },
      // 番茄钟一致性
      { session: { ...pomoBase, pomodoroFocusMs: 0 }, message: '计时会话无效' },
      { session: { ...pomoBase, pomodoroRestMs: 0 }, message: '计时会话无效' },
      { session: { ...pomoBase, round: 0 }, message: '计时会话无效' },
      { session: { ...pomoBase, countdownMs: 1000 }, message: '计时会话无效' },
      // 模式时长必须与当前设置一致且处于 1–600 分钟合法区间
      { session: { ...countdownBase, countdownMs: 24 * 60 * 1000 }, message: '计时会话无效' },
      { session: { ...countdownBase, countdownMs: 999 * 60 * 1000 }, message: '计时会话无效' },
      { session: { ...pomoBase, pomodoroFocusMs: 24 * 60 * 1000 }, message: '计时会话无效' },
      { session: { ...pomoBase, pomodoroRestMs: 4 * 60 * 1000 }, message: '计时会话无效' },
      { session: { ...pomoBase, pomodoroFocusMs: 999 * 60 * 1000 }, message: '计时会话无效' },
      // 时间戳边界：runAnchor 早于阶段开始/超前当前时间；lastActive 越界；阶段累积超上限
      { session: { ...running, runAnchorMs: Date.parse('2026-12-21T23:00:00.000Z') }, message: '计时会话无效' },
      { session: { ...running, runAnchorMs: Date.parse('2026-12-22T02:00:00.000Z') }, message: '计时会话无效' },
      { session: { ...running, lastActiveAtMs: Date.parse('2026-12-21T23:00:00.000Z') }, message: '计时会话无效' },
      { session: { ...running, lastActiveAtMs: 1e15 }, message: '计时会话无效' },
      {
        session: { ...countdownBase, accumulatedMs: 25 * 60 * 1000 + 1001 },
        message: '计时会话无效'
      }
    ];

    for (const { session, message } of invalidSessions) {
      await expect(store.saveTimerSession({ session: session as never })).rejects.toThrow(message);
    }

    await expect(store.saveTimerSession(null as never)).rejects.toThrow('计时会话无效');
    await expect(store.saveTimerSession({} as never)).rejects.toThrow('计时会话无效');
    expect(await store.getTimerSnapshot()).toEqual(beforeInvalid);
    expect(await fs.readFile(timerFilePath(dataRoot), 'utf8')).toBe(fileBeforeInvalid);

    await store.saveTimerSession({ session: paused });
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

  it('提交计时记录拒绝非法字段、未知科目、日期不一致与超范围有效时长且不改状态或文件', async () => {
    const store = await openTimerStore({ dataRoot, makeId: sequentialIds('sub'), now: tickingNow() });
    await store.addSubject({ name: '数学' });
    const validSession = makeSession({ subjectId: 'sub_1', subjectName: '数学' });
    await store.saveTimerSession({ session: validSession });

    const before = await store.getTimerSnapshot();
    const timerFile = timerFilePath(dataRoot);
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
      {
        payload: { records: [makeRecord({ subjectId: 'ghost' })], session: null },
        message: '计时记录科目不存在'
      },
      {
        payload: { records: [makeRecord({ date: '2000-01-01' })], session: null },
        message: '计时记录日期必须与开始时间的本地日期一致'
      },
      {
        payload: {
          records: [
            makeRecord({
              startedAt: '2026-12-22T01:00:00.000Z',
              endedAt: '2026-12-22T01:01:00.000Z',
              effectiveSeconds: 62
            })
          ],
          session: null
        },
        message: '计时记录有效时长超过起止时间范围'
      },
      { payload: { records: [], session: undefined }, message: '计时会话无效' },
      {
        payload: { records: [], session: { ...validSession, subjectId: 'ghost' } },
        message: '科目不存在'
      },
      {
        payload: { records: [makeRecord()], session: { ...validSession, runAnchorMs: null } },
        message: '计时会话无效'
      },
      {
        payload: {
          records: [makeRecord()],
          session: makeSession({ mode: 'countdown', subjectId: 'sub_1', subjectName: '数学', round: 1 })
        },
        message: '计时会话无效'
      }
    ];

    for (const { payload, message } of badPayloads) {
      await expect(store.commitTimerRecords(payload as never)).rejects.toThrow(message);
    }

    expect(await store.getTimerSnapshot()).toEqual(before);
    expect(await fs.readFile(timerFile, 'utf8')).toBe(fileBefore);

    // 1 秒容差边界：60 秒区间允许 61 秒有效时长。
    const accepted = await store.commitTimerRecords({
      records: [
        makeRecord({
          id: 'rec-tolerance-edge',
          subjectId: 'sub_1',
          subjectName: '数学',
          startedAt: '2026-12-22T01:00:00.000Z',
          endedAt: '2026-12-22T01:01:00.000Z',
          effectiveSeconds: 61
        })
      ],
      session: null
    });
    expect(accepted.records.map((record) => record.id)).toEqual(['rec-tolerance-edge']);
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

  it('提交计时记录按当前设置校验配置时长上限，载荷会话必须与设置一致', async () => {
    const store = await openTimerStore({ dataRoot, makeId: sequentialIds('sub'), now: tickingNow() });
    await store.addSubject({ name: '数学' });
    await store.updateTimerSettings({ countdownMinutes: 10, pomodoroFocusMinutes: 15 });

    // 正计时不设配置时长上限。
    const afterStopwatch = await store.commitTimerRecords({
      records: [
        makeRecord({
          id: 'sw-long',
          subjectId: 'sub_1',
          subjectName: '数学',
          startedAt: '2026-12-22T01:00:00.000Z',
          endedAt: '2026-12-22T03:00:00.000Z',
          effectiveSeconds: 7200
        })
      ],
      session: null
    });
    expect(afterStopwatch.records.map((record) => record.id)).toEqual(['sw-long']);

    const beforeCapReject = await store.getTimerSnapshot();
    const fileBeforeCapReject = await fs.readFile(timerFilePath(dataRoot), 'utf8');
    await expect(
      store.commitTimerRecords({
        records: [
          makeRecord({
            id: 'cd-over-settings',
            subjectId: 'sub_1',
            subjectName: '数学',
            mode: 'countdown',
            startedAt: '2026-12-22T03:00:00.000Z',
            endedAt: '2026-12-22T04:00:00.000Z',
            effectiveSeconds: 601
          })
        ],
        session: null
      })
    ).rejects.toThrow('计时记录有效时长超过配置时长');
    expect(await store.getTimerSnapshot()).toEqual(beforeCapReject);
    expect(await fs.readFile(timerFilePath(dataRoot), 'utf8')).toBe(fileBeforeCapReject);

    await store.commitTimerRecords({
      records: [
        makeRecord({
          id: 'cd-settings-edge',
          subjectId: 'sub_1',
          subjectName: '数学',
          mode: 'countdown',
          startedAt: '2026-12-22T03:00:00.000Z',
          endedAt: '2026-12-22T04:00:00.000Z',
          effectiveSeconds: 600
        })
      ],
      session: null
    });

    const countdownSession = makeSession({
      mode: 'countdown',
      subjectId: 'sub_1',
      subjectName: '数学',
      countdownMs: 10 * 60 * 1000
    });
    await expect(
      store.commitTimerRecords({
        records: [
          makeRecord({
            id: 'cd-over-session',
            subjectId: 'sub_1',
            subjectName: '数学',
            mode: 'countdown',
            startedAt: '2026-12-22T04:00:00.000Z',
            endedAt: '2026-12-22T05:00:00.000Z',
            effectiveSeconds: 601
          })
        ],
        session: countdownSession
      })
    ).rejects.toThrow('计时记录有效时长超过配置时长');

    await store.commitTimerRecords({
      records: [
        makeRecord({
          id: 'cd-session-edge',
          subjectId: 'sub_1',
          subjectName: '数学',
          mode: 'countdown',
          startedAt: '2026-12-22T04:00:00.000Z',
          endedAt: '2026-12-22T05:00:00.000Z',
          effectiveSeconds: 600
        })
      ],
      session: countdownSession
    });

    await expect(
      store.commitTimerRecords({
        records: [
          makeRecord({
            id: 'pomo-over-settings',
            subjectId: 'sub_1',
            subjectName: '数学',
            mode: 'pomodoro',
            startedAt: '2026-12-22T05:00:00.000Z',
            endedAt: '2026-12-22T06:00:00.000Z',
            effectiveSeconds: 901
          })
        ],
        session: null
      })
    ).rejects.toThrow('计时记录有效时长超过配置时长');

    await store.commitTimerRecords({
      records: [
        makeRecord({
          id: 'pomo-settings-edge',
          subjectId: 'sub_1',
          subjectName: '数学',
          mode: 'pomodoro',
          startedAt: '2026-12-22T05:00:00.000Z',
          endedAt: '2026-12-22T06:00:00.000Z',
          effectiveSeconds: 900
        })
      ],
      session: null
    });

    const pomodoroSession = makeSession({
      mode: 'pomodoro',
      subjectId: 'sub_1',
      subjectName: '数学',
      pomodoroFocusMs: 15 * 60 * 1000,
      round: 1
    });
    await expect(
      store.commitTimerRecords({
        records: [
          makeRecord({
            id: 'pomo-over-session',
            subjectId: 'sub_1',
            subjectName: '数学',
            mode: 'pomodoro',
            startedAt: '2026-12-22T06:00:00.000Z',
            endedAt: '2026-12-22T07:00:00.000Z',
            effectiveSeconds: 901
          })
        ],
        session: pomodoroSession
      })
    ).rejects.toThrow('计时记录有效时长超过配置时长');

    await store.commitTimerRecords({
      records: [
        makeRecord({
          id: 'pomo-session-edge',
          subjectId: 'sub_1',
          subjectName: '数学',
          mode: 'pomodoro',
          startedAt: '2026-12-22T06:00:00.000Z',
          endedAt: '2026-12-22T07:00:00.000Z',
          effectiveSeconds: 900
        })
      ],
      session: pomodoroSession
    });

    // 载荷会话模式与记录模式不匹配时回落当前设置上限。
    await expect(
      store.commitTimerRecords({
        records: [
          makeRecord({
            id: 'cd-session-mismatch',
            subjectId: 'sub_1',
            subjectName: '数学',
            mode: 'countdown',
            startedAt: '2026-12-22T07:00:00.000Z',
            endedAt: '2026-12-22T08:00:00.000Z',
            effectiveSeconds: 601
          })
        ],
        session: makeSession({ subjectId: 'sub_1', subjectName: '数学' })
      })
    ).rejects.toThrow('计时记录有效时长超过配置时长');

    const final = await store.getTimerSnapshot();
    expect(final.records.map((record) => record.id)).toEqual([
      'pomo-session-edge',
      'pomo-settings-edge',
      'cd-session-edge',
      'cd-settings-edge',
      'sw-long'
    ]);
    expect(final.activeSession).toEqual(pomodoroSession);
  });

  it('提交记录一条有效一条非法整体拒绝不改状态或文件，载荷会话也不生效', async () => {
    const store = await openTimerStore({ dataRoot, makeId: sequentialIds('sub'), now: tickingNow() });
    await store.addSubject({ name: '数学' });
    await store.commitTimerRecords({ records: [makeRecord({ id: 'r-existing' })], session: null });

    const paused = makeSession({
      subjectId: 'sub_1',
      subjectName: '数学',
      status: 'paused',
      runAnchorMs: null,
      accumulatedMs: 5000,
      startedAt: '2026-12-22T00:00:00.000Z',
      phaseStartedAt: '2026-12-22T00:00:00.000Z',
      lastActiveAtMs: Date.parse('2026-12-22T01:00:00.000Z')
    });
    await store.saveTimerSession({ session: paused });

    const before = await store.getTimerSnapshot();
    const fileBefore = await fs.readFile(timerFilePath(dataRoot), 'utf8');
    const newSession = makeSession({
      subjectId: 'sub_1',
      subjectName: '数学',
      status: 'paused',
      runAnchorMs: null,
      accumulatedMs: 9999,
      startedAt: '2026-12-22T00:00:00.000Z',
      phaseStartedAt: '2026-12-22T00:00:00.000Z'
    });
    const validNew = makeRecord({
      id: 'new-1',
      subjectId: 'sub_1',
      subjectName: '数学',
      startedAt: '2026-12-22T02:00:00.000Z',
      endedAt: '2026-12-22T02:10:00.000Z',
      effectiveSeconds: 300
    });
    const invalid = makeRecord({
      id: 'bad-1',
      subjectId: 'sub_1',
      subjectName: '数学',
      startedAt: '2026-12-22T02:20:00.000Z',
      endedAt: '2026-12-22T02:30:00.000Z',
      effectiveSeconds: 600,
      date: '2000-01-01'
    });

    await expect(
      store.commitTimerRecords({ records: [validNew, invalid], session: newSession })
    ).rejects.toThrow('计时记录日期必须与开始时间的本地日期一致');
    expect(await store.getTimerSnapshot()).toEqual(before);
    expect(await fs.readFile(timerFilePath(dataRoot), 'utf8')).toBe(fileBefore);

    const after = await store.commitTimerRecords({ records: [validNew], session: newSession });
    expect(after.records.map((record) => record.id)).toEqual(['new-1', 'r-existing']);
    expect(after.activeSession).toEqual(newSession);
  });

  it('拒绝超大模式时长会话提交长记录，无法绕过当前设置上限', async () => {
    const store = await openTimerStore({
      dataRoot,
      makeId: sequentialIds('sub'),
      now: fixedNow('2026-12-22T01:00:00.000Z')
    });
    await store.addSubject({ name: '数学' });
    const before = await store.getTimerSnapshot();
    const fileBefore = await fs.readFile(timerFilePath(dataRoot), 'utf8');

    const hugeSession = makeSession({
      mode: 'countdown',
      subjectId: 'sub_1',
      subjectName: '数学',
      startedAt: '2026-12-22T00:00:00.000Z',
      phaseStartedAt: '2026-12-22T00:00:00.000Z',
      runAnchorMs: Date.parse('2026-12-22T00:00:00.000Z'),
      lastActiveAtMs: Date.parse('2026-12-22T00:00:00.000Z'),
      countdownMs: 24 * 60 * 60 * 1000
    });
    const longRecord = makeRecord({
      id: 'cd-huge',
      subjectId: 'sub_1',
      subjectName: '数学',
      mode: 'countdown',
      startedAt: '2026-12-22T00:00:00.000Z',
      endedAt: '2026-12-22T02:00:00.000Z',
      effectiveSeconds: 7200
    });

    await expect(store.saveTimerSession({ session: hugeSession })).rejects.toThrow('计时会话无效');
    await expect(
      store.commitTimerRecords({ records: [longRecord], session: hugeSession })
    ).rejects.toThrow('计时会话无效');
    await expect(
      store.commitTimerRecords({ records: [longRecord], session: null })
    ).rejects.toThrow('计时记录有效时长超过配置时长');

    expect(await store.getTimerSnapshot()).toEqual(before);
    expect(await fs.readFile(timerFilePath(dataRoot), 'utf8')).toBe(fileBefore);
  });

  it('活动会话时间戳边界：锚点/最后活跃在当前时间容差内、lastActive>=startedAt、阶段累积不超时长', async () => {
    const nowIso = '2026-12-22T01:00:00.000Z';
    const nowMs = Date.parse(nowIso);
    const store = await openTimerStore({
      dataRoot,
      makeId: sequentialIds('sub'),
      now: fixedNow(nowIso)
    });
    await store.addSubject({ name: '数学' });
    const startedAt = '2026-12-22T00:50:00.000Z';
    const phaseStartedAt = '2026-12-22T00:55:00.000Z';
    const phaseStartedMs = Date.parse(phaseStartedAt);

    const running = makeSession({
      subjectId: 'sub_1',
      subjectName: '数学',
      startedAt,
      phaseStartedAt,
      runAnchorMs: phaseStartedMs
    });
    const paused = { ...running, status: 'paused' as const, runAnchorMs: null };

    // runAnchor 恰好等于当前时间+5s 容差可接受，超过 1ms 拒绝；早于 phaseStartedAt 拒绝。
    await expect(
      store.saveTimerSession({ session: { ...running, runAnchorMs: nowMs + 5_000 } })
    ).resolves.toBeDefined();
    await expect(
      store.saveTimerSession({ session: { ...running, runAnchorMs: nowMs + 5_001 } })
    ).rejects.toThrow('计时会话无效');
    await expect(
      store.saveTimerSession({ session: { ...running, runAnchorMs: phaseStartedMs - 1 } })
    ).rejects.toThrow('计时会话无效');

    // lastActiveAtMs 必须 >= startedAt 且 <= 当前时间+容差；1e15 这类损坏值拒绝。
    await expect(
      store.saveTimerSession({ session: { ...paused, lastActiveAtMs: nowMs + 5_000 } })
    ).resolves.toBeDefined();
    await expect(
      store.saveTimerSession({ session: { ...paused, lastActiveAtMs: nowMs + 5_006 } })
    ).rejects.toThrow('计时会话无效');
    await expect(
      store.saveTimerSession({ session: { ...paused, lastActiveAtMs: 1e15 } })
    ).rejects.toThrow('计时会话无效');
    await expect(
      store.saveTimerSession({
        session: { ...paused, lastActiveAtMs: Date.parse(startedAt) - 1 }
      })
    ).rejects.toThrow('计时会话无效');

    // 倒计时阶段累积不超过 countdownMs + 1s 容差（开始时间足够早，使墙钟上限不先触发）。
    const longAgo = '2026-12-22T00:00:00.000Z';
    const countdownPaused = makeSession({
      mode: 'countdown',
      subjectId: 'sub_1',
      subjectName: '数学',
      status: 'paused',
      runAnchorMs: null,
      startedAt: longAgo,
      phaseStartedAt: longAgo,
      accumulatedMs: 25 * 60 * 1000
    });
    await expect(
      store.saveTimerSession({
        session: { ...countdownPaused, accumulatedMs: 25 * 60 * 1000 + 1_000 }
      })
    ).resolves.toBeDefined();
    await expect(
      store.saveTimerSession({
        session: { ...countdownPaused, accumulatedMs: 25 * 60 * 1000 + 1_001 }
      })
    ).rejects.toThrow('计时会话无效');

    // 番茄钟按当前阶段时长（专注/休息）限制 accumulatedMs。
    const pomoFocusPaused = makeSession({
      mode: 'pomodoro',
      subjectId: 'sub_1',
      subjectName: '数学',
      status: 'paused',
      runAnchorMs: null,
      startedAt: longAgo,
      phaseStartedAt: longAgo,
      phase: 'focus',
      round: 1,
      accumulatedMs: 25 * 60 * 1000 + 1_000
    });
    await expect(store.saveTimerSession({ session: pomoFocusPaused })).resolves.toBeDefined();
    await expect(
      store.saveTimerSession({
        session: { ...pomoFocusPaused, accumulatedMs: 25 * 60 * 1000 + 1_001 }
      })
    ).rejects.toThrow('计时会话无效');

    const pomoRestPaused = {
      ...pomoFocusPaused,
      phase: 'rest' as const,
      accumulatedMs: 5 * 60 * 1000 + 1_000
    };
    await expect(store.saveTimerSession({ session: pomoRestPaused })).resolves.toBeDefined();
    await expect(
      store.saveTimerSession({
        session: { ...pomoRestPaused, accumulatedMs: 5 * 60 * 1000 + 1_001 }
      })
    ).rejects.toThrow('计时会话无效');
  });

  it('拒绝未来时间戳的会话（含 paused 且无锚点/最后活跃时间），不改内存或文件', async () => {
    const nowIso = '2026-12-22T01:00:00.000Z';
    const nowMs = Date.parse(nowIso);
    const store = await openTimerStore({
      dataRoot,
      makeId: sequentialIds('sub'),
      now: fixedNow(nowIso)
    });
    await store.addSubject({ name: '数学' });
    const validPaused = makeSession({
      subjectId: 'sub_1',
      subjectName: '数学',
      status: 'paused',
      runAnchorMs: null,
      startedAt: '2026-12-22T00:50:00.000Z',
      phaseStartedAt: '2026-12-22T00:50:00.000Z'
    });
    await store.saveTimerSession({ session: validPaused });
    const before = await store.getTimerSnapshot();
    const fileBefore = await fs.readFile(timerFilePath(dataRoot), 'utf8');

    const futureIso = new Date(nowMs + 5_001).toISOString();
    const futureCases = [
      // paused 且没有 runAnchorMs / lastActiveAtMs 时也必须被 startedAt 上界拦截。
      makeSession({
        subjectId: 'sub_1',
        subjectName: '数学',
        status: 'paused',
        runAnchorMs: null,
        startedAt: futureIso,
        phaseStartedAt: futureIso
      }),
      makeSession({
        subjectId: 'sub_1',
        subjectName: '数学',
        status: 'paused',
        runAnchorMs: null,
        startedAt: '2026-12-22T00:50:00.000Z',
        phaseStartedAt: futureIso
      })
    ];
    for (const session of futureCases) {
      await expect(store.saveTimerSession({ session })).rejects.toThrow('计时会话无效');
    }
    expect(await store.getTimerSnapshot()).toEqual(before);
    expect(await fs.readFile(timerFilePath(dataRoot), 'utf8')).toBe(fileBefore);

    // 恰好在当前时间 +5s 容差内的 paused 会话仍可保存。
    const boundaryIso = new Date(nowMs + 5_000).toISOString();
    await expect(
      store.saveTimerSession({
        session: makeSession({
          subjectId: 'sub_1',
          subjectName: '数学',
          status: 'paused',
          runAnchorMs: null,
          startedAt: boundaryIso,
          phaseStartedAt: boundaryIso
        })
      })
    ).resolves.toBeDefined();
  });

  it('拒绝累计时长超过墙钟时长或 1e15 的会话（含正计时 stopwatch），不改内存或文件', async () => {
    const nowIso = '2026-12-22T01:00:00.000Z';
    const nowMs = Date.parse(nowIso);
    const store = await openTimerStore({
      dataRoot,
      makeId: sequentialIds('sub'),
      now: fixedNow(nowIso)
    });
    await store.addSubject({ name: '数学' });
    const startedAt = '2026-12-22T00:50:00.000Z';
    const wallElapsedMs = nowMs - Date.parse(startedAt);
    const basePaused = makeSession({
      subjectId: 'sub_1',
      subjectName: '数学',
      status: 'paused',
      runAnchorMs: null,
      startedAt,
      phaseStartedAt: startedAt,
      accumulatedMs: 0
    });
    await store.saveTimerSession({
      session: { ...basePaused, accumulatedMs: 2 * 60 * 1000 }
    });
    const before = await store.getTimerSnapshot();
    const fileBefore = await fs.readFile(timerFilePath(dataRoot), 'utf8');

    const badAccumulated = [1e15, wallElapsedMs + 1_001, 60 * 60 * 1000];
    for (const accumulatedMs of badAccumulated) {
      await expect(
        store.saveTimerSession({ session: { ...basePaused, accumulatedMs } })
      ).rejects.toThrow('计时会话无效');
      await expect(
        store.saveTimerSession({
          session: { ...basePaused, status: 'running', runAnchorMs: nowMs, accumulatedMs }
        })
      ).rejects.toThrow('计时会话无效');
    }
    // 倒计时模式即使未超阶段时长，也不能超墙钟时长。
    const countdownBase = makeSession({
      mode: 'countdown',
      subjectId: 'sub_1',
      subjectName: '数学',
      status: 'paused',
      runAnchorMs: null,
      startedAt,
      phaseStartedAt: startedAt,
      accumulatedMs: wallElapsedMs + 1_001
    });
    await expect(store.saveTimerSession({ session: countdownBase })).rejects.toThrow('计时会话无效');

    expect(await store.getTimerSnapshot()).toEqual(before);
    expect(await fs.readFile(timerFilePath(dataRoot), 'utf8')).toBe(fileBefore);

    // 墙钟时长 +1s 容差内可保存。
    await expect(
      store.saveTimerSession({
        session: { ...basePaused, accumulatedMs: wallElapsedMs + 1_000 }
      })
    ).resolves.toBeDefined();
  });

  it('载入 running 会话 lastActiveAtMs=1e15 时视为非法：备份并丢弃会话，不产生天文累计', async () => {
    const subject = {
      id: 's1',
      name: '数学',
      createdAt: '2026-12-01T00:00:00.000Z',
      updatedAt: '2026-12-01T00:00:00.000Z'
    };
    const startedAt = '2026-12-22T00:50:00.000Z';
    const badSession = makeSession({
      subjectId: 's1',
      subjectName: '数学',
      startedAt,
      phaseStartedAt: startedAt,
      runAnchorMs: Date.parse(startedAt),
      lastActiveAtMs: 1e15
    });
    const raw = await writeTimerData(dataRoot, {
      version: 1,
      subjects: [subject],
      records: [],
      settings: fullSettings(),
      activeSession: badSession
    });

    const store = await openTimerStore({ dataRoot, now: fixedNow('2026-12-22T01:00:00.000Z') });
    const loaded = await store.getTimerSnapshot();
    expect(loaded.activeSession).toBeNull();
    expect(loaded.records).toEqual([]);
    expect(await listBackupNames(dataRoot)).toHaveLength(1);
    const normalized = JSON.parse(await fs.readFile(timerFilePath(dataRoot), 'utf8')) as {
      activeSession: unknown;
    };
    expect(normalized.activeSession).toBeNull();
    const firstBackup = (await listBackupNames(dataRoot))[0]!;
    expect(await fs.readFile(path.join(dataRoot, firstBackup), 'utf8')).toBe(raw);
  });

  it('提交计时记录拒绝已删除科目的新记录，同时保留其历史记录与统计口径', async () => {
    const store = await openTimerStore({ dataRoot, makeId: sequentialIds('sub'), now: tickingNow() });
    await store.addSubject({ name: '数学' });
    await store.commitTimerRecords({ records: [makeRecord({ id: 'r1' })], session: null });
    const deleted = await store.deleteSubject({ id: 'sub_1' });
    expect(deleted.subjects).toEqual([]);
    expect(deleted.records).toHaveLength(1);

    const before = await store.getTimerSnapshot();
    const fileBefore = await fs.readFile(timerFilePath(dataRoot), 'utf8');
    await expect(
      store.commitTimerRecords({
        records: [
          makeRecord({
            id: 'r2',
            subjectId: 'sub_1',
            subjectName: '数学',
            startedAt: '2026-12-22T02:00:00.000Z',
            endedAt: '2026-12-22T02:10:00.000Z',
            effectiveSeconds: 300
          })
        ],
        session: null
      })
    ).rejects.toThrow('计时记录科目不存在');
    expect(await store.getTimerSnapshot()).toEqual(before);
    expect(await fs.readFile(timerFilePath(dataRoot), 'utf8')).toBe(fileBefore);

    const summaries = summarizeBySubject(deleted.records, deleted.subjects);
    expect(summaries).toEqual([
      {
        subjectId: 'sub_1',
        label: '数学（已删除）',
        deleted: true,
        effectiveSeconds: 600,
        recordCount: 1
      }
    ]);

    const reopened = await openTimerStore({ dataRoot });
    expect(await reopened.getTimerSnapshot()).toEqual(deleted);
    expect(await listBackupNames(dataRoot)).toEqual([]);
  });

  it('载入历史记录不校验科目存在性，也不按当前配置时长上限裁剪', async () => {
    const subject = {
      id: 's1',
      name: '数学',
      createdAt: '2026-12-01T00:00:00.000Z',
      updatedAt: '2026-12-01T00:00:00.000Z'
    };
    const orphanRecord = makeRecord({
      id: 'orphan',
      subjectId: 'deleted-sub',
      subjectName: '旧科目',
      startedAt: '2026-12-22T00:00:00.000Z',
      endedAt: '2026-12-22T00:10:00.000Z',
      effectiveSeconds: 600
    });
    const longCountdown = makeRecord({
      id: 'long-countdown',
      subjectId: 's1',
      subjectName: '数学',
      mode: 'countdown',
      startedAt: '2026-12-22T01:00:00.000Z',
      endedAt: '2026-12-22T02:00:00.000Z',
      effectiveSeconds: 3600
    });
    const raw = await writeTimerData(dataRoot, {
      version: 1,
      subjects: [subject],
      records: [orphanRecord, longCountdown],
      settings: fullSettings(),
      activeSession: null
    });

    const store = await openTimerStore({ dataRoot });
    const snapshot = await store.getTimerSnapshot();
    expect(snapshot.records.map((record) => record.id)).toEqual(['long-countdown', 'orphan']);
    expect(snapshot.records).toContainEqual(orphanRecord);
    expect(snapshot.records).toContainEqual(longCountdown);
    expect(await listBackupNames(dataRoot)).toEqual([]);
    expect(await fs.readFile(timerFilePath(dataRoot), 'utf8')).toBe(raw);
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

  it('载入损坏 JSON、非法顶层结构、未知或缺失版本时先备份原文件再写入默认快照', async () => {
    const cases: Array<{ name: string; raw: string }> = [
      { name: 'corrupt-json', raw: '{ not valid json \n' },
      { name: 'top-array', raw: JSON.stringify(['not', 'an', 'object']) },
      { name: 'top-string', raw: JSON.stringify('hello') },
      { name: 'top-null', raw: 'null' },
      {
        name: 'unknown-version',
        raw: JSON.stringify({
          version: 2,
          subjects: [],
          records: [],
          settings: createDefaultTimerSettings(),
          activeSession: null
        })
      },
      {
        name: 'missing-version',
        raw: JSON.stringify({
          subjects: [],
          records: [],
          settings: createDefaultTimerSettings(),
          activeSession: null
        })
      },
      {
        name: 'string-version',
        raw: JSON.stringify({
          version: '1',
          subjects: [],
          records: [],
          settings: createDefaultTimerSettings(),
          activeSession: null
        })
      },
      {
        name: 'subjects-not-array',
        raw: JSON.stringify({
          version: 1,
          subjects: {},
          records: [],
          settings: createDefaultTimerSettings(),
          activeSession: null
        })
      },
      {
        name: 'records-not-array',
        raw: JSON.stringify({
          version: 1,
          subjects: [],
          records: 'x',
          settings: createDefaultTimerSettings(),
          activeSession: null
        })
      },
      {
        name: 'settings-not-object',
        raw: JSON.stringify({
          version: 1,
          subjects: [],
          records: [],
          settings: [],
          activeSession: null
        })
      }
    ];

    for (const { name, raw } of cases) {
      const root = path.join(dataRoot, name);
      await writeRawTimerFile(root, raw);
      const store = await openTimerStore({
        dataRoot: root,
        now: fixedNow('2026-12-22T01:02:03.000Z')
      });
      expect(await store.getTimerSnapshot()).toEqual(createEmptyTimerSnapshot());

      const backups = await listBackupNames(root);
      expect(backups).toEqual(['timer.json.bak-20261222-010203']);
      expect(await fs.readFile(path.join(root, backups[0]!), 'utf8')).toBe(raw);

      const normalized = JSON.parse(await fs.readFile(timerFilePath(root), 'utf8'));
      expect(normalized).toEqual({
        version: 1,
        subjects: [],
        records: [],
        settings: createDefaultTimerSettings(),
        activeSession: null
      });

      const reopened = await openTimerStore({
        dataRoot: root,
        now: fixedNow('2026-12-22T01:02:04.000Z')
      });
      expect(await reopened.getTimerSnapshot()).toEqual(createEmptyTimerSnapshot());
      expect(await listBackupNames(root)).toEqual(['timer.json.bak-20261222-010203']);
    }
  });

  it('加载时清洗部分非法科目/记录/设置并保留有效项，备份后重写规范化文件', async () => {
    const subjectS1 = {
      id: 's1',
      name: '数学',
      createdAt: '2026-12-01T00:00:00.000Z',
      updatedAt: '2026-12-01T00:00:00.000Z'
    };
    const subjectS2 = {
      id: 's2',
      name: '英语',
      createdAt: '2026-12-02T00:00:00.000Z',
      updatedAt: '2026-12-02T00:00:00.000Z'
    };
    const recOld = makeRecord({
      id: 'rec-old',
      subjectId: 's1',
      subjectName: '数学',
      startedAt: '2026-12-22T00:50:00.000Z',
      endedAt: '2026-12-22T01:00:00.000Z',
      effectiveSeconds: 300
    });
    const recA = makeRecord({
      id: 'rec-a',
      subjectId: 's1',
      subjectName: '数学',
      startedAt: '2026-12-22T02:50:00.000Z',
      endedAt: '2026-12-22T03:00:00.000Z',
      effectiveSeconds: 600
    });
    const recB = makeRecord({
      id: 'rec-b',
      subjectId: 's1',
      subjectName: '数学',
      startedAt: '2026-12-22T02:55:00.000Z',
      endedAt: '2026-12-22T03:00:00.000Z',
      effectiveSeconds: 300
    });
    const recOrphan = makeRecord({
      id: 'rec-orphan',
      subjectId: 'ghost',
      subjectName: '已删科目',
      startedAt: '2026-12-22T02:00:00.000Z',
      endedAt: '2026-12-22T02:10:00.000Z',
      effectiveSeconds: 600
    });

    const payload = {
      version: 1,
      subjects: [
        {
          id: 's1',
          name: '  数学  ',
          createdAt: '2026-12-01T00:00:00.000Z',
          updatedAt: '2026-12-01T00:00:00.000Z'
        },
        {
          id: 'bad-name',
          name: '',
          createdAt: '2026-12-01T00:00:00.000Z',
          updatedAt: '2026-12-01T00:00:00.000Z'
        },
        {
          id: '',
          name: '无标识',
          createdAt: '2026-12-01T00:00:00.000Z',
          updatedAt: '2026-12-01T00:00:00.000Z'
        },
        {
          id: 's1',
          name: '重复标识',
          createdAt: '2026-12-01T00:00:00.000Z',
          updatedAt: '2026-12-01T00:00:00.000Z'
        },
        { id: 'bad-ts', name: '坏时间', createdAt: '', updatedAt: '' },
        {
          id: 's2',
          name: '英语',
          createdAt: '2026-12-02T00:00:00.000Z',
          updatedAt: '2026-12-02T00:00:00.000Z'
        },
        {
          id: 's3',
          name: '数学',
          createdAt: '2026-12-03T00:00:00.000Z',
          updatedAt: '2026-12-03T00:00:00.000Z'
        },
        {
          id: 's4',
          name: ' 数学 ',
          createdAt: '2026-12-04T00:00:00.000Z',
          updatedAt: '2026-12-04T00:00:00.000Z'
        },
        'not-an-object'
      ],
      records: [
        recOld,
        recA,
        recB,
        makeRecord({
          id: 'rec-a',
          subjectId: 's1',
          subjectName: '数学',
          startedAt: '2026-12-22T01:50:00.000Z',
          endedAt: '2026-12-22T02:00:00.000Z',
          effectiveSeconds: 300
        }),
        makeRecord({ id: 'rec-bad-mode', subjectId: 's1', subjectName: '数学', mode: 'bad' as never }),
        makeRecord({ id: 'rec-bad-date', subjectId: 's1', subjectName: '数学', date: '2000-01-01' }),
        makeRecord({
          id: 'rec-bad-effective',
          subjectId: 's1',
          subjectName: '数学',
          startedAt: '2026-12-22T01:00:00.000Z',
          endedAt: '2026-12-22T01:01:00.000Z',
          effectiveSeconds: 120
        }),
        recOrphan,
        null
      ],
      settings: {
        mode: 'invalid',
        countdownMinutes: 0,
        pomodoroFocusMinutes: 45,
        pomodoroRestMinutes: 'ten',
        selectedSubjectId: 'ghost'
      }
    };
    const raw = await writeTimerData(dataRoot, payload);

    const store = await openTimerStore({ dataRoot, now: fixedNow('2026-12-22T01:02:03.000Z') });
    const snapshot = await store.getTimerSnapshot();
    const expectedSettings: TimerSettings = {
      mode: 'stopwatch',
      countdownMinutes: 25,
      pomodoroFocusMinutes: 45,
      pomodoroRestMinutes: 5,
      selectedSubjectId: null
    };

    expect(snapshot.subjects).toEqual([subjectS1, subjectS2]);
    expect(snapshot.records.map((record) => record.id)).toEqual(['rec-b', 'rec-a', 'rec-orphan', 'rec-old']);
    expect(snapshot.records).toEqual([recB, recA, recOrphan, recOld]);
    expect(snapshot.settings).toEqual(expectedSettings);
    expect(snapshot.activeSession).toBeNull();

    const backups = await listBackupNames(dataRoot);
    expect(backups).toEqual(['timer.json.bak-20261222-010203']);
    expect(await fs.readFile(path.join(dataRoot, backups[0]!), 'utf8')).toBe(raw);

    const rewritten = JSON.parse(await fs.readFile(timerFilePath(dataRoot), 'utf8'));
    expect(rewritten).toEqual({
      version: 1,
      subjects: [subjectS1, subjectS2],
      records: [recB, recA, recOrphan, recOld],
      settings: expectedSettings,
      activeSession: null
    });

    const reopened = await openTimerStore({ dataRoot, now: fixedNow('2026-12-22T01:02:04.000Z') });
    expect(await reopened.getTimerSnapshot()).toEqual(snapshot);
    expect(await listBackupNames(dataRoot)).toEqual(['timer.json.bak-20261222-010203']);
  });

  it('载入时缺失顶层或设置字段会补全、备份并重写规范化文件', async () => {
    const subject = {
      id: 's1',
      name: '数学',
      createdAt: '2026-12-01T00:00:00.000Z',
      updatedAt: '2026-12-01T00:00:00.000Z'
    };
    const raw = await writeTimerData(dataRoot, {
      version: 1,
      subjects: [subject],
      records: [],
      settings: { mode: 'countdown', countdownMinutes: 30 }
    });

    const store = await openTimerStore({ dataRoot, now: fixedNow('2026-12-22T01:02:03.000Z') });
    const snapshot = await store.getTimerSnapshot();
    const expectedSettings: TimerSettings = {
      mode: 'countdown',
      countdownMinutes: 30,
      pomodoroFocusMinutes: 25,
      pomodoroRestMinutes: 5,
      selectedSubjectId: null
    };
    expect(snapshot).toEqual({
      subjects: [subject],
      records: [],
      settings: expectedSettings,
      activeSession: null
    });

    const backups = await listBackupNames(dataRoot);
    expect(backups).toEqual(['timer.json.bak-20261222-010203']);
    expect(await fs.readFile(path.join(dataRoot, backups[0]!), 'utf8')).toBe(raw);
    expect(JSON.parse(await fs.readFile(timerFilePath(dataRoot), 'utf8'))).toEqual({
      version: 1,
      subjects: [subject],
      records: [],
      settings: expectedSettings,
      activeSession: null
    });

    const reopened = await openTimerStore({ dataRoot, now: fixedNow('2026-12-22T01:02:04.000Z') });
    expect(await reopened.getTimerSnapshot()).toEqual(snapshot);
    expect(await listBackupNames(dataRoot)).toEqual(['timer.json.bak-20261222-010203']);
  });

  it('备份文件名唯一且绝不覆盖已有备份', async () => {
    const now = fixedNow('2026-12-22T01:02:03.000Z');
    const baseBackup = path.join(dataRoot, 'timer.json.bak-20261222-010203');
    await fs.writeFile(baseBackup, 'preexisting-backup', 'utf8');

    const raw1 = '{ broken-1';
    await writeRawTimerFile(dataRoot, raw1);
    const first = await openTimerStore({ dataRoot, now });
    expect(await first.getTimerSnapshot()).toEqual(createEmptyTimerSnapshot());
    expect(await fs.readFile(baseBackup, 'utf8')).toBe('preexisting-backup');
    expect(await fs.readFile(path.join(dataRoot, 'timer.json.bak-20261222-010203-1'), 'utf8')).toBe(raw1);

    const raw2 = '{ broken-2';
    await writeRawTimerFile(dataRoot, raw2);
    const second = await openTimerStore({ dataRoot, now });
    expect(await second.getTimerSnapshot()).toEqual(createEmptyTimerSnapshot());
    expect(await fs.readFile(baseBackup, 'utf8')).toBe('preexisting-backup');
    expect(await fs.readFile(path.join(dataRoot, 'timer.json.bak-20261222-010203-1'), 'utf8')).toBe(raw1);
    expect(await fs.readFile(path.join(dataRoot, 'timer.json.bak-20261222-010203-2'), 'utf8')).toBe(raw2);
    expect((await listBackupNames(dataRoot)).length).toBe(3);
  });

  it('备份失败时拒绝打开且不改写原文件、不触发写盘', async () => {
    const raw = '{ broken backup';
    await writeRawTimerFile(dataRoot, raw);
    let backupArgs: [string, string] | null = null;
    const writeCalls: string[] = [];

    await expect(
      openTimerStore({
        dataRoot,
        now: fixedNow('2026-12-22T01:02:03.000Z'),
        hooks: {
          beforeBackup: (source, target) => {
            backupArgs = [source, target];
            throw new Error('备份不可写');
          },
          beforeWrite: (file) => {
            writeCalls.push(file);
          }
        }
      })
    ).rejects.toThrow('计时数据备份失败');

    expect(backupArgs).toEqual([
      timerFilePath(dataRoot),
      path.join(dataRoot, 'timer.json.bak-20261222-010203')
    ]);
    expect(writeCalls).toEqual([]);
    expect(await fs.readFile(timerFilePath(dataRoot), 'utf8')).toBe(raw);
    expect(await listBackupNames(dataRoot)).toEqual([]);
  });

  it('规范化写盘失败时拒绝打开、保留原文件与已生成备份', async () => {
    const raw = '{ broken init';
    await writeRawTimerFile(dataRoot, raw);
    const writeCalls: string[] = [];

    await expect(
      openTimerStore({
        dataRoot,
        now: fixedNow('2026-12-22T01:02:03.000Z'),
        hooks: {
          beforeWrite: (file) => {
            writeCalls.push(file);
            throw new Error('模拟写盘失败');
          }
        }
      })
    ).rejects.toThrow('模拟写盘失败');

    expect(writeCalls).toEqual([timerFilePath(dataRoot)]);
    expect(await fs.readFile(timerFilePath(dataRoot), 'utf8')).toBe(raw);
    const backups = await listBackupNames(dataRoot);
    expect(backups).toEqual(['timer.json.bak-20261222-010203']);
    expect(await fs.readFile(path.join(dataRoot, backups[0]!), 'utf8')).toBe(raw);
    expect((await fs.readdir(dataRoot)).sort()).toEqual(['timer.json', 'timer.json.bak-20261222-010203']);
  });

  it('载入 running 会话按最后活跃时间暂停恢复且不补写记录、不备份；缺 lastActiveAtMs 时回退到锚点', async () => {
    const subject = {
      id: 's1',
      name: '数学',
      createdAt: '2026-12-01T00:00:00.000Z',
      updatedAt: '2026-12-01T00:00:00.000Z'
    };
    const startedAt = '2026-12-22T01:00:00.000Z';
    const runAnchorMs = Date.parse('2026-12-22T01:01:00.000Z');
    const lastActiveAtMs = Date.parse('2026-12-22T01:03:00.000Z');
    const running = makeSession({
      subjectId: 's1',
      subjectName: '数学',
      startedAt,
      phaseStartedAt: startedAt,
      accumulatedMs: 60_000,
      runAnchorMs,
      lastActiveAtMs
    });
    await writeTimerData(dataRoot, {
      version: 1,
      subjects: [subject],
      records: [],
      settings: fullSettings(),
      activeSession: running
    });

    const store = await openTimerStore({ dataRoot, now: fixedNow('2026-12-22T05:00:00.000Z') });
    const snapshot = await store.getTimerSnapshot();
    const expectedRecovered: ActiveTimerSession = {
      ...running,
      status: 'paused',
      accumulatedMs: 180_000,
      runAnchorMs: null,
      lastActiveAtMs
    };
    expect(snapshot.activeSession).toEqual(expectedRecovered);
    expect(snapshot.records).toEqual([]);
    expect(await listBackupNames(dataRoot)).toEqual([]);
    expect(JSON.parse(await fs.readFile(timerFilePath(dataRoot), 'utf8')).activeSession).toEqual(expectedRecovered);

    const reopened = await openTimerStore({ dataRoot, now: fixedNow('2026-12-22T06:00:00.000Z') });
    expect(await reopened.getTimerSnapshot()).toEqual(snapshot);
    expect(await listBackupNames(dataRoot)).toEqual([]);

    // 没有 lastActiveAtMs 时退回 runAnchorMs，不按当前时间补算。
    const fallbackRoot = path.join(dataRoot, 'fallback');
    const runningNoHeartbeat = makeSession({
      subjectId: 's1',
      subjectName: '数学',
      startedAt,
      phaseStartedAt: startedAt,
      accumulatedMs: 60_000,
      runAnchorMs
    });
    await writeTimerData(fallbackRoot, {
      version: 1,
      subjects: [subject],
      records: [],
      settings: fullSettings(),
      activeSession: runningNoHeartbeat
    });
    const fallbackStore = await openTimerStore({
      dataRoot: fallbackRoot,
      now: fixedNow('2026-12-22T05:00:00.000Z')
    });
    const fallbackSnapshot = await fallbackStore.getTimerSnapshot();
    const expectedFallback: ActiveTimerSession = {
      ...runningNoHeartbeat,
      status: 'paused',
      accumulatedMs: 60_000,
      runAnchorMs: null,
      lastActiveAtMs: runAnchorMs
    };
    expect(fallbackSnapshot.activeSession).toEqual(expectedFallback);
    expect(fallbackSnapshot.records).toEqual([]);
    expect(await listBackupNames(fallbackRoot)).toEqual([]);
    expect(JSON.parse(await fs.readFile(timerFilePath(fallbackRoot), 'utf8')).activeSession).toEqual(
      expectedFallback
    );

    // 番茄钟 running 会话恢复为 paused，不推进阶段、不生成记录。
    const pomodoroRoot = path.join(dataRoot, 'pomodoro');
    const pomodoroFocusMs = 25 * 60 * 1000;
    const pomodoroRestMs = 5 * 60 * 1000;
    const pomoPhaseStartMs = Date.parse('2026-12-22T01:02:00.000Z');
    const pomoRunning = makeSession({
      mode: 'pomodoro',
      subjectId: 's1',
      subjectName: '数学',
      startedAt,
      phaseStartedAt: '2026-12-22T01:02:00.000Z',
      phase: 'focus',
      round: 2,
      accumulatedMs: 1000,
      runAnchorMs: pomoPhaseStartMs,
      lastActiveAtMs: pomoPhaseStartMs + 30_000,
      pomodoroFocusMs,
      pomodoroRestMs
    });
    await writeTimerData(pomodoroRoot, {
      version: 1,
      subjects: [subject],
      records: [],
      settings: fullSettings(),
      activeSession: pomoRunning
    });
    const pomoStore = await openTimerStore({ dataRoot: pomodoroRoot, now: fixedNow('2026-12-22T05:00:00.000Z') });
    const pomoSnapshot = await pomoStore.getTimerSnapshot();
    expect(pomoSnapshot.activeSession).toEqual({
      ...pomoRunning,
      status: 'paused',
      accumulatedMs: 31_000,
      runAnchorMs: null,
      lastActiveAtMs: pomoPhaseStartMs + 30_000
    });
    expect(pomoSnapshot.records).toEqual([]);
    expect(await listBackupNames(pomodoroRoot)).toEqual([]);
  });

  it('载入完整的已暂停会话保持原样且不触发备份或重写', async () => {
    const subject = {
      id: 's1',
      name: '数学',
      createdAt: '2026-12-01T00:00:00.000Z',
      updatedAt: '2026-12-01T00:00:00.000Z'
    };
    const paused = makeSession({
      subjectId: 's1',
      subjectName: '数学',
      status: 'paused',
      runAnchorMs: null,
      accumulatedMs: 5000,
      lastActiveAtMs: Date.parse('2026-12-22T01:00:05.000Z')
    });
    const raw = JSON.stringify(
      {
        version: 1,
        subjects: [subject],
        records: [],
        settings: fullSettings(),
        activeSession: paused
      },
      null,
      4
    );
    await writeRawTimerFile(dataRoot, raw);

    const store = await openTimerStore({ dataRoot });
    const snapshot = await store.getTimerSnapshot();
    expect(snapshot).toEqual({
      subjects: [subject],
      records: [],
      settings: fullSettings(),
      activeSession: paused
    });
    expect(await listBackupNames(dataRoot)).toEqual([]);
    expect(await fs.readFile(timerFilePath(dataRoot), 'utf8')).toBe(raw);
  });

  it('载入非法进行中会话时丢弃为 null 并备份重写', async () => {
    const subject = {
      id: 's1',
      name: '数学',
      createdAt: '2026-12-01T00:00:00.000Z',
      updatedAt: '2026-12-01T00:00:00.000Z'
    };
    const base = makeSession({ subjectId: 's1', subjectName: '数学' });
    const cases: Array<{ name: string; session: unknown }> = [
      { name: 'stopwatch-with-countdown', session: { ...base, countdownMs: 1000 } },
      {
        name: 'countdown-with-round',
        session: { ...makeSession({ mode: 'countdown', subjectId: 's1', subjectName: '数学' }), round: 1 }
      },
      {
        name: 'pomodoro-missing-rest',
        session: {
          ...makeSession({ mode: 'pomodoro', subjectId: 's1', subjectName: '数学' }),
          pomodoroRestMs: 0
        }
      },
      { name: 'phase-before-start', session: { ...base, phaseStartedAt: '2026-12-21T23:00:00.000Z' } },
      { name: 'unknown-subject', session: { ...base, subjectId: 'ghost' } },
      { name: 'bad-last-active', session: { ...base, lastActiveAtMs: -1 } }
    ];

    for (const { name, session } of cases) {
      const root = path.join(dataRoot, name);
      const raw = await writeTimerData(root, {
        version: 1,
        subjects: [subject],
        records: [],
        settings: fullSettings(),
        activeSession: session
      });
      const store = await openTimerStore({
        dataRoot: root,
        now: fixedNow('2026-12-22T01:02:03.000Z')
      });
      const snapshot = await store.getTimerSnapshot();
      expect(snapshot).toEqual({
        subjects: [subject],
        records: [],
        settings: fullSettings(),
        activeSession: null
      });

      const backups = await listBackupNames(root);
      expect(backups).toEqual(['timer.json.bak-20261222-010203']);
      expect(await fs.readFile(path.join(root, backups[0]!), 'utf8')).toBe(raw);
      expect(JSON.parse(await fs.readFile(timerFilePath(root), 'utf8'))).toEqual({
        version: 1,
        subjects: [subject],
        records: [],
        settings: fullSettings(),
        activeSession: null
      });
    }
  });

  it('写盘失败注入：拒绝操作且内存与文件不变，后续队列操作仍可成功', async () => {
    let failWrites = 1;
    const writeTargets: string[] = [];
    const hooks: TimerStoreHooks = {
      beforeWrite: (file) => {
        writeTargets.push(file);
        if (failWrites > 0) {
          failWrites -= 1;
          throw new Error('模拟写盘失败');
        }
      }
    };
    const store = await openTimerStore({ dataRoot, makeId: sequentialIds('sub'), now: tickingNow(), hooks });

    await expect(store.addSubject({ name: '数学' })).rejects.toThrow('模拟写盘失败');
    expect(await store.getTimerSnapshot()).toEqual(createEmptyTimerSnapshot());
    expect(await pathExists(timerFilePath(dataRoot))).toBe(false);
    expect((await fs.readdir(dataRoot)).sort()).toEqual([]);

    const withMath = await store.addSubject({ name: '数学' });
    expect(withMath.subjects.map((subject) => subject.name)).toEqual(['数学']);
    const fileAfterMath = await fs.readFile(timerFilePath(dataRoot), 'utf8');

    failWrites = 1;
    await expect(store.addSubject({ name: '英语' })).rejects.toThrow('模拟写盘失败');
    expect(await store.getTimerSnapshot()).toEqual(withMath);
    expect(await fs.readFile(timerFilePath(dataRoot), 'utf8')).toBe(fileAfterMath);

    const withEnglish = await store.addSubject({ name: '英语' });
    expect(withEnglish.subjects.map((subject) => subject.name)).toEqual(['数学', '英语']);
    const mathId = withEnglish.subjects[0]!.id;
    const fileAfterEnglish = await fs.readFile(timerFilePath(dataRoot), 'utf8');

    const session = makeSession({ subjectId: mathId, subjectName: '数学' });
    failWrites = 1;
    await expect(
      store.commitTimerRecords({
        records: [makeRecord({ id: 'r-fail', subjectId: mathId, subjectName: '数学' })],
        session
      })
    ).rejects.toThrow('模拟写盘失败');
    expect(await store.getTimerSnapshot()).toEqual(withEnglish);
    expect(await fs.readFile(timerFilePath(dataRoot), 'utf8')).toBe(fileAfterEnglish);

    failWrites = 1;
    const failedQueued = store.commitTimerRecords({
      records: [makeRecord({ id: 'r-first', subjectId: mathId, subjectName: '数学' })],
      session
    });
    const successfulQueued = store.commitTimerRecords({
      records: [
        makeRecord({
          id: 'r-second',
          subjectId: mathId,
          subjectName: '数学',
          startedAt: '2026-12-22T02:00:00.000Z',
          endedAt: '2026-12-22T02:10:00.000Z',
          effectiveSeconds: 300
        })
      ],
      session: null
    });
    await expect(failedQueued).rejects.toThrow('模拟写盘失败');
    const afterSecond = await successfulQueued;
    expect(afterSecond.records.map((record) => record.id)).toEqual(['r-second']);
    expect(afterSecond.activeSession).toBeNull();
    expect(writeTargets.length).toBeGreaterThan(0);
    expect(writeTargets.every((target) => target === timerFilePath(dataRoot))).toBe(true);
  });
});
