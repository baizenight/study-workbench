/**
 * Layered reference-trigger decision model (ticket 15).
 *
 * The trigger decision no longer relies on a growing list of full-sentence
 * templates. Each clause goes through four pure layers:
 *
 * 1. 分句（segmentation）
 *    - Split by sentence/clause delimiters and contrast words.
 *    - Normalize positive reminders (不要忘了/我不得不说/...) with a single scan.
 *    - Keep `{ text, sentence }` so scope decisions stay clause-local while
 *      allowing one explicit relation: target-topic clause + standalone request
 *      in the same sentence.
 *
 * 2. 意图分类（clause intent）
 *    - Method/feature consultation, advice questions, capability/failure
 *      questions, feature introductions and generic title metadata are
 *      classified before request extraction.
 *    - Content questions win over generic how-to only when the content slot
 *      itself is the object of the inquiry (e.g. 资料库里关于动量的内容有哪些),
 *      not when a how-to marker belongs to a content object (e.g.
 *      查一下资料库里的动量守恒定律怎么用).
 *
 * 3. 作用域消解（scope resolution）
 *    - Request, negation, completion, future/past markers and modality apply to
 *      their own clause and predicate only. Content words inside an object
 *      phrase never negate or turn a predicate into a request.
 *    - An advice question (应该注意什么/要注意什么) is local to its own clause.
 *      It may only suppress the immediately preceding explicit request in the
 *      same sentence when that request targeted a content carrier
 *      (查一下资料库里的内容，应该注意什么). A bare target imperative
 *      (查一下资料库，应该注意什么) remains an independent request, and concrete
 *      requirements (要注意引用页码) are not advice questions.
 *    - Target-topic clause + standalone request clause in the same sentence
 *      combine (资料库里关于动量的内容，帮我查一下). Sentence-wide suppression
 *      does not exist.
 *
 * 4. 规范化/槽位解析（slot normalization）
 *    - Target slot: 资料库 + optional locative (里/中/内/里面) + optional
 *      carrier/关于X的内容/里的X.
 *    - Relation/disposal/benefactive slot: 根据/按照/依据/结合/基于/用/参考/
 *      对…进行/把/将/给/跟/帮我/请/使用/通过/利用/借助/...
 *    - Action predicate slot: verb stem + optional imperative/result suffix
 *      (一下/下/一查/看看/出来/出/到...). Completive/result suffixes
 *      (完/好/清楚/遍/完事) and aspect/negation markers (了/过/着/啦/不/没/未/无)
 *      belong to the predicate, so 看完/读完/做好/找不到 are never imperatives.
 *    - Modality/politeness slot: 请问/麻烦/请/帮我/能不能/可不可以/能否/可否/
 *      用不用/该不该/行不行/好不好/想知道/想了解/希望/... A-not-A tokens are
 *      matched atomically at token boundaries; never boundary-less replacement.
 *    - Generic titles (@标题/《标题》/bare title) are evaluated separately per
 *      clause with locator/content/metadata/evaluation/how-to/negation masks.
 */

import {
  ADVICE_QUESTION_PATTERN,
  CARRIER_NOUNS,
  CARRIER_NOUN_SOURCE,
  CLAUSE_DELIMITERS,
  CONTRAST_WORDS,
  FEATURE_METHOD_PATTERN,
  GENERIC_EVALUATION_SUFFIX,
  GENERIC_METHOD_NOUN_PATTERN,
  GENERIC_METHOD_QUESTION_PATTERN,
  GENERIC_SEARCH_HOWTO_PATTERN,
  LIBRARY_CAPABILITY_PATTERN,
  LIBRARY_EVALUATION_QUESTION_PATTERN,
  LIBRARY_FAILURE_PATTERN,
  LIBRARY_HOWTO_PATTERN,
  LIBRARY_INTRO_PATTERN,
  POSITIVE_REMINDERS,
  PREFIX_ACTION_TOKENS,
  PREFIX_INQUIRY_TOKENS,
  PREDICATE_STEMS,
  REFERENCE_ACTION_SOURCE,
  REQUEST_PREFIX_TOKENS,
  REVERSE_HOWTO_PATTERN,
  SENTENCE_DELIMITERS,
  SPEECH_META_STEMS,
  SUBJECT_PRONOUN_TOKENS,
  TARGET_CONTENT_REFERENCE_PATTERN
} from './reference-trigger-lexicon';

