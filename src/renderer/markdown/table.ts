import { parseInline } from './inline';
import { consumeNode, type ParseContext } from './limits';
import { isBlank } from './text';
import type { MarkdownBlockNode, MarkdownInlineNode, TableAlignment } from './types';

export function splitTableRow(line: string): string[] {
  let trimmed = line.trim();
  if (trimmed.startsWith('|')) trimmed = trimmed.slice(1);
  if (trimmed.endsWith('|') && !trimmed.endsWith('\\|')) trimmed = trimmed.slice(0, -1);
  const cells: string[] = [];
  let current = '';
  for (let index = 0; index < trimmed.length; index += 1) {
    const char = trimmed[index]!;
    if (char === '\\' && trimmed[index + 1] === '|') {
      current += '|';
      index += 1;
      continue;
    }
    if (char === '|') {
      cells.push(current.trim());
      current = '';
      continue;
    }
    current += char;
  }
  cells.push(current.trim());
  return cells;
}

export function parseTableDelimiter(line: string): TableAlignment[] | null {
  const trimmed = line.trim();
  if (!trimmed.includes('|')) return null;
  if (!trimmed.includes('-')) return null;
  const cells = splitTableRow(trimmed);
  const alignments: TableAlignment[] = [];
  for (const cell of cells) {
    if (!/^:?-+:?$/.test(cell)) return null;
    const left = cell.startsWith(':');
    const right = cell.endsWith(':');
    alignments.push(left && right ? 'center' : right ? 'right' : left ? 'left' : null);
  }
  return alignments;
}

export function isTableStart(lines: string[], index: number): boolean {
  const headerLine = lines[index];
  if (headerLine === undefined || !headerLine.includes('|')) return false;
  const delimiterLine = lines[index + 1];
  if (delimiterLine === undefined) return false;
  const alignments = parseTableDelimiter(delimiterLine);
  if (!alignments) return false;
  return splitTableRow(headerLine).length === alignments.length;
}

export interface ParsedTable {
  block: MarkdownBlockNode;
  nextIndex: number;
}

export function parseTable(
  lines: string[],
  startIndex: number,
  ctx: ParseContext
): ParsedTable | null {
  if (!isTableStart(lines, startIndex)) return null;
  if (!consumeNode(ctx)) return null;

  const headerCells = splitTableRow(lines[startIndex]!);
  const alignments = parseTableDelimiter(lines[startIndex + 1]!) ?? [];
  const header: MarkdownInlineNode[][] = [];
  for (const cell of headerCells) {
    if (!consumeNode(ctx)) break;
    header.push(parseInline(cell, ctx, 0, 0));
  }
  const rows: MarkdownInlineNode[][][] = [];
  let index = startIndex + 2;

  while (index < lines.length && header.length > 0) {
    if (ctx.nodeLimitReached) break;
    const rowLine = lines[index]!;
    if (isBlank(rowLine) || !rowLine.includes('|')) break;
    const cells = splitTableRow(rowLine);
    const row: MarkdownInlineNode[][] = [];
    let complete = true;
    for (let cellIndex = 0; cellIndex < header.length; cellIndex += 1) {
      if (!consumeNode(ctx)) {
        complete = false;
        break;
      }
      row.push(parseInline(cells[cellIndex] ?? '', ctx, 0, 0));
    }
    if (!complete) break;
    rows.push(row);
    index += 1;
  }

  return {
    block: { type: 'table', alignments, header, rows },
    nextIndex: index
  };
}
