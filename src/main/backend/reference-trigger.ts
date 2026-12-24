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
  sentence: number;
}

interface MentionMatch {
  start: number;
  length: number;
  /** `@资料名` 或 `《资料名》` 属于明确的包装引用，不受方法咨询语句抑制。 */
  explicit: boolean;
}

const SENTENCE_DELIMITER = /[。；;！!？?\n]/;
const CLAUSE_DELIMITER = /[，,]/;
const CONTRAST_PREFIX = /^(?:但是|但(?!愿)|不过|可是|而是|却)/;

const NEGATION_PATTERN =
  /(?:不要|不用|无需|不需要|不必|不能|不可|不得|禁止|不想|避免|拒绝|勿|没有要|没让|没有让|没打算|不打算|别再|别去|别用|别查|别找|别翻|别检索|别搜索|别调取|别帮|别给|别动|别碰|别把|别拿|别读|别看|别问|别提|别引用|别使用|别管|别理|别参考|不再|不(?:再)?(?:讲|提|说|聊|看|用|参考|引用|查|找|检索|搜索|翻阅|调取|读)(?:了|啦|过)?)/;

const REQUEST_PREFIX_TOKENS = [
  '可不可以麻烦你',
  '可不可以帮我',
  '能不能麻烦你',
  '能不能帮我',
  '你能不能帮我',
  '请你帮我',
  '请帮我',
  '麻烦你帮我',
  '麻烦帮我',
  '能麻烦你',
  '能请你',
  '能帮我',
  '可不可以',
  '能不能',
  '需不需要',
  '要不要',
  '能不能请',
  '我能不能',
  '我可不可以',
  '麻烦你',
  '麻烦您',
  '麻烦',
  '请你',
  '请您',
  '请',
  '劳驾',
  '帮我',
  '帮忙',
  '替我',
  '给我',
  '帮',
  '能否',
  '可以',
  '可否',
  '你能',
  '你能否',
  '能',
  '需要你',
  '需要',
  '我需要',
  '我想',
  '我要',
  '想要',
  '想',
  '记得',
  '请记得',
  '一定要',
  '务必',
  '不要忘了',
  '不要忘记',
  '别忘了',
  '别忘记',
  '不要遗漏',
  '别遗漏',
  '不要漏了',
  '别漏了',
  '打开',
  '从',
  '在',
  '到',
  '去',
  '对',
  '往',
  '用'
].sort((left, right) => right.length - left.length);

const REQUEST_PREFIX_PATTERN = new RegExp(`^(?:${REQUEST_PREFIX_TOKENS.join('|')})\\s*`);

const REQUEST_VERBS = [
  '查一下',
  '查一查',
  '查查',
  '查询',
  '查找',
  '检索一下',
  '检索',
  '搜索一下',
  '搜索',
  '搜一下',
  '翻阅一下',
  '翻阅',
  '翻翻',
  '调取',
  '调出',
  '找一下',
  '找一找',
  '找找',
  '找出',
  '找到',
  '看看',
  '看一下',
  '查',
  '检索',
  '搜',
  '找',
  '翻',
  '看看'
].filter((verb, index, list) => list.indexOf(verb) === index);

const VERB_FIRST_REQUEST = new RegExp(
  `(?:${[...REQUEST_VERBS].sort((left, right) => right.length - left.length).join('|')})[^，,。；;！!？?\\n]{0,12}?资料库(?:里|中|内|里面)?`,
  'g'
);

const LIBRARY_TARGET = /资料库(?:里|中|内|里面)?/g;
const REVERSE_REQUEST = new RegExp(
  `^\\s*(?:${[...REQUEST_VERBS].sort((left, right) => right.length - left.length).join('|')})`
);

const METHOD_CONSULTATION_PATTERNS: readonly RegExp[] = [
  /(?:功能|用法)[^，,。；;！!？?\n]{0,6}(?:怎么|如何|怎样|咋)(?:用|使用|操作)/,
  /(?:怎么|如何|怎样|咋)(?:使用|用)(?:资料库|检索|搜索|查询)/,
  /(?:办法|方法|技巧|步骤|流程|注意事项|要点|攻略|窍门|用法|功能|工具)(?:有哪些|有什么|是什么|需要什么|有啥)/,
  /(?:有|要|需要|应该|应当)(?:什么|哪些|啥)(?:技巧|方法|步骤|流程|注意事项|要点|攻略|窍门|建议|经验)/,
  /(?:需要|要)(?:什么|哪些|啥)(?:工具|功能|权限|条件|准备|步骤|技巧|方法)/,
  /(?:应该|应当|需要|要|该)注意(?:什么|哪些|点)?/,
  /(?:检索|搜索|查|翻阅|调取|使用)(?:资料库|资料)?(?:时|的时候)[^，,。；;！!？?\n]{0,8}(?:应该|应当|要|需|需要|注意|该)/
];

const LOCATOR_PATTERNS: readonly RegExp[] = [
  /第\s*\d+\s*(?:页幻灯片|页|段|张|节)/,
  /P\s*\d+/i,
  /时间戳\s*[:：]\s*\d{1,2}:\d{2}(?:\s*[-~～–—]\s*\d{1,2}:\d{2})?/,
  /\d{1,2}:\d{2}\s*[-~～–—]\s*\d{1,2}:\d{2}/
];

