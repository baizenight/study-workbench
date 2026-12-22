import type { PDFPageProxy } from 'pdfjs-dist';
import { DigestResourceLimitError } from '../errors';
import { PDF_LIMITS, type PdfBudget } from './limits';

export interface PdfTextItem {
  readonly text: string;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly fontSize: number;
  readonly order: number;
}

export interface PdfLine {
  readonly y: number;
  readonly fontSize: number;
  readonly cells: readonly string[];
  readonly text: string;
  readonly order: number;
}

export interface ExtractedPageText {
  readonly items: readonly PdfTextItem[];
  readonly charCount: number;
  readonly hasText: boolean;
}

interface LineCluster {
  readonly items: PdfTextItem[];
  ySum: number;
  y: number;
  maxSize: number;
}

const CJK_REGEX = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/u;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function readFiniteNumber(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function collapseWhitespace(text: string): string {
  return text.replace(/[\u0000-\u001f\u007f\s]+/gu, ' ');
}

function estimateTextWidth(text: string, fontSize: number): number {
  let units = 0;
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    if (code <= 32) units += 0.28;
    else if (code >= 0x2e80) units += 1;
    else units += 0.52;
  }
  return units * fontSize;
}

function isCjkChar(char: string | undefined): boolean {
  return char !== undefined && CJK_REGEX.test(char);
}

function needsSpaceBetween(previous: string, next: string): boolean {
  const last = previous[previous.length - 1];
  const first = next[0];
  if (!last || !first) return false;
  return !isCjkChar(last);
}

interface ItemGeometry {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly fontSize: number;
}

function readGeometry(raw: Record<string, unknown>, text: string): ItemGeometry | null {
  const transform = raw.transform;
  if (!Array.isArray(transform) || transform.length < 6) return null;
  const a = readFiniteNumber(transform[0], Number.NaN);
  const b = readFiniteNumber(transform[1], Number.NaN);
  const c = readFiniteNumber(transform[2], Number.NaN);
  const d = readFiniteNumber(transform[3], Number.NaN);
  const x = readFiniteNumber(transform[4], Number.NaN);
  const y = readFiniteNumber(transform[5], Number.NaN);
  if (!Number.isFinite(a + b + c + d + x + y)) return null;
  let fontSize = Math.sqrt(Math.abs(a * d - b * c));
  if (!Number.isFinite(fontSize) || fontSize < 0.5) {
    const height = readFiniteNumber(raw.height, 0);
    fontSize = height > 0 ? height : 12;
  }
  fontSize = Math.max(1, fontSize);
  let width = readFiniteNumber(raw.width, 0);
  if (!Number.isFinite(width) || width <= 0) width = estimateTextWidth(text.trim(), fontSize);
  return { x, y, width, fontSize };
}

export async function extractPageText(
  page: PDFPageProxy,
  budget: PdfBudget
): Promise<ExtractedPageText> {
  const content = await budget.await(page.getTextContent({ includeMarkedContent: false }));
  const rawItems: readonly unknown[] = Array.isArray(content.items) ? content.items : [];
  if (rawItems.length > PDF_LIMITS.maxTextItemsPerPage) {
    throw new DigestResourceLimitError(
      `PDF 单页文字项超过上限（最多 ${PDF_LIMITS.maxTextItemsPerPage} 项）`
    );
  }

  const items: PdfTextItem[] = [];
  let charCount = 0;
  let hasText = false;
  let order = 0;

  for (let index = 0; index < rawItems.length; index += 1) {
    if ((index & 1023) === 0) budget.check();
    const raw = rawItems[index];
    if (!isRecord(raw) || typeof raw.str !== 'string') continue;
    const str = raw.str;
    charCount += str.length;
    if (charCount > PDF_LIMITS.maxTextCharsPerPage) {
      throw new DigestResourceLimitError(
        `PDF 单页文字量超过上限（最多 ${PDF_LIMITS.maxTextCharsPerPage} 字符）`
      );
    }
    const text = collapseWhitespace(str);
    if (text.trim().length === 0) continue;
    hasText = true;
    const geometry = readGeometry(raw, text);
    if (!geometry) continue;
    items.push({
      text,
      x: geometry.x,
      y: geometry.y,
      width: geometry.width,
      fontSize: geometry.fontSize,
      order
    });
    order += 1;
  }

  return { items, charCount, hasText };
}

