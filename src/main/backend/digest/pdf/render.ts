import { DigestResourceLimitError } from '../errors';
import { renderMarkdownTable } from '../table';
import type { PdfImageLocator } from './image-extract';
import { PDF_LIMITS, type PdfBudget } from './limits';
import type { PdfLine } from './text-extract';

export interface PdfPageRenderData {
  readonly lines: readonly PdfLine[];
  readonly images: readonly PdfImageLocator[];
}

const MAX_FORMULA_LINE_LENGTH = 120;
const MATH_INDICATOR_REGEX = /[=≈≤≥∑∫√^_≠±×÷∞π∂∈∝]/u;
const CJK_REGEX = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/u;

function roundHalf(value: number): number {
  return Math.round(value * 2) / 2;
}

function computeBaseFontSize(linesByPage: readonly (readonly PdfLine[])[]): number {
  const sizes: number[] = [];
  for (const lines of linesByPage) {
    for (const line of lines) sizes.push(roundHalf(line.fontSize));
  }
  if (sizes.length === 0) return 12;
  sizes.sort((left, right) => left - right);
  const middle = Math.floor(sizes.length / 2);
  const median =
    sizes.length % 2 === 1
      ? sizes[middle]!
      : ((sizes[middle - 1] ?? sizes[middle]!) + sizes[middle]!) / 2;

  const counts = new Map<number, number>();
  for (const size of sizes) counts.set(size, (counts.get(size) ?? 0) + 1);
  let bestSize = median;
  let bestCount = 0;
  for (const [size, count] of counts) {
    if (
      count > bestCount ||
      (count === bestCount && Math.abs(size - median) < Math.abs(bestSize - median))
    ) {
      bestSize = size;
      bestCount = count;
    }
  }
  if (bestCount <= 1) return Math.max(1, median);
  return Math.max(1, bestSize);
}

function isHeadingSize(size: number, baseFontSize: number): boolean {
  const rounded = roundHalf(size);
  return rounded >= baseFontSize * 1.15 && rounded - baseFontSize >= 1;
}

function detectFormulaLine(text: string): string | null {
  const trimmed = text.trim();
  if (trimmed.length === 0) return null;
  if (trimmed.startsWith('$$') && trimmed.endsWith('$$') && trimmed.length > 4) {
    const inner = trimmed.slice(2, -2).trim();
    return inner.length > 0 ? inner : null;
  }
  if (trimmed.startsWith('$') && trimmed.endsWith('$') && trimmed.length > 2) {
    const inner = trimmed.slice(1, -1).trim();
    return inner.length > 0 ? inner : null;
  }
  if (CJK_REGEX.test(trimmed)) return null;
  if (trimmed.length > MAX_FORMULA_LINE_LENGTH) return null;
  if (!MATH_INDICATOR_REGEX.test(trimmed)) return null;
  return trimmed;
}

function formatDimension(value: number): string {
  if (!Number.isFinite(value)) return '0';
  if (Number.isInteger(value)) return String(value);
  return String(Math.round(value * 100) / 100);
}

function isCjkChar(char: string | undefined): boolean {
  return char !== undefined && CJK_REGEX.test(char);
}

function joinParagraphText(previous: string, next: string): string {
  if (previous.length === 0) return next;
  if (next.length === 0) return previous;
  const last = previous[previous.length - 1];
  if (last && isCjkChar(last)) return previous + next;
  return `${previous} ${next}`;
}

interface PageEvent {
  readonly y: number;
  readonly order: number;
  readonly kind: 'line' | 'image';
  readonly line?: PdfLine;
  readonly image?: PdfImageLocator;
}

