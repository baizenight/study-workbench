import type { ChatReference } from '../../shared/chat';
import type { LibraryEntry } from '../../shared/library';
import { normalizeLocatorKey } from '../../shared/reference-segments';
import { findExplicitReferenceMentions } from './explicit-reference-mentions';
import { referenceNotFoundError } from './reference-errors';
import {
  analyzeClauses,
  endsWithPositiveLead,
  hasNegatedMentionSuffix,
  isContentQuestionText,
  isNegatedMentionPrefix,
  parseRequestFragment,
  parseRequestPrefix
} from './reference-trigger-model';
import {
  COMPARISON_PATTERN,
  GENERIC_EVALUATION_AFTER,
  GENERIC_EVALUATION_SUFFIX,
  GENERIC_HOWTO_SUFFIX,
  GENERIC_METADATA_SUFFIX,
  GENERIC_PAST_SUFFIX,
  LOCATIVE_CONTENT_PATTERN,
  LOCATOR_PATTERNS,
  META_DISCUSSION_PREFIX,
  SUBJECT_PRONOUN_TOKENS
} from './reference-trigger-lexicon';

export interface ReferenceFocus {
  entryId: string;
  locators: string[];
}

export interface ReferenceTriggerResult {
  triggered: boolean;
  explicitLibraryRequest: boolean;
  /** 用户点名或通过 @/选择器明确引用的资料及其定位。 */
  focused: ReferenceFocus[];
  /** 明确要求「查一下资料库里……」，允许检索资料库内全部已完成消化的资料。 */
  allowAllEntries: boolean;
}

interface CandidateTitle {
  entryId: string;
  value: string;
  lower: string;
  asciiWord: boolean;
}

interface TitleOccurrence {
  entryId: string;
  rawStart: number;
  rawEnd: number;
  explicit: boolean;
  order: number;
}

const BORROW_PREFIX_PATTERN = /(?:借|租|买|购买|下单|收藏)(?:一下)?\s*$/u;
const NARRATIVE_PREFIX_PATTERN = /(?:上次|之前|刚才|刚刚|以前|昨天|前天|课上|上一次)/u;
const TITLE_PREFIX_COMPLETION_PATTERN =
  /(?:看|读|查|找|做|学|写|复习|学习|整理|总结|解释|分析|回答|讲|说|讨论|查阅|阅读|查看|听)(?:完|好|清楚|遍|完事)?(?:了|过|着|啦)\s*$/u;
const TITLE_PROGRESSIVE_PREFIX_PATTERN =
  /(?:正在|正|在|已经|已)\s*(?:看|读|查|学|写|复习|学习|整理|总结|解释|分析|回答|讲|说|讨论|查阅|阅读|查看|听)\s*$/u;
const TITLE_LOCATIVE_ASPECT_TAIL_PATTERN = /(?:了|过|着|啦)(?:吗|么|没|没有|[？?])?\s*$/u;
const TITLE_PREFIX_NON_SIGNAL_TOKENS = new Set([
  ...SUBJECT_PRONOUN_TOKENS,
  '把', '将', '对', '给', '跟', '从', '在', '到', '去', '往', '用'
]);

function buildCandidates(entries: readonly LibraryEntry[]): CandidateTitle[] {
  const candidates: CandidateTitle[] = [];
  for (const entry of entries) {
    for (const value of [entry.title, entry.fileName]) {
      const trimmed = value.trim();
      if (!trimmed) continue;
      const lower = trimmed.toLowerCase();
      if (candidates.some((item) => item.entryId === entry.id && item.lower === lower)) continue;
      candidates.push({
        entryId: entry.id,
        value: trimmed,
        lower,
        asciiWord: /^[A-Za-z0-9_]+$/.test(trimmed)
      });
    }
  }
  return candidates;
}

