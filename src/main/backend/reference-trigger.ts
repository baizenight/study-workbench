import type { ChatReference } from '../../shared/chat';
import type { LibraryEntry } from '../../shared/library';
import { normalizeLocatorKey } from '../../shared/reference-segments';
import { referenceNotFoundError } from './reference-errors';
import {
  ADVICE_QUESTION_PATTERN,
  CLAUSE_DELIMITERS,
  COMPARISON_PATTERN,
  CONTRAST_WORDS,
  FEATURE_METHOD_PATTERN,
  GENERIC_EVALUATION_AFTER,
  GENERIC_EVALUATION_SUFFIX,
  GENERIC_HOWTO_SUFFIX,
  GENERIC_METHOD_NOUN_PATTERN,
  GENERIC_METHOD_QUESTION_PATTERN,
  GENERIC_SEARCH_HOWTO_PATTERN,
  IMPERATIVE_VERBS,
  LIBRARY_ACTION_VERBS,
  LIBRARY_ACTION_SOURCE,
  LIBRARY_HOWTO_PATTERN,
  LOCATIVE_CONTENT_PATTERN,
  LOCATOR_PATTERNS,
  META_DISCUSSION_PREFIX,
  POSITIVE_REMINDERS,
  REFERENCE_ACTION_SOURCE,
  REFERENCE_INTENT_PATTERN,
  REQUEST_PREFIX_TOKENS,
  REVERSE_HOWTO_PATTERN,
  SENTENCE_DELIMITERS,
  TARGET_CONTENT_REFERENCE_PATTERN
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

interface Clause {
  text: string;
  sentence: number;
}

interface ParsedPrefix {
  remaining: string;
  tokens: string[];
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

const TARGET_PATTERN_SOURCE = '资料库(?:里面|里|中|内)?';
const CARRIER_TAIL_PATTERN =
  /^(?:的)?(?:内容|部分|资料|文档|知识|信息|公式|定理|定义|概念|知识点|例题|题目|答案|结论|说明|材料|步骤)$/u;
const CARRIER_ABOUT_PATTERN = /^关于[^，,。；;！!？?\n]{1,24}(?:的(?:内容|部分|资料|文档|知识|信息|公式|定理|定义|概念|知识点|例题|题目|答案|结论|说明|材料|步骤))?$/u;
const CARRIER_QUESTION_PATTERN = /怎么|如何|怎样|为什么|什么|哪里|哪个|哪些|区别|比较|对比|吗|呢|待会|明天|周末|查不到|搜不到|找不到|怎么办/u;
const POSITIVE_LEAD_TAIL_PATTERN = new RegExp(`(?:${REFERENCE_ACTION_SOURCE})\\s*$`, 'u');
const POLITE_TAIL_PATTERN = /(?:请问一下|请问|请一定|请帮我|请你|请您|麻烦你|麻烦|劳驾|拜托|劳烦|请|帮我|给我|让你)\s*$/u;
const NEGATOR_TAIL_PATTERN = /(?:不要|不用|无需|不需要|不必|不能|不可|不得|禁止|避免|拒绝|勿|不再|不想|没有|没|未|不|别)\s*$/u;
const LEADING_NEGATION_PATTERN = /^(?:不要|别(?!人|名|的|处)|不用|无需|不需要|不必|不能|禁止|避免|拒绝|勿|不再|不想|没有)/u;
const BARE_NEGATION_PATTERN = new RegExp(
  `^(?:不可|不)(?=(?:${REFERENCE_ACTION_SOURCE}))`,
  'u'
);
const NEGATED_SUFFIX_PATTERN = new RegExp(
  `^\\s*(?:里面|里|中|内)?(?:的)?\\s*(?:没有|不要|不用|不再|无需|不|别|没|未)` +
    `(?:再|要|想|去)?\\s*(?:${REFERENCE_ACTION_SOURCE})(?:了|啦|过|起|呢)?`,
  'u'
);
const REQUEST_NOT_AFTER_VERB = /^(?:了|过|啦|着|不|没|未|无)/u;
const ACTION_AT_START = new RegExp(`^(${LIBRARY_ACTION_SOURCE})`, 'u');

function startsContrast(content: string, index: number): string | null {
  for (const word of CONTRAST_WORDS) {
    if (!content.startsWith(word, index)) continue;
    if (
      word.startsWith('但') &&
      ((index > 0 && (content[index - 1] === '不' || content[index - 1] === '非')) ||
        content[index + word.length] === '凡')
    ) {
      return null;
    }
    if (word === '却') {
      if (index > 0 && '冷退忘了失推'.includes(content[index - 1]!)) return null;
      if (content[index + 1] === '步') return null;
    }
    return word;
  }
  return null;
}

function splitClauses(content: string): Clause[] {
  const clauses: Clause[] = [];
  let sentence = 0;
  let start = 0;
  const flush = (end: number): void => {
    const text = content.slice(start, end).trim();
    if (text.length > 0) clauses.push({ text, sentence });
  };

  for (let index = 0; index < content.length; ) {
    const char = content[index]!;
    if (SENTENCE_DELIMITERS.has(char)) {
      flush(index);
      sentence += 1;
      index += 1;
      start = index;
      continue;
    }
    if (CLAUSE_DELIMITERS.has(char)) {
      flush(index);
      index += 1;
      start = index;
      continue;
    }
    const contrast = startsContrast(content, index);
    if (contrast !== null) {
      flush(index);
      index += contrast.length;
      start = index;
      continue;
    }
    index += 1;
  }
  flush(content.length);
  return clauses;
}

function stripPositiveReminders(text: string): string {
  let result = text;
  for (const phrase of POSITIVE_REMINDERS) {
    result = result.split(phrase).join('');
  }
  return result;
}

function parseRequestPrefix(prefix: string): ParsedPrefix {
  let remaining = prefix.trim();
  const tokens: string[] = [];
  while (remaining.length > 0) {
    const token = REQUEST_PREFIX_TOKENS.find((candidate) => remaining.startsWith(candidate));
    if (!token) break;
    tokens.push(token);
    remaining = remaining.slice(token.length).trimStart();
  }
  return { remaining, tokens };
}

function endsWithPositiveLead(prefix: string): boolean {
  const match = POSITIVE_LEAD_TAIL_PATTERN.exec(prefix);
  if (!match) return false;
  let before = prefix.slice(0, match.index).trimEnd();
  const polite = POLITE_TAIL_PATTERN.exec(before);
  if (polite) before = before.slice(0, polite.index).trimEnd();
  if (!before) return true;
  return !NEGATOR_TAIL_PATTERN.test(before);
}

function isNegatedMentionPrefix(prefix: string): boolean {
  const stripped = stripPositiveReminders(prefix).trim();
  if (!stripped) return false;
  if (endsWithPositiveLead(stripped)) return false;
  const remaining = parseRequestPrefix(stripped).remaining;
  if (!remaining) return false;
  return LEADING_NEGATION_PATTERN.test(remaining) || BARE_NEGATION_PATTERN.test(remaining);
}

function hasNegatedMentionSuffix(suffix: string): boolean {
  return NEGATED_SUFFIX_PATTERN.test(suffix);
}

function isMethodConsultationClause(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  if (ADVICE_QUESTION_PATTERN.test(trimmed)) return true;
  if (
    LIBRARY_HOWTO_PATTERN.test(trimmed) ||
    REVERSE_HOWTO_PATTERN.test(trimmed) ||
    GENERIC_METHOD_QUESTION_PATTERN.test(trimmed)
  ) {
    return true;
  }
  if (TARGET_CONTENT_REFERENCE_PATTERN.test(trimmed)) return false;
  return (
    GENERIC_SEARCH_HOWTO_PATTERN.test(trimmed) ||
    FEATURE_METHOD_PATTERN.test(trimmed) ||
    GENERIC_METHOD_NOUN_PATTERN.test(trimmed)
  );
}

function hasRequestBeforeTarget(text: string): boolean {
  const targetPattern = new RegExp(TARGET_PATTERN_SOURCE, 'gu');
  for (const target of text.matchAll(targetPattern)) {
    const beforeTarget = text.slice(0, target.index);
    const actionPattern = new RegExp(LIBRARY_ACTION_SOURCE, 'gu');
    for (const action of beforeTarget.matchAll(actionPattern)) {
      const gap = beforeTarget.slice(action.index + action[0].length);
      if (gap.trim().length > 0) continue;
      const prefix = beforeTarget.slice(0, action.index);
      if (parseRequestPrefix(prefix).remaining.length === 0) return true;
    }
  }
  return false;
}

function hasRequestAfterTarget(text: string): boolean {
  const targetPattern = new RegExp(TARGET_PATTERN_SOURCE, 'gu');
  const disposalPattern = new RegExp(
    `^(?:的)?[^，,。；;！!？?\\n]{0,12}?(${LIBRARY_ACTION_SOURCE})`,
    'u'
  );
  for (const target of text.matchAll(targetPattern)) {
    const parsed = parseRequestPrefix(text.slice(0, target.index));
    if (parsed.remaining.length > 0) continue;
    const tail = text.slice(target.index + target[0].length).trimStart();
    const direct = ACTION_AT_START.exec(tail);
    if (direct) {
      const rest = tail.slice(direct[1]!.length).trimStart();
      if (REQUEST_NOT_AFTER_VERB.test(rest)) continue;
      if (parsed.tokens.length > 0 || IMPERATIVE_VERBS.has(direct[1]!)) return true;
      continue;
    }
    if (parsed.tokens.includes('把') || parsed.tokens.includes('将')) {
      const disposal = disposalPattern.exec(tail);
      if (!disposal) continue;
      const rest = tail.slice(disposal[0].length).trimStart();
      if (!REQUEST_NOT_AFTER_VERB.test(rest)) return true;
    }
  }
  return false;
}

function clauseHasRequest(text: string): boolean {
  return hasRequestBeforeTarget(text) || hasRequestAfterTarget(text);
}

function isTargetCarrierClause(text: string): boolean {
  const targetPattern = new RegExp(TARGET_PATTERN_SOURCE, 'gu');
  for (const target of text.matchAll(targetPattern)) {
    if (parseRequestPrefix(text.slice(0, target.index)).remaining.length > 0) continue;
    const tail = text.slice(target.index + target[0].length).trim();
    if (CARRIER_QUESTION_PATTERN.test(tail)) continue;
    if (tail === '') {
      const hasLocative = target[0].length > '资料库'.length;
      if (hasLocative || parseRequestPrefix(text.slice(0, target.index)).tokens.length > 0) return true;
      continue;
    }
    if (CARRIER_TAIL_PATTERN.test(tail) || CARRIER_ABOUT_PATTERN.test(tail)) return true;
  }
  return false;
}

function isStandaloneRequestClause(text: string): boolean {
  const parsed = parseRequestPrefix(text.trim());
  const rest = parsed.remaining;
  if (!rest) return false;
  const action = ACTION_AT_START.exec(rest);
  if (!action) return false;
  const after = rest.slice(action[1]!.length).trimStart();
  return !REQUEST_NOT_AFTER_VERB.test(after);
}

function hasExplicitLibraryRequest(
  clauses: readonly Clause[],
  methodClauses: readonly boolean[],
  adviceSentences: ReadonlySet<number>
): boolean {
  for (let index = 0; index < clauses.length; index += 1) {
    const clause = clauses[index]!;
    if (adviceSentences.has(clause.sentence) || methodClauses[index]) continue;
    if (clauseHasRequest(clause.text)) return true;
  }
  for (let index = 0; index < clauses.length; index += 1) {
    const carrier = clauses[index]!;
    if (adviceSentences.has(carrier.sentence) || methodClauses[index]) continue;
    if (!isTargetCarrierClause(carrier.text)) continue;
    for (let other = 0; other < clauses.length; other += 1) {
      if (other === index) continue;
      const request = clauses[other]!;
      if (request.sentence !== carrier.sentence) continue;
      if (adviceSentences.has(request.sentence) || methodClauses[other]) continue;
      if (isStandaloneRequestClause(request.text)) return true;
    }
  }
  return false;
}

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
  for (let order = 0; order < candidates.length; order += 1) {
    const candidate = candidates[order]!;
    for (const [prefix, suffix] of [['@', ''], ['《', '》']] as const) {
      const wrapped = `${prefix}${candidate.lower}${suffix}`;
      let from = 0;
      for (;;) {
        const index = lowerText.indexOf(wrapped, from);
        if (index === -1) break;
        const rawEnd = index + prefix.length + candidate.value.length + suffix.length;
        all.push({ entryId: candidate.entryId, rawStart: index, rawEnd, explicit: true, order });
        from = index + wrapped.length;
      }
    }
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

function evaluateMention(text: string, mention: TitleOccurrence): { locator?: string } | null {
  const prefix = text.slice(0, mention.rawStart);
  const suffix = text.slice(mention.rawEnd);
  if (isNegatedMentionPrefix(prefix) || hasNegatedMentionSuffix(suffix)) return null;

  const locator = extractLocatorAfter(text, mention.rawEnd);
  if (locator !== undefined) return { locator };

  const prefixTrimmed = prefix.trim();
  const suffixTrimmed = suffix.trim();
  if (META_DISCUSSION_PREFIX.test(prefixTrimmed)) return null;
  if (COMPARISON_PATTERN.test(text)) return null;
  if (
    GENERIC_EVALUATION_SUFFIX.test(suffixTrimmed) ||
    GENERIC_HOWTO_SUFFIX.test(suffixTrimmed) ||
    GENERIC_EVALUATION_AFTER.test(suffixTrimmed)
  ) {
    return null;
  }
  if (mention.explicit) return {};
  if (LOCATIVE_CONTENT_PATTERN.test(suffixTrimmed)) return {};
  const context = `${prefixTrimmed} ${suffixTrimmed}`.trim();
  if (context && REFERENCE_INTENT_PATTERN.test(context)) return {};
  return null;
}

/**
 * 判断用户本轮消息是否主动提及资料（点名资料名、@/选择器引用、明确要求查资料库）。
 * 判定流程：分句 → 意图/咨询/否定作用域分类 → 请求与提及规范化。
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

  const clauses = splitClauses(content);
  const adviceSentences = new Set<number>();
  const methodClauses = clauses.map((clause) => {
    const advice = ADVICE_QUESTION_PATTERN.test(clause.text);
    if (advice) adviceSentences.add(clause.sentence);
    return advice || isMethodConsultationClause(clause.text);
  });

  const candidates = buildCandidates(entries);
  for (let index = 0; index < clauses.length; index += 1) {
    const clause = clauses[index]!;
    if (adviceSentences.has(clause.sentence) || methodClauses[index]) continue;
    for (const occurrence of findTitleOccurrences(clause.text, candidates)) {
      const result = evaluateMention(clause.text, occurrence);
      if (!result) continue;
      touch(occurrence.entryId);
      addLocator(locators, occurrence.entryId, result.locator);
    }
  }

  const explicitLibraryRequest = hasExplicitLibraryRequest(clauses, methodClauses, adviceSentences);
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
