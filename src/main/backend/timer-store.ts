import { randomUUID } from 'node:crypto';
import { constants as fsConstants, promises as fs } from 'node:fs';
import path from 'node:path';
import type {
  AddSubjectRequest,
  CommitTimerRecordsRequest,
  DeleteSubjectRequest,
  RenameSubjectRequest,
  SaveTimerSessionRequest,
  UpdateTimerSettingsRequest
} from '../../shared/contract';
import {
  createDefaultTimerSettings,
  createEmptyTimerSnapshot,
  isPomodoroPhase,
  isTimerMode,
  MAX_TIMER_MINUTES,
  MIN_TIMER_MINUTES,
  normalizeSubjectName,
  recoverInterruptedSession,
  toLocalDateKey,
  validateMinuteSetting,
  type ActiveTimerSession,
  type Subject,
  type TimerRecord,
  type TimerSettings,
  type TimerSnapshot
} from '../../shared/timer';

const TIMER_FILE = 'timer.json';
const TIMER_FILE_VERSION = 1;
const DATE_KEY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const EFFECTIVE_SECONDS_TOLERANCE_MS = 1000;
const CLOCK_FUTURE_TOLERANCE_MS = 5000;
const DURATION_TOLERANCE_MS = 1000;
const MS_PER_MINUTE = 60_000;
const MAX_BACKUP_NAME_ATTEMPTS = 100;

export interface TimerStoreHooks {
  /** 在每次实际写盘（原子写 timer.json）前调用；抛错则本次写盘失败（用于测试写盘失败注入）。 */
  beforeWrite?: (file: string) => Promise<void> | void;
  /** 在备份复制原文件前调用；抛错则备份失败（原文件不得被改写）。 */
  beforeBackup?: (source: string, backupTarget: string) => Promise<void> | void;
}

export interface OpenTimerStoreOptions {
  dataRoot: string;
  makeId?: () => string;
  now?: () => Date;
  hooks?: TimerStoreHooks;
}

export interface TimerStore {
  getTimerSnapshot(): Promise<TimerSnapshot>;
  addSubject(input: AddSubjectRequest): Promise<TimerSnapshot>;
  renameSubject(input: RenameSubjectRequest): Promise<TimerSnapshot>;
  deleteSubject(input: DeleteSubjectRequest): Promise<TimerSnapshot>;
  updateTimerSettings(input: UpdateTimerSettingsRequest): Promise<TimerSnapshot>;
  saveTimerSession(input: SaveTimerSessionRequest): Promise<TimerSnapshot>;
  commitTimerRecords(input: CommitTimerRecordsRequest): Promise<TimerSnapshot>;
}

interface PersistedTimerData {
  version: number;
  subjects: Subject[];
  records: TimerRecord[];
  settings: TimerSettings;
  activeSession: ActiveTimerSession | null;
}

