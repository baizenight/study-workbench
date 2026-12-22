export type TimerMode = 'stopwatch' | 'countdown' | 'pomodoro';
export type PomodoroPhase = 'focus' | 'rest';
export type TimerStatus = 'idle' | 'running' | 'paused';

export const TIMER_MODES: readonly TimerMode[] = ['stopwatch', 'countdown', 'pomodoro'];
export const POMODORO_PHASES: readonly PomodoroPhase[] = ['focus', 'rest'];

export const TIMER_MODE_LABELS: Record<TimerMode, string> = {
  stopwatch: '正计时',
  countdown: '倒计时',
  pomodoro: '番茄钟'
};

export const POMODORO_PHASE_LABELS: Record<PomodoroPhase, string> = {
  focus: '专注',
  rest: '休息'
};

export const DEFAULT_COUNTDOWN_MINUTES = 25;
export const DEFAULT_POMODORO_FOCUS_MINUTES = 25;
export const DEFAULT_POMODORO_REST_MINUTES = 5;
export const MIN_TIMER_MINUTES = 1;
export const MAX_TIMER_MINUTES = 600;
export const MAX_SUBJECT_NAME_LENGTH = 30;

/** 科目被删除后，历史记录/统计里在其计时当时的科目名后追加的后缀。 */
export const DELETED_SUBJECT_SUFFIX = '（已删除）';

/** 可在计时页维护的全局科目；只服务计时与学习统计。 */
export interface Subject {
  id: string;
  name: string;
  createdAt: string;
  updatedAt: string;
}

export interface TimerSettings {
  mode: TimerMode;
  countdownMinutes: number;
  pomodoroFocusMinutes: number;
  pomodoroRestMinutes: number;
  selectedSubjectId: string | null;
}

/**
 * 进行中的计时会话（持久化到本地，切换页面或重载后恢复）。
 * - `accumulatedMs` + `runAnchorMs`：当前阶段在运行锚点前已累积的有效毫秒数；
 *   运行中 `runAnchorMs` 为上次开始/继续运行的绝对毫秒时间戳，暂停时为 null。
 * - 正计时/倒计时：整段会话的有效时长就是当前阶段有效时长。
 * - 番茄钟：当前阶段的时长由 `phase` 决定（专注/休息），阶段结束自动轮转。
 */
export interface ActiveTimerSession {
  mode: TimerMode;
  subjectId: string;
  subjectName: string;
  status: 'running' | 'paused';
  startedAt: string;
  accumulatedMs: number;
  runAnchorMs: number | null;
  countdownMs: number;
  pomodoroFocusMs: number;
  pomodoroRestMs: number;
  phase: PomodoroPhase;
  phaseStartedAt: string;
  /** 番茄钟当前专注轮次（1 起）；非番茄钟固定为 0。 */
  round: number;
  /**
   * 最近一次确认“应用仍活跃”的时间戳（epoch ms）：开始/继续/暂停/翻阶段/周期心跳时更新。
   * 仅用于异常退出后恢复时把残留 running 会话安全折算为 paused（不会按重开时间补算关闭期间）。
   */
  lastActiveAtMs?: number;
}

/** 完成的一段有效学习记录；写入后不再修改（重命名科目时由后端同步 subjectName 快照）。 */
export interface TimerRecord {
  id: string;
  subjectId: string;
  /** 记录结束/重命名时的科目名快照；科目被删除后统计仍用该名称展示。 */
  subjectName: string;
  mode: TimerMode;
  startedAt: string;
  endedAt: string;
  /** 有效学习秒数（暂停期间不计入），非负整数。 */
  effectiveSeconds: number;
  /** 本地日历日期 YYYY-MM-DD（按 startedAt 所在本地日期归档）。 */
  date: string;
}

export interface TimerSnapshot {
  subjects: Subject[];
  records: TimerRecord[];
  settings: TimerSettings;
  activeSession: ActiveTimerSession | null;
}

export function isTimerMode(value: unknown): value is TimerMode {
  return (TIMER_MODES as readonly unknown[]).includes(value);
}

export function isPomodoroPhase(value: unknown): value is PomodoroPhase {
  return (POMODORO_PHASES as readonly unknown[]).includes(value);
}

/**
 * 异常退出恢复/载入：把残留的 running 会话折算为 paused，绝不把关闭期间计入有效时长。
 * - 有 `lastActiveAtMs` 时暂停在最后活跃时刻（周期心跳兜底）；
 * - 没有时退回到 `runAnchorMs`（最后一次落盘时刻）；
 * - 暂停时只累加锚点到恢复点之间的部分，不产生任何记录或阶段推进。
 */
