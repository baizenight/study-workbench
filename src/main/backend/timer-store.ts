import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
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
  normalizeSubjectName,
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

export interface OpenTimerStoreOptions {
  dataRoot: string;
  makeId?: () => string;
  now?: () => Date;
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

function validateActiveSession(raw: unknown, subjects: readonly Subject[]): ActiveTimerSession {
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
    round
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
  if (!isNonNegativeFiniteNumber(accumulatedMs)) throw new Error('计时会话无效');

  let normalizedAnchor: number | null;
  if (status === 'running') {
    if (typeof runAnchorMs !== 'number' || !Number.isFinite(runAnchorMs)) {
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

  return {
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
}

function sanitizeSubjects(raw: unknown): Subject[] {
  if (!Array.isArray(raw)) return [];
  const subjects: Subject[] = [];
  const seenIds = new Set<string>();

  for (const item of raw) {
    if (!isRecord(item)) continue;
    if (!isNonEmptyString(item.id) || seenIds.has(item.id)) continue;

    let name: string;
    try {
      name = normalizeSubjectName(item.name);
    } catch {
      continue;
    }

    if (!isNonEmptyString(item.createdAt)) continue;
    const updatedAt = isNonEmptyString(item.updatedAt) ? item.updatedAt : item.createdAt;

    seenIds.add(item.id);
    subjects.push({ id: item.id, name, createdAt: item.createdAt, updatedAt });
  }

  return subjects;
}

function sanitizeRecords(raw: unknown): TimerRecord[] {
  if (!Array.isArray(raw)) return [];
  const records: TimerRecord[] = [];
  const seenIds = new Set<string>();

  for (const item of raw) {
    try {
      const record = validateTimerRecord(item);
      if (seenIds.has(record.id)) continue;
      seenIds.add(record.id);
      records.push(record);
    } catch {
      // Skip invalid records on load instead of blocking startup.
    }
  }

  records.sort(compareRecords);
  return records;
}

function sanitizeSettings(raw: unknown, subjects: readonly Subject[]): TimerSettings {
  const settings = createDefaultTimerSettings();
  if (!isRecord(raw)) return settings;

  if (isTimerMode(raw.mode)) {
    settings.mode = raw.mode;
  }
  try {
    settings.countdownMinutes = validateMinuteSetting(raw.countdownMinutes, '倒计时时长');
  } catch {
    // Keep default.
  }
  try {
    settings.pomodoroFocusMinutes = validateMinuteSetting(raw.pomodoroFocusMinutes, '专注时长');
  } catch {
    // Keep default.
  }
  try {
    settings.pomodoroRestMinutes = validateMinuteSetting(raw.pomodoroRestMinutes, '休息时长');
  } catch {
    // Keep default.
  }
  settings.selectedSubjectId =
    typeof raw.selectedSubjectId === 'string' && subjects.some((subject) => subject.id === raw.selectedSubjectId)
      ? raw.selectedSubjectId
      : null;

  return settings;
}

function sanitizeTimerData(raw: unknown): TimerSnapshot {
  if (!isRecord(raw)) {
    return createEmptyTimerSnapshot();
  }

  const subjects = sanitizeSubjects(raw.subjects);
  const records = sanitizeRecords(raw.records);
  const settings = sanitizeSettings(raw.settings, subjects);

  let activeSession: ActiveTimerSession | null = null;
  if (raw.activeSession !== null && raw.activeSession !== undefined) {
    try {
      activeSession = validateActiveSession(raw.activeSession, subjects);
    } catch {
      activeSession = null;
    }
  }

  return { subjects, records, settings, activeSession };
}

async function readJsonIfPossible(file: string): Promise<unknown | undefined> {
  try {
    const raw = await fs.readFile(file, 'utf8');
    return JSON.parse(raw) as unknown;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || error instanceof SyntaxError) {
      return undefined;
    }
    throw error;
  }
}

async function writeJsonAtomic(file: string, value: unknown): Promise<void> {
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
    private readonly now: () => Date
  ) {}

  async init(): Promise<void> {
    await fs.mkdir(this.dataRoot, { recursive: true });
    const raw = await readJsonIfPossible(this.filePath());
    this.state = sanitizeTimerData(raw);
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
        raw === null ? null : validateActiveSession(raw, this.state.subjects);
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
        rawSession === null ? null : validateActiveSession(rawSession, this.state.subjects);

      const existingIds = new Set(this.state.records.map((record) => record.id));
      const payloadIds = new Set<string>();
      const addedRecords: TimerRecord[] = [];

      for (const item of rawRecords) {
        const record = validateTimerRecord(item);
        if (existingIds.has(record.id) || payloadIds.has(record.id)) {
          throw new Error('计时记录已存在');
        }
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

  private async persist(snapshot: TimerSnapshot): Promise<void> {
    const data: PersistedTimerData = {
      version: TIMER_FILE_VERSION,
      subjects: snapshot.subjects.map((subject) => ({ ...subject })),
      records: snapshot.records.map((record) => ({ ...record })),
      settings: { ...snapshot.settings },
      activeSession: snapshot.activeSession ? { ...snapshot.activeSession } : null
    };
    await writeJsonAtomic(this.filePath(), data);
  }
}

export async function openTimerStore(options: OpenTimerStoreOptions): Promise<TimerStore> {
  if (!options || typeof options.dataRoot !== 'string' || options.dataRoot.trim().length === 0) {
    throw new Error('数据目录无效');
  }
  const store = new FileTimerStore(
    path.resolve(options.dataRoot),
    options.makeId ?? (() => `sub_${randomUUID()}`),
    options.now ?? (() => new Date())
  );
  await store.init();
  return store;
}