interface LoadedTimerFile {
  snapshot: TimerSnapshot;
  backupNeeded: boolean;
  writeNeeded: boolean;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function isValidDateString(value: unknown): value is string {
  return isNonEmptyString(value) && !Number.isNaN(Date.parse(value));
}

function isNonNegativeFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

function compareRecords(left: TimerRecord, right: TimerRecord): number {
  const endedDiff = Date.parse(right.endedAt) - Date.parse(left.endedAt);
  if (endedDiff !== 0) return endedDiff;
  return left.id < right.id ? 1 : left.id > right.id ? -1 : 0;
}

function cloneSnapshot(snapshot: TimerSnapshot): TimerSnapshot {
  return {
    subjects: snapshot.subjects.map((subject) => ({ ...subject })),
    records: snapshot.records.map((record) => ({ ...record })),
    settings: { ...snapshot.settings },
    activeSession: snapshot.activeSession ? { ...snapshot.activeSession } : null
  };
}

function validateTimerRecord(raw: unknown): TimerRecord {
  if (!isRecord(raw)) throw new Error('计时记录无效');
  const { id, subjectId, subjectName, mode, startedAt, endedAt, effectiveSeconds, date } = raw;

  if (!isNonEmptyString(id)) throw new Error('计时记录标识无效');
  if (!isNonEmptyString(subjectId)) throw new Error('计时记录科目无效');
  if (!isNonEmptyString(subjectName)) throw new Error('计时记录科目名称无效');
  if (!isTimerMode(mode)) throw new Error('计时模式无效');
  if (!isValidDateString(startedAt) || !isValidDateString(endedAt)) {
    throw new Error('计时记录时间无效');
  }
  if (Date.parse(endedAt) < Date.parse(startedAt)) {
    throw new Error('计时记录结束时间不能早于开始时间');
  }
  if (!isNonNegativeFiniteNumber(effectiveSeconds) || !Number.isInteger(effectiveSeconds)) {
    throw new Error('计时记录有效时长无效');
  }
  if (typeof date !== 'string' || !DATE_KEY_PATTERN.test(date)) {
    throw new Error('计时记录日期无效');
  }

  return { id, subjectId, subjectName, mode, startedAt, endedAt, effectiveSeconds, date };
}

function isWithinElapsedRange(record: TimerRecord): boolean {
  const elapsedMs = Date.parse(record.endedAt) - Date.parse(record.startedAt);
  return record.effectiveSeconds * 1000 <= elapsedMs + EFFECTIVE_SECONDS_TOLERANCE_MS;
}

/** 载入时的历史记录校验：保留已删除科目的记录，也不按当前配置时长裁剪。 */
function validateLoadedRecord(raw: unknown): TimerRecord {
  const record = validateTimerRecord(raw);
  if (record.date !== toLocalDateKey(record.startedAt)) {
    throw new Error('计时记录日期无效');
  }
  if (!isWithinElapsedRange(record)) {
    throw new Error('计时记录有效时长无效');
  }
  return record;
}

/**
 * 新提交记录的领域校验：科目存在、日期为开始时间本地日、时长不超范围；
 * 倒计时/番茄钟记录上限一律取当前设置（载荷会话已在 validateActiveSession 中与设置交叉校验）。
 */
function validateCommittedRecord(
  record: TimerRecord,
  subjects: readonly Subject[],
  settings: TimerSettings
): void {
  if (!subjects.some((subject) => subject.id === record.subjectId)) {
    throw new Error('计时记录科目不存在');
  }
  if (record.date !== toLocalDateKey(record.startedAt)) {
    throw new Error('计时记录日期必须与开始时间的本地日期一致');
  }
  if (!isWithinElapsedRange(record)) {
    throw new Error('计时记录有效时长超过起止时间范围');
  }

  if (record.mode === 'countdown') {
    if (record.effectiveSeconds * 1000 > settings.countdownMinutes * MS_PER_MINUTE) {
      throw new Error('计时记录有效时长超过配置时长');
    }
  } else if (record.mode === 'pomodoro') {
    if (record.effectiveSeconds * 1000 > settings.pomodoroFocusMinutes * MS_PER_MINUTE) {
      throw new Error('计时记录有效时长超过配置时长');
    }
  }
}

function validateActiveSession(
  raw: unknown,
  subjects: readonly Subject[],
  settings: TimerSettings,
  nowMs: number
): ActiveTimerSession {
  if (!isRecord(raw)) throw new Error('计时会话无效');
  const {
    mode,
    subjectId,
    subjectName,
    status,
    startedAt,
    accumulatedMs,
    runAnchorMs,
    countdownMs,
    pomodoroFocusMs,
    pomodoroRestMs,
    phase,
    phaseStartedAt,
    round,
    lastActiveAtMs
  } = raw;

  if (!isTimerMode(mode)) throw new Error('计时会话无效');
  if (!isNonEmptyString(subjectId)) throw new Error('计时会话无效');
  const subject = subjects.find((candidate) => candidate.id === subjectId);
  if (!subject) throw new Error('科目不存在');
  if (!isNonEmptyString(subjectName)) throw new Error('计时会话无效');
  if (status !== 'running' && status !== 'paused') throw new Error('计时会话无效');
  if (!isValidDateString(startedAt) || !isValidDateString(phaseStartedAt)) {
    throw new Error('计时会话无效');
  }
  const startedAtMs = Date.parse(startedAt);
  const phaseStartedAtMs = Date.parse(phaseStartedAt);
  if (phaseStartedAtMs < startedAtMs) {
    throw new Error('计时会话无效');
  }
  // 对所有状态（含 paused 且省略 runAnchorMs/lastActiveAtMs）统一校验起始时间不上界于未来。
  if (
    startedAtMs > nowMs + CLOCK_FUTURE_TOLERANCE_MS ||
    phaseStartedAtMs > nowMs + CLOCK_FUTURE_TOLERANCE_MS
  ) {
    throw new Error('计时会话无效');
  }
  if (!isNonNegativeFiniteNumber(accumulatedMs)) throw new Error('计时会话无效');

  let normalizedAnchor: number | null;
  if (status === 'running') {
    if (typeof runAnchorMs !== 'number' || !Number.isFinite(runAnchorMs)) {
      throw new Error('计时会话无效');
    }
    if (runAnchorMs < phaseStartedAtMs || runAnchorMs > nowMs + CLOCK_FUTURE_TOLERANCE_MS) {
      throw new Error('计时会话无效');
    }
    normalizedAnchor = runAnchorMs;
  } else {
    if (runAnchorMs !== null) throw new Error('计时会话无效');
    normalizedAnchor = null;
  }

  if (!isNonNegativeFiniteNumber(countdownMs)) throw new Error('计时会话无效');
  if (!isNonNegativeFiniteNumber(pomodoroFocusMs)) throw new Error('计时会话无效');
  if (!isNonNegativeFiniteNumber(pomodoroRestMs)) throw new Error('计时会话无效');
  if (!isPomodoroPhase(phase)) throw new Error('计时会话无效');
  if (typeof round !== 'number' || !Number.isFinite(round) || !Number.isInteger(round) || round < 0) {
    throw new Error('计时会话无效');
  }

  // 模式时长必须落在合法区间（1–600 分钟）且与当前设置一致，杜绝超大时长绕过记录上限。
  const legalMinMs = MIN_TIMER_MINUTES * MS_PER_MINUTE;
  const legalMaxMs = MAX_TIMER_MINUTES * MS_PER_MINUTE;
  const expectedCountdownMs = settings.countdownMinutes * MS_PER_MINUTE;
  const expectedFocusMs = settings.pomodoroFocusMinutes * MS_PER_MINUTE;
  const expectedRestMs = settings.pomodoroRestMinutes * MS_PER_MINUTE;
  let phaseLimitMs: number | null = null;

  if (mode === 'stopwatch') {
    if (
      countdownMs !== 0 ||
      pomodoroFocusMs !== 0 ||
      pomodoroRestMs !== 0 ||
      phase !== 'focus' ||
      round !== 0
    ) {
      throw new Error('计时会话无效');
    }
  } else if (mode === 'countdown') {
    if (
      countdownMs < legalMinMs ||
      countdownMs > legalMaxMs ||
      countdownMs !== expectedCountdownMs ||
      round !== 0 ||
      phase !== 'focus' ||
      pomodoroFocusMs !== 0 ||
      pomodoroRestMs !== 0
    ) {
      throw new Error('计时会话无效');
    }
    phaseLimitMs = countdownMs;
  } else if (mode === 'pomodoro') {
    if (
      pomodoroFocusMs < legalMinMs ||
      pomodoroFocusMs > legalMaxMs ||
      pomodoroFocusMs !== expectedFocusMs ||
      pomodoroRestMs < legalMinMs ||
      pomodoroRestMs > legalMaxMs ||
      pomodoroRestMs !== expectedRestMs ||
      round < 1 ||
      countdownMs !== 0
    ) {
      throw new Error('计时会话无效');
    }
    phaseLimitMs = phase === 'focus' ? pomodoroFocusMs : pomodoroRestMs;
  }

  // 倒计时/番茄钟当前阶段已累积时长不得超过阶段时长（留少量容差）。
  if (phaseLimitMs !== null && accumulatedMs > phaseLimitMs + DURATION_TOLERANCE_MS) {
    throw new Error('计时会话无效');
  }

  // 通用墙钟上限：任何模式（含正计时）的累计有效时长都不能超过开始到当前实际经过的时间 + 容差。
  const wallElapsedMs = Math.max(0, nowMs - startedAtMs);
  if (accumulatedMs > wallElapsedMs + DURATION_TOLERANCE_MS) {
    throw new Error('计时会话无效');
  }

  if (lastActiveAtMs !== undefined) {
    if (
      typeof lastActiveAtMs !== 'number' ||
      !Number.isFinite(lastActiveAtMs) ||
      lastActiveAtMs < startedAtMs ||
      lastActiveAtMs > nowMs + CLOCK_FUTURE_TOLERANCE_MS
    ) {
      throw new Error('计时会话无效');
    }
  }

  const normalized: ActiveTimerSession = {
    mode,
    subjectId,
    subjectName: subject.name,
    status,
    startedAt,
    accumulatedMs,
    runAnchorMs: normalizedAnchor,
    countdownMs,
    pomodoroFocusMs,
    pomodoroRestMs,
    phase,
    phaseStartedAt,
    round
  };
  if (lastActiveAtMs !== undefined) {
    normalized.lastActiveAtMs = lastActiveAtMs;
  }
  return normalized;
}

function sanitizeSubjects(raw: readonly unknown[]): { subjects: Subject[]; dirty: boolean } {
  const subjects: Subject[] = [];
  const seenIds = new Set<string>();
  const seenNames = new Set<string>();
  let dirty = false;

  for (const item of raw) {
    if (!isRecord(item)) {
      dirty = true;
      continue;
    }
    if (!isNonEmptyString(item.id) || seenIds.has(item.id)) {
      dirty = true;
      continue;
    }

    let name: string;
    try {
      name = normalizeSubjectName(item.name);
    } catch {
      dirty = true;
      continue;
    }
    if (name !== item.name) dirty = true;
    if (seenNames.has(name)) {
      dirty = true;
      continue;
    }

    if (!isNonEmptyString(item.createdAt)) {
      dirty = true;
      continue;
    }
    let updatedAt: string;
    if (isNonEmptyString(item.updatedAt)) {
      updatedAt = item.updatedAt;
    } else {
      updatedAt = item.createdAt;
      dirty = true;
    }

    seenIds.add(item.id);
    seenNames.add(name);
    subjects.push({ id: item.id, name, createdAt: item.createdAt, updatedAt });
  }

  return { subjects, dirty };
}

function sanitizeRecords(raw: readonly unknown[]): { records: TimerRecord[]; dirty: boolean } {
  const records: TimerRecord[] = [];
  const seenIds = new Set<string>();
  let dirty = false;

  for (const item of raw) {
    let record: TimerRecord;
    try {
      record = validateLoadedRecord(item);
    } catch {
      dirty = true;
      continue;
    }
    if (seenIds.has(record.id)) {
      dirty = true;
      continue;
    }
    seenIds.add(record.id);
    records.push(record);
  }

  records.sort(compareRecords);
  return { records, dirty };
}

function sanitizeSettings(
  raw: Record<string, unknown>,
  subjects: readonly Subject[]
): { settings: TimerSettings; dirty: boolean } {
  const settings = createDefaultTimerSettings();
  let dirty = false;

  if (isTimerMode(raw.mode)) {
    settings.mode = raw.mode;
  } else {
    dirty = true;
  }
  try {
    settings.countdownMinutes = validateMinuteSetting(raw.countdownMinutes, '倒计时时长');
  } catch {
    dirty = true;
  }
  try {
    settings.pomodoroFocusMinutes = validateMinuteSetting(raw.pomodoroFocusMinutes, '专注时长');
  } catch {
    dirty = true;
  }
  try {
    settings.pomodoroRestMinutes = validateMinuteSetting(raw.pomodoroRestMinutes, '休息时长');
  } catch {
    dirty = true;
  }

  const selected = raw.selectedSubjectId;
  if (selected === null) {
    settings.selectedSubjectId = null;
  } else if (typeof selected === 'string' && subjects.some((subject) => subject.id === selected)) {
    settings.selectedSubjectId = selected;
  } else {
    settings.selectedSubjectId = null;
    dirty = true;
  }

  return { settings, dirty };
}

function parseTimerFile(rawText: string, now: () => number): LoadedTimerFile {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText) as unknown;
  } catch {
    return { snapshot: createEmptyTimerSnapshot(), backupNeeded: true, writeNeeded: true };
  }

  if (
    !isRecord(parsed) ||
    parsed.version !== TIMER_FILE_VERSION ||
    !Array.isArray(parsed.subjects) ||
    !Array.isArray(parsed.records) ||
    !isRecord(parsed.settings)
  ) {
    return { snapshot: createEmptyTimerSnapshot(), backupNeeded: true, writeNeeded: true };
  }

  let invalidFound = false;
  let normalizedOnly = false;

  const subjectsResult = sanitizeSubjects(parsed.subjects);
  if (subjectsResult.dirty) invalidFound = true;
  const subjects = subjectsResult.subjects;

  const recordsResult = sanitizeRecords(parsed.records);
  if (recordsResult.dirty) invalidFound = true;
  const records = recordsResult.records;

  const settingsResult = sanitizeSettings(parsed.settings, subjects);
  if (settingsResult.dirty) invalidFound = true;
  const settings = settingsResult.settings;

  let activeSession: ActiveTimerSession | null = null;
  const rawActive = parsed.activeSession;
  if (rawActive === undefined) {
    invalidFound = true;
  } else if (rawActive !== null) {
    try {
      const validationNowMs = now();
      const validated = validateActiveSession(rawActive, subjects, settings, validationNowMs);
      if (validated.status === 'running') {
        activeSession = recoverInterruptedSession(validated, validationNowMs);
        normalizedOnly = true;
      } else {
        activeSession = validated;
        if (
          isRecord(rawActive) &&
          typeof rawActive.subjectName === 'string' &&
          rawActive.subjectName !== validated.subjectName
        ) {
          normalizedOnly = true;
        }
      }
    } catch {
      activeSession = null;
      invalidFound = true;
    }
  }

  return {
    snapshot: { subjects, records, settings, activeSession },
    backupNeeded: invalidFound,
    writeNeeded: invalidFound || normalizedOnly
  };
}