const RECOVERY_CLOCK_TOLERANCE_MS = 5_000;

export function recoverInterruptedSession(
  session: ActiveTimerSession,
  nowMs?: number
): ActiveTimerSession {
  if (session.status !== 'running') {
    return { ...session };
  }
  const anchor = session.runAnchorMs;
  const startedMs = Date.parse(session.startedAt);
  const candidateLastActive = session.lastActiveAtMs;
  const hasValidLastActive =
    typeof candidateLastActive === 'number' &&
    Number.isFinite(candidateLastActive) &&
    (!Number.isFinite(startedMs) || candidateLastActive >= startedMs) &&
    (nowMs === undefined || candidateLastActive <= nowMs + RECOVERY_CLOCK_TOLERANCE_MS);
  const persistedLastActive = hasValidLastActive ? candidateLastActive : null;
  if (anchor === null) {
    return {
      ...session,
      status: 'paused',
      runAnchorMs: null,
      lastActiveAtMs: persistedLastActive !== null ? persistedLastActive : undefined
    };
  }
  const recoverAtMs =
    persistedLastActive !== null && persistedLastActive >= anchor ? persistedLastActive : anchor;

  // 对倒计时/番茄钟，暂停时的阶段累积不得超过阶段时长（防御损坏会话造成天文数字并卡死结束）。
  let phaseCapMs: number | null = null;
  if (session.mode === 'countdown') {
    phaseCapMs = session.countdownMs;
  } else if (session.mode === 'pomodoro') {
    phaseCapMs = session.phase === 'focus' ? session.pomodoroFocusMs : session.pomodoroRestMs;
  }
  let accumulatedMs = session.accumulatedMs + Math.max(0, recoverAtMs - anchor);
  if (phaseCapMs !== null && Number.isFinite(phaseCapMs) && phaseCapMs >= 0) {
    accumulatedMs = Math.min(accumulatedMs, phaseCapMs);
  }

  return {
    ...session,
    status: 'paused',
    accumulatedMs,
    runAnchorMs: null,
    lastActiveAtMs: recoverAtMs
  };
}

export function createDefaultTimerSettings(): TimerSettings {
  return {
    mode: 'stopwatch',
    countdownMinutes: DEFAULT_COUNTDOWN_MINUTES,
    pomodoroFocusMinutes: DEFAULT_POMODORO_FOCUS_MINUTES,
    pomodoroRestMinutes: DEFAULT_POMODORO_REST_MINUTES,
    selectedSubjectId: null
  };
}

export function createEmptyTimerSnapshot(): TimerSnapshot {
  return {
    subjects: [],
    records: [],
    settings: createDefaultTimerSettings(),
    activeSession: null
  };
}

const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;

/** 归一化并校验科目名称；非法时抛出可直接展示给用户的中文错误。 */
export function normalizeSubjectName(value: unknown): string {
  if (typeof value !== 'string') {
    throw new Error('科目名称必须是文本');
  }
  const name = value.trim();
  if (name.length === 0) {
    throw new Error('科目名称不能为空');
  }
  if ([...name].length > MAX_SUBJECT_NAME_LENGTH) {
    throw new Error(`科目名称不能超过 ${MAX_SUBJECT_NAME_LENGTH} 个字符`);
  }
  if (CONTROL_CHARS.test(name)) {
    throw new Error('科目名称不能包含控制字符');
  }
  return name;
}

/** 校验分钟数设置（整数，1–600）。 */
export function validateMinuteSetting(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || !Number.isInteger(value)) {
    throw new Error(`${label}必须是整数分钟`);
  }
  if (value < MIN_TIMER_MINUTES || value > MAX_TIMER_MINUTES) {
    throw new Error(`${label}必须在 ${MIN_TIMER_MINUTES}–${MAX_TIMER_MINUTES} 分钟之间`);
  }
  return value;
}