function findTitleOccurrences(text: string, candidates: readonly CandidateTitle[]): TitleOccurrence[] {
  const lowerText = text.toLowerCase();
  const all: TitleOccurrence[] = [];
  const explicitNames = new Map<string, CandidateTitle[]>();
  for (let order = 0; order < candidates.length; order += 1) {
    const candidate = candidates[order]!;
    const names = explicitNames.get(candidate.lower) ?? [];
    names.push(candidate);
    explicitNames.set(candidate.lower, names);
    if (candidate.value.length < 2) continue;
    let from = 0;
    for (;;) {
      const index = lowerText.indexOf(candidate.lower, from);
      if (index === -1) break;
      const rawEnd = index + candidate.value.length;
      const bounded =
        !candidate.asciiWord ||
        ((index === 0 || !/[a-z0-9_]/.test(lowerText[index - 1]!)) &&
          (rawEnd >= lowerText.length || !/[a-z0-9_]/.test(lowerText[rawEnd]!)));
      if (bounded) {
        all.push({ entryId: candidate.entryId, rawStart: index, rawEnd, explicit: false, order });
      }
      from = rawEnd;
    }
  }

  for (const mention of findExplicitReferenceMentions(text, [...explicitNames.keys()])) {
    for (const candidate of explicitNames.get(mention.name.toLowerCase()) ?? []) {
      all.push({
        entryId: candidate.entryId,
        rawStart: mention.start,
        rawEnd: mention.end,
        explicit: true,
        order: candidates.indexOf(candidate)
      });
    }
  }

  const sortedBySpan = [...all].sort(
    (left, right) =>
      right.rawEnd - right.rawStart - (left.rawEnd - left.rawStart) ||
      left.rawStart - right.rawStart ||
      left.order - right.order
  );
  const kept: TitleOccurrence[] = [];
  for (const match of sortedBySpan) {
    const span = match.rawEnd - match.rawStart;
    const duplicate = kept.some(
      (item) =>
        item.entryId === match.entryId &&
        item.rawStart === match.rawStart &&
        item.rawEnd === match.rawEnd &&
        item.explicit === match.explicit
    );
    if (duplicate) continue;
    const contained = kept.some(
      (item) =>
        item.rawEnd - item.rawStart > span &&
        item.rawStart <= match.rawStart &&
        item.rawEnd >= match.rawEnd
    );
    if (!contained) kept.push(match);
  }
  return kept.sort(
    (left, right) =>
      left.rawStart - right.rawStart ||
      right.rawEnd - right.rawStart - (left.rawEnd - left.rawStart) ||
      left.order - right.order
  );
}

function extractLocatorAfter(content: string, offset: number): string | undefined {
  const tail = content.slice(offset, offset + 48);
  const bounded = tail.split(/[，,。；;！!？?\n]/)[0] ?? tail;
  for (const pattern of LOCATOR_PATTERNS) {
    const match = pattern.exec(bounded);
    if (match) return match[0].trim();
  }
  return undefined;
}

function addLocator(map: Map<string, string[]>, entryId: string, locator: string | undefined): void {
  if (!locator) return;
  const trimmed = locator.trim();
  if (!trimmed) return;
  const existing = map.get(entryId) ?? [];
  if (!existing.some((item) => normalizeLocatorKey(item) === normalizeLocatorKey(trimmed))) {
    existing.push(trimmed);
  }
  map.set(entryId, existing);
}

function isBareSubjectPrefix(parsed: ReturnType<typeof parseRequestPrefix>): boolean {
  return (
    parsed.predicate?.status === 'bare' &&
    parsed.tokens.length > 0 &&
    parsed.tokens.every((token) => SUBJECT_PRONOUN_TOKENS.has(token) || token === '在')
  );
}

function hasTitleRequestPrefix(prefixTrimmed: string): boolean {
  if (!prefixTrimmed) return false;
  const parsed = parseRequestPrefix(prefixTrimmed);
  if (isBareSubjectPrefix(parsed)) return false;
  if (endsWithPositiveLead(prefixTrimmed)) return true;
  if (!parsed.complete) return false;
  if (parsed.predicate) return parsed.predicate.status !== 'non-imperative';
  return parsed.tokens.some((token) => !TITLE_PREFIX_NON_SIGNAL_TOKENS.has(token));
}

function hasTitleRequestSuffix(suffixTrimmed: string): boolean {
  if (!suffixTrimmed) return false;
  return parseRequestFragment(suffixTrimmed).request;
}