export type ClauseIntent =
  | 'request'
  | 'content-inquiry'
  | 'method-consultation'
  | 'feature-introduction'
  | 'negated'
  | 'statement'
  | 'neutral';

export interface Clause {
  /** Normalized clause text (positive reminders removed). */
  text: string;
  /** Sentence index used only for same-sentence topic/request pairing. */
  sentence: number;
}

export interface TargetOccurrence {
  start: number;
  end: number;
  text: string;
  hasLocative: boolean;
}

export type ContentSlotKind = 'none' | 'carrier' | 'about' | 'locative-noun';

export interface ContentSlot {
  kind: ContentSlotKind;
  /** Text left after the content slot, e.g. 解释一下动量守恒 / 有哪些 / 吗. */
  rest: string;
  /** Leading interrogative form such as 有没有/有哪些/有什么. */
  inquiryPrefix: string;
  /** Whether the suffix carries a content question marker. */
  question: boolean;
  /** Whether the slot is anchored by a concrete content carrier noun. */
  hasCarrier: boolean;
}

export type PredicateStatus = 'imperative' | 'bare' | 'non-imperative';

export interface PredicateMatch {
  stem: string;
  /** End offset in the source text (after stem + mood/result suffix). */
  end: number;
  status: PredicateStatus;
  negated: boolean;
}

export interface PrefixParse {
  tokens: string[];
  predicate: PredicateMatch | null;
  complete: boolean;
  remaining: string;
}

export interface RequestFragmentParse {
  tokens: string[];
  predicate: PredicateMatch | null;
  request: boolean;
  remaining: string;
}

export interface TargetAnalysis {
  target: TargetOccurrence;
  prefix: PrefixParse;
  content: ContentSlot;
  contentCarrier: boolean;
  requestFragment: string | null;
  /** Explicit library request directly attributable to this clause/target. */
  request: boolean;
  /** Target is a valid topic carrier that can pair with a standalone request. */
  topic: boolean;
}

export interface ClauseAnalysis {
  clause: Clause;
  methodConsultation: boolean;
  adviceQuestion: boolean;
  targets: TargetAnalysis[];
  request: boolean;
  requestUsesContentCarrier: boolean;
  standaloneRequest: boolean;
  intent: ClauseIntent;
}

const POSITIVE_LEAD_TAIL_PATTERN = new RegExp(`(?:${REFERENCE_ACTION_SOURCE})\\s*$`, 'u');
const POLITE_TAIL_PATTERN =
  /(?:请问一下|请问|请一定|请帮我|请你|请您|麻烦你|麻烦|劳驾|拜托|劳烦|请|帮我|给我|让你)\s*$/u;
const NEGATOR_TAIL_PATTERN =
  /(?:不要|不用|无需|不需要|不必|不能|不可|不得|禁止|避免|拒绝|勿|不再|不想|没有|没|未|不|别)\s*$/u;
const LEADING_NEGATION_PATTERN =
  /^(?:不要|别(?!人|名|的|处)|不用|无需|不需要|不必|不能|禁止|避免|拒绝|勿|不再|不想|没有)/u;
const BARE_NEGATION_PATTERN = new RegExp(`^(?:不可|不)(?=(?:${REFERENCE_ACTION_SOURCE}))`, 'u');
const NEGATED_SUFFIX_PATTERN = new RegExp(
  `^\\s*(?:里面|里|中|内)?(?:的)?\\s*(?:没有|不要|不用|不再|无需|不|别|没|未)` +
    `(?:再|要|想|去)?\\s*(?:${REFERENCE_ACTION_SOURCE})(?:了|啦|过|起|呢)?`,
  'u'
);

const NEGATION_AFTER_STEM = /^(?:不|没|未|无|别|勿)/u;
const NON_IMPERATIVE_IMMEDIATE =
  /^(?:完事|完毕|清楚|明白|起来|完|好|遍|了|过|着|啦)/u;
const IMPERATIVE_SUFFIXES = ['一下', '一遍', '一次', '一回', '一趟', '出来', '下', '出', '到'] as const;
const NON_IMPERATIVE_AFTER_SUFFIX =
  /^(?:了|过|着|啦|不|没|未|无|完|好|清楚|遍|起来)/u;