/** 本地日历日期键 YYYY-MM-DD。 */
export function toLocalDateKey(value: Date | number | string): string {
  const date = value instanceof Date ? value : new Date(value);
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

/** 把毫秒格式化为表盘文本：不足 1 小时为 `MM:SS`，否则为 `H:MM:SS`（向下取整到秒）。 */
export function formatClockFromMs(ms: number): string {
  const totalSeconds = Math.max(0, Math.floor(Math.max(0, ms) / 1000));
  return formatClockFromSeconds(totalSeconds);
}

/** 把秒格式化为表盘文本：不足 1 小时为 `MM:SS`，否则为 `H:MM:SS`。 */
export function formatClockFromSeconds(seconds: number): string {
  const totalSeconds = Math.max(0, Math.floor(seconds));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const secs = totalSeconds % 60;
  const mm = String(minutes).padStart(2, '0');
  const ss = String(secs).padStart(2, '0');
  if (hours > 0) {
    return `${String(hours).padStart(2, '0')}:${mm}:${ss}`;
  }
  return `${mm}:${ss}`;
}

/** 记录列表/统计用的可读时长文本，例如 `25 分`、`1 分 30 秒`、`1 小时 5 分`。 */
export function formatEffectiveDuration(seconds: number): string {
  const total = Math.max(0, Math.round(seconds));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  const parts: string[] = [];
  if (hours > 0) parts.push(`${hours} 小时`);
  if (minutes > 0) parts.push(`${minutes} 分`);
  if (secs > 0 || parts.length === 0) parts.push(`${secs} 秒`);
  return parts.join(' ');
}

export function findSubject(subjects: readonly Subject[], subjectId: string | null): Subject | undefined {
  if (subjectId === null) return undefined;
  return subjects.find((subject) => subject.id === subjectId);
}

/**
 * 统计/展示时解析科目名：
 * - 科目仍存在：使用科目表当前名称（重命名后历史记录跟随显示新名称）；
 * - 科目已删除：使用记录里的名称快照并追加 `（已删除）`，历史记录不删除、仍计入统计。
 */
export function resolveSubjectDisplayName(
  subjectId: string,
  snapshotName: string,
  subjects: readonly Subject[]
): string {
  const live = subjects.find((subject) => subject.id === subjectId);
  if (live) return live.name;
  return `${snapshotName}${DELETED_SUBJECT_SUFFIX}`;
}

export function recordSubjectDisplayName(record: TimerRecord, subjects: readonly Subject[]): string {
  return resolveSubjectDisplayName(record.subjectId, record.subjectName, subjects);
}

export interface SubjectTimeSummary {
  subjectId: string;
  label: string;
  deleted: boolean;
  effectiveSeconds: number;
  recordCount: number;
}

/**
 * 学习统计的科目时长口径（ticket 07 冻结，供 ticket 09 复用）：
 * - 仅以计时记录为数据源，包含已删除科目的历史记录（不丢数据）；
 * - 按 subjectId 归组；仍存在的科目用当前名称，已删除的科目用最新一条记录的科目名快照 + `（已删除）`；
 * - 按有效秒数降序、同秒数按展示名/ID 升序，保证结果稳定。
 */
export function summarizeBySubject(
  records: readonly TimerRecord[],
  subjects: readonly Subject[]
): SubjectTimeSummary[] {
  const map = new Map<string, { effectiveSeconds: number; recordCount: number; latestName: string; latestEndedAt: string }>();

  for (const record of records) {
    const current = map.get(record.subjectId);
    if (!current) {
      map.set(record.subjectId, {
        effectiveSeconds: record.effectiveSeconds,
        recordCount: 1,
        latestName: record.subjectName,
        latestEndedAt: record.endedAt
      });
      continue;
    }
    current.effectiveSeconds += record.effectiveSeconds;
    current.recordCount += 1;
    if (record.endedAt >= current.latestEndedAt) {
      current.latestEndedAt = record.endedAt;
      current.latestName = record.subjectName;
    }
  }

  const summaries: SubjectTimeSummary[] = [];
  for (const [subjectId, aggregate] of map) {
    const live = subjects.find((subject) => subject.id === subjectId);
    summaries.push({
      subjectId,
      label: live ? live.name : `${aggregate.latestName}${DELETED_SUBJECT_SUFFIX}`,
      deleted: !live,
      effectiveSeconds: aggregate.effectiveSeconds,
      recordCount: aggregate.recordCount
    });
  }

  summaries.sort((left, right) => {
    if (left.effectiveSeconds !== right.effectiveSeconds) {
      return right.effectiveSeconds - left.effectiveSeconds;
    }
    if (left.label !== right.label) {
      return left.label < right.label ? -1 : 1;
    }
    return left.subjectId < right.subjectId ? -1 : left.subjectId > right.subjectId ? 1 : 0;
  });

  return summaries;
}

export function totalEffectiveSeconds(records: readonly TimerRecord[]): number {
  return records.reduce((sum, record) => sum + record.effectiveSeconds, 0);
}
