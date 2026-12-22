import { describe, expect, it } from 'vitest';
import {
  advanceTimerSession,
  createTimerSession,
  currentPhaseElapsedMs,
  endTimerSession,
  MAX_ADVANCE_PHASES,
  MAX_ADVANCE_SPAN_MS,
  pauseTimerSession,
  phaseDurationMs,
  resumeTimerSession
} from '../../src/shared/timer-engine';
import {
  createDefaultTimerSettings,
  toLocalDateKey,
  type Subject,
  type TimerSettings
} from '../../src/shared/timer';

const MINUTE = 60_000;
const SECOND = 1_000;

/** 本地时间 2026-03-10 09:00:00，避免 UTC 偏移影响本地日期断言。 */
const BASE = new Date(2026, 2, 10, 9, 0, 0, 0).getTime();
const LOCAL_DATE = '2026-03-10';

const subject: Pick<Subject, 'id' | 'name'> = { id: 'sub-math', name: '数学' };

function makeSettings(overrides: Partial<TimerSettings> = {}): TimerSettings {
  return {
    ...createDefaultTimerSettings(),
    countdownMinutes: 2,
    pomodoroFocusMinutes: 25,
    pomodoroRestMinutes: 5,
    selectedSubjectId: subject.id,
    ...overrides
  };
}

function makeIdFactory(prefix = 'rec'): () => string {
  let sequence = 0;
  return () => {
    sequence += 1;
    return `${prefix}-${sequence}`;
  };
}

function iso(ms: number): string {
  return new Date(ms).toISOString();
}

describe('createTimerSession 与基础纯函数', () => {
  it('正计时会话：默认字段与时长字段归零', () => {
    const session = createTimerSession({
      mode: 'stopwatch',
      subject,
      settings: makeSettings(),
      nowMs: BASE
    });

    expect(session).toEqual({
      mode: 'stopwatch',
      subjectId: 'sub-math',
      subjectName: '数学',
      status: 'running',
      startedAt: iso(BASE),
      accumulatedMs: 0,
      runAnchorMs: BASE,
      countdownMs: 0,
      pomodoroFocusMs: 0,
      pomodoroRestMs: 0,
      phase: 'focus',
      phaseStartedAt: iso(BASE),
      round: 0,
      lastActiveAtMs: BASE
    });
    expect(phaseDurationMs(session)).toBe(0);
  });

  it('倒计时会话：写入配置的倒计时时长，番茄钟字段为 0', () => {
    const session = createTimerSession({
      mode: 'countdown',
      subject,
      settings: makeSettings({ countdownMinutes: 45 }),
      nowMs: BASE
    });

    expect(session.mode).toBe('countdown');
    expect(session.countdownMs).toBe(45 * MINUTE);
    expect(session.pomodoroFocusMs).toBe(0);
    expect(session.pomodoroRestMs).toBe(0);
    expect(session.phase).toBe('focus');
    expect(session.round).toBe(0);
    expect(session.status).toBe('running');
    expect(session.accumulatedMs).toBe(0);
    expect(session.runAnchorMs).toBe(BASE);
    expect(session.startedAt).toBe(iso(BASE));
    expect(session.phaseStartedAt).toBe(iso(BASE));
    expect(session.lastActiveAtMs).toBe(BASE);
    expect(phaseDurationMs(session)).toBe(45 * MINUTE);
  });

  it('番茄钟会话：写入专注/休息时长，从第 1 轮专注开始', () => {
    const session = createTimerSession({
      mode: 'pomodoro',
      subject,
      settings: makeSettings({ pomodoroFocusMinutes: 30, pomodoroRestMinutes: 7 }),
      nowMs: BASE
    });

    expect(session.mode).toBe('pomodoro');
    expect(session.countdownMs).toBe(0);
    expect(session.pomodoroFocusMs).toBe(30 * MINUTE);
    expect(session.pomodoroRestMs).toBe(7 * MINUTE);
    expect(session.phase).toBe('focus');
    expect(session.round).toBe(1);
    expect(session.phaseStartedAt).toBe(iso(BASE));
    expect(session.lastActiveAtMs).toBe(BASE);
    expect(phaseDurationMs(session)).toBe(30 * MINUTE);
    expect(phaseDurationMs({ ...session, phase: 'rest' })).toBe(7 * MINUTE);
  });

  it('startedAtMs 只覆盖 startedAt，运行锚点与阶段起点仍为 nowMs', () => {
    const startedAtMs = BASE - 40 * MINUTE;
    const session = createTimerSession({
      mode: 'countdown',
      subject,
      settings: makeSettings(),
      nowMs: BASE,
      startedAtMs
    });

    expect(session.startedAt).toBe(iso(startedAtMs));
    expect(session.runAnchorMs).toBe(BASE);
    expect(session.phaseStartedAt).toBe(iso(BASE));
  });

  it('currentPhaseElapsedMs：运行中按锚点累计，暂停/时钟回拨不产生负时长，且不修改原会话', () => {
    const session = createTimerSession({
      mode: 'stopwatch',
      subject,
      settings: makeSettings(),
      nowMs: BASE
    });
    const snapshot = structuredClone(session);

    expect(currentPhaseElapsedMs(session, BASE + 12_345)).toBe(12_345);
    expect(currentPhaseElapsedMs(session, BASE - 5_000)).toBe(0);

    const paused = pauseTimerSession(session, BASE + 8_000);
    expect(paused).not.toBe(session);
    expect(paused.status).toBe('paused');
    expect(paused.accumulatedMs).toBe(8_000);
    expect(paused.runAnchorMs).toBeNull();
    expect(paused.lastActiveAtMs).toBe(BASE + 8_000);
    expect(currentPhaseElapsedMs(paused, BASE + 999_999)).toBe(8_000);

    // 原会话未被修改
    expect(session).toEqual(snapshot);
  });

  it('pauseTimerSession：已暂停时返回同一引用并保持 lastActiveAtMs；resumeTimerSession：运行中返回同一引用', () => {
    const running = createTimerSession({
      mode: 'stopwatch',
      subject,
      settings: makeSettings(),
      nowMs: BASE
    });

    const paused = pauseTimerSession(running, BASE + 5_000);
    expect(paused.lastActiveAtMs).toBe(BASE + 5_000);
    expect(pauseTimerSession(paused, BASE + 50_000)).toBe(paused);
    expect(paused.lastActiveAtMs).toBe(BASE + 5_000);

    expect(resumeTimerSession(running, BASE + 9_000)).toBe(running);
    expect(running.lastActiveAtMs).toBe(BASE);

    const resumed = resumeTimerSession(paused, BASE + 60_000);
    expect(resumed).not.toBe(paused);
    expect(resumed.status).toBe('running');
    expect(resumed.accumulatedMs).toBe(5_000);
    expect(resumed.runAnchorMs).toBe(BASE + 60_000);
    expect(resumed.lastActiveAtMs).toBe(BASE + 60_000);
    expect(paused.status).toBe('paused');
    expect(paused.runAnchorMs).toBeNull();
    expect(currentPhaseElapsedMs(resumed, BASE + 64_500)).toBe(9_500);
  });
});

