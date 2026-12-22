import {
  toLocalDateKey,
  type ActiveTimerSession,
  type Subject,
  type TimerMode,
  type TimerRecord,
  type TimerSettings
} from './timer';

export interface TimerAlertBase {
  finishedAtMs: number;
}

export type TimerAlert =
  | { kind: 'countdown-finished'; finishedAtMs: number; recordId: string }
  | {
      kind: 'pomodoro-focus-finished';
      finishedAtMs: number;
      recordId: string;
      round: number;
      restMinutes: number;
    }
  | { kind: 'pomodoro-rest-finished'; finishedAtMs: number; nextRound: number; round: number };

export interface CreateTimerSessionInput {
  mode: TimerMode;
  subject: Pick<Subject, 'id' | 'name'>;
  settings: TimerSettings;
  nowMs: number;
  /** 可选：覆盖会话 `startedAt`（用于记录归档日期），运行锚点仍为 `nowMs`。 */
  startedAtMs?: number;
}

export interface AdvanceTimerResult {
  session: ActiveTimerSession | null;
  records: TimerRecord[];
  alerts: TimerAlert[];
}

export interface EndTimerResult {
  session: null;
  records: TimerRecord[];
}

const MS_PER_MINUTE = 60_000;

/** 单次 `advanceTimerSession` 最多补完的番茄钟阶段数，防止长时间跳跃刷出海量记录/提示。 */
export const MAX_ADVANCE_PHASES = 128;
/** 单次推进最多跨过的有效时间跨度（24 小时）：边界不得晚于初始运行锚点 + 该值。 */
export const MAX_ADVANCE_SPAN_MS = 24 * 60 * 60 * 1000;

function isoFromMs(ms: number): string {
  return new Date(ms).toISOString();
}

/**
 * 创建一段进行中的计时会话（纯函数，不读取系统时间）。
 * - 正计时 / 倒计时：`countdownMs` 仅在倒计时模式写入配置时长，番茄钟字段为 0；
 * - 番茄钟：写入专注/休息时长，从第 1 轮专注开始，其余模式 `round` 为 0。
 */
export function createTimerSession(input: CreateTimerSessionInput): ActiveTimerSession {
  const { mode, subject, settings, nowMs } = input;
  const startedAtMs = input.startedAtMs ?? nowMs;
  return {
    mode,
    subjectId: subject.id,
    subjectName: subject.name,
    status: 'running',
    startedAt: isoFromMs(startedAtMs),
    accumulatedMs: 0,
    runAnchorMs: nowMs,
    countdownMs: mode === 'countdown' ? settings.countdownMinutes * MS_PER_MINUTE : 0,
    pomodoroFocusMs: mode === 'pomodoro' ? settings.pomodoroFocusMinutes * MS_PER_MINUTE : 0,
    pomodoroRestMs: mode === 'pomodoro' ? settings.pomodoroRestMinutes * MS_PER_MINUTE : 0,
    phase: 'focus',
    phaseStartedAt: isoFromMs(nowMs),
    round: mode === 'pomodoro' ? 1 : 0,
    lastActiveAtMs: nowMs
  };
}

/**
 * 当前阶段的有效毫秒数：已累积时长 + 运行中从锚点到 `nowMs` 的增量（暂停时只计已累积部分）。
 * 纯函数：不修改传入会话。
 */
export function currentPhaseElapsedMs(session: ActiveTimerSession, nowMs: number): number {
  if (session.status !== 'running' || session.runAnchorMs === null) {
    return session.accumulatedMs;
  }
  return session.accumulatedMs + Math.max(0, nowMs - session.runAnchorMs);
}

/**
 * 当前阶段的固定时长（毫秒）：
 * - 倒计时：配置的倒计时总时长；
 * - 番茄钟：当前阶段（专注/休息）的配置时长；
 * - 正计时：无固定时长，返回 0。
 */
export function phaseDurationMs(session: ActiveTimerSession): number {
  if (session.mode === 'countdown') {
    return session.countdownMs;
  }
  if (session.mode === 'pomodoro') {
    return session.phase === 'focus' ? session.pomodoroFocusMs : session.pomodoroRestMs;
  }
  return 0;
}

