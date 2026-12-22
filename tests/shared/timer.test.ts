import { describe, expect, it } from 'vitest';
import {
  DELETED_SUBJECT_SUFFIX,
  formatClockFromSeconds,
  formatEffectiveDuration,
  normalizeSubjectName,
  recordSubjectDisplayName,
  recoverInterruptedSession,
  resolveSubjectDisplayName,
  summarizeBySubject,
  toLocalDateKey,
  totalEffectiveSeconds,
  validateMinuteSetting,
  type ActiveTimerSession,
  type Subject,
  type TimerRecord
} from '../../src/shared/timer';

const math: Subject = {
  id: 'sub_math',
  name: '高等数学',
  createdAt: '2026-12-01T00:00:00.000Z',
  updatedAt: '2026-12-01T00:00:00.000Z'
};

const english: Subject = {
  id: 'sub_en',
  name: '英语',
  createdAt: '2026-12-01T00:00:00.000Z',
  updatedAt: '2026-12-01T00:00:00.000Z'
};

function makeRecord(overrides: Partial<TimerRecord> & Pick<TimerRecord, 'id' | 'subjectId' | 'effectiveSeconds'>): TimerRecord {
  return {
    subjectName: '高等数学',
    mode: 'stopwatch',
    startedAt: '2026-12-22T06:00:00.000Z',
    endedAt: '2026-12-22T06:10:00.000Z',
    date: '2026-12-22',
    ...overrides
  };
}

describe('shared timer formatting', () => {
  it('formats clock seconds as MM:SS or H:MM:SS', () => {
    expect(formatClockFromSeconds(0)).toBe('00:00');
    expect(formatClockFromSeconds(65)).toBe('01:05');
    expect(formatClockFromSeconds(3599)).toBe('59:59');
    expect(formatClockFromSeconds(3600)).toBe('01:00:00');
    expect(formatClockFromSeconds(3661)).toBe('01:01:01');
    expect(formatClockFromSeconds(-5)).toBe('00:00');
    expect(formatClockFromSeconds(59.9)).toBe('00:59');
  });

  it('formats effective durations readably', () => {
    expect(formatEffectiveDuration(0)).toBe('0 秒');
    expect(formatEffectiveDuration(45)).toBe('45 秒');
    expect(formatEffectiveDuration(60)).toBe('1 分');
    expect(formatEffectiveDuration(90)).toBe('1 分 30 秒');
    expect(formatEffectiveDuration(3600)).toBe('1 小时');
    expect(formatEffectiveDuration(3661)).toBe('1 小时 1 分 1 秒');
    expect(formatEffectiveDuration(3900)).toBe('1 小时 5 分');
  });

  it('builds local calendar date keys', () => {
    expect(toLocalDateKey(new Date(2026, 11, 22, 23, 59, 59))).toBe('2026-12-22');
    expect(toLocalDateKey(new Date(2027, 0, 1, 0, 0, 1))).toBe('2027-01-01');
  });
});

describe('timer validation helpers', () => {
  it('trims and validates subject names', () => {
    expect(normalizeSubjectName('  高等数学  ')).toBe('高等数学');
    expect(normalizeSubjectName('一'.repeat(30))).toBe('一'.repeat(30));
    expect(() => normalizeSubjectName('   ')).toThrow('科目名称不能为空');
    expect(() => normalizeSubjectName('一'.repeat(31))).toThrow('科目名称不能超过 30 个字符');
    expect(() => normalizeSubjectName('高\n数')).toThrow('科目名称不能包含控制字符');
    expect(() => normalizeSubjectName(123)).toThrow('科目名称必须是文本');
  });

  it('requires integer minutes within 1–600', () => {
    expect(validateMinuteSetting(1, '倒计时时长')).toBe(1);
    expect(validateMinuteSetting(600, '专注时长')).toBe(600);
    expect(() => validateMinuteSetting(0, '休息时长')).toThrow('休息时长必须在 1–600 分钟之间');
    expect(() => validateMinuteSetting(601, '倒计时时长')).toThrow('倒计时时长必须在 1–600 分钟之间');
    expect(() => validateMinuteSetting(1.5, '专注时长')).toThrow('专注时长必须是整数分钟');
    expect(() => validateMinuteSetting(Number.NaN, '专注时长')).toThrow('专注时长必须是整数分钟');
    expect(() => validateMinuteSetting('25', '专注时长')).toThrow('专注时长必须是整数分钟');
  });
});

