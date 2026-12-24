import type { LibraryEntry } from '../../shared/library';
import {
  locatorMatches,
  type DigestSegment
} from '../../shared/reference-segments';

export interface MaterialSource {
  entryId: string;
  title: string;
  fileName: string;
  locator: string;
  text: string;
}

export interface SearchableEntry {
  entry: LibraryEntry;
  segments: readonly DigestSegment[];
}

export interface SearchMaterialSourcesInput {
  entries: readonly SearchableEntry[];
  allowedEntryIds: readonly string[];
  focusLocators?: ReadonlyMap<string, readonly string[]>;
  query: string;
  requestedEntryId?: string;
  requestedLocator?: string;
  maxSources?: number;
  maxTextLength?: number;
}

const DEFAULT_MAX_SOURCES = 3;
const DEFAULT_MAX_TEXT_LENGTH = 1500;

const STOP_BIGRAMS = new Set([
  '资料', '料库', '资料库', '库里', '里面', '一下', '什么', '怎么', '如何', '哪些', '哪个',
  '主要', '讲了', '的是', '总结', '概括', '帮我', '请问', '这份', '那份',
  '这个', '那个', '内容', '意思', '以及', '还是', '可以', '是否', '关于', '中的',
  '指出', '说明', '根据', '回答', '问题', '查找', '搜索', '检索', '翻阅', '调取',
  '告诉', '我们', '你们', '有哪', '哪几', '需要', '想要', '麻烦',
  '查一', '一查', '文里', '文中', '里讲', '中讲'
]);

function truncateText(text: string, limit: number): string {
  return text.length <= limit ? text : `${text.slice(0, limit)}…`;
}

const STOP_PHRASES: readonly string[] = [...STOP_BIGRAMS]
  .filter((term) => term.length >= 2)
  .sort((left, right) => right.length - left.length);

export function extractQueryTerms(query: string): string[] {
  const normalized = query.toLowerCase();
  const terms = new Set<string>();
  for (const match of normalized.matchAll(/[a-z0-9][a-z0-9_-]{1,}/g)) {
    terms.add(match[0]);
  }
  for (const match of normalized.matchAll(/[\u4e00-\u9fff]+/g)) {
    let remaining = match[0];
    for (const phrase of STOP_PHRASES) {
      remaining = remaining.split(phrase).join(' ');
    }
    for (const segment of remaining.split(/[^\u4e00-\u9fff]+/g)) {
      if (segment.length < 2) continue;
      for (let index = 0; index < segment.length - 1; index += 1) {
        const bigram = segment.slice(index, index + 2);
        if (!STOP_BIGRAMS.has(bigram)) terms.add(bigram);
      }
      if (segment.length <= 8 && !STOP_BIGRAMS.has(segment)) {
        terms.add(segment);
      }
    }
  }
  return [...terms];
}

function countOccurrences(haystack: string, term: string): number {
  if (!term) return 0;
  let count = 0;
  let from = 0;
  while (from <= haystack.length) {
    const index = haystack.indexOf(term, from);
    if (index === -1) break;
    count += 1;
    from = index + term.length;
  }
  return count;
}

function uniqueAllowedEntryIds(ids: readonly string[]): string[] {
  const ordered: string[] = [];
  for (const id of ids) {
    if (typeof id === 'string' && id.length > 0 && !ordered.includes(id)) ordered.push(id);
  }
  return ordered;
}

interface Candidate {
  entry: LibraryEntry;
  segment: DigestSegment;
  entryOrder: number;
  segmentIndex: number;
  score: number;
  locatorMatched: boolean;
}

function toSource(candidate: Candidate, maxTextLength: number): MaterialSource {
  return {
    entryId: candidate.entry.id,
    title: candidate.entry.title,
    fileName: candidate.entry.fileName,
    locator: candidate.segment.locator,
    text: truncateText(candidate.segment.text, maxTextLength)
  };
}

function oneFirstSourcePerEntry(
  candidates: readonly Candidate[],
  maxSources: number,
  maxTextLength: number
): MaterialSource[] {
  const seen = new Set<string>();
  const sources: MaterialSource[] = [];
  for (const candidate of candidates) {
    if (seen.has(candidate.entry.id)) continue;
    seen.add(candidate.entry.id);
    sources.push(toSource(candidate, maxTextLength));
    if (sources.length >= maxSources) break;
  }
  return sources;
}

/**
 * 纯函数检索：在已完成消化的分段上按显式定位与查询词打分，跨条目排序后
 * 返回最多 maxSources 条来源。无命中时回退为每个允许条目首段；显式限定
 * entryId/locator 时不会回退到其他条目或定位。
 */
export function searchMaterialSources(input: SearchMaterialSourcesInput): MaterialSource[] {
  const allowedEntryIds = uniqueAllowedEntryIds(input.allowedEntryIds);
  const entryById = new Map(input.entries.map((item) => [item.entry.id, item]));
  const terms = extractQueryTerms(input.query);
  const maxSources = Math.max(1, input.maxSources ?? DEFAULT_MAX_SOURCES);
  const maxTextLength = Math.max(1, input.maxTextLength ?? DEFAULT_MAX_TEXT_LENGTH);
  const candidates: Candidate[] = [];

  for (let entryOrder = 0; entryOrder < allowedEntryIds.length; entryOrder += 1) {
    const entryId = allowedEntryIds[entryOrder]!;
    if (input.requestedEntryId !== undefined && entryId !== input.requestedEntryId) continue;
    const item = entryById.get(entryId);
    if (!item || item.entry.digest.status !== 'done') continue;

    const locators = [...(input.focusLocators?.get(entryId) ?? [])];
    if (input.requestedEntryId === entryId && input.requestedLocator) {
      locators.push(input.requestedLocator);
    }

    let eligible = item.segments.map((segment, segmentIndex) => ({
      segment,
      segmentIndex
    }));
    if (locators.length > 0) {
      eligible = eligible.filter(({ segment }) =>
        locators.some((locator) => locatorMatches(segment.locator, locator))
      );
      if (eligible.length === 0) continue;
    }

    const lowerTitle = item.entry.title.toLowerCase();
    for (const { segment, segmentIndex } of eligible) {
      const lowerText = `${segment.heading ?? ''}\n${segment.text}`.toLowerCase();
      let score = 0;
      for (const term of terms) {
        score += countOccurrences(lowerText, term);
        if (lowerTitle.includes(term)) score += 2;
      }
      const locatorMatched =
        locators.length > 0 &&
        locators.some((locator) => locatorMatches(segment.locator, locator));
      candidates.push({
        entry: item.entry,
        segment,
        entryOrder,
        segmentIndex,
        score,
        locatorMatched
      });
    }
  }

  if (candidates.length === 0) return [];
  if (terms.length === 0) {
    return oneFirstSourcePerEntry(candidates, maxSources, maxTextLength);
  }

  const matched = candidates
    .filter((candidate) => candidate.locatorMatched || candidate.score > 0)
    .sort((a, b) => {
      if (a.locatorMatched !== b.locatorMatched) return a.locatorMatched ? -1 : 1;
      if (b.score !== a.score) return b.score - a.score;
      if (a.entryOrder !== b.entryOrder) return a.entryOrder - b.entryOrder;
      return a.segmentIndex - b.segmentIndex;
    });
  if (matched.length > 0) {
    return matched.slice(0, maxSources).map((candidate) => toSource(candidate, maxTextLength));
  }
  return oneFirstSourcePerEntry(candidates, maxSources, maxTextLength);
}
