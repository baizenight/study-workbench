import { parseInline } from './inline';
import {
  MARKDOWN_LIMITS,
  MARKDOWN_LIMIT_NOTICES,
  consumeNode,
  markNoticeShown,
  recordDegradation,
  spendScan,
  type ParseContext
} from './limits';
import { matchListMarker, parseList } from './list';
import { isTableStart, parseTable } from './table';
import { isBlank } from './text';
import type { MarkdownBlockNode, MarkdownHeadingLevel } from './types';

interface FenceOpen {
  marker: string;
  length: number;
  language: string;
}

interface MathBlockMatch {
  expr: string;
  nextIndex: number;
}

interface HeadingMatch {
  level: MarkdownHeadingLevel;
  text: string;
}

function matchHeading(line: string): HeadingMatch | null {
  const match = /^ {0,3}(#{1,6})(?:[ \t]+(.*?))?[ \t]*$/.exec(line);
  if (!match) return null;
  const hashes = match[1]!;
  const text = (match[2] ?? '').replace(/[ \t]+#+[ \t]*$/, '').trim();
  return { level: hashes.length as MarkdownHeadingLevel, text };
}

function isHorizontalRule(line: string): boolean {
  const trimmed = line.trim();
  return (
    /^(?:\*[ \t]*){3,}$/.test(trimmed) ||
    /^(?:-[ \t]*){3,}$/.test(trimmed) ||
    /^(?:_[ \t]*){3,}$/.test(trimmed)
  );
}

function matchFenceOpen(line: string): FenceOpen | null {
  const match = /^ {0,3}(`{3,}|~{3,})[ \t]*(.*)$/.exec(line);
  if (!match) return null;
  const fence = match[1]!;
  const info = (match[2] ?? '').trim();
  const firstToken = info.split(/\s+/)[0] ?? '';
  const language = /^[A-Za-z0-9_+-]+$/.test(firstToken) ? firstToken : '';
  return { marker: fence[0]!, length: fence.length, language };
}

function isFenceClose(line: string, marker: string, length: number): boolean {
  const match = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(line);
  if (!match) return false;
  const fence = match[1]!;
  return fence[0] === marker && fence.length >= length;
}

function matchMathBlock(
  lines: string[],
  startIndex: number,
  ctx: ParseContext
): MathBlockMatch | null {
  const trimmed = (lines[startIndex] ?? '').trim();
  if (!trimmed.startsWith('$$')) return null;

  if (trimmed === '$$') {
    const collected: string[] = [];
    let index = startIndex + 1;
    while (index < lines.length) {
      if (!spendScan(ctx)) return null;
      const current = lines[index]!.trim();
      if (current === '$$') {
        const expr = collected.join('\n').trim();
        return expr.length > 0 ? { expr, nextIndex: index + 1 } : null;
      }
      collected.push(lines[index]!);
      index += 1;
    }
    return null;
  }

  const afterOpening = trimmed.slice(2);
  const closeOnSameLine = afterOpening.indexOf('$$');
  if (closeOnSameLine !== -1) {
    const expr = afterOpening.slice(0, closeOnSameLine).trim();
    return expr.length > 0 ? { expr, nextIndex: startIndex + 1 } : null;
  }

  const collected: string[] = [afterOpening.trim()];
  let index = startIndex + 1;
  while (index < lines.length) {
    if (!spendScan(ctx)) return null;
    const current = lines[index]!.trim();
    if (current === '$$') {
      const expr = collected.join('\n').trim();
      return expr.length > 0 ? { expr, nextIndex: index + 1 } : null;
    }
    if (current.endsWith('$$')) {
      collected.push(current.slice(0, -2).trim());
      const expr = collected.join('\n').trim();
      return expr.length > 0 ? { expr, nextIndex: index + 1 } : null;
    }
    collected.push(lines[index]!);
    index += 1;
  }
  return null;
}

function isBlockStart(lines: string[], index: number): boolean {
  const line = lines[index];
  if (line === undefined || isBlank(line)) return false;
  if (matchFenceOpen(line)) return true;
  if (line.trim().startsWith('$$')) return true;
  if (matchHeading(line)) return true;
  if (isHorizontalRule(line)) return true;
  if (/^ {0,3}>/.test(line)) return true;
  if (matchListMarker(line)) return true;
  if (isTableStart(lines, index)) return true;
  return false;
}

function pushNotice(
  ctx: ParseContext,
  nodes: MarkdownBlockNode[],
  message: string
): boolean {
  recordDegradation(ctx, message);
  if (!consumeNode(ctx)) return false;
  markNoticeShown(ctx, message);
  nodes.push({ type: 'notice', message });
  return true;
}

export function parseBlocks(
  lines: string[],
  ctx: ParseContext,
  depth = 0
): MarkdownBlockNode[] {
  const nodes: MarkdownBlockNode[] = [];
  let index = 0;

  while (index < lines.length) {
    if (ctx.nodeLimitReached) break;
    const line = lines[index]!;

    if (isBlank(line)) {
      index += 1;
      continue;
    }

    const fence = matchFenceOpen(line);
    if (fence) {
      const codeLines: string[] = [];
      index += 1;
      while (index < lines.length && !isFenceClose(lines[index]!, fence.marker, fence.length)) {
        codeLines.push(lines[index]!);
        index += 1;
      }
      if (index < lines.length) index += 1;
      if (!consumeNode(ctx)) break;
      nodes.push({ type: 'code', language: fence.language, value: codeLines.join('\n') });
      continue;
    }

    const mathBlock = matchMathBlock(lines, index, ctx);
    if (mathBlock) {
      if (!consumeNode(ctx)) break;
      nodes.push({ type: 'math', value: mathBlock.expr });
      index = mathBlock.nextIndex;
      continue;
    }

    const heading = matchHeading(line);
    if (heading) {
      if (!consumeNode(ctx)) break;
      const children = parseInline(heading.text, ctx, 0, 0);
      nodes.push({ type: 'heading', level: heading.level, children });
      index += 1;
      continue;
    }

    if (isHorizontalRule(line)) {
      if (!consumeNode(ctx)) break;
      nodes.push({ type: 'hr' });
      index += 1;
      continue;
    }

    if (/^ {0,3}>/.test(line)) {
      const quoteLines: string[] = [];
      while (index < lines.length && /^ {0,3}>/.test(lines[index]!)) {
        quoteLines.push(lines[index]!.replace(/^ {0,3}> ?/, ''));
        index += 1;
      }
      if (depth >= MARKDOWN_LIMITS.maxBlockDepth) {
        if (!pushNotice(ctx, nodes, MARKDOWN_LIMIT_NOTICES.blockDepth)) break;
        continue;
      }
      if (!consumeNode(ctx)) break;
      const children = parseBlocks(quoteLines, ctx, depth + 1);
      nodes.push({ type: 'blockquote', children });
      continue;
    }

    if (isTableStart(lines, index)) {
      const table = parseTable(lines, index, ctx);
      if (table) {
        nodes.push(table.block);
        index = table.nextIndex;
        continue;
      }
      if (ctx.nodeLimitReached) break;
    }

    if (matchListMarker(line)) {
      const list = parseList(lines, index, ctx, depth);
      if (list) {
        nodes.push(list.node);
        index = list.nextIndex;
        continue;
      }
      if (ctx.nodeLimitReached) break;
    }

    const paragraphLines = [line.trim()];
    index += 1;
    while (index < lines.length) {
      const nextLine = lines[index]!;
      if (isBlank(nextLine)) break;
      if (isBlockStart(lines, index)) break;
      paragraphLines.push(nextLine.trim());
      index += 1;
    }
    if (!consumeNode(ctx)) break;
    const children = parseInline(paragraphLines.join(' '), ctx, 0, 0);
    nodes.push({ type: 'paragraph', children });
  }

  return nodes;
}