describe('正计时', () => {
  it('运行中推进不产生记录且返回同一引用；手动结束写入向下取整秒数', () => {
    const session = createTimerSession({
      mode: 'stopwatch',
      subject,
      settings: makeSettings(),
      nowMs: BASE
    });
    const makeId = makeIdFactory();

    const unchanged = advanceTimerSession(session, BASE + 3_600_000, makeId);
    expect(unchanged.session).toBe(session);
    expect(unchanged.records).toEqual([]);
    expect(unchanged.alerts).toEqual([]);

    const endMs = BASE + 65_900;
    const ended = endTimerSession(session, endMs, makeId);
    expect(ended.session).toBeNull();
    expect(ended.records).toEqual([
      {
        id: 'rec-1',
        subjectId: 'sub-math',
        subjectName: '数学',
        mode: 'stopwatch',
        startedAt: iso(BASE),
        endedAt: iso(endMs),
        effectiveSeconds: 65,
        date: LOCAL_DATE
      }
    ]);
  });

  it('暂停期间不计入有效时长，继续后只累计运行时间', () => {
    const session = createTimerSession({
      mode: 'stopwatch',
      subject,
      settings: makeSettings(),
      nowMs: BASE
    });
    const makeId = makeIdFactory();

    const paused = pauseTimerSession(session, BASE + 5 * SECOND);
    expect(paused.accumulatedMs).toBe(5_000);

    // 暂停 95 秒后再推进，不累计任何时间
    const duringPause = advanceTimerSession(paused, BASE + 100 * SECOND, makeId);
    expect(duringPause.session).toBe(paused);
    expect(duringPause.records).toEqual([]);
    expect(currentPhaseElapsedMs(paused, BASE + 100 * SECOND)).toBe(5_000);

    const resumed = resumeTimerSession(paused, BASE + 100 * SECOND);
    expect(currentPhaseElapsedMs(resumed, BASE + 107_500)).toBe(12_500);

    const ended = endTimerSession(resumed, BASE + 107_500, makeId);
    expect(ended.records).toHaveLength(1);
    expect(ended.records[0]?.effectiveSeconds).toBe(12);
    expect(ended.records[0]?.startedAt).toBe(iso(BASE));
    expect(ended.records[0]?.endedAt).toBe(iso(BASE + 107_500));
  });

  it('立即结束也写入 0 秒记录', () => {
    const session = createTimerSession({
      mode: 'stopwatch',
      subject,
      settings: makeSettings(),
      nowMs: BASE
    });

    const ended = endTimerSession(session, BASE + 400, makeIdFactory());
    expect(ended.records).toHaveLength(1);
    expect(ended.records[0]?.effectiveSeconds).toBe(0);
    expect(ended.records[0]?.endedAt).toBe(iso(BASE + 400));
  });

  it('暂停中结束只按已累积时长计入', () => {
    const session = createTimerSession({
      mode: 'stopwatch',
      subject,
      settings: makeSettings(),
      nowMs: BASE
    });
    const paused = pauseTimerSession(session, BASE + 42_700);
    const ended = endTimerSession(paused, BASE + 500_000, makeIdFactory());

    expect(ended.records[0]?.effectiveSeconds).toBe(42);
    expect(ended.records[0]?.endedAt).toBe(iso(BASE + 500_000));
  });
});

