import {
  summarizeBySubject,
  totalEffectiveSeconds,
  type Subject,
  type TimerRecord
} from './timer';

export const STATS_RANGE_DAYS = [7, 30] as const;
export type StatsRangeDays = (typeof STATS_RANGE_DAYS)[number];

export interface DailyStudyTotal {
  date: string;
  totalSeconds: number;
  recordCount: number;
}

export interface SubjectShare {
  subjectId: string;
  label: string;
  deleted: boolean;
  effectiveSeconds: number;
  recordCount: number;
  percentage: number;
}

export interface StudyOverview {
  totalSeconds: number;
  todaySeconds: number;
  studyDays: number;
  recordCount: number;
}

const DATE_KEY_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

interface DateKeyParts {
  year: number;
  month: number;
  day: number;
}

function parseDateKey(dateKey: string): DateKeyParts | null {
  if (typeof dateKey !== 'string') return null;
  const match = DATE_KEY_PATTERN.exec(dateKey);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const date = new Date(0);
  date.setUTCHours(0, 0, 0, 0);
  date.setUTCFullYear(year, month - 1, day);
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    return null;
  }
  return { year, month, day };
}

function pad(value: number, length: number): string {
  return String(value).padStart(length, '0');
}

function formatUtcDateKey(date: Date): string {
  const year = pad(date.getUTCFullYear(), 4);
  const month = pad(date.getUTCMonth() + 1, 2);
  const day = pad(date.getUTCDate(), 2);
  return `${year}-${month}-${day}`;
}

/** 严格校验日期键：必须是 YYYY-MM-DD 且为真实日历日。 */
export function isDateKey(value: string): boolean {
  return parseDateKey(value) !== null;
}

/** 基于 UTC 日历运算平移日期键，避免本地时区与 DST 影响；返回 YYYY-MM-DD。 */
export function shiftDateKey(dateKey: string, deltaDays: number): string {
  const parts = parseDateKey(dateKey);
  if (!parts) {
    throw new Error('日期无效');
  }
  if (!Number.isSafeInteger(deltaDays)) {
    throw new Error('偏移天数必须是整数');
  }
  const date = new Date(0);
  date.setUTCHours(0, 0, 0, 0);
  date.setUTCFullYear(parts.year, parts.month - 1, parts.day);
  date.setUTCDate(date.getUTCDate() + deltaDays);
  if (Number.isNaN(date.getTime())) {
    throw new Error('日期无效');
  }
  return formatUtcDateKey(date);
}

/**
 * 生成最近 `days` 天的每日学习序列（从旧到新，最后一天为 `endDateKey`）。
 * 以记录的本地归档日期 `record.date` 聚合有效秒数与记录条数；无记录日期补零，区间外记录忽略。
 */
export function buildDailyStudySeries(
  records: readonly TimerRecord[],
  endDateKey: string,
  days: StatsRangeDays
): DailyStudyTotal[] {
  if (!isDateKey(endDateKey)) {
    throw new Error('日期无效');
  }

  const aggregates = new Map<string, { totalSeconds: number; recordCount: number }>();
  for (const record of records) {
    const existing = aggregates.get(record.date);
    if (existing) {
      existing.totalSeconds += record.effectiveSeconds;
      existing.recordCount += 1;
    } else {
      aggregates.set(record.date, {
        totalSeconds: record.effectiveSeconds,
        recordCount: 1
      });
    }
  }

  const series: DailyStudyTotal[] = [];
  for (let offset = days - 1; offset >= 0; offset -= 1) {
    const date = shiftDateKey(endDateKey, -offset);
    const aggregate = aggregates.get(date);
    series.push({
      date,
      totalSeconds: aggregate?.totalSeconds ?? 0,
      recordCount: aggregate?.recordCount ?? 0
    });
  }
  return series;
}

/**
 * 所选日期的各科目时长占比：复用 `summarizeBySubject` 的归并与展示口径，
 * 过滤掉有效秒数 <= 0 的项，保持其稳定排序并附加百分比。
 */
export function buildSubjectShares(
  records: readonly TimerRecord[],
  subjects: readonly Subject[],
  dateKey: string
): SubjectShare[] {
  const dayRecords = records.filter((record) => record.date === dateKey);
  if (dayRecords.length === 0) {
    return [];
  }

  const summaries = summarizeBySubject(dayRecords, subjects);
  const totalSeconds = totalEffectiveSeconds(dayRecords);
  if (totalSeconds <= 0) {
    return [];
  }

  const shares: SubjectShare[] = [];
  for (const summary of summaries) {
    if (summary.effectiveSeconds <= 0) continue;
    shares.push({
      ...summary,
      percentage: (summary.effectiveSeconds / totalSeconds) * 100
    });
  }
  return shares;
}

/** 学习概览：累计有效时长、今日有效时长、有正时长记录的学习天数与全部记录条数。 */
export function buildStudyOverview(records: readonly TimerRecord[], todayKey: string): StudyOverview {
  const totalSeconds = totalEffectiveSeconds(records);
  const todaySeconds = totalEffectiveSeconds(records.filter((record) => record.date === todayKey));
  const studyDates = new Set<string>();
  for (const record of records) {
    if (record.effectiveSeconds > 0) {
      studyDates.add(record.date);
    }
  }
  return {
    totalSeconds,
    todaySeconds,
    studyDays: studyDates.size,
    recordCount: records.length
  };
}

/** 统计页日期标签，例如 2026-12-22 -> `12月22日`。 */
export function formatStatsDateLabel(dateKey: string): string {
  const parts = parseDateKey(dateKey);
  if (!parts) {
    throw new Error('日期无效');
  }
  return `${parts.month}月${parts.day}日`;
}

/** 图表短日期标签，例如 2026-12-22 -> `12/22`。 */
export function formatStatsShortDate(dateKey: string): string {
  const parts = parseDateKey(dateKey);
  if (!parts) {
    throw new Error('日期无效');
  }
  return `${parts.month}/${parts.day}`;
}

/** 把占比格式化为最多一位小数的百分比文本，整数省略小数位。 */
export function formatSharePercentage(percentage: number): string {
  const safe = Number.isFinite(percentage) ? Math.max(0, percentage) : 0;
  const fixed = safe.toFixed(1);
  const trimmed = fixed.endsWith('.0') ? fixed.slice(0, -2) : fixed;
  return `${trimmed}%`;
}
