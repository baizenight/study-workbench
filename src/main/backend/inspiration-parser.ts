import {
  DAILY_INSPIRATION_EXPLANATION_MAX_LENGTH,
  DAILY_INSPIRATION_MAX_ITEMS,
  DAILY_INSPIRATION_MIN_ITEMS,
  DAILY_INSPIRATION_TERM_MAX_LENGTH,
  type InspirationItem
} from '../../shared/inspiration';
import { InspirationError } from './inspiration-errors';

const FRAME_IS_ARRAY = 1;
const FRAME_HAS_DIRECT_OBJECT = 2;
const SMALL_ARRAY_PEEK_LIMIT = 1024;
const SMALL_FALLBACK_LIMIT = 64;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function stripCodeFence(text: string): string {
  const match = /^```[a-zA-Z0-9_-]*\s*\n?([\s\S]*?)\n?```\s*$/.exec(text);
  return match?.[1]?.trim() ?? text;
}

function tryParseJson(candidate: string): { ok: true; value: unknown } | { ok: false } {
  try {
    return { ok: true, value: JSON.parse(candidate) };
  } catch {
    return { ok: false };
  }
}

function invalidResponseError(): InspirationError {
  return new InspirationError('invalid-response', '模型返回内容不是有效的灵感格式，请重试');
}

function extractRawItems(value: unknown): unknown[] | null {
  if (Array.isArray(value)) return value;
  if (isRecord(value) && Array.isArray(value.items)) return value.items;
  return null;
}

function normalizeText(value: unknown, maxLength: number): string {
  if (typeof value !== 'string') return '';
  const normalized = value.replace(/\s+/g, ' ').trim();
  return Array.from(normalized).slice(0, maxLength).join('');
}

type NormalizedValue =
  | { ok: true; items: InspirationItem[] }
  | { ok: false; error: InspirationError };

/**
 * 将已解析的 JSON 值规范化并校验条数（3–5 条）。只有通过校验的值才是可用候选。
 */
function normalizeInspirationValue(value: unknown): NormalizedValue {
  const rawItems = extractRawItems(value);
  if (!rawItems) return { ok: false, error: invalidResponseError() };
  const seen = new Set<string>();
  const items: InspirationItem[] = [];
  for (const raw of rawItems) {
    if (!isRecord(raw)) continue;
    const term = normalizeText(raw.term, DAILY_INSPIRATION_TERM_MAX_LENGTH);
    const explanation = normalizeText(
      raw.explanation,
      DAILY_INSPIRATION_EXPLANATION_MAX_LENGTH
    );
    if (!term || !explanation) continue;
    const key = term.toLocaleLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    items.push({ term, explanation });
    if (items.length >= DAILY_INSPIRATION_MAX_ITEMS) break;
  }
  if (items.length === 0) {
    return {
      ok: false,
      error: new InspirationError('empty', '模型没有返回可用的灵感条目，请重试')
    };
  }
  if (items.length < DAILY_INSPIRATION_MIN_ITEMS) {
    return {
      ok: false,
      error: new InspirationError(
        'invalid-count',
        `模型返回的灵感不足 ${DAILY_INSPIRATION_MIN_ITEMS} 条（仅 ${items.length} 条），请重试`
      )
    };
  }
  return { ok: true, items };
}

interface ArrayCandidateScan {
  /** 扁平存储的 [start, end, ...] 数组候选区间（互不包含，按出现顺序）。 */
  spans: number[];
  /** 无对象元素的小数组候选（用于保留空/非法条数的可读错误），数量有界。 */
  smallFallbackSpans: number[];
}

/**
 * 单遍线性扫描文本中的 JSON 数组候选：
 * - 只记录平衡闭合的数组，感知字符串与转义；说明文字里的未闭合括号不会阻断后续候选。
 * - 含直接对象元素的数组会替换掉其内部已记录的嵌套候选，避免嵌套输入上反复解析大片段；
 *   被未闭合括号包裹、或位于对象内部的数组仍作为独立候选保留。
 * - 无直接对象元素的小数组（如 `[]`）有限记录若干，仅用于无可解析候选时给出可读错误；
 *   不会为每个括号起点重新扫描或重复解析同一文本。
 */