function renderPageBlocks(
  pageNumber: number,
  page: PdfPageRenderData,
  baseFontSize: number,
  headingSizes: readonly number[]
): string[] {
  const events: PageEvent[] = [];
  for (const line of page.lines) {
    events.push({ y: line.y, order: line.order, kind: 'line', line });
  }
  for (const image of page.images) {
    events.push({ y: image.y, order: image.order, kind: 'image', image });
  }
  events.sort((left, right) => right.y - left.y || right.order - left.order);

  const headingLevel = (size: number): number => {
    const rounded = roundHalf(size);
    const index = headingSizes.indexOf(rounded);
    if (index <= 0) return 2;
    if (index === 1) return 3;
    return 4;
  };

  const blocks: string[] = [];
  let paragraph = '';
  let paragraphPrevious: PdfLine | null = null;
  const flushParagraph = (): void => {
    const cleaned = paragraph.trim();
    if (cleaned.length > 0) blocks.push(cleaned);
    paragraph = '';
    paragraphPrevious = null;
  };

  let index = 0;
  while (index < events.length) {
    const event = events[index]!;

    if (event.kind === 'image') {
      flushParagraph();
      const image = event.image!;
      blocks.push(
        `> 图片位置：第 ${pageNumber} 页 · 第 ${image.index} 张（${formatDimension(image.width)}×${formatDimension(image.height)}）`
      );
      index += 1;
      continue;
    }

    const line = event.line!;
    const tableRows: PdfLine[] = [];
    if (line.cells.length >= 2) {
      let rowIndex = index;
      let previousY = line.y;
      let previousSize = line.fontSize;
      while (rowIndex < events.length) {
        const candidate = events[rowIndex]!;
        if (candidate.kind !== 'line') break;
        const rowLine = candidate.line!;
        if (rowLine.cells.length !== line.cells.length) break;
        if (rowIndex > index) {
          const gap = previousY - rowLine.y;
          const maxGap = Math.max(48, Math.max(previousSize, rowLine.fontSize) * 4);
          if (gap > maxGap) break;
        }
        tableRows.push(rowLine);
        previousY = rowLine.y;
        previousSize = rowLine.fontSize;
        rowIndex += 1;
      }
    }
    if (tableRows.length >= 2) {
      flushParagraph();
      const table = renderMarkdownTable(tableRows.map((row) => row.cells));
      if (table.length > 0) blocks.push(table);
      index += tableRows.length;
      continue;
    }

    if (isHeadingSize(line.fontSize, baseFontSize)) {
      flushParagraph();
      const level = headingLevel(line.fontSize);
      const headingText = line.text.trim();
      if (headingText.length > 0) blocks.push(`${'#'.repeat(level)} ${headingText}`);
      index += 1;
      continue;
    }

    const formula = detectFormulaLine(line.text);
    if (formula !== null) {
      flushParagraph();
      blocks.push(`$$\n${formula}\n$$`);
      index += 1;
      continue;
    }

    if (paragraphPrevious) {
      const gap = paragraphPrevious.y - line.y;
      const threshold = Math.max(8, Math.max(paragraphPrevious.fontSize, line.fontSize) * 1.8);
      if (gap > threshold) flushParagraph();
    }
    paragraph = joinParagraphText(paragraph, line.text.trim());
    paragraphPrevious = line;
    index += 1;
  }
  flushParagraph();
  return blocks;
}

export function renderPdfMarkdown(
  title: string,
  pages: readonly PdfPageRenderData[],
  budget: PdfBudget
): string {
  budget.check();
  const baseFontSize = computeBaseFontSize(pages.map((page) => page.lines));
  const headingSizeSet = new Set<number>();
  for (const page of pages) {
    for (const line of page.lines) {
      if (isHeadingSize(line.fontSize, baseFontSize)) headingSizeSet.add(roundHalf(line.fontSize));
    }
  }
  const headingSizes = Array.from(headingSizeSet).sort((left, right) => right - left);
  const cleanTitle = title.replace(/\s+/gu, ' ').trim();
  const blocks: string[] = [];
  let totalLength = 0;

  const pushBlock = (block: string): void => {
    totalLength += block.length + (blocks.length > 0 ? 2 : 0);
    budget.assertOutputLength(totalLength);
    blocks.push(block);
  };

  pushBlock(`# ${cleanTitle}`);
  for (let index = 0; index < pages.length; index += 1) {
    budget.check();
    const page = pages[index]!;
    pushBlock(`> 第 ${index + 1} 页`);
    for (const block of renderPageBlocks(index + 1, page, baseFontSize, headingSizes)) {
      pushBlock(block);
    }
  }
  if (totalLength > PDF_LIMITS.maxOutputChars) {
    throw new DigestResourceLimitError(
      `PDF 输出 Markdown 超过上限（最多 ${PDF_LIMITS.maxOutputChars} 字符）`
    );
  }
  budget.assertOutputLength(totalLength + 1);
  return `${blocks.join('\n\n')}\n`;
}
