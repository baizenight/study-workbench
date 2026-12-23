import {
  MARKDOWN_LIMITS,
  MARKDOWN_LIMIT_NOTICES,
  consumeNode,
  recordDegradation,
  spendScan,
  type ParseContext
} from './limits';
import type { MarkdownInlineNode } from './types';

interface BracketTarget {
  label: string;
  url: string;
  endIndex: number;
}

interface MathInlineMatch {
  expr: string;
  endIndex: number;
}

const HTML_TAG_PATTERN = /^<\/?[A-Za-z][A-Za-z0-9-]*(?:\s+[^<>]*?)?\s*\/?>/;
const HTML_COMMENT_PATTERN = /^<!--[\s\S]*?-->/;
const ESCAPABLE_CHARS = '\\`*_{}[]()#+-.!$|<>~';
const HTML_SNIPPET_LIMIT = 4096;

export function isDangerousUrl(url: string): boolean {
  const compact = url.replace(/[\u0000-\u0020\u007f]+/g, '').toLowerCase();
  return /^(?:javascript|vbscript|data|file):/.test(compact);
}

function findClosingBackticks(
  text: string,
  from: number,
  runLength: number,
  ctx: ParseContext
): number {
  let index = from;
  while (index < text.length) {
    if (!spendScan(ctx)) return -1;
    if (text[index] === '`') {
      let count = 1;
      while (text[index + count] === '`') count += 1;
      if (count === runLength) return index;
      index += count;
      continue;
    }
    index += 1;
  }
  return -1;
}

function findInlineMathClose(text: string, from: number, ctx: ParseContext): number {
  let index = from;
  while (index < text.length) {
    if (!spendScan(ctx)) return -1;
    const char = text[index]!;
    if (char === '\\') {
      index += 2;
      continue;
    }
    if (char === '$') {
      if (text[index - 1] === '$' || text[index + 1] === '$') {
        index += 1;
        continue;
      }
      return index;
    }
    index += 1;
  }
  return -1;
}

function findClosingMarker(
  text: string,
  from: number,
  marker: string,
  ctx: ParseContext
): number {
  let index = from;
  while (index < text.length - 1) {
    if (!spendScan(ctx)) return -1;
    if (text[index] === '\\') {
      index += 2;
      continue;
    }
    if (text[index] === marker[0] && text[index + 1] === marker[1]) return index;
    index += 1;
  }
  return -1;
}

function findClosingSingleMarker(
  text: string,
  from: number,
  marker: string,
  ctx: ParseContext
): number {
  let index = from;
  while (index < text.length) {
    if (!spendScan(ctx)) return -1;
    const char = text[index]!;
    if (char === '\\') {
      index += 2;
      continue;
    }
    if (char === marker) {
      if (text[index + 1] === marker || text[index - 1] === marker) {
        index += 1;
        continue;
      }
      return index;
    }
    index += 1;
  }
  return -1;
}

/** 解析 `[label](url)`，从 `start` 指向的 `[` 开始；括号可嵌套并支持反斜杠转义。 */
function parseBracketedTarget(
  text: string,
  start: number,
  ctx: ParseContext
): BracketTarget | null {
  if (text[start] !== '[') return null;
  let depth = 1;
  let index = start + 1;
  let label = '';
  while (index < text.length) {
    if (!spendScan(ctx)) return null;
    const char = text[index]!;
    if (char === '\\' && index + 1 < text.length) {
      label += char + text[index + 1];
      index += 2;
      continue;
    }
    if (char === '[') {
      depth += 1;
      label += char;
      index += 1;
      continue;
    }
    if (char === ']') {
      depth -= 1;
      if (depth === 0) break;
      label += char;
      index += 1;
      continue;
    }
    label += char;
    index += 1;
  }
  if (depth !== 0 || text[index] !== ']') return null;
  const afterLabel = index + 1;
  if (text[afterLabel] !== '(') return null;

  let parenDepth = 1;
  let cursor = afterLabel + 1;
  let url = '';
  while (cursor < text.length) {
    if (!spendScan(ctx)) return null;
    const char = text[cursor]!;
    if (char === '\\' && cursor + 1 < text.length) {
      url += char + text[cursor + 1];
      cursor += 2;
      continue;
    }
    if (char === '(') {
      parenDepth += 1;
      url += char;
      cursor += 1;
      continue;
    }
    if (char === ')') {
      parenDepth -= 1;
      if (parenDepth === 0) {
        return { label, url, endIndex: cursor + 1 };
      }
      url += char;
      cursor += 1;
      continue;
    }
    url += char;
    cursor += 1;
  }
  return null;
}

function parseDollarMath(
  text: string,
  start: number,
  ctx: ParseContext
): MathInlineMatch | null {
  if (text[start] !== '$') return null;
  if (text[start + 1] === '$') {
    const end = text.indexOf('$$', start + 2);
    if (end === -1) return null;
    const expr = text.slice(start + 2, end).trim();
    if (expr.length === 0) return null;
    return { expr, endIndex: end + 2 };
  }
  const end = findInlineMathClose(text, start + 1, ctx);
  if (end === -1) return null;
  const expr = text.slice(start + 1, end);
  if (expr.trim().length === 0) return null;
  return { expr, endIndex: end + 1 };
}

/**
 * 将行内 Markdown 解析为 AST。
 * 所有文本由渲染层交给 React 转义；不生成 img/a 或任何带 href/src/style 的元素。
 */