function appendCellText(
  cell: string,
  incoming: string,
  gap: number,
  referenceSize: number
): string {
  const left = cell.trimEnd();
  const right = incoming.trimStart();
  if (right.length === 0) return cell;
  if (left.length === 0) return incoming;
  const boundaryHasSpace = /[ \t]$/u.test(cell) || /^[ \t]/u.test(incoming);
  let joined: string;
  if (boundaryHasSpace) {
    joined = `${cell}${incoming}`;
  } else {
    const needsSpace = gap > Math.max(1, referenceSize * 0.15) && needsSpaceBetween(left, right);
    joined = needsSpace ? `${cell} ${incoming}` : `${cell}${incoming}`;
  }
  return joined.replace(/[ \t]+/gu, ' ');
}

export function buildLines(items: readonly PdfTextItem[]): PdfLine[] {
  const usable = items.filter((item) => item.text.trim().length > 0);
  usable.sort((left, right) => right.y - left.y || left.x - right.x || left.order - right.order);
  const clusters: LineCluster[] = [];

  for (const item of usable) {
    const previous = clusters[clusters.length - 1];
    const tolerance = Math.max(2, Math.max(previous?.maxSize ?? 0, item.fontSize) * 0.45);
    if (previous && Math.abs(previous.y - item.y) <= tolerance) {
      previous.items.push(item);
      previous.ySum += item.y;
      previous.y = previous.ySum / previous.items.length;
      previous.maxSize = Math.max(previous.maxSize, item.fontSize);
    } else {
      clusters.push({ items: [item], ySum: item.y, y: item.y, maxSize: item.fontSize });
    }
  }

  const lines: PdfLine[] = [];
  for (const cluster of clusters) {
    const ordered = cluster.items.slice().sort((left, right) => left.x - right.x || left.order - right.order);
    const cells: string[] = [];
    let cell = '';
    let hasCellContent = false;
    let previousEnd = Number.NEGATIVE_INFINITY;
    let previousSize = 0;
    let weightedSize = 0;
    let totalChars = 0;
    let ySum = 0;
    let yCount = 0;
    let minOrder = Number.POSITIVE_INFINITY;

    for (const item of ordered) {
      const text = item.text;
      const trimmed = text.trim();
      if (trimmed.length === 0) continue;
      const itemSize = Math.max(1, item.fontSize);
      if (!hasCellContent) {
        cell = trimmed;
        hasCellContent = true;
      } else {
        const referenceSize = Math.max(itemSize, previousSize, 1);
        const gap = item.x - previousEnd;
        const cellGap = Math.max(10, referenceSize);
        if (gap >= cellGap) {
          const completed = cell.trim();
          if (completed.length > 0) cells.push(completed);
          cell = trimmed;
        } else {
          cell = appendCellText(cell, text, gap, referenceSize);
        }
      }
      previousEnd = item.x + Math.max(0, item.width);
      previousSize = itemSize;
      weightedSize += itemSize * trimmed.length;
      totalChars += trimmed.length;
      ySum += item.y;
      yCount += 1;
      if (item.order < minOrder) minOrder = item.order;
    }

    const finalCell = cell.trim();
    if (hasCellContent && finalCell.length > 0) cells.push(finalCell);
    if (cells.length === 0) continue;
    lines.push({
      y: yCount > 0 ? ySum / yCount : cluster.y,
      fontSize: Math.max(1, totalChars > 0 ? weightedSize / totalChars : cluster.maxSize),
      cells,
      text: cells.join(' '),
      order: Number.isFinite(minOrder) ? minOrder : 0
    });
  }

  lines.sort((left, right) => right.y - left.y || left.order - right.order);
  return lines;
}