/** 暂停计时：仅 running 有意义；已暂停时原样返回同一引用。 */
export function pauseTimerSession(session: ActiveTimerSession, nowMs: number): ActiveTimerSession {
  if (session.status !== 'running') {
    return session;
  }
  return {
    ...session,
    status: 'paused',
    accumulatedMs: currentPhaseElapsedMs(session, nowMs),
    runAnchorMs: null,
    lastActiveAtMs: nowMs
  };
}

/** 继续计时：仅 paused 有意义；运行中时原样返回同一引用。 */
export function resumeTimerSession(session: ActiveTimerSession, nowMs: number): ActiveTimerSession {
  if (session.status === 'running') {
    return session;
  }
  return {
    ...session,
    status: 'running',
    runAnchorMs: nowMs,
    lastActiveAtMs: nowMs
  };
}

function makeRecord(
  id: string,
  session: ActiveTimerSession,
  mode: TimerMode,
  startedAt: string,
  endedAtMs: number,
  effectiveSeconds: number
): TimerRecord {
  return {
    id,
    subjectId: session.subjectId,
    subjectName: session.subjectName,
    mode,
    startedAt,
    endedAt: isoFromMs(endedAtMs),
    effectiveSeconds,
    date: toLocalDateKey(startedAt)
  };
}

/**
 * 推进会话到 `nowMs`（纯函数，不读取系统时间）：
 * - 暂停中或正计时：原样返回同一会话引用，无记录、无提示；
 * - 倒计时：到达精确的墙钟边界才完成（一次完成即清空会话，不累计超时），
 *   记录的 `endedAt` 使用边界时刻而非调用时刻；
 * - 番茄钟：按阶段边界依次自动轮转；仅在应用仍打开时对当前 tick 推进中已到期的阶段进行
 *   有界补完（切页/最小化不中断）；应用关闭或异常退出重开后不补写、不追赶阶段，
 *   残留 running 会话只按已持久化进度恢复为 paused。记录与提示按时间先后返回。
 * 无任何变化时返回的 `session` 与传入引用相同；有变化时返回新对象。
 */
