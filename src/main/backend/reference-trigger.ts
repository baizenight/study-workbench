import type { ChatReference } from '../../shared/chat';
import type { LibraryEntry } from '../../shared/library';
import { normalizeLocatorKey } from '../../shared/reference-segments';
import { referenceNotFoundError } from './reference-errors';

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
}

const CLAUSE_DELIMITER = /[，,。；;！!？?\n]/;

const NEGATION_PATTERN =
  /(?:不要|不用|无需|不需要|不必|不能|不可|不得|禁止|不想|避免|拒绝|勿|没有要|没让|没有让|没打算|不打算|别再|别去|别用|别查|别找|别翻|别检索|别搜索|别调取|别帮|别给|别动|别碰|别把|别拿|别读|别看|别问|别提|别引用|别使用|别管|别理|不被|并未|并非)/;

const REQUEST_PREFIX_TOKEN =
  /^(?:请您?|麻烦您?|劳驾|帮我|帮忙|替我|给我|你能|你能不能|能不能|能否|可不可以|可以|可否|能麻烦你|能请你|请麻烦你|能帮我|我想|我要|想要|需要你|你|我|在|从|到|去|对|往|里|中|内)/;

const METHOD_WORD_BEFORE = /(?:如何|怎么|怎样|为什么|为何|什么是|什么叫|有哪些|哪几种)/;

const METHOD_ADVICE_AFTER =
  /^(?:的)?(?:时|的时候|方法|技巧|步骤|流程|注意事项|要点|规则|规范|策略|建议|原理|作用|用法|有哪些|有什么|有什么用|有何|怎么|如何)/;

const VERB_FIRST_REQUEST =
  /(?:查一下|查一查|查查|查询|查找|查|检索一下|检索|搜索一下|搜索|搜一下|搜|翻阅一下|翻阅|翻翻|调取|找一下|找一找|找找|看看|看一下)[^，,。；;！!？?\n]{0,12}?(?:资料库|资料)(?:里|中|内|里面)?/g;

const LIBRARY_TARGET = /资料库(?:里|中|内|里面)?/g;

const REVERSE_REQUEST =
  /^(?:帮我|请|来|去|给我)?\s*(?:找一下|找一找|找找|查一下|查一查|查查|查询|查找|查|检索一下|检索|搜索一下|搜索|搜一下|翻阅一下|翻阅|翻翻|调取|看看|看一下)/;

const LOCATOR_PATTERNS: readonly RegExp[] = [
  /第\s*\d+\s*(?:页幻灯片|页|段|张|节)/,
  /P\s*\d+/i,
  /时间戳\s*[:：]\s*\d{1,2}:\d{2}(?:\s*[-~～–—]\s*\d{1,2}:\d{2})?/,
  /\d{1,2}:\d{2}\s*[-~～–—]\s*\d{1,2}:\d{2}/
];

function splitClauses(content: string): Clause[] {
  const clauses: Clause[] = [];
  let start = 0;
  for (let index = 0; index < content.length; index += 1) {
    if (CLAUSE_DELIMITER.test(content[index]!)) {
      clauses.push({ text: content.slice(start, index) });
      start = index + 1;
    }
  }
  clauses.push({ text: content.slice(start) });
  return clauses;
}

function clauseHasNegation(clause: string): boolean {
  return NEGATION_PATTERN.test(clause);
}

function stripRequestPrefix(prefix: string): string {
  let remaining = prefix.trim();
  while (remaining.length > 0) {
    const match = REQUEST_PREFIX_TOKEN.exec(remaining);
    if (!match || match[0].length === 0) break;
    remaining = remaining.slice(match[0].length).trimStart();
  }
  return remaining;
}

function isMethodConsultation(clause: string, matchStart: number, matchEnd: number): boolean {
  const before = clause.slice(0, matchStart);
  const after = clause.slice(matchEnd).trim();
  if (METHOD_WORD_BEFORE.test(before)) return true;
  if (METHOD_ADVICE_AFTER.test(after)) return true;
  if (/(?:时|的时候)[^，,。；;！!？?\n]{0,10}(?:应该|应当|要|需|需要|注意|该|怎么|如何|怎样)/.test(after)) {
    return true;
  }
  if (/(?:应该|应当|需要|该|要)(?:注意|先|怎么|如何|怎样)/.test(after)) return true;
  return false;
}