describe('倒计时', () => {
  const settings = makeSettings({ countdownMinutes: 2 });

  it('未到边界时推进不改变会话', () => {
    const session = createTimerSession({ mode: 'countdown', subject, settings, nowMs: BASE });
    const result = advanceTimerSession(session, BASE + 2 * MINUTE - 1, makeIdFactory());

    expect(result.session).toBe(session);
    expect(result.records).toEqual([]);
    expect(result.alerts).toEqual([]);
  });

  it('到达精确边界时完成：写入完整配置秒数并记录边界结束时刻', () => {
    const session = createTimerSession({ mode: 'countdown', subject, settings, nowMs: BASE });
    const result = advanceTimerSession(session, BASE + 2 * MINUTE, makeIdFactory());

    expect(result.session).toBeNull();
    expect(result.records).toEqual([
      {
        id: 'rec-1',
        subjectId: 'sub-math',
        subjectName: '数学',
        mode: 'countdown',
        startedAt: iso(BASE),
        endedAt: iso(BASE + 2 * MINUTE),
        effectiveSeconds: 120,
        date: LOCAL_DATE
      }
    ]);
    expect(result.alerts).toEqual([
      { kind: 'countdown-finished', finishedAtMs: BASE + 2 * MINUTE, recordId: 'rec-1' }
    ]);
  });

  it('远超边界的跳跃也只完成一次：endedAt 使用墙钟边界而非调用时刻', () => {
    const session = createTimerSession({ mode: 'countdown', subject, settings, nowMs: BASE });
    const boundary = BASE + 2 * MINUTE;
    const result = advanceTimerSession(session, BASE + 3 * 3_600_000, makeIdFactory());

    expect(result.session).toBeNull();
    expect(result.records).toHaveLength(1);
    expect(result.records[0]?.endedAt).toBe(iso(boundary));
    expect(result.records[0]?.effectiveSeconds).toBe(120);
    expect(result.alerts).toEqual([
      { kind: 'countdown-finished', finishedAtMs: boundary, recordId: 'rec-1' }
    ]);
  });

  it('暂停的倒计时永不完成；继续后边界 = 继续锚点 + 剩余时长', () => {
    const session = createTimerSession({ mode: 'countdown', subject, settings, nowMs: BASE });
    const makeId = makeIdFactory();

    const paused = pauseTimerSession(session, BASE + 30 * SECOND);
    expect(paused.accumulatedMs).toBe(30_000);

    const farFuture = BASE + 24 * 3_600_000;
    const whilePaused = advanceTimerSession(paused, farFuture, makeId);
    expect(whilePaused.session).toBe(paused);
    expect(whilePaused.records).toEqual([]);
    expect(whilePaused.alerts).toEqual([]);

    const resumeAt = BASE + 10 * MINUTE;
    const resumed = resumeTimerSession(paused, resumeAt);
    const boundary = resumeAt + (2 * MINUTE - 30 * SECOND);

    const beforeBoundary = advanceTimerSession(resumed, boundary - 1, makeId);
    expect(beforeBoundary.session).toBe(resumed);
    expect(beforeBoundary.records).toEqual([]);

    const completed = advanceTimerSession(resumed, boundary + 5 * MINUTE, makeId);
    expect(completed.session).toBeNull();
    expect(completed.records[0]?.endedAt).toBe(iso(boundary));
    expect(completed.records[0]?.effectiveSeconds).toBe(120);
    expect(completed.alerts).toEqual([
      { kind: 'countdown-finished', finishedAtMs: boundary, recordId: 'rec-1' }
    ]);
  });

  it('手动提前结束写入已过秒数（向下取整）与当前结束时刻', () => {
    const session = createTimerSession({ mode: 'countdown', subject, settings, nowMs: BASE });
    const endMs = BASE + 65_400;
    const result = endTimerSession(session, endMs, makeIdFactory());

    expect(result.session).toBeNull();
    expect(result.records).toEqual([
      {
        id: 'rec-1',
        subjectId: 'sub-math',
        subjectName: '数学',
        mode: 'countdown',
        startedAt: iso(BASE),
        endedAt: iso(endMs),
        effectiveSeconds: 65,
        date: LOCAL_DATE
      }
    ]);
  });

  it('手动提前结束不足 1 秒也写入 0 秒记录', () => {
    const session = createTimerSession({ mode: 'countdown', subject, settings, nowMs: BASE });
    const result = endTimerSession(session, BASE + 500, makeIdFactory());

    expect(result.records).toHaveLength(1);
    expect(result.records[0]?.effectiveSeconds).toBe(0);
  });
});

