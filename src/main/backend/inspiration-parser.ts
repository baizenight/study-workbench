import {
  DAILY_INSPIRATION_EXPLANATION_MAX_LENGTH,
  DAILY_INSPIRATION_MAX_ITEMS,
  DAILY_INSPIRATION_MIN_ITEMS,
  DAILY_INSPIRATION_TERM_MAX_LENGTH,
  type InspirationItem
} from '../../shared/inspiration';
import { InspirationError } from './inspiration-errors';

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

function parseModelJson(text: string): unknown {
  const trimmed = text.replace(/^\uFEFF/, '').trim();
  if (!trimmed) {
    throw new InspirationError('empty', '模型没有返回灵感内容，请重试');
  }
  const candidates: string[] = [trimmed];
  const unfenced = stripCodeFence(trimmed);
  if (unfenced !== trimmed) candidates.push(unfenced);
  for (const candidate of candidates) {
    const parsed = tryParseJson(candidate);
    if (!parsed.ok) continue;
    if (hasInspirationShape(parsed.value)) return parsed.value;
    throw new InspirationError('invalid-response', '模型返回内容不是有效的灵感格式，请重试');
  }
  // 兼容模型在 JSON 前后附带说明文字的情况：按括号配对提取片段，跳过说明文字里的方括号。
  const sources = [unfenced, trimmed];
  for (const source of sources) {
    for (let start = 0; start < source.length; start += 1) {
      const character = source[start];
      if (character !== '[' && character !== '{') continue;
      const segment = extractBalancedJson(source, start);
      if (!segment) continue;
      const parsed = tryParseJson(segment);
      if (parsed.ok && hasInspirationShape(parsed.value)) return parsed.value;
    }
  }
  throw new InspirationError('invalid-response', '模型返回内容不是有效的灵感格式，请重试');
}

function hasInspirationShape(value: unknown): boolean {
  return Array.isArray(value) || (isRecord(value) && Array.isArray(value.items));
}

/** 从 start 处的 [ 或 { 起提取括号配对且字符串感知的 JSON 片段。 */
function extractBalancedJson(source: string, start: number): string | null {
  const stack: string[] = [];
  let inString = false;
  let escaped = false;
  for (let index = start; index < source.length; index += 1) {
    const character = source[index];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (character === '\\') {
        escaped = true;
      } else if (character === '"') {
        inString = false;
      }
      continue;
    }
    if (character === '"') {
      inString = true;
    } else if (character === '[') {
      stack.push(']');
    } else if (character === '{') {
      stack.push('}');
    } else if (character === ']' || character === '}') {
      if (stack.pop() !== character) return null;
      if (stack.length === 0) return source.slice(start, index + 1);
    }
  }
  return null;
}

function extractRawItems(value: unknown): unknown[] {
  if (Array.isArray(value)) return value;
  if (isRecord(value) && Array.isArray(value.items)) return value.items;
  throw new InspirationError('invalid-response', '模型返回内容不是有效的灵感格式，请重试');
}

function normalizeText(value: unknown, maxLength: number): string {
  if (typeof value !== 'string') return '';
  const normalized = value.replace(/\s+/g, ' ').trim();
  return Array.from(normalized).slice(0, maxLength).join('');
}

/**
 * 解析模型返回的灵感文本：支持 JSON 数组（或 { items: [...] }）与 Markdown 代码围栏，
 * 过滤空字段、去重并截断到最大条数；不足 3 条或格式非法时抛出可读错误。
 */
export function parseInspirationItems(text: string): InspirationItem[] {
  const rawItems = extractRawItems(parseModelJson(text));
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
    throw new InspirationError('empty', '模型没有返回可用的灵感条目，请重试');
  }
  if (items.length < DAILY_INSPIRATION_MIN_ITEMS) {
    throw new InspirationError(
      'invalid-count',
      `模型返回的灵感不足 ${DAILY_INSPIRATION_MIN_ITEMS} 条（仅 ${items.length} 条），请重试`
    );
  }
  return items;
}