function hasExplicitLibraryRequest(clauses: readonly Clause[]): boolean {
  for (const clause of clauses) {
    if (clauseHasNegation(clause.text)) continue;

    VERB_FIRST_REQUEST.lastIndex = 0;
    let match = VERB_FIRST_REQUEST.exec(clause.text);
    while (match !== null) {
      const prefix = clause.text.slice(0, match.index);
      if (stripRequestPrefix(prefix).length === 0) {
        const matchEnd = match.index + match[0].length;
        if (!isMethodConsultation(clause.text, match.index, matchEnd)) return true;
      }
      match = VERB_FIRST_REQUEST.exec(clause.text);
    }

    LIBRARY_TARGET.lastIndex = 0;
    let target = LIBRARY_TARGET.exec(clause.text);
    while (target !== null) {
      const prefix = clause.text.slice(0, target.index);
      if (stripRequestPrefix(prefix).length === 0) {
        const afterTarget = clause.text.slice(target.index + target[0].length);
        const reverse = REVERSE_REQUEST.exec(afterTarget);
        if (reverse) {
          const matchStart = target.index + target[0].length;
          const matchEnd = matchStart + reverse[0].length;
          if (!isMethodConsultation(clause.text, matchStart, matchEnd)) return true;
        }
      }
      target = LIBRARY_TARGET.exec(clause.text);
    }
  }
  return false;
}

function containsMention(
  content: string,
  candidate: string
): { start: number; length: number } | null {
  const needle = candidate.trim();
  if (!needle) return null;
  const lowerContent = content.toLowerCase();
  const lowerNeedle = needle.toLowerCase();
  for (const wrapper of [`@${lowerNeedle}`, `《${lowerNeedle}》`]) {
    const index = lowerContent.indexOf(wrapper);
    if (index !== -1) {
      return { start: index + 1, length: needle.length };
    }
  }
  if (needle.length < 2) return null;
  const isAsciiWord = /^[A-Za-z0-9_]+$/.test(needle);
  let from = 0;
  while (from < lowerContent.length) {
    const index = lowerContent.indexOf(lowerNeedle, from);
    if (index === -1) return null;
    if (!isAsciiWord) return { start: index, length: needle.length };
    const before = index === 0 ? '' : lowerContent[index - 1]!;
    const after = lowerContent[index + lowerNeedle.length] ?? '';
    if (!/[a-z0-9_]/.test(before) && !/[a-z0-9_]/.test(after)) {
      return { start: index, length: needle.length };
    }
    from = index + lowerNeedle.length;
  }
  return null;
}

function extractLocatorNear(content: string, index: number, length: number): string | undefined {
  const tail = content.slice(index + length, index + length + 48);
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

function findNonNegatedMention(
  clauses: readonly Clause[],
  candidate: string
): { clause: Clause; start: number; length: number } | null {
  for (const clause of clauses) {
    if (clauseHasNegation(clause.text)) continue;
    const mention = containsMention(clause.text, candidate);
    if (mention) return { clause, ...mention };
  }
  return null;
}

/**
 * 判断用户本轮消息是否主动提及资料（点名资料名、@/选择器引用、明确要求查资料库）。
 * 否定句、方法咨询与未提及资料的普通提问不会触发。
 */
export function detectReferenceTrigger(
  content: string,
  references: readonly ChatReference[],
  entries: readonly LibraryEntry[]
): ReferenceTriggerResult {
  const byId = new Map(entries.map((entry) => [entry.id, entry]));
  const locators = new Map<string, string[]>();
  const mentionOrder: string[] = [];
  const touch = (entryId: string): void => {
    if (!mentionOrder.includes(entryId)) mentionOrder.push(entryId);
  };

  for (const reference of references) {
    if (!byId.has(reference.entryId)) {
      throw referenceNotFoundError();
    }
    touch(reference.entryId);
    addLocator(locators, reference.entryId, reference.locator);
  }

  const clauses = splitClauses(content);
  for (const entry of entries) {
    for (const candidate of [entry.title, entry.fileName]) {
      const mention = findNonNegatedMention(clauses, candidate);
      if (!mention) continue;
      touch(entry.id);
      addLocator(
        locators,
        entry.id,
        extractLocatorNear(mention.clause.text, mention.start, mention.length)
      );
      break;
    }
  }

  const explicitLibraryRequest = hasExplicitLibraryRequest(clauses);
  const focused: ReferenceFocus[] = mentionOrder
    .filter((entryId) => byId.has(entryId))
    .map((entryId) => ({
      entryId,
      locators: locators.get(entryId) ?? []
    }));
  return {
    triggered: explicitLibraryRequest || focused.length > 0,
    explicitLibraryRequest,
    focused,
    allowAllEntries: explicitLibraryRequest
  };
}