function splitClauses(content: string): Clause[] {
  const clauses: Clause[] = [];
  let sentence = 0;
  let buffer = '';
  const flush = (): void => {
    const text = buffer.trim();
    if (text.length > 0) clauses.push({ text, sentence });
    buffer = '';
  };

  for (let index = 0; index < content.length; index += 1) {
    const char = content[index]!;
    if (SENTENCE_DELIMITER.test(char)) {
      flush();
      sentence += 1;
      continue;
    }
    if (CLAUSE_DELIMITER.test(char)) {
      flush();
      continue;
    }
    const contrast = CONTRAST_PREFIX.exec(content.slice(index));
    if (contrast) {
      if (char === '但' && content[index - 1] === '不') {
        buffer += char;
        continue;
      }
      flush();
      index += contrast[0].length - 1;
      continue;
    }
    buffer += char;
  }
  flush();
  return clauses;
}

function sanitizeForNegation(text: string): string {
  return text
    .replace(/(?:不要|别)(?:忘了|忘记|漏了|遗漏了?)/g, '')
    .replace(/可不可以/g, '可以')
    .replace(/能不能/g, '能')
    .replace(/要不要/g, '要')
    .replace(/需不需要/g, '需要');
}

function clauseHasNegation(text: string): boolean {
  return NEGATION_PATTERN.test(sanitizeForNegation(text));
}

function stripRequestPrefix(prefix: string): string {
  let remaining = prefix.trim();
  for (;;) {
    const match = REQUEST_PREFIX_PATTERN.exec(remaining);
    if (!match || match[0].length === 0) break;
    remaining = remaining.slice(match[0].length).trimStart();
  }
  return remaining;
}

function methodConsultationSentences(clauses: readonly Clause[]): Set<number> {
  const sentences = new Set<number>();
  for (const clause of clauses) {
    if (METHOD_CONSULTATION_PATTERNS.some((pattern) => pattern.test(clause.text))) {
      sentences.add(clause.sentence);
    }
  }
  return sentences;
}

function hasExplicitLibraryRequest(clauses: readonly Clause[], methodSentences: ReadonlySet<number>): boolean {
  for (const clause of clauses) {
    if (methodSentences.has(clause.sentence) || clauseHasNegation(clause.text)) continue;

    VERB_FIRST_REQUEST.lastIndex = 0;
    let verbMatch = VERB_FIRST_REQUEST.exec(clause.text);
    while (verbMatch !== null) {
      const prefix = clause.text.slice(0, verbMatch.index);
      if (stripRequestPrefix(prefix).length === 0) return true;
      verbMatch = VERB_FIRST_REQUEST.exec(clause.text);
    }

    LIBRARY_TARGET.lastIndex = 0;
    let target = LIBRARY_TARGET.exec(clause.text);
    while (target !== null) {
      const prefix = clause.text.slice(0, target.index);
      if (stripRequestPrefix(prefix).length === 0) {
        const afterTarget = clause.text.slice(target.index + target[0].length);
        if (REVERSE_REQUEST.test(afterTarget)) return true;
      }
      target = LIBRARY_TARGET.exec(clause.text);
    }
  }
  return false;
}

function containsMention(content: string, candidate: string): MentionMatch | null {
  const needle = candidate.trim();
  if (!needle) return null;
  const lowerContent = content.toLowerCase();
  const lowerNeedle = needle.toLowerCase();
  for (const wrapper of [`@${lowerNeedle}`, `《${lowerNeedle}》`]) {
    const index = lowerContent.indexOf(wrapper);
    if (index !== -1) {
      return { start: index + 1, length: needle.length, explicit: true };
    }
  }
  if (needle.length < 2) return null;
  const isAsciiWord = /^[A-Za-z0-9_]+$/.test(needle);
  let from = 0;
  while (from < lowerContent.length) {
    const index = lowerContent.indexOf(lowerNeedle, from);
    if (index === -1) return null;
    if (!isAsciiWord) return { start: index, length: needle.length, explicit: false };
    const before = index === 0 ? '' : lowerContent[index - 1]!;
    const after = lowerContent[index + lowerNeedle.length] ?? '';
    if (!/[a-z0-9_]/.test(before) && !/[a-z0-9_]/.test(after)) {
      return { start: index, length: needle.length, explicit: false };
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
  candidate: string,
  methodSentences: ReadonlySet<number>
): { clause: Clause; start: number; length: number } | null {
  for (const clause of clauses) {
    if (clauseHasNegation(clause.text)) continue;
    const mention = containsMention(clause.text, candidate);
    if (!mention) continue;
    if (!mention.explicit && methodSentences.has(clause.sentence)) continue;
    return { clause, start: mention.start, length: mention.length };
  }
  return null;
}

/**
 * 判断用户本轮消息是否主动提及资料（点名资料名、@/选择器引用、明确要求查资料库）。
 * 否定指令、方法咨询与未提及资料的普通提问不会触发。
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
  const methodSentences = methodConsultationSentences(clauses);
  for (const entry of entries) {
    for (const candidate of [entry.title, entry.fileName]) {
      const mention = findNonNegatedMention(clauses, candidate, methodSentences);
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

  const explicitLibraryRequest = hasExplicitLibraryRequest(clauses, methodSentences);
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