function evaluateMention(
  text: string,
  mention: TitleOccurrence
): { locator?: string } | null {
  const prefix = text.slice(0, mention.rawStart);
  const suffix = text.slice(mention.rawEnd);
  if (isNegatedMentionPrefix(prefix) || hasNegatedMentionSuffix(suffix)) return null;

  const locator = extractLocatorAfter(text, mention.rawEnd);
  if (locator !== undefined) return { locator };

  const prefixTrimmed = prefix.trim();
  const suffixTrimmed = suffix.trim();
  const locativeContent = LOCATIVE_CONTENT_PATTERN.test(suffixTrimmed);
  if (META_DISCUSSION_PREFIX.test(prefixTrimmed) && !locativeContent) return null;
  if (COMPARISON_PATTERN.test(text)) return null;
  if (BORROW_PREFIX_PATTERN.test(prefixTrimmed)) return null;
  if (NARRATIVE_PREFIX_PATTERN.test(prefixTrimmed)) return null;
  if (
    GENERIC_EVALUATION_SUFFIX.test(suffixTrimmed) ||
    GENERIC_HOWTO_SUFFIX.test(suffixTrimmed) ||
    GENERIC_EVALUATION_AFTER.test(suffixTrimmed) ||
    GENERIC_METADATA_SUFFIX.test(suffixTrimmed) ||
    GENERIC_PAST_SUFFIX.test(suffixTrimmed)
  ) {
    return null;
  }
  if (TITLE_PREFIX_COMPLETION_PATTERN.test(prefixTrimmed)) return null;
  if (TITLE_PROGRESSIVE_PREFIX_PATTERN.test(prefixTrimmed)) return null;
  if (isBareSubjectPrefix(parseRequestPrefix(prefixTrimmed))) return null;
  if (isContentQuestionText(suffixTrimmed)) return {};
  if (parseRequestFragment(suffixTrimmed).predicate?.status === 'non-imperative') return null;
  const locativeAspectTail = TITLE_LOCATIVE_ASPECT_TAIL_PATTERN.test(suffixTrimmed);
  if (locativeContent) return locativeAspectTail ? null : {};
  if (mention.explicit) return {};
  if (hasTitleRequestPrefix(prefixTrimmed) || hasTitleRequestSuffix(suffixTrimmed)) return {};
  return null;
}

/**
 * 判断用户本轮消息是否主动提及资料（点名资料名、@/选择器引用、明确要求查资料库）。
 * 判定流程：分句 → 意图/咨询/否定作用域分类 → 槽位规范化/请求与提及解析。
 */
export function detectReferenceTrigger(
  content: string,
  references: readonly ChatReference[],
  entries: readonly LibraryEntry[]
): ReferenceTriggerResult {
  const byId = new Map(entries.map((entry) => [entry.id, entry]));
  const locators = new Map<string, string[]>();
  const focusOrder: string[] = [];
  const focusedIds = new Set<string>();
  const touch = (entryId: string): void => {
    if (focusedIds.has(entryId)) return;
    focusedIds.add(entryId);
    focusOrder.push(entryId);
  };

  for (const reference of references) {
    if (!byId.has(reference.entryId)) throw referenceNotFoundError();
    touch(reference.entryId);
    addLocator(locators, reference.entryId, reference.locator);
  }

  const analyses = analyzeClauses(content);
  const candidates = buildCandidates(entries);
  for (const analysis of analyses) {
    if (analysis.methodConsultation) continue;
    const text = analysis.clause.text;
    for (const occurrence of findTitleOccurrences(text, candidates)) {
      const result = evaluateMention(text, occurrence);
      if (!result) continue;
      touch(occurrence.entryId);
      addLocator(locators, occurrence.entryId, result.locator);
    }
  }

  const explicitLibraryRequest = analyses.some((analysis) => analysis.request);
  const focused: ReferenceFocus[] = focusOrder
    .filter((entryId) => byId.has(entryId))
    .map((entryId) => ({ entryId, locators: locators.get(entryId) ?? [] }));
  return {
    triggered: explicitLibraryRequest || focused.length > 0,
    explicitLibraryRequest,
    focused,
    allowAllEntries: explicitLibraryRequest
  };
}

/** 所有分句均为方法/功能/状态咨询时，触发结果与资料库条目无关，可避免列库。 */
export function isMethodConsultationOnly(content: string): boolean {
  const analyses = analyzeClauses(content);
  return analyses.length === 0 || analyses.every((analysis) => analysis.methodConsultation);
}