export function advanceTimerSession(
  session: ActiveTimerSession,
  nowMs: number,
  makeRecordId: () => string
): AdvanceTimerResult {
  if (session.status !== 'running' || session.mode === 'stopwatch' || session.runAnchorMs === null) {
    return { session, records: [], alerts: [] };
  }

  if (session.mode === 'countdown') {
    const elapsedMs = currentPhaseElapsedMs(session, nowMs);
    const durationMs = session.countdownMs;
    if (elapsedMs < durationMs) {
      return { session, records: [], alerts: [] };
    }
    const boundaryMs = session.runAnchorMs + (durationMs - session.accumulatedMs);
    const recordId = makeRecordId();
    const record = makeRecord(
      recordId,
      session,
      'countdown',
      session.startedAt,
      boundaryMs,
      Math.round(session.countdownMs / 1000)
    );
    return {
      session: null,
      records: [record],
      alerts: [{ kind: 'countdown-finished', finishedAtMs: boundaryMs, recordId }]
    };
  }

  // 番茄钟：按时间先后补完已到期阶段，但严格有界：
  // - 单次最多补完 MAX_ADVANCE_PHASES 个阶段；
  // - 只处理精确边界不晚于 `初始运行锚点 + MAX_ADVANCE_SPAN_MS` 且不晚于 nowMs 的阶段。
  // 到达上限后若当前阶段仍已过期，则把会话快进重置为当前阶段的全新运行态（保留推进后的
  // 阶段与轮次），使返回的会话不再过期、后续 tick 不会继续补写；记录与提示数量因此有界。
  const records: TimerRecord[] = [];
  const alerts: TimerAlert[] = [];
  let current = session;
  let changed = false;
  const initialAnchorMs = session.runAnchorMs ?? nowMs;
  const latestBoundaryMs = Math.min(nowMs, initialAnchorMs + MAX_ADVANCE_SPAN_MS);
  let completedPhases = 0;

  while (completedPhases < MAX_ADVANCE_PHASES) {
    const durationMs = phaseDurationMs(current);
    if (durationMs <= 0) {
      break;
    }
    const elapsedMs = currentPhaseElapsedMs(current, nowMs);
    if (elapsedMs < durationMs) {
      break;
    }
    const anchorMs = current.runAnchorMs;
    if (anchorMs === null) {
      break;
    }
    // 当前阶段的精确墙钟结束时刻（与 tick 调用时刻无关）。
    const boundaryMs = anchorMs + (durationMs - current.accumulatedMs);
    if (boundaryMs > latestBoundaryMs) {
      break;
    }

    if (current.phase === 'focus') {
      const recordId = makeRecordId();
      records.push(
        makeRecord(
          recordId,
          current,
          'pomodoro',
          current.phaseStartedAt,
          boundaryMs,
          Math.round(current.pomodoroFocusMs / 1000)
        )
      );
      alerts.push({
        kind: 'pomodoro-focus-finished',
        finishedAtMs: boundaryMs,
        recordId,
        round: current.round,
        restMinutes: Math.round(current.pomodoroRestMs / MS_PER_MINUTE)
      });
      current = {
        ...current,
        phase: 'rest',
        accumulatedMs: 0,
        runAnchorMs: boundaryMs,
        phaseStartedAt: isoFromMs(boundaryMs)
      };
    } else {
      const nextRound = current.round + 1;
      alerts.push({
        kind: 'pomodoro-rest-finished',
        finishedAtMs: boundaryMs,
        round: current.round,
        nextRound
      });
      current = {
        ...current,
        phase: 'focus',
        round: nextRound,
        accumulatedMs: 0,
        runAnchorMs: boundaryMs,
        phaseStartedAt: isoFromMs(boundaryMs)
      };
    }
    completedPhases += 1;
    changed = true;
  }

  const stillOverdue = (candidate: ActiveTimerSession): boolean => {
    const durationMs = phaseDurationMs(candidate);
    return durationMs > 0 && currentPhaseElapsedMs(candidate, nowMs) >= durationMs;
  };

  if (stillOverdue(current)) {
    // 达到轮数/跨度上限后仍过期：快进重置，绝不留下一个仍待补写的过期会话。
    current = {
      ...current,
      accumulatedMs: 0,
      runAnchorMs: nowMs,
      phaseStartedAt: isoFromMs(nowMs),
      lastActiveAtMs: nowMs
    };
    changed = true;
  } else if (changed) {
    current = { ...current, lastActiveAtMs: nowMs };
  }

  if (!changed) {
    return { session, records: [], alerts: [] };
  }
  return { session: current, records, alerts };
}

/**
 * 手动结束会话（调用方通常已先调用 `advanceTimerSession` 补齐到当前时刻）：
 * - 正计时/倒计时：写入一条记录，有效秒数向下取整（可为 0，仍写入）；
 * - 番茄钟：专注阶段写入部分专注记录（有效秒数 > 0 才写），休息阶段不写记录；
 * 始终返回 `session: null`。
 */
export function endTimerSession(
  session: ActiveTimerSession,
  nowMs: number,
  makeRecordId: () => string
): EndTimerResult {
  if (session.mode === 'pomodoro') {
    if (session.phase === 'rest') {
      return { session: null, records: [] };
    }
    const effectiveSeconds = Math.floor(currentPhaseElapsedMs(session, nowMs) / 1000);
    if (effectiveSeconds <= 0) {
      return { session: null, records: [] };
    }
    return {
      session: null,
      records: [
        makeRecord(
          makeRecordId(),
          session,
          'pomodoro',
          session.phaseStartedAt,
          nowMs,
          effectiveSeconds
        )
      ]
    };
  }

  const effectiveSeconds = Math.floor(currentPhaseElapsedMs(session, nowMs) / 1000);
  return {
    session: null,
    records: [makeRecord(makeRecordId(), session, session.mode, session.startedAt, nowMs, effectiveSeconds)]
  };
}