function formatBackupTimestamp(date: Date): string {
  const pad = (value: number): string => String(value).padStart(2, '0');
  const day = `${date.getUTCFullYear()}${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}`;
  const time = `${pad(date.getUTCHours())}${pad(date.getUTCMinutes())}${pad(date.getUTCSeconds())}`;
  return `${day}-${time}`;
}

async function writeJsonAtomic(
  file: string,
  value: unknown,
  hooks: TimerStoreHooks
): Promise<void> {
  await hooks.beforeWrite?.(file);
  await fs.mkdir(path.dirname(file), { recursive: true });
  const tempFile = `${file}.${process.pid}.${randomUUID()}.tmp`;
  try {
    await fs.writeFile(tempFile, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
    await fs.rename(tempFile, file);
  } catch (error) {
    await fs.rm(tempFile, { force: true }).catch(() => undefined);
    throw error;
  }
}

class FileTimerStore implements TimerStore {
  private state: TimerSnapshot = createEmptyTimerSnapshot();
  private queue: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly dataRoot: string,
    private readonly makeId: () => string,
    private readonly now: () => Date,
    private readonly hooks: TimerStoreHooks
  ) {}

  async init(): Promise<void> {
    await fs.mkdir(this.dataRoot, { recursive: true });
    const file = this.filePath();

    let rawText: string;
    try {
      rawText = await fs.readFile(file, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        this.state = createEmptyTimerSnapshot();
        return;
      }
      throw error;
    }

    const loaded = parseTimerFile(rawText, () => this.now().getTime());
    if (loaded.backupNeeded) {
      await this.backupOriginal(file);
    }
    if (loaded.writeNeeded) {
      await this.writeSnapshot(loaded.snapshot);
    }
    this.state = loaded.snapshot;
  }

  getTimerSnapshot(): Promise<TimerSnapshot> {
    return this.enqueue(async () => cloneSnapshot(this.state));
  }

  addSubject(input: AddSubjectRequest): Promise<TimerSnapshot> {
    return this.enqueue(async () => {
      const name = normalizeSubjectName(isRecord(input) ? input.name : undefined);
      if (this.state.subjects.some((subject) => subject.name === name)) {
        throw new Error('已存在同名科目');
      }

      const id = this.allocateSubjectId();
      const timestamp = this.now().toISOString();
      const subject: Subject = { id, name, createdAt: timestamp, updatedAt: timestamp };
      const next: TimerSnapshot = {
        ...cloneSnapshot(this.state),
        subjects: [...this.state.subjects.map((item) => ({ ...item })), subject]
      };
      await this.persist(next);
      this.state = next;
      return cloneSnapshot(next);
    });
  }

  renameSubject(input: RenameSubjectRequest): Promise<TimerSnapshot> {
    return this.enqueue(async () => {
      const name = normalizeSubjectName(isRecord(input) ? input.name : undefined);
      const id: unknown = isRecord(input) ? input.id : undefined;
      const subject = this.requireSubject(id);

      if (this.state.subjects.some((candidate) => candidate.id !== subject.id && candidate.name === name)) {
        throw new Error('已存在同名科目');
      }

      const timestamp = this.now().toISOString();
      const nextSubjects = this.state.subjects.map((candidate) =>
        candidate.id === subject.id ? { ...candidate, name, updatedAt: timestamp } : { ...candidate }
      );
      const nextRecords = this.state.records.map((record) =>
        record.subjectId === subject.id ? { ...record, subjectName: name } : { ...record }
      );
      const nextActiveSession =
        this.state.activeSession && this.state.activeSession.subjectId === subject.id
          ? { ...this.state.activeSession, subjectName: name }
          : this.state.activeSession
            ? { ...this.state.activeSession }
            : null;

      const next: TimerSnapshot = {
        subjects: nextSubjects,
        records: nextRecords,
        settings: { ...this.state.settings },
        activeSession: nextActiveSession
      };
      await this.persist(next);
      this.state = next;
      return cloneSnapshot(next);
    });
  }

  deleteSubject(input: DeleteSubjectRequest): Promise<TimerSnapshot> {
    return this.enqueue(async () => {
      const id: unknown = isRecord(input) ? input.id : undefined;
      const subject = this.requireSubject(id);

      if (this.state.activeSession && this.state.activeSession.subjectId === subject.id) {
        throw new Error('该科目正在计时中，无法删除');
      }

      const next: TimerSnapshot = {
        subjects: this.state.subjects.filter((candidate) => candidate.id !== subject.id).map((item) => ({ ...item })),
        records: this.state.records.map((record) => ({ ...record })),
        settings: {
          ...this.state.settings,
          selectedSubjectId: this.state.settings.selectedSubjectId === subject.id ? null : this.state.settings.selectedSubjectId
        },
        activeSession: this.state.activeSession ? { ...this.state.activeSession } : null
      };
      await this.persist(next);
      this.state = next;
      return cloneSnapshot(next);
    });
  }

  updateTimerSettings(input: UpdateTimerSettingsRequest): Promise<TimerSnapshot> {
    return this.enqueue(async () => {
      if (this.state.activeSession !== null) {
        throw new Error('计时进行中，无法修改设置');
      }
      if (!isRecord(input)) throw new Error('计时设置无效');

      const nextSettings: TimerSettings = { ...this.state.settings };

      if (input.mode !== undefined) {
        if (!isTimerMode(input.mode)) throw new Error('计时模式无效');
        nextSettings.mode = input.mode;
      }
      if (input.countdownMinutes !== undefined) {
        nextSettings.countdownMinutes = validateMinuteSetting(input.countdownMinutes, '倒计时时长');
      }
      if (input.pomodoroFocusMinutes !== undefined) {
        nextSettings.pomodoroFocusMinutes = validateMinuteSetting(input.pomodoroFocusMinutes, '专注时长');
      }
      if (input.pomodoroRestMinutes !== undefined) {
        nextSettings.pomodoroRestMinutes = validateMinuteSetting(input.pomodoroRestMinutes, '休息时长');
      }
      if (input.selectedSubjectId !== undefined) {
        const selected: unknown = input.selectedSubjectId;
        if (selected === null) {
          nextSettings.selectedSubjectId = null;
        } else if (typeof selected !== 'string') {
          throw new Error('科目选择无效');
        } else if (!this.state.subjects.some((subject) => subject.id === selected)) {
          throw new Error('科目不存在');
        } else {
          nextSettings.selectedSubjectId = selected;
        }
      }

      const next: TimerSnapshot = { ...cloneSnapshot(this.state), settings: nextSettings };
      await this.persist(next);
      this.state = next;
      return cloneSnapshot(next);
    });
  }

  saveTimerSession(input: SaveTimerSessionRequest): Promise<TimerSnapshot> {
    return this.enqueue(async () => {
      const raw: unknown = isRecord(input) ? input.session : undefined;
      const activeSession =
        raw === null
          ? null
          : validateActiveSession(
              raw,
              this.state.subjects,
              this.state.settings,
              this.now().getTime()
            );
      const next: TimerSnapshot = { ...cloneSnapshot(this.state), activeSession };
      await this.persist(next);
      this.state = next;
      return cloneSnapshot(next);
    });
  }

  commitTimerRecords(input: CommitTimerRecordsRequest): Promise<TimerSnapshot> {
    return this.enqueue(async () => {
      if (!isRecord(input)) throw new Error('计时记录无效');
      const rawRecords: unknown = input.records;
      if (!Array.isArray(rawRecords)) throw new Error('计时记录无效');

      const rawSession: unknown = input.session;
      const activeSession =
        rawSession === null
          ? null
          : validateActiveSession(
              rawSession,
              this.state.subjects,
              this.state.settings,
              this.now().getTime()
            );

      const existingIds = new Set(this.state.records.map((record) => record.id));
      const payloadIds = new Set<string>();
      const addedRecords: TimerRecord[] = [];

      for (const item of rawRecords) {
        const record = validateTimerRecord(item);
        if (existingIds.has(record.id) || payloadIds.has(record.id)) {
          throw new Error('计时记录已存在');
        }
        validateCommittedRecord(record, this.state.subjects, this.state.settings);
        payloadIds.add(record.id);
        addedRecords.push(record);
      }

      const nextRecords = [
        ...this.state.records.map((record) => ({ ...record })),
        ...addedRecords
      ].sort(compareRecords);
      const next: TimerSnapshot = {
        subjects: this.state.subjects.map((subject) => ({ ...subject })),
        records: nextRecords,
        settings: { ...this.state.settings },
        activeSession
      };
      await this.persist(next);
      this.state = next;
      return cloneSnapshot(next);
    });
  }

  private enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.queue.then(operation, operation);
    this.queue = result.then(
      () => undefined,
      () => undefined
    );
    return result;
  }

  private allocateSubjectId(): string {
    for (let attempt = 0; attempt < 10; attempt += 1) {
      const id = this.makeId();
      if (isNonEmptyString(id) && !this.state.subjects.some((subject) => subject.id === id)) {
        return id;
      }
    }
    throw new Error('无法生成唯一的科目标识');
  }

  private requireSubject(id: unknown): Subject {
    if (typeof id !== 'string' || id.length === 0) {
      throw new Error('科目不存在');
    }
    const subject = this.state.subjects.find((candidate) => candidate.id === id);
    if (!subject) {
      throw new Error('科目不存在');
    }
    return subject;
  }

  private filePath(): string {
    return path.join(this.dataRoot, TIMER_FILE);
  }

  private async backupOriginal(source: string): Promise<void> {
    const stamp = formatBackupTimestamp(this.now());
    const base = `${source}.bak-${stamp}`;
    try {
      for (let attempt = 0; attempt < MAX_BACKUP_NAME_ATTEMPTS; attempt += 1) {
        const target = attempt === 0 ? base : `${base}-${attempt}`;
        await this.hooks.beforeBackup?.(source, target);
        try {
          await fs.copyFile(source, target, fsConstants.COPYFILE_EXCL);
          return;
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
            continue;
          }
          throw error;
        }
      }
      throw new Error('无法生成唯一的备份文件名');
    } catch {
      throw new Error('计时数据备份失败');
    }
  }

  private async persist(snapshot: TimerSnapshot): Promise<void> {
    await this.writeSnapshot(snapshot);
  }

  private async writeSnapshot(snapshot: TimerSnapshot): Promise<void> {
    const data: PersistedTimerData = {
      version: TIMER_FILE_VERSION,
      subjects: snapshot.subjects.map((subject) => ({ ...subject })),
      records: snapshot.records.map((record) => ({ ...record })),
      settings: { ...snapshot.settings },
      activeSession: snapshot.activeSession ? { ...snapshot.activeSession } : null
    };
    await writeJsonAtomic(this.filePath(), data, this.hooks);
  }
}

export async function openTimerStore(options: OpenTimerStoreOptions): Promise<TimerStore> {
  if (!options || typeof options.dataRoot !== 'string' || options.dataRoot.trim().length === 0) {
    throw new Error('数据目录无效');
  }
  const store = new FileTimerStore(
    path.resolve(options.dataRoot),
    options.makeId ?? (() => `sub_${randomUUID()}`),
    options.now ?? (() => new Date()),
    options.hooks ?? {}
  );
  await store.init();
  return store;
}