export function parseInline(
  text: string,
  ctx: ParseContext,
  depth = 0,
  linkDepth = 0
): MarkdownInlineNode[] {
  const nodes: MarkdownInlineNode[] = [];
  if (text.length === 0 || ctx.nodeLimitReached) return nodes;

  if (depth >= MARKDOWN_LIMITS.maxInlineDepth) {
    recordDegradation(ctx, MARKDOWN_LIMIT_NOTICES.inlineDepth);
    if (consumeNode(ctx)) {
      nodes.push({ type: 'text', value: text });
    }
    return nodes;
  }

  let buffer = '';
  let index = 0;

  const appendText = (value: string): void => {
    if (value.length > 0) buffer += value;
  };
  const flushText = (): boolean => {
    if (buffer.length === 0) return true;
    const value = buffer;
    buffer = '';
    if (!consumeNode(ctx)) return false;
    nodes.push({ type: 'text', value });
    return true;
  };
  const pushNode = (build: () => MarkdownInlineNode): boolean => {
    if (!flushText()) return false;
    if (!consumeNode(ctx)) return false;
    nodes.push(build());
    return true;
  };

  while (index < text.length) {
    if (ctx.nodeLimitReached) break;
    if (ctx.scanLimitReached) {
      appendText(text.slice(index));
      index = text.length;
      break;
    }
    const char = text[index]!;

    if (char === '\\' && index + 1 < text.length) {
      const nextChar = text[index + 1]!;
      if (ESCAPABLE_CHARS.includes(nextChar)) {
        appendText(nextChar);
        index += 2;
        continue;
      }
    }

    // 原始 HTML 片段仅作为纯文本保留，不创建真实 DOM 元素。
    if (char === '<') {
      const rest = text.slice(index, index + HTML_SNIPPET_LIMIT);
      const commentMatch = HTML_COMMENT_PATTERN.exec(rest);
      if (commentMatch) {
        appendText(commentMatch[0]);
        index += commentMatch[0].length;
        continue;
      }
      const tagMatch = HTML_TAG_PATTERN.exec(rest);
      if (tagMatch) {
        appendText(tagMatch[0]);
        index += tagMatch[0].length;
        continue;
      }
    }

    if (char === '`') {
      let runLength = 1;
      while (text[index + runLength] === '`') runLength += 1;
      const close = findClosingBackticks(text, index + runLength, runLength, ctx);
      if (close !== -1) {
        const content = text.slice(index + runLength, close);
        if (!pushNode(() => ({ type: 'code', value: content }))) break;
        index = close + runLength;
        continue;
      }
      appendText(text.slice(index, index + runLength));
      index += runLength;
      continue;
    }

    if (char === '!' && text[index + 1] === '[') {
      const target = parseBracketedTarget(text, index + 1, ctx);
      if (target) {
        const alt = target.label.trim();
        if (!pushNode(() => ({ type: 'image', alt }))) break;
        index = target.endIndex;
        continue;
      }
    }

    if (char === '[') {
      if (linkDepth >= MARKDOWN_LIMITS.maxLinkDepth) {
        recordDegradation(ctx, MARKDOWN_LIMIT_NOTICES.linkDepth);
        appendText(text.slice(index));
        index = text.length;
        break;
      }
      const target = parseBracketedTarget(text, index, ctx);
      if (target) {
        const safeUrl = isDangerousUrl(target.url.trim()) ? '' : target.url.trim();
        if (
          !pushNode(() => ({
            type: 'link',
            children: parseInline(target.label, ctx, depth + 1, linkDepth + 1),
            url: safeUrl
          }))
        ) {
          break;
        }
        index = target.endIndex;
        continue;
      }
    }

    if (char === '$') {
      const math = parseDollarMath(text, index, ctx);
      if (math) {
        const expr = math.expr;
        if (!pushNode(() => ({ type: 'math', value: expr }))) break;
        index = math.endIndex;
        continue;
      }
    }

    if (
      (char === '*' && text[index + 1] === '*') ||
      (char === '_' && text[index + 1] === '_')
    ) {
      const marker = char + char;
      const close = findClosingMarker(text, index + 2, marker, ctx);
      if (close !== -1 && close > index + 2) {
        const inner = text.slice(index + 2, close);
        if (
          !pushNode(() => ({
            type: 'strong',
            children: parseInline(inner, ctx, depth + 1, linkDepth)
          }))
        ) {
          break;
        }
        index = close + 2;
        continue;
      }
    }

    if (char === '*' || char === '_') {
      const previous = index > 0 ? text[index - 1]! : '';
      const nextChar = text[index + 1] ?? '';
      const boundaryOk =
        char === '*' || (!/[A-Za-z0-9]/.test(previous) && !/[A-Za-z0-9]/.test(nextChar));
      if (boundaryOk) {
        const close = findClosingSingleMarker(text, index + 1, char, ctx);
        if (close !== -1 && close > index + 1) {
          const inner = text.slice(index + 1, close);
          if (
            !pushNode(() => ({
              type: 'em',
              children: parseInline(inner, ctx, depth + 1, linkDepth)
            }))
          ) {
            break;
          }
          index = close + 1;
          continue;
        }
      }
    }

    appendText(char);
    index += 1;
  }

  flushText();
  return nodes;
}
