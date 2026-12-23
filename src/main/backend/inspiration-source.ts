import { promises as fs } from 'node:fs';
import path from 'node:path';
import { parseThreadState } from './chat-domain';
import { readJsonFile } from './fs-store';
import { DEFAULT_PRESET_ID, type Preset } from '../../shared/presets';
import {
  recordSubjectDisplayName,
  toLocalDateKey,
  type TimerSnapshot
} from '../../shared/timer';
import type { InspirationSource } from '../../shared/inspiration';

export interface InspirationSourceResolverOptions {
  dataRoot: string;
  getTimerSnapshot: () => Promise<TimerSnapshot> | TimerSnapshot;
  getPreset: (id: string) => Promise<Preset | null> | Preset | null;
  now?: () => Date;
  onWarning?: (warning: string) => void;
}

const RECENT_TIMER_DAYS = 7;

/** 最近 7 天（含今天）的本地日历日期集合，按正午构造避免夏令时边界问题。 */
function recentDateKeys(now: Date, days: number): Set<string> {
  const keys = new Set<string>();
  for (let offset = 0; offset < days; offset += 1) {
    const day = new Date(now.getFullYear(), now.getMonth(), now.getDate() - offset, 12);
    keys.add(toLocalDateKey(day));
  }
  return keys;
}

function subjectLabelsFromTimer(snapshot: TimerSnapshot, now: Date): string[] {
  const dates = recentDateKeys(now, RECENT_TIMER_DAYS);
  const recent = snapshot.records
    .filter((record) => dates.has(record.date))
    .slice()
    .sort((left, right) => {
      const leftTime = Date.parse(left.endedAt) || 0;
      const rightTime = Date.parse(right.endedAt) || 0;
      return rightTime - leftTime;
    });
  const labels: string[] = [];
  const seen = new Set<string>();
  for (const record of recent) {
    if (seen.has(record.subjectId)) continue;
    seen.add(record.subjectId);
    const label = recordSubjectDisplayName(record, snapshot.subjects);
    if (label) labels.push(label);
  }
  return labels;
}

interface ExamThreadSummary {
  presetId: string;
  updatedAtMs: number;
  updatedAt: string;
}

async function readRecentExamPresetId(
  dataRoot: string,
  onWarning?: (warning: string) => void
): Promise<{ found: boolean; presetId: string | null }> {
  const examRoot = path.join(dataRoot, 'workspaces', 'exam');
  let entries: Array<{ name: string; isDirectory: () => boolean }>;
  try {
    entries = await fs.readdir(examRoot, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { found: false, presetId: null };
    onWarning?.(`读取最近备考预设失败：${error instanceof Error ? error.message : String(error)}`);
    return { found: false, presetId: null };
  }
  const threads: ExamThreadSummary[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const threadsFile = path.join(examRoot, entry.name, 'threads', 'threads.json');
    try {
      const result = await readJsonFile(threadsFile);
      if (result.status !== 'ok') {
        if (result.status === 'invalid') onWarning?.(`忽略损坏的对话线程文件：${threadsFile}`);
        continue;
      }
      const state = parseThreadState(result.value);
      if (!state) {
        onWarning?.(`忽略格式无效的对话线程文件：${threadsFile}`);
        continue;
      }
      for (const thread of state.threads) {
        threads.push({
          presetId: thread.presetId ?? DEFAULT_PRESET_ID,
          updatedAt: thread.updatedAt,
          updatedAtMs: Date.parse(thread.updatedAt) || 0
        });
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        onWarning?.(`读取对话线程失败：${error instanceof Error ? error.message : String(error)}`);
      }
    }
  }
  if (threads.length === 0) return { found: false, presetId: null };
  threads.sort((left, right) => {
    if (right.updatedAtMs !== left.updatedAtMs) return right.updatedAtMs - left.updatedAtMs;
    return right.updatedAt.localeCompare(left.updatedAt);
  });
  return { found: true, presetId: threads[0]?.presetId ?? null };
}

/**
 * 取材规则：优先取最近 7 天计时记录中出现过的科目（按最近使用顺序去重）；
 * 没有计时记录时取最近使用过的备考预设（按考试工作区会话最近更新时间），
 * 再没有则回退默认备考预设。
 */
export async function resolveInspirationSource(
  options: InspirationSourceResolverOptions
): Promise<InspirationSource> {
  const now = options.now?.() ?? new Date();
  const timerSnapshot = await options.getTimerSnapshot();
  const subjectLabels = subjectLabelsFromTimer(timerSnapshot, now);
  if (subjectLabels.length > 0) {
    return { kind: 'timer-subjects', labels: subjectLabels };
  }

  const recent = await readRecentExamPresetId(options.dataRoot, options.onWarning);
  if (recent.found) {
    const preset = recent.presetId ? await options.getPreset(recent.presetId) : null;
    if (preset) {
      return {
        kind: 'recent-preset',
        labels: [preset.name],
        ...(preset.description ? { detail: preset.description } : {})
      };
    }
  }

  const fallbackPreset = await options.getPreset(DEFAULT_PRESET_ID);
  return {
    kind: 'default-preset',
    labels: [fallbackPreset?.name ?? '通用'],
    ...(fallbackPreset?.description ? { detail: fallbackPreset.description } : {})
  };
}