describe('subject display and statistics policy', () => {
  it('uses live names and marks deleted subjects with snapshot + suffix', () => {
    expect(resolveSubjectDisplayName('sub_math', '旧名', [math, english])).toBe('高等数学');
    expect(resolveSubjectDisplayName('sub_gone', '物理', [math])).toBe(`物理${DELETED_SUBJECT_SUFFIX}`);

    const record = makeRecord({ id: 'r1', subjectId: 'sub_gone', subjectName: '物理', effectiveSeconds: 60 });
    expect(recordSubjectDisplayName(record, [math])).toBe('物理（已删除）');
    expect(recordSubjectDisplayName(record, [math, { ...math, id: 'sub_gone', name: '大学物理' }])).toBe('大学物理');
  });

  it('aggregates by subjectId including deleted subjects, sorted stably', () => {
    const records: TimerRecord[] = [
      makeRecord({ id: 'r1', subjectId: 'sub_math', effectiveSeconds: 120, endedAt: '2026-12-22T06:02:00.000Z' }),
      makeRecord({ id: 'r2', subjectId: 'sub_en', subjectName: '英语', effectiveSeconds: 300, endedAt: '2026-12-22T06:05:00.000Z' }),
      makeRecord({ id: 'r3', subjectId: 'sub_math', effectiveSeconds: 180, endedAt: '2026-12-22T06:07:00.000Z' }),
      makeRecord({
        id: 'r4',
        subjectId: 'sub_gone',
        subjectName: '旧物理名',
        effectiveSeconds: 100,
        endedAt: '2026-12-22T07:00:00.000Z'
      }),
      makeRecord({
        id: 'r5',
        subjectId: 'sub_gone',
        subjectName: '新物理名',
        effectiveSeconds: 50,
        endedAt: '2026-12-22T08:00:00.000Z'
      })
    ];

    const summaries = summarizeBySubject(records, [math, english]);

    // 同为 300 秒时按展示名码点升序（'英' < '高'），再按 subjectId，保证顺序稳定。
    expect(summaries.map((item) => item.subjectId)).toEqual(['sub_en', 'sub_math', 'sub_gone']);
    expect(summaries[0]).toMatchObject({ label: '英语', deleted: false, effectiveSeconds: 300, recordCount: 1 });
    expect(summaries[1]).toMatchObject({ label: '高等数学', deleted: false, effectiveSeconds: 300, recordCount: 2 });
    expect(summaries[2]).toMatchObject({
      label: '新物理名（已删除）',
      deleted: true,
      effectiveSeconds: 150,
      recordCount: 2
    });
    expect(summaries.map((item) => item.effectiveSeconds).reduce((sum, value) => sum + value, 0)).toBe(
      totalEffectiveSeconds(records)
    );
  });

  it('keeps separate groups for re-created subjects with the same name', () => {
    const recreated: Subject = { ...math, id: 'sub_math_new', name: '高等数学' };
    const records: TimerRecord[] = [
      makeRecord({ id: 'old', subjectId: 'sub_math', subjectName: '高等数学', effectiveSeconds: 40 }),
      makeRecord({ id: 'new', subjectId: 'sub_math_new', subjectName: '高等数学', effectiveSeconds: 80 })
    ];

    const summaries = summarizeBySubject(records, [recreated]);

    expect(summaries).toHaveLength(2);
    expect(summaries[0]).toMatchObject({ subjectId: 'sub_math_new', label: '高等数学', deleted: false });
    expect(summaries[1]).toMatchObject({
      subjectId: 'sub_math',
      label: `高等数学${DELETED_SUBJECT_SUFFIX}`,
      deleted: true
    });
  });

  it('returns an empty list without records', () => {
    expect(summarizeBySubject([], [math])).toEqual([]);
    expect(totalEffectiveSeconds([])).toBe(0);
  });
});

describe('abnormal-exit recovery of running sessions', () => {
  const baseSession: ActiveTimerSession = {
    mode: 'stopwatch',
    subjectId: 'sub_math',
    subjectName: '高等数学',
    status: 'running',
    startedAt: '2026-12-22T01:00:00.000Z',
    accumulatedMs: 5_000,
    runAnchorMs: Date.parse('2026-12-22T01:05:00.000Z'),
    countdownMs: 0,
    pomodoroFocusMs: 0,
    pomodoroRestMs: 0,
    phase: 'focus',
    phaseStartedAt: '2026-12-22T01:00:00.000Z',
    round: 0
  };

  it('pauses at lastActiveAtMs and adds only anchor→lastActive to accumulated time', () => {
    const recovered = recoverInterruptedSession({
      ...baseSession,
      lastActiveAtMs: Date.parse('2026-12-22T01:05:12.000Z')
    });
    expect(recovered).toMatchObject({
      status: 'paused',
      runAnchorMs: null,
      accumulatedMs: 17_000,
      lastActiveAtMs: Date.parse('2026-12-22T01:05:12.000Z')
    });
  });

  it('falls back to runAnchorMs when heartbeat timestamp is missing or stale', () => {
    expect(recoverInterruptedSession(baseSession)).toMatchObject({
      status: 'paused',
      runAnchorMs: null,
      accumulatedMs: 5_000,
      lastActiveAtMs: Date.parse('2026-12-22T01:05:00.000Z')
    });

    const earlierHeartbeat = recoverInterruptedSession({
      ...baseSession,
      lastActiveAtMs: Date.parse('2026-12-22T01:04:00.000Z')
    });
    expect(earlierHeartbeat).toMatchObject({
      status: 'paused',
      accumulatedMs: 5_000,
      lastActiveAtMs: Date.parse('2026-12-22T01:05:00.000Z')
    });
  });

  it('ignores out-of-range lastActiveAtMs and clamps countdown accumulation to phase duration', () => {
    const future = recoverInterruptedSession(
      { ...baseSession, lastActiveAtMs: 1e15 },
      Date.parse('2026-12-22T01:06:00.000Z')
    );
    expect(future).toMatchObject({ status: 'paused', accumulatedMs: 5_000 });
    expect(future.lastActiveAtMs).toBe(Date.parse('2026-12-22T01:05:00.000Z'));

    const countdown: ActiveTimerSession = {
      ...baseSession,
      mode: 'countdown',
      countdownMs: 60_000,
      lastActiveAtMs: Date.parse('2026-12-22T01:10:00.000Z')
    };
    const clamped = recoverInterruptedSession(countdown);
    expect(clamped).toMatchObject({ status: 'paused', runAnchorMs: null, accumulatedMs: 60_000 });
  });

  it('leaves paused sessions paused without changing accumulated time', () => {
    const paused = recoverInterruptedSession({
      ...baseSession,
      status: 'paused',
      runAnchorMs: null,
      accumulatedMs: 9_000
    });
    expect(paused).toEqual({
      ...baseSession,
      status: 'paused',
      runAnchorMs: null,
      accumulatedMs: 9_000
    });
    expect(paused).not.toBe(baseSession);
  });
});
