export const DAILY_INSPIRATION_MIN_ITEMS = 3;
export const DAILY_INSPIRATION_MAX_ITEMS = 5;
export const DAILY_INSPIRATION_TERM_MAX_LENGTH = 40;
export const DAILY_INSPIRATION_EXPLANATION_MAX_LENGTH = 200;

export const DAILY_INSPIRATION_SOURCE_KINDS = [
  'timer-subjects',
  'recent-preset',
  'default-preset'
] as const;

export type InspirationSourceKind = (typeof DAILY_INSPIRATION_SOURCE_KINDS)[number];

export interface InspirationItem {
  /** 专有名词。 */
  term: string;
  /** 一句话解释。 */
  explanation: string;
}

export interface InspirationSource {
  kind: InspirationSourceKind;
  /** 取材展示标签：科目名或预设名（至少一项）。 */
  labels: string[];
  /** 预设描述等补充说明，仅用于提示词，不参与信息展示。 */
  detail?: string;
}

export interface InspirationSnapshot {
  /** 本地日历日期 YYYY-MM-DD。 */
  dateKey: string;
  items: InspirationItem[];
  source: InspirationSource | null;
  /** ISO 时间；未生成时为 null。 */
  generatedAt: string | null;
  modelName: string | null;
}

export type InspirationErrorCode =
  | 'no-model'
  | 'invalid-config'
  | 'empty'
  | 'invalid-count'
  | 'invalid-response'
  | 'cancelled'
  | 'aborted'
  | 'timeout'
  | 'network'
  | 'rate-limited'
  | 'auth'
  | 'model-not-found'
  | 'bad-request'
  | 'server-error'
  | 'request-failed'
  | 'response-too-large'
  | 'write-failed'
  | 'unknown';

export type InspirationResponse =
  | { status: 'ready'; snapshot: InspirationSnapshot }
  | { status: 'needs-model'; snapshot: InspirationSnapshot; message: string }
  | {
      status: 'error';
      snapshot: InspirationSnapshot | null;
      code: InspirationErrorCode;
      message: string;
    };

export function createEmptyInspirationSnapshot(dateKey: string): InspirationSnapshot {
  return { dateKey, items: [], source: null, generatedAt: null, modelName: null };
}

export function formatInspirationSource(source: InspirationSource | null): string {
  if (!source) return '取自最近 7 天计时科目';
  switch (source.kind) {
    case 'timer-subjects':
      return `取自最近 7 天计时科目：${source.labels.join('、')}`;
    case 'recent-preset':
      return `取自最近使用的备考预设：${source.labels[0] ?? '通用'}`;
    case 'default-preset':
      return `取自默认备考预设：${source.labels[0] ?? '通用'}`;
  }
}
