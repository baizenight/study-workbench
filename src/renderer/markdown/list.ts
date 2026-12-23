import { parseInline } from './inline';
import {
  MARKDOWN_LIMITS,
  MARKDOWN_LIMIT_NOTICES,
  consumeNode,
  markNoticeShown,
  recordDegradation,
  type ParseContext
} from './limits';
import { isBlank, leadingIndent } from './text';
import type { MarkdownBlockNode, MarkdownListItem } from './types';

export interface ListMarker {
  indent: number;
  ordered: boolean;
  orderNumber: number;
  content: string;
}

export function matchListMarker(line: string): ListMarker | null {
  const match = /^([ \t]*)([-+*]|\d+[.)])[ \t]+(.*)$/.exec(line);
  if (!match) return null;
  const marker = match[2]!;
  const ordered = /\d/.test(marker);
  const parsed = ordered ? Number.parseInt(marker, 10) : 1;
  return {
    indent: leadingIndent(match[1]!),
    ordered,
    orderNumber: Number.isFinite(parsed) ? parsed : 1,
    content: (match[3] ?? '').trim()
  };
}

interface ListItemData {
  contentLines: string[];
  nested: MarkdownBlockNode[];
}

export interface ParsedList {
  node: MarkdownBlockNode;
  nextIndex: number;
}

function skipNestedTail(lines: string[], from: number, baseIndent: number): number {
  let index = from + 1;
  while (index < lines.length) {
    const line = lines[index]!;
    if (isBlank(line)) {
      let lookahead = index + 1;
      while (lookahead < lines.length && isBlank(lines[lookahead]!)) lookahead += 1;
      if (lookahead >= lines.length) return lookahead;
      const nextMarker = matchListMarker(lines[lookahead]!);
      const nextIndent = leadingIndent(lines[lookahead]!);
      const nestedNext = nextMarker ? nextMarker.indent > baseIndent : nextIndent > baseIndent;
      if (nestedNext) {
        index = lookahead;
        continue;
      }
      return index;
    }
    const marker = matchListMarker(line);
    if (marker) {
      if (marker.indent > baseIndent) {
        index += 1;
        continue;
      }
      return index;
    }
    if (leadingIndent(line) > baseIndent) {
      index += 1;
      continue;
    }
    return index;
  }
  return index;
}

export function parseList(
  lines: string[],
  startIndex: number,
  ctx: ParseContext,
  depth: number
): ParsedList | null {
  const first = matchListMarker(lines[startIndex] ?? '');
  if (!first) return null;
  if (!consumeNode(ctx)) return null;

  const baseIndent = first.indent;
  const ordered = first.ordered;
  const startNumber = first.orderNumber;
  const items: ListItemData[] = [];
  let current: ListItemData | null = null;
  let index = startIndex;

  while (index < lines.length) {
    if (ctx.nodeLimitReached) break;
    const line = lines[index]!;

    if (isBlank(line)) {
      let lookahead = index + 1;
      while (lookahead < lines.length && isBlank(lines[lookahead]!)) lookahead += 1;
      if (lookahead >= lines.length) break;
      const nextLine = lines[lookahead]!;
      const nextMarker = matchListMarker(nextLine);
      const nextIndent = leadingIndent(nextLine);
      if (
        (nextMarker !== null && nextMarker.indent >= baseIndent) ||
        (nextMarker === null && nextIndent > baseIndent)
      ) {
        index = lookahead;
        continue;
      }
      break;
    }

    const marker = matchListMarker(line);
    if (marker) {
      if (marker.indent < baseIndent) break;
      if (marker.indent > baseIndent) {
        if (!current) break;
        if (depth + 1 >= MARKDOWN_LIMITS.maxBlockDepth) {
          const message = MARKDOWN_LIMIT_NOTICES.blockDepth;
          recordDegradation(ctx, message);
          if (consumeNode(ctx)) {
            current.nested.push({ type: 'notice', message });
            markNoticeShown(ctx, message);
          }
          index = skipNestedTail(lines, index, baseIndent);
          continue;
        }
        const nested = parseList(lines, index, ctx, depth + 1);
        if (!nested) {
          index += 1;
          continue;
        }
        current.nested.push(nested.node);
        index = nested.nextIndex;
        continue;
      }
      if (marker.ordered !== ordered) break;
      if (!consumeNode(ctx)) break;
      current = { contentLines: [marker.content], nested: [] };
      items.push(current);
      index += 1;
      continue;
    }

    const indent = leadingIndent(line);
    if (current && indent > baseIndent) {
      current.contentLines.push(line.trim());
      index += 1;
      continue;
    }
    break;
  }

  if (items.length === 0) return null;

  const listItems: MarkdownListItem[] = items.map((item) => ({
    children: parseInline(item.contentLines.join(' '), ctx, 0, 0),
    nested: item.nested
  }));

  const node: MarkdownBlockNode = ordered
    ? { type: 'list', ordered: true, start: startNumber, items: listItems }
    : { type: 'list', ordered: false, start: 1, items: listItems };
  return { node, nextIndex: index };
}