function scanArrayCandidates(source: string): ArrayCandidateScan {
  const length = source.length;
  const starts = new Int32Array(length);
  const spanFloors = new Int32Array(length);
  const flags = new Uint8Array(length);
  const spans: number[] = [];
  const smallFallbackSpans: number[] = [];
  let depth = 0;
  let inString = false;
  let escaped = false;

  for (let index = 0; index < length; index += 1) {
    const code = source.charCodeAt(index);
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (code === 92) {
        escaped = true;
      } else if (code === 34) {
        inString = false;
      }
      continue;
    }
    if (code === 34) {
      if (depth > 0) inString = true;
      continue;
    }
    if (code === 91 || code === 123) {
      if (depth > 0) {
        const parent = depth - 1;
        const parentFlags = flags[parent] ?? 0;
        if (code === 123 && (parentFlags & FRAME_IS_ARRAY) !== 0) {
          flags[parent] = parentFlags | FRAME_HAS_DIRECT_OBJECT;
        }
      }
      starts[depth] = index;
      spanFloors[depth] = spans.length;
      flags[depth] = code === 91 ? FRAME_IS_ARRAY : 0;
      depth += 1;
      continue;
    }
    if (code === 93 || code === 125) {
      if (depth === 0) continue;
      const top = depth - 1;
      const frameFlags = flags[top] ?? 0;
      const isArrayFrame = (frameFlags & FRAME_IS_ARRAY) !== 0;
      if (isArrayFrame !== (code === 93)) continue;
      const start = starts[top] ?? 0;
      const floor = spanFloors[top] ?? 0;
      depth = top;
      if (!isArrayFrame) continue;
      if ((frameFlags & FRAME_HAS_DIRECT_OBJECT) !== 0) {
        spans.length = floor;
        spans.push(start, index + 1);
      } else if (index + 1 - start <= SMALL_ARRAY_PEEK_LIMIT) {
        if (smallFallbackSpans.length < SMALL_FALLBACK_LIMIT * 2) {
          smallFallbackSpans.push(start, index + 1);
        }
      }
    }
  }
  return { spans, smallFallbackSpans };
}

function parseCandidateSpan(
  source: string,
  start: number,
  end: number
): NormalizedValue | null {
  const parsed = tryParseJson(source.slice(start, end));
  if (!parsed.ok) return null;
  return normalizeInspirationValue(parsed.value);
}

function parseCandidateSpans(scan: ArrayCandidateScan, source: string): InspirationItem[] {
  let lastError: InspirationError | null = null;
  const trySpans = (spans: number[]): InspirationItem[] | null => {
    for (let index = 0; index + 1 < spans.length; index += 2) {
      const start = spans[index];
      const end = spans[index + 1];
      if (start === undefined || end === undefined) continue;
      const normalized = parseCandidateSpan(source, start, end);
      if (!normalized) continue;
      if (normalized.ok) return normalized.items;
      lastError = normalized.error;
    }
    return null;
  };
  const fromArrays = trySpans(scan.spans);
  if (fromArrays) return fromArrays;
  if (!lastError) {
    const fromSmallFallback = trySpans(scan.smallFallbackSpans);
    if (fromSmallFallback) return fromSmallFallback;
  }
  if (lastError) throw lastError;
  throw invalidResponseError();
}

/**
 * 解析模型返回的灵感文本：支持 JSON 数组（或 { items: [...] }）与 Markdown 代码围栏，
 * 过滤空字段、去重并截断到最大条数；不足 3 条或格式非法时抛出可读错误。
 * 前后说明文字中的合法但无用 JSON（如 `[]`、`[1,2]`、`{"items":[]}` 或仅 1–2 条结果）
 * 会先经过规范化与条数校验，不满足时继续尝试后续候选。
 */
export function parseInspirationItems(text: string): InspirationItem[] {
  const trimmed = text.replace(/^\uFEFF/, '').trim();
  if (!trimmed) {
    throw new InspirationError('empty', '模型没有返回灵感内容，请重试');
  }
  const unfenced = stripCodeFence(trimmed);
  const direct = tryParseJson(unfenced);
  if (direct.ok) {
    const normalized = normalizeInspirationValue(direct.value);
    if (normalized.ok) return normalized.items;
    throw normalized.error;
  }
  return parseCandidateSpans(scanArrayCandidates(unfenced), unfenced);
}