describe('番茄钟', () => {
  const settings = makeSettings({ pomodoroFocusMinutes: 25, pomodoroRestMinutes: 5 });

  it('专注阶段结束：写入记录、切换到休息、轮次不变并给出休息分钟数提示', () => {
    const session = createTimerSession({ mode: 'pomodoro', subject, settings, nowMs: BASE });
    const original = structuredClone(session);
    const boundary = BASE + 25 * MINUTE;

    const result = advanceTimerSession(session, boundary, makeIdFactory());

    expect(result.records).toEqual([
      {
        id: 'rec-1',
        subjectId: 'sub-math',
        subjectName: '数学',
        mode: 'pomodoro',
        startedAt: iso(BASE),
        endedAt: iso(boundary),
        effectiveSeconds: 1_500,
        date: LOCAL_DATE
      }
    ]);
    expect(result.alerts).toEqual([
      {
        kind: 'pomodoro-focus-finished',
        finishedAtMs: boundary,
        recordId: 'rec-1',
        round: 1,
        restMinutes: 5
      }
    ]);
    expect(result.session).not.toBe(session);
    expect(result.session).toEqual({
      ...session,
      phase: 'rest',
      round: 1,
      accumulatedMs: 0,
      runAnchorMs: boundary,
      phaseStartedAt: iso(boundary),
      lastActiveAtMs: boundary
    });
    expect(session).toEqual(original);
  });

  it('休息阶段结束：不写记录、进入下一轮专注并递增轮次', () => {
    const session = createTimerSession({ mode: 'pomodoro', subject, settings, nowMs: BASE });
    const focusBoundary = BASE + 25 * MINUTE;
    const afterFocus = advanceTimerSession(session, focusBoundary, makeIdFactory());
    expect(afterFocus.session).not.toBeNull();
    const restSession = afterFocus.session!;
    const restBoundary = focusBoundary + 5 * MINUTE;

    const result = advanceTimerSession(restSession, restBoundary, makeIdFactory());

    expect(result.records).toEqual([]);
    expect(result.alerts).toEqual([
      {
        kind: 'pomodoro-rest-finished',
        finishedAtMs: restBoundary,
        round: 1,
        nextRound: 2
      }
    ]);
    expect(result.session).not.toBe(restSession);
    expect(result.session).toEqual({
      ...restSession,
      phase: 'focus',
      round: 2,
      accumulatedMs: 0,
      runAnchorMs: restBoundary,
      phaseStartedAt: iso(restBoundary),
      lastActiveAtMs: restBoundary
    });
  });

  it('大幅跳跃一次补齐多个过期阶段：记录与提示按时间先后排列且边界精确', () => {
    const shortSettings = makeSettings({ pomodoroFocusMinutes: 2, pomodoroRestMinutes: 1 });
    const session = createTimerSession({ mode: 'pomodoro', subject, settings: shortSettings, nowMs: BASE });
    // 8 分 30 秒：完成 专注1(0-2) 休息1(2-3) 专注2(3-5) 休息2(5-6) 专注3(6-8)，处于 休息3(8-9) 中段
    const jumpMs = BASE + 8 * MINUTE + 30 * SECOND;
    const result = advanceTimerSession(session, jumpMs, makeIdFactory());

    expect(result.records).toEqual([
      {
        id: 'rec-1',
        subjectId: 'sub-math',
        subjectName: '数学',
        mode: 'pomodoro',
        startedAt: iso(BASE),
        endedAt: iso(BASE + 2 * MINUTE),
        effectiveSeconds: 120,
        date: LOCAL_DATE
      },
      {
        id: 'rec-2',
        subjectId: 'sub-math',
        subjectName: '数学',
        mode: 'pomodoro',
        startedAt: iso(BASE + 3 * MINUTE),
        endedAt: iso(BASE + 5 * MINUTE),
        effectiveSeconds: 120,
        date: LOCAL_DATE
      },
      {
        id: 'rec-3',
        subjectId: 'sub-math',
        subjectName: '数学',
        mode: 'pomodoro',
        startedAt: iso(BASE + 6 * MINUTE),
        endedAt: iso(BASE + 8 * MINUTE),
        effectiveSeconds: 120,
        date: LOCAL_DATE
      }
    ]);

    expect(result.alerts).toEqual([
      {
        kind: 'pomodoro-focus-finished',
        finishedAtMs: BASE + 2 * MINUTE,
        recordId: 'rec-1',
        round: 1,
        restMinutes: 1
      },
      {
        kind: 'pomodoro-rest-finished',
        finishedAtMs: BASE + 3 * MINUTE,
        round: 1,
        nextRound: 2
      },
      {
        kind: 'pomodoro-focus-finished',
        finishedAtMs: BASE + 5 * MINUTE,
        recordId: 'rec-2',
        round: 2,
        restMinutes: 1
      },
      {
        kind: 'pomodoro-rest-finished',
        finishedAtMs: BASE + 6 * MINUTE,
        round: 2,
        nextRound: 3
      },
      {
        kind: 'pomodoro-focus-finished',
        finishedAtMs: BASE + 8 * MINUTE,
        recordId: 'rec-3',
        round: 3,
        restMinutes: 1
      }
    ]);

    // 提示按时间严格递增
    const finishedTimes = result.alerts.map((alert) => alert.finishedAtMs);
    expect([...finishedTimes].sort((left, right) => left - right)).toEqual(finishedTimes);

    expect(result.session).toEqual({
      ...session,
      phase: 'rest',
      round: 3,
      accumulatedMs: 0,
      runAnchorMs: BASE + 8 * MINUTE,
      phaseStartedAt: iso(BASE + 8 * MINUTE),
      lastActiveAtMs: jumpMs
    });
    // 当前休息阶段尚未结束，无剩余记录
    expect(currentPhaseElapsedMs(result.session!, jumpMs)).toBe(30 * SECOND);
  });

  it('暂停的番茄钟不推进：即使时钟越过多个阶段也不产生记录', () => {
    const session = createTimerSession({ mode: 'pomodoro', subject, settings, nowMs: BASE });
    const paused = pauseTimerSession(session, BASE + 10 * MINUTE);
    expect(paused.accumulatedMs).toBe(10 * MINUTE);

    const result = advanceTimerSession(paused, BASE + 24 * 3_600_000, makeIdFactory());
    expect(result.session).toBe(paused);
    expect(result.records).toEqual([]);
    expect(result.alerts).toEqual([]);
  });

  it('暂停后继续专注：边界 = 继续锚点 + 剩余专注时长，记录仍按完整专注时长计', () => {
    const session = createTimerSession({ mode: 'pomodoro', subject, settings, nowMs: BASE });
    const makeId = makeIdFactory();

    const paused = pauseTimerSession(session, BASE + 10 * MINUTE);
    const resumed = resumeTimerSession(paused, BASE + 100 * MINUTE);
    const boundary = BASE + 100 * MINUTE + 15 * MINUTE;

    const before = advanceTimerSession(resumed, boundary - 1, makeId);
    expect(before.session).toBe(resumed);
    expect(before.records).toEqual([]);

    const completed = advanceTimerSession(resumed, boundary, makeId);
    expect(completed.session?.phase).toBe('rest');
    expect(completed.session?.runAnchorMs).toBe(boundary);
    expect(completed.session?.lastActiveAtMs).toBe(boundary);
    expect(completed.records).toEqual([
      {
        id: 'rec-1',
        subjectId: 'sub-math',
        subjectName: '数学',
        mode: 'pomodoro',
        startedAt: iso(BASE),
        endedAt: iso(boundary),
        effectiveSeconds: 1_500,
        date: LOCAL_DATE
      }
    ]);
    expect(completed.alerts).toEqual([
      {
        kind: 'pomodoro-focus-finished',
        finishedAtMs: boundary,
        recordId: 'rec-1',
        round: 1,
        restMinutes: 5
      }
    ]);
  });

  it('专注阶段手动结束：写入部分专注记录并按当前时刻结束', () => {
    const session = createTimerSession({ mode: 'pomodoro', subject, settings, nowMs: BASE });
    const endMs = BASE + 90_700;

    const result = endTimerSession(session, endMs, makeIdFactory());
    expect(result.session).toBeNull();
    expect(result.records).toEqual([
      {
        id: 'rec-1',
        subjectId: 'sub-math',
        subjectName: '数学',
        mode: 'pomodoro',
        startedAt: iso(BASE),
        endedAt: iso(endMs),
        effectiveSeconds: 90,
        date: LOCAL_DATE
      }
    ]);
  });

  it('专注阶段不足 1 秒手动结束：不写记录，会话清空', () => {
    const session = createTimerSession({ mode: 'pomodoro', subject, settings, nowMs: BASE });
    const result = endTimerSession(session, BASE + 800, makeIdFactory());

    expect(result).toEqual({ session: null, records: [] });
  });

  it('休息阶段手动结束：不写记录，会话清空', () => {
    const session = createTimerSession({ mode: 'pomodoro', subject, settings, nowMs: BASE });
    const afterFocus = advanceTimerSession(session, BASE + 25 * MINUTE, makeIdFactory());
    const restSession = afterFocus.session!;
    expect(restSession.phase).toBe('rest');

    const result = endTimerSession(restSession, BASE + 27 * MINUTE, makeIdFactory());
    expect(result).toEqual({ session: null, records: [] });
  });

  it('第 2 轮专注手动结束：记录起点为阶段开始时刻 phaseStartedAt', () => {
    const session = createTimerSession({ mode: 'pomodoro', subject, settings, nowMs: BASE });
    const restBoundary = BASE + 30 * MINUTE;
    const advanced = advanceTimerSession(session, restBoundary, makeIdFactory());
    const roundTwoFocus = advanced.session!;
    expect(roundTwoFocus.phase).toBe('focus');
    expect(roundTwoFocus.round).toBe(2);

    const endMs = restBoundary + 62_000;
    const ended = endTimerSession(roundTwoFocus, endMs, makeIdFactory());

    expect(ended.records).toEqual([
      {
        id: 'rec-1',
        subjectId: 'sub-math',
        subjectName: '数学',
        mode: 'pomodoro',
        startedAt: iso(restBoundary),
        endedAt: iso(endMs),
        effectiveSeconds: 62,
        date: LOCAL_DATE
      }
    ]);
  });
});