const BARE_STATEMENT_TAIL_PATTERN = /(?:了|过|着|啦)(?:吗|么|没|没有|[？?])?\s*$/u;
const AUXILIARY_BEFORE_PREDICATE_PATTERN = /^(?:(?:进行|加以)(?:一下)?|做(?:一下)?)\s*/u;
const RESIDUAL_PRONOUN_PATTERN = /^(?:我|你|您|我们|他|她)$/u;
const PROGRESSIVE_TAIL_PATTERN = /(?:正在|正|在|已经|已)\s*$/u;
const PREFIX_RELATION_TOKENS = new Set([
  '根据', '依据', '按照', '依照', '按', '参考', '参考一下', '结合', '基于', '针对', '围绕',
  '使用', '通过', '利用', '借助', '打开', '用', '用一下', '从', '在', '把', '将', '到', '去',
  '对', '往', '跟', '给', '给我', '帮你', '帮您', '替你', '替我', '帮我', '帮我个忙', '帮忙', '帮'
]);

const INQUIRY_PREFIXES = ['有没有', '有哪些', '有什么', '有啥', '有多少'] as const;
const CONTENT_QUESTION_MARKER_PATTERN =
  /(?:哪些|什么|是什么|有什么|有没有|有啥|有多少|多少|吗|呢|[？?])/u;
const ABOUT_CARRIER_PATTERN = new RegExp(
  `^(.{1,24}?)(?:的)?(${CARRIER_NOUN_SOURCE})(.*)$`,
  'u'
);
const TOPIC_CARRIER_PATTERN = new RegExp(
  `^(.{1,24})的(${CARRIER_NOUN_SOURCE})(.*)$`,
  'u'
);
const TRAILING_PREDICATE_GUARD = /(?:免费|观看|正在|已经|曾|待会|明天|周末|不去)\s*$/u;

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

/** 单次扫描，按最长正向提醒语匹配删除，不做 split/join。 */
export function stripPositiveReminders(text: string): string {
  if (!text) return text;
  let result = '';
  for (let index = 0; index < text.length; ) {
    let matched = '';
    for (const phrase of POSITIVE_REMINDERS) {
      if (text.startsWith(phrase, index)) {
        matched = phrase;
        break;
      }
    }
    if (matched) {
      index += matched.length;
      continue;
    }
    result += text[index]!;
    index += 1;
  }
  return result;
}