describe('本地日期归档', () => {
  it('跨午夜结束的记录按 startedAt 所在本地日期归档', () => {
    // 本地时间 2026-03-10 23:50:00
    const lateNight = new Date(2026, 2, 10, 23, 50, 0, 0).getTime();
    const session = createTimerSession({
      mode: 'stopwatch',
      subject,
      settings: makeSettings(),
      nowMs: lateNight
    });
    // 20 分钟后已是 2026-03-11 00:10
    const ended = endTimerSession(session, lateNight + 20 * MINUTE, makeIdFactory());
    const record = ended.records[0]!;

    expect(record.startedAt).toBe(iso(lateNight));
    expect(record.endedAt).toBe(iso(lateNight + 20 * MINUTE));
    expect(record.date).toBe('2026-03-10');
    expect(record.date).toBe(toLocalDateKey(record.startedAt));
    expect(toLocalDateKey(record.endedAt)).toBe('2026-03-11');
  });

  it('番茄钟各轮专注记录分别按各自 phaseStartedAt 的本地日期归档', () => {
    // 23:50 开始，专注 25 分钟 → 25 分钟边界是次日 00:15；休息到 00:20，第 2 轮专注跨到 00:20 之后
    const lateNight = new Date(2026, 2, 10, 23, 50, 0, 0).getTime();
    const session = createTimerSession({
      mode: 'pomodoro',
      subject,
      settings: makeSettings({ pomodoroFocusMinutes: 25, pomodoroRestMinutes: 5 }),
      nowMs: lateNight
    });

    // 跳到次日 00:30（40 分钟后）：完成 专注1(23:50-00:15) 休息(00:15-00:20) 专注2(00:20-00:45 未完成)
    const jumpMs = lateNight + 40 * MINUTE;
    const result = advanceTimerSession(session, jumpMs, makeIdFactory());

    expect(result.records).toHaveLength(1);
    expect(result.records[0]?.date).toBe('2026-03-10');
    expect(result.records[0]?.endedAt).toBe(iso(lateNight + 25 * MINUTE));
    expect(result.session?.phase).toBe('focus');
    expect(result.session?.round).toBe(2);
    expect(result.session?.phaseStartedAt).toBe(iso(lateNight + 30 * MINUTE));
    expect(toLocalDateKey(result.session!.phaseStartedAt)).toBe('2026-03-11');

    // 再补齐到 00:45 之后，第 2 轮专注记录归档到次日
    const later = advanceTimerSession(result.session!, lateNight + 60 * MINUTE, makeIdFactory());
    expect(later.records).toEqual([
      expect.objectContaining({
        id: 'rec-1',
        startedAt: iso(lateNight + 30 * MINUTE),
        endedAt: iso(lateNight + 55 * MINUTE),
        effectiveSeconds: 1_500,
        date: '2026-03-11'
      })
    ]);
  });
});