/** 分句并规范化正向提醒语；保留句子编号用于同句主题分句与请求分句配对。 */
export function splitClauses(content: string): Clause[] {
  const clauses: Clause[] = [];
  let sentence = 0;
  let start = 0;
  const flush = (end: number): void => {
    const raw = content.slice(start, end).trim();
    const text = stripPositiveReminders(raw).trim();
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

/** 消费前缀语用/关系/处置槽位词元；只做锚定词元匹配，不越过词边界扫描。 */
function consumePrefixTokens(input: string): { tokens: string[]; remaining: string } {
  let remaining = input.trimStart();
  const tokens: string[] = [];
  while (remaining.length > 0) {
    let token: string | undefined;
    for (const candidate of REQUEST_PREFIX_TOKENS) {
      if (!remaining.startsWith(candidate)) continue;
      const longerPredicate = PREDICATE_STEMS.some(
        (stem) => stem.length > candidate.length && remaining.startsWith(stem)
      );
      if (longerPredicate) break;
      token = candidate;
      break;
    }
    if (!token) break;
    tokens.push(token);
    remaining = remaining.slice(token.length).trimStart();
  }
  return { tokens, remaining };
}

/** 动作谓词解析：词干 + 体/结果/语气后缀；结果补语与体标记属于谓词本身。 */
export function parsePredicate(input: string): PredicateMatch | null {
  const stem = PREDICATE_STEMS.find((candidate) => input.startsWith(candidate));
  if (!stem) return null;
  let end = stem.length;
  let rest = input.slice(end);
  const advance = (length: number): void => {
    end += length;
    rest = rest.slice(length);
  };

  if (NEGATION_AFTER_STEM.test(rest)) {
    advance(1);
    return { stem, end, status: 'non-imperative', negated: true };
  }
  const immediate = NON_IMPERATIVE_IMMEDIATE.exec(rest);
  if (immediate) {
    advance(immediate[0].length);
    return { stem, end, status: 'non-imperative', negated: false };
  }

  let consumedSuffix = false;
  if (stem.length === 1) {
    if (rest.startsWith(stem)) {
      advance(1);
      consumedSuffix = true;
    } else if (rest.startsWith(`一${stem}`)) {
      advance(2);
      consumedSuffix = true;
    }
  }
  if (!consumedSuffix) {
    for (const suffix of IMPERATIVE_SUFFIXES) {
      if (rest.startsWith(suffix)) {
        advance(suffix.length);
        consumedSuffix = true;
        break;
      }
    }
  }
  let status: PredicateStatus = 'bare';
  if (consumedSuffix) {
    const after = NON_IMPERATIVE_AFTER_SUFFIX.exec(rest);
    if (after) {
      advance(after[0].length);
      return {
        stem,
        end,
        status: 'non-imperative',
        negated: after[0] === '不' || after[0] === '没' || after[0] === '未' || after[0] === '无'
      };
    }
    status = 'imperative';
  }
  return { stem, end, status, negated: false };
}

/** 解析目标前/请求分句中的前缀：词元 + 可选动作谓词；残余只能是代词宾语（如告诉我）。 */
export function parseRequestPrefix(prefix: string): PrefixParse {
  const trimmed = prefix.trim();
  const tokenized = consumePrefixTokens(trimmed);
  const tokens = tokenized.tokens;
  let remaining = tokenized.remaining;
  if (remaining && tokens.some((token) => PREFIX_INQUIRY_TOKENS.has(token))) {
    if (remaining.startsWith('一下')) remaining = remaining.slice(2).trimStart();
    else if (remaining.startsWith('下')) remaining = remaining.slice(1).trimStart();
  }
  if (!remaining) {
    return { tokens, predicate: null, complete: true, remaining: '' };
  }
  const predicate = parsePredicate(remaining);
  if (!predicate) {
    return { tokens, predicate: null, complete: false, remaining };
  }
  const residual = remaining.slice(predicate.end).trim();
  const subjectStatement =
    predicate.status === 'bare' &&
    tokens.length > 0 &&
    tokens.every((token) => SUBJECT_PRONOUN_TOKENS.has(token) || token === '在');
  const complete =
    !subjectStatement && (residual.length === 0 || RESIDUAL_PRONOUN_PATTERN.test(residual));
  return { tokens, predicate, complete, remaining: residual };
}

/** 解析一个独立请求分句/目标后的请求片段（允许动作后的宾语文本）。 */
export function parseRequestFragment(fragment: string): RequestFragmentParse {
  let trimmed = fragment.trim();
  if (!trimmed) return { tokens: [], predicate: null, request: false, remaining: '' };
  if (AUXILIARY_BEFORE_PREDICATE_PATTERN.test(trimmed)) {
    trimmed = trimmed.replace(AUXILIARY_BEFORE_PREDICATE_PATTERN, '').trimStart();
  }
  const { tokens, remaining } = consumePrefixTokens(trimmed);
  if (!remaining) return { tokens, predicate: null, request: false, remaining: '' };
  const predicate = parsePredicate(remaining);
  if (!predicate) return { tokens, predicate: null, request: false, remaining };
  let request = predicate.status !== 'non-imperative';
  const residual = remaining.slice(predicate.end).trim();
  if (request) {
    if (
      predicate.status === 'bare' &&
      tokens.length > 0 &&
      tokens.every((token) => SUBJECT_PRONOUN_TOKENS.has(token))
    ) {
      request = false;
    } else if (BARE_STATEMENT_TAIL_PATTERN.test(residual)) {
      request = false;
    }
  }
  return { tokens, predicate, request, remaining: residual };
}

export function endsWithPositiveLead(prefix: string): boolean {
  const match = POSITIVE_LEAD_TAIL_PATTERN.exec(prefix);
  if (!match) return false;
  let before = prefix.slice(0, match.index).trimEnd();
  const polite = POLITE_TAIL_PATTERN.exec(before);
  if (polite) before = before.slice(0, polite.index).trimEnd();
  if (!before) return true;
  if (PROGRESSIVE_TAIL_PATTERN.test(before)) return false;
  return !NEGATOR_TAIL_PATTERN.test(before);
}

export function isNegatedMentionPrefix(prefix: string): boolean {
  const stripped = stripPositiveReminders(prefix).trim();
  if (!stripped) return false;
  if (endsWithPositiveLead(stripped)) return false;
  const { remaining } = consumePrefixTokens(stripped);
  if (!remaining) return false;
  return LEADING_NEGATION_PATTERN.test(remaining) || BARE_NEGATION_PATTERN.test(remaining);
}

export function hasNegatedMentionSuffix(suffix: string): boolean {
  return NEGATED_SUFFIX_PATTERN.test(suffix);
}

function hasActionBeforeTarget(text: string): boolean {
  const index = text.indexOf('资料库');
  if (index <= 0) return false;
  const prefix = parseRequestPrefix(text.slice(0, index));
  return prefix.predicate !== null && prefix.predicate.status !== 'non-imperative';
}

/**
 * 目标内容槽的结构化请求/询问判定：目标后存在真实内容载体（about/carrier/locative-noun）
 * 并伴随关系/处置前缀、后置动作请求或内容疑问时，必须优先于泛化 howto 咨询。
 * 若疑问词支配内容槽之后的部分（如「…的内容怎么复习」）或无载体修饰的方法名词短语
 * （如「关于如何检索的方法有哪些」），仍归方法咨询。
 */
function hasContentSlotRequest(text: string): boolean {
  for (const target of findTargetOccurrences(text)) {
    const prefix = parseRequestPrefix(text.slice(0, target.start));
    if (!prefix.complete || prefix.predicate?.status === 'non-imperative') continue;
    const tail = analyzeTail(text.slice(target.end), target.hasLocative);
    if (tail.slot.kind === 'none' || !tail.slot.hasCarrier) continue;
    if (tail.slot.kind === 'locative-noun' && FEATURE_METHOD_PATTERN.test(text)) continue;
    const rest = tail.slot.rest;
    const howtoGoverning =
      /^(?:怎么|如何|怎样|咋)/u.test(rest) &&
      !/(?:什么|哪些|多少)/u.test(rest) &&
      tail.slot.inquiryPrefix.length === 0;
    if (howtoGoverning) continue;
    if (tail.slot.question || tail.trailingRequest) return true;
    if (prefix.predicate) return true;
    if (rest) {
      if (parseRequestFragment(rest).request) return true;
      if (
        prefix.tokens.some((token) => PREFIX_RELATION_TOKENS.has(token)) &&
        !GENERIC_EVALUATION_SUFFIX.test(rest)
      ) {
        return true;
      }
    }
  }
  return false;
}

/**
 * 紧邻裸目标「资料库」的尾部若既不是疑问内容、也没有请求形态（祈使后缀或关系/处置前缀），
 * 则属于方法/状态咨询或属性名词短语，而不是显式查库请求。
 */
function hasNonRequestLibraryTail(text: string): boolean {
  const targets = findTargetOccurrences(text);
  if (targets.length !== 1) return false;
  const target = targets[0]!;
  const prefix = parseRequestPrefix(text.slice(0, target.start));
  if (!prefix.complete || prefix.predicate) return false;

  const rawTail = text.slice(target.end).trim();
  if (!rawTail) return false;
  const tail = analyzeTail(rawTail, target.hasLocative);
  if (tail.slot.question) return false;

  if (tail.slot.kind !== 'none') {
    const fragment = tail.slot.rest;
    if (!fragment) return false;
    const fragmentParse = parseRequestFragment(fragment);
    if (!fragmentParse.request) return true;
    return (
      fragmentParse.predicate?.status === 'bare' &&
      prefix.tokens.length === 0 &&
      fragmentParse.remaining.length === 0
    );
  }

  const fragmentParse = parseRequestFragment(rawTail);
  if (!fragmentParse.request) return true;
  if (fragmentParse.predicate?.status === 'imperative') return false;
  return (
    fragmentParse.predicate?.status === 'bare' &&
    !prefix.tokens.some((token) => PREFIX_RELATION_TOKENS.has(token))
  );
}

/** 方法/功能/状态/能力咨询按自身句式结构判定；内容载体询问优先于泛化教程。 */
export function isMethodConsultationClause(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  if (ADVICE_QUESTION_PATTERN.test(trimmed)) return true;
  if (hasContentSlotRequest(trimmed)) return false;
  if (
    (!hasActionBeforeTarget(trimmed) && LIBRARY_HOWTO_PATTERN.test(trimmed)) ||
    REVERSE_HOWTO_PATTERN.test(trimmed) ||
    GENERIC_METHOD_QUESTION_PATTERN.test(trimmed) ||
    LIBRARY_CAPABILITY_PATTERN.test(trimmed) ||
    LIBRARY_FAILURE_PATTERN.test(trimmed) ||
    LIBRARY_INTRO_PATTERN.test(trimmed) ||
    LIBRARY_EVALUATION_QUESTION_PATTERN.test(trimmed)
  ) {
    return true;
  }
  if (TARGET_CONTENT_REFERENCE_PATTERN.test(trimmed)) return false;
  if (
    GENERIC_SEARCH_HOWTO_PATTERN.test(trimmed) ||
    FEATURE_METHOD_PATTERN.test(trimmed) ||
    GENERIC_METHOD_NOUN_PATTERN.test(trimmed)
  ) {
    return true;
  }
  return hasNonRequestLibraryTail(trimmed);
}

function hasQuestionMarker(text: string): boolean {
  return CONTENT_QUESTION_MARKER_PATTERN.test(text);
}

/** 疑问标记优先于体标记；但属性评价问句（难吗/怎么样等）不属于内容询问。 */
export function isContentQuestionText(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  if (GENERIC_EVALUATION_SUFFIX.test(trimmed)) return false;
  return hasQuestionMarker(trimmed);
}

function hasContentQuestionInRest(rest: string): boolean {
  return isContentQuestionText(rest);
}

function stripAboutPrefix(text: string): string | null {
  for (const prefix of ['有关于', '关于', '有关'] as const) {
    if (text.startsWith(prefix)) return text.slice(prefix.length).trimStart();
  }
  return null;
}

interface TailAnalysis {
  slot: ContentSlot;
  trailingRequest: boolean;
  topicEligible: boolean;
}

function scanTrailingPredicate(
  tail: string
): { index: number; predicate: PredicateMatch } | null {
  for (let index = 1; index < tail.length; index += 1) {
    const before = tail.slice(0, index);
    if (TRAILING_PREDICATE_GUARD.test(before)) continue;
    const predicate = parsePredicate(tail.slice(index));
    if (!predicate) continue;
    return { index, predicate };
  }
  return null;
}

function analyzeTail(rawTail: string, hasLocative: boolean): TailAnalysis {
  const tail = rawTail.trim();
  if (!tail) {
    return {
      slot: { kind: 'none', rest: '', inquiryPrefix: '', question: false, hasCarrier: false },
      trailingRequest: false,
      topicEligible: true
    };
  }

  let inquiryPrefix = '';
  let remaining = tail;
  for (const prefix of INQUIRY_PREFIXES) {
    if (remaining.startsWith(prefix)) {
      inquiryPrefix = prefix;
      remaining = remaining.slice(prefix.length).trimStart();
      break;
    }
  }

  const aboutRemaining = stripAboutPrefix(remaining);
  if (aboutRemaining !== null) {
    const match = ABOUT_CARRIER_PATTERN.exec(aboutRemaining);
    if (match) {
      const rest = (match[3] ?? '').trim();
      const question = inquiryPrefix !== '' || hasContentQuestionInRest(rest);
      const slot: ContentSlot = { kind: 'about', rest, inquiryPrefix, question, hasCarrier: true };
      return {
        slot,
        trailingRequest: rest !== '' && parseRequestFragment(rest).request,
        topicEligible: rest === '' && !question
      };
    }
    const rest = aboutRemaining.trim();
    const question = inquiryPrefix !== '' || hasContentQuestionInRest(rest);
    const slot: ContentSlot = { kind: 'about', rest, inquiryPrefix, question, hasCarrier: false };
    return {
      slot,
      trailingRequest: rest !== '' && parseRequestFragment(rest).request,
      topicEligible: false
    };
  }

  const withoutLeadingDe = remaining.startsWith('的') ? remaining.slice(1).trimStart() : remaining;
  const carrier = CARRIER_NOUNS.find((noun) => withoutLeadingDe.startsWith(noun));
  if (carrier) {
    const rest = withoutLeadingDe.slice(carrier.length).trim();
    const question = inquiryPrefix !== '' || hasContentQuestionInRest(rest);
    const slot: ContentSlot = { kind: 'carrier', rest, inquiryPrefix, question, hasCarrier: true };
    return {
      slot,
      trailingRequest: rest !== '' && parseRequestFragment(rest).request,
      topicEligible: rest === '' && !question
    };
  }

  const topicCarrierMatch = TOPIC_CARRIER_PATTERN.exec(remaining);
  if (topicCarrierMatch && !parseRequestFragment(remaining).request) {
    const rest = (topicCarrierMatch[3] ?? '').trim();
    const question = inquiryPrefix !== '' || hasContentQuestionInRest(rest);
    const slot: ContentSlot = { kind: 'carrier', rest, inquiryPrefix, question, hasCarrier: true };
    return {
      slot,
      trailingRequest: rest !== '' && parseRequestFragment(rest).request,
      topicEligible: rest === '' && !question
    };
  }

  if (inquiryPrefix && remaining.length === 0) {
    return {
      slot: { kind: 'none', rest: '', inquiryPrefix, question: true, hasCarrier: false },
      trailingRequest: false,
      topicEligible: false
    };
  }

  if (hasLocative && tail.startsWith('的')) {
    const found = scanTrailingPredicate(tail);
    if (found && found.predicate.status === 'imperative') {
      const rest = tail.slice(found.index).trim();
      const slot: ContentSlot = {
        kind: 'locative-noun',
        rest,
        inquiryPrefix,
        question: hasQuestionMarker(rest),
        hasCarrier: true
      };
      return { slot, trailingRequest: true, topicEligible: false };
    }
    if (found && found.predicate.status === 'non-imperative') {
      const rest = tail.slice(found.index).trim();
      const slot: ContentSlot = {
        kind: 'locative-noun',
        rest,
        inquiryPrefix,
        question: false,
        hasCarrier: true
      };
      return { slot, trailingRequest: false, topicEligible: false };
    }
    if (hasQuestionMarker(tail)) {
      const slot: ContentSlot = {
        kind: 'locative-noun',
        rest: tail,
        inquiryPrefix,
        question: true,
        hasCarrier: true
      };
      return { slot, trailingRequest: false, topicEligible: false };
    }
    const slot: ContentSlot = {
      kind: 'locative-noun',
      rest: '',
      inquiryPrefix,
      question: false,
      hasCarrier: true
    };
    return { slot, trailingRequest: false, topicEligible: true };
  }

  return {
    slot: { kind: 'none', rest: tail, inquiryPrefix, question: false, hasCarrier: false },
    trailingRequest: parseRequestFragment(tail).request,
    topicEligible: false
  };
}

function findTargetOccurrences(text: string): TargetOccurrence[] {
  const targets: TargetOccurrence[] = [];
  let from = 0;
  for (;;) {
    const start = text.indexOf('资料库', from);
    if (start === -1) break;
    let end = start + '资料库'.length;
    let hasLocative = false;
    if (text.startsWith('里面', end)) {
      end += '里面'.length;
      hasLocative = true;
    } else if (text[end] === '内' && text[end + 1] === '容') {
      // 「资料库内容」中的「内」是载体名词首字，不是方位词；保持 资料库 + 内容 槽位切分。
    } else if ('里中内'.includes(text[end] ?? '')) {
      end += 1;
      hasLocative = true;
    }
    targets.push({ start, end, text: text.slice(start, end), hasLocative });
    from = end;
  }
  return targets;
}

function analyzeTarget(text: string, target: TargetOccurrence): TargetAnalysis | null {
  const prefix = parseRequestPrefix(text.slice(0, target.start));
  if (!prefix.complete) return null;
  if (prefix.predicate?.status === 'non-imperative') return null;

  const rawTail = text.slice(target.end);
  const tail = analyzeTail(rawTail, target.hasLocative);
  const contentCarrier = tail.slot.kind !== 'none';
  const requestFragment =
    tail.slot.kind === 'none' ? rawTail.trim() || null : tail.slot.rest || null;

  let requestFromPrefix = false;
  if (prefix.predicate) {
    const metaBlocked =
      SPEECH_META_STEMS.has(prefix.predicate.stem) && !contentCarrier;
    requestFromPrefix = !metaBlocked;
  } else if (prefix.tokens.some((token) => PREFIX_ACTION_TOKENS.has(token))) {
    requestFromPrefix = true;
  }

  let requestFromTail = tail.trailingRequest;
  if (requestFragment) {
    const fragmentParse = parseRequestFragment(requestFragment);
    if (!tail.trailingRequest) requestFromTail = fragmentParse.request;
    if (
      requestFromTail &&
      fragmentParse.predicate?.status === 'bare' &&
      prefix.tokens.length === 0 &&
      fragmentParse.remaining.length === 0 &&
      tail.slot.kind !== 'none'
    ) {
      // 无关系/语气前缀的单裸谓词紧贴内容载体（如「内容说明」）视为名词短语而非祈使。
      requestFromTail = false;
    }
    if (
      requestFromTail &&
      tail.slot.kind === 'none' &&
      fragmentParse.predicate?.status === 'bare' &&
      !prefix.tokens.some((token) => PREFIX_RELATION_TOKENS.has(token))
    ) {
      // 裸目标后的无后缀谓词必须处于关系/处置语境才是请求；属性/记录/结果等名词短语不是。
      requestFromTail = false;
    }
  }

  const desireRequest =
    prefix.tokens.some((token) => PREFIX_INQUIRY_TOKENS.has(token)) &&
    (contentCarrier || tail.slot.question);
  const questionRequest = tail.slot.question;
  const request = requestFromPrefix || requestFromTail || desireRequest || questionRequest;
  const topic = tail.topicEligible && !questionRequest;

  return {
    target,
    prefix,
    content: tail.slot,
    contentCarrier,
    requestFragment,
    request,
    topic
  };
}

function analyzeClause(clause: Clause): ClauseAnalysis {
  const methodConsultation = isMethodConsultationClause(clause.text);
  const adviceQuestion = ADVICE_QUESTION_PATTERN.test(clause.text);
  if (methodConsultation) {
    return {
      clause,
      methodConsultation: true,
      adviceQuestion,
      targets: [],
      request: false,
      requestUsesContentCarrier: false,
      standaloneRequest: false,
      intent: 'method-consultation'
    };
  }

  const targets: TargetAnalysis[] = [];
  for (const target of findTargetOccurrences(clause.text)) {
    const analysis = analyzeTarget(clause.text, target);
    if (analysis) targets.push(analysis);
  }
  const standaloneRequest = parseRequestFragment(clause.text).request;
  const request = targets.some((target) => target.request);
  const requestUsesContentCarrier = targets.some(
    (target) => target.request && target.contentCarrier
  );

  let intent: ClauseIntent = 'neutral';
  if (request) {
    const contentInquiry =
      targets.some((target) => target.content.question) ||
      (targets.some((target) => target.contentCarrier) &&
        !targets.some((target) => target.prefix.predicate !== null));
    intent = contentInquiry ? 'content-inquiry' : 'request';
  } else if (standaloneRequest) {
    intent = 'request';
  } else if (targets.length > 0) {
    intent = 'neutral';
  }

  return {
    clause,
    methodConsultation: false,
    adviceQuestion,
    targets,
    request,
    requestUsesContentCarrier,
    standaloneRequest,
    intent
  };
}

/**
 * 对整段用户输入执行分层判定：
 * 分句 → 意图分类 → 目标/谓词槽位解析 → 同句主题+独立请求配对 → 局部建议咨询抑制。
 */
export function analyzeClauses(content: string): ClauseAnalysis[] {
  const clauses = splitClauses(content);
  const analyses = clauses.map(analyzeClause);

  // 同句作用域消解：目标主题分句 + 独立请求分句；不做整句压制。
  for (let index = 0; index < analyses.length; index += 1) {
    const topicClause = analyses[index]!;
    if (topicClause.methodConsultation) continue;
    if (!topicClause.targets.some((target) => target.topic)) continue;
    if (topicClause.request) continue;
    for (let other = 0; other < analyses.length; other += 1) {
      if (other === index) continue;
      const requestClause = analyses[other]!;
      if (requestClause.clause.sentence !== topicClause.clause.sentence) continue;
      if (requestClause.methodConsultation || requestClause.adviceQuestion) continue;
      if (!requestClause.standaloneRequest) continue;
      topicClause.request = true;
      topicClause.requestUsesContentCarrier = topicClause.targets.some(
        (target) => target.topic && target.contentCarrier
      );
      topicClause.intent = 'request';
      break;
    }
  }

  // 建议咨询只作用于自身分句；仅当紧邻前分句是内容载体请求时抑制该内容型请求。
  for (let index = 0; index < analyses.length; index += 1) {
    const adviceClause = analyses[index]!;
    if (!adviceClause.adviceQuestion) continue;
    const previous = analyses[index - 1];
    if (
      !previous ||
      previous.clause.sentence !== adviceClause.clause.sentence ||
      !previous.request ||
      !previous.requestUsesContentCarrier
    ) {
      continue;
    }
    previous.request = false;
    previous.requestUsesContentCarrier = false;
    previous.standaloneRequest = false;
    previous.targets.forEach((target) => {
      target.request = false;
      target.topic = false;
    });
    if (previous.intent === 'request' || previous.intent === 'content-inquiry') {
      previous.intent = 'neutral';
    }
  }

  return analyses;
}