describe('番茄钟推进上限与最后活跃时间', () => {
  it('advanceTimerSession 有变化时把 lastActiveAtMs 更新为 nowMs；无变化返回同一引用且不改动', () => {
    const shortSettings = makeSettings({ pomodoroFocusMinutes: 1, pomodoroRestMinutes: 1 });
    const session = createTimerSession({ mode: 'pomodoro', subject, settings: shortSettings, nowMs: BASE });
    expect(session.lastActiveAtMs).toBe(BASE);

    const unchanged = advanceTimerSession(session, BASE + 30 * SECOND, makeIdFactory());
    expect(unchanged.session).toBe(session);
    expect(unchanged.session?.lastActiveAtMs).toBe(BASE);
    expect(unchanged.records).toEqual([]);
    expect(unchanged.alerts).toEqual([]);

    // 专注 60s 边界在 BASE+1min，调用时刻已到 BASE+65s（处于休息阶段中段）
    const nowMs = BASE + 65 * SECOND;
    const changed = advanceTimerSession(session, nowMs, makeIdFactory());
    expect(changed.session).not.toBe(session);
    expect(changed.session?.phase).toBe('rest');
    expect(changed.session?.runAnchorMs).toBe(BASE + MINUTE);
    expect(changed.session?.phaseStartedAt).toBe(iso(BASE + MINUTE));
    expect(changed.session?.lastActiveAtMs).toBe(nowMs);
    expect(changed.records).toHaveLength(1);
    expect(changed.records[0]?.endedAt).toBe(iso(BASE + MINUTE));
    expect(changed.alerts).toHaveLength(1);
  });

  it('番茄钟跳跃 30 天：最多补完 MAX_ADVANCE_PHASES 个阶段，记录/提示有界，并快进重置为不过期的干净阶段', () => {
    expect(MAX_ADVANCE_PHASES).toBe(128);
    expect(MAX_ADVANCE_SPAN_MS).toBe(24 * 60 * 60 * 1000);

    const shortSettings = makeSettings({ pomodoroFocusMinutes: 1, pomodoroRestMinutes: 1 });
    const session = createTimerSession({ mode: 'pomodoro', subject, settings: shortSettings, nowMs: BASE });
    const jumpMs = BASE + 30 * 24 * 60 * 60 * 1000;
    const result = advanceTimerSession(session, jumpMs, makeIdFactory());

    expect(result.records).toHaveLength(MAX_ADVANCE_PHASES / 2);
    expect(result.alerts).toHaveLength(MAX_ADVANCE_PHASES);
    expect(result.records[0]).toEqual({
      id: 'rec-1',
      subjectId: 'sub-math',
      subjectName: '数学',
      mode: 'pomodoro',
      startedAt: iso(BASE),
      endedAt: iso(BASE + MINUTE),
      effectiveSeconds: 60,
      date: LOCAL_DATE
    });
    expect(result.records[1]).toMatchObject({
      id: 'rec-2',
      startedAt: iso(BASE + 2 * MINUTE),
      endedAt: iso(BASE + 3 * MINUTE),
      effectiveSeconds: 60
    });
    expect(result.records[result.records.length - 1]).toMatchObject({
      startedAt: iso(BASE + 126 * MINUTE),
      endedAt: iso(BASE + 127 * MINUTE),
      effectiveSeconds: 60
    });
    expect(result.alerts[0]).toMatchObject({
      kind: 'pomodoro-focus-finished',
      finishedAtMs: BASE + MINUTE,
      round: 1,
      restMinutes: 1
    });
    expect(result.alerts[result.alerts.length - 1]).toEqual({
      kind: 'pomodoro-rest-finished',
      finishedAtMs: BASE + 128 * MINUTE,
      round: 64,
      nextRound: 65
    });
    const finishedTimes = result.alerts.map((alert) => alert.finishedAtMs);
    expect([...finishedTimes].sort((left, right) => left - right)).toEqual(finishedTimes);

    // 128 个阶段后回到专注第 65 轮；仍远超边界则快进重置到 jumpMs 的干净专注阶段
    expect(result.session).toEqual({
      ...session,
      phase: 'focus',
      round: 65,
      accumulatedMs: 0,
      runAnchorMs: jumpMs,
      phaseStartedAt: iso(jumpMs),
      lastActiveAtMs: jumpMs
    });
    expect(phaseDurationMs(result.session!)).toBe(MINUTE);
    expect(currentPhaseElapsedMs(result.session!, jumpMs)).toBe(0);

    // 后续 tick 不再继续补写/响铃
    const nextTick = advanceTimerSession(result.session!, jumpMs + SECOND, makeIdFactory());
    expect(nextTick.session).toBe(result.session);
    expect(nextTick.records).toEqual([]);
    expect(nextTick.alerts).toEqual([]);
  });

  it('番茄钟跳跃超过 24 小时上限：阶段边界不超过 初始锚点+MAX_ADVANCE_SPAN_MS，仍过期则重置', () => {
    const longSettings = makeSettings({ pomodoroFocusMinutes: 30, pomodoroRestMinutes: 30 });
    const session = createTimerSession({ mode: 'pomodoro', subject, settings: longSettings, nowMs: BASE });
    const hardStopMs = BASE + MAX_ADVANCE_SPAN_MS;
    const jumpMs = BASE + 30 * 24 * 60 * 60 * 1000;
    const result = advanceTimerSession(session, jumpMs, makeIdFactory());

    // 24h 内每 30 分钟一个阶段：共 48 个阶段（未到 128 阶段上限），其中 24 个专注记录
    expect(result.records).toHaveLength(24);
    expect(result.alerts).toHaveLength(48);
    for (const alert of result.alerts) {
      expect(alert.finishedAtMs).toBeLessThanOrEqual(hardStopMs);
    }
    expect(result.records[result.records.length - 1]).toMatchObject({
      endedAt: iso(hardStopMs - 30 * MINUTE),
      effectiveSeconds: 1_800
    });
    expect(result.alerts[result.alerts.length - 1]).toEqual({
      kind: 'pomodoro-rest-finished',
      finishedAtMs: hardStopMs,
      round: 24,
      nextRound: 25
    });

    // 上限后仍过期：快进到当前阶段（专注第 25 轮）在 jumpMs 的干净运行态
    expect(result.session).toEqual({
      ...session,
      phase: 'focus',
      round: 25,
      accumulatedMs: 0,
      runAnchorMs: jumpMs,
      phaseStartedAt: iso(jumpMs),
      lastActiveAtMs: jumpMs
    });
    const nextTick = advanceTimerSession(result.session!, jumpMs + 10 * SECOND, makeIdFactory());
    expect(nextTick.session).toBe(result.session);
    expect(nextTick.records).toEqual([]);
    expect(nextTick.alerts).toEqual([]);
  });

  it('跳跃恰好在阶段边界且未超上限：正常推进并把 lastActiveAtMs 设为调用时刻', () => {
    const shortSettings = makeSettings({ pomodoroFocusMinutes: 1, pomodoroRestMinutes: 1 });
    const session = createTimerSession({ mode: 'pomodoro', subject, settings: shortSettings, nowMs: BASE });

    // 精确 2 分钟边界：专注 1 → 休息 1 → 专注第 2 轮
    const exactBoundary = BASE + 2 * MINUTE;
    const exact = advanceTimerSession(session, exactBoundary, makeIdFactory());
    expect(exact.records).toHaveLength(1);
    expect(exact.alerts).toHaveLength(2);
    expect(exact.session).toMatchObject({
      phase: 'focus',
      round: 2,
      accumulatedMs: 0,
      runAnchorMs: exactBoundary,
      phaseStartedAt: iso(exactBoundary),
      lastActiveAtMs: exactBoundary
    });

    // 恰好完成 128 个阶段且此刻不欠账：不触发重置，锚点保持精确边界
    const maxBoundary = BASE + MAX_ADVANCE_PHASES * MINUTE;
    const capped = advanceTimerSession(session, maxBoundary, makeIdFactory());
    expect(capped.records).toHaveLength(MAX_ADVANCE_PHASES / 2);
    expect(capped.alerts).toHaveLength(MAX_ADVANCE_PHASES);
    expect(capped.session).toMatchObject({
      phase: 'focus',
      round: 65,
      accumulatedMs: 0,
      runAnchorMs: maxBoundary,
      phaseStartedAt: iso(maxBoundary),
      lastActiveAtMs: maxBoundary
    });
    expect(currentPhaseElapsedMs(capped.session!, maxBoundary)).toBe(0);
  });
});
