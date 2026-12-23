import { renderMarkdownTable } from '../table';
import { ommlToLatex } from './omml';
import { decodePartPath, resolvePartPath, type Relationship } from './relationships';
import {
  attrByLocalName,
  directChild,
  elementChildren,
  findDescendant,
  findDescendants,
  isElement,
  textContent,
  type XmlElement,
  type XmlNode
} from './xml';

function isDrawingElement(element: XmlElement, localName: string): boolean {
  return element.localName === localName && (element.prefix === 'a' || element.prefix === '');
}

function isMathElement(element: XmlElement, localName: string): boolean {
  return element.localName === localName && (element.prefix === 'm' || element.prefix === '');
}

function isMathWrapper(element: XmlElement): boolean {
  return element.localName === 'm' && element.prefix !== 'm';
}

type ParagraphToken =
  | { readonly kind: 'text'; readonly text: string }
  | { readonly kind: 'inlineMath'; readonly latex: string }
  | { readonly kind: 'blockMath'; readonly latex: string };

function hasMathDescendant(element: XmlElement): boolean {
  const visit = (node: XmlElement): boolean => {
    for (const child of node.children) {
      if (!isElement(child)) continue;
      if (child.localName === 'oMath' || child.localName === 'oMathPara') return true;
      if (isMathWrapper(child)) return true;
      if (visit(child)) return true;
    }
    return false;
  };
  return visit(element);
}

function hasDrawingText(element: XmlElement): boolean {
  const visit = (node: XmlElement): boolean => {
    for (const child of node.children) {
      if (!isElement(child)) continue;
      if (isDrawingElement(child, 't') || isDrawingElement(child, 'br')) return true;
      if (visit(child)) return true;
    }
    return false;
  };
  return visit(element);
}

function collectDrawingText(element: XmlElement): string {
  let output = '';
  const visit = (node: XmlNode): void => {
    if (!isElement(node)) return;
    if (isDrawingElement(node, 't')) {
      output += textContent(node);
      return;
    }
    if (isDrawingElement(node, 'br')) {
      output += '\n';
      return;
    }
    for (const child of node.children) visit(child);
  };
  for (const child of element.children) visit(child);
  return output;
}

function collectMathWrapperTokens(element: XmlElement, tokens: ParagraphToken[]): void {
  let found = false;
  const visit = (node: XmlElement): void => {
    for (const child of node.children) {
      if (!isElement(child)) continue;
      if (isMathElement(child, 'oMathPara')) {
        const latex = ommlToLatex(child);
        if (latex) tokens.push({ kind: 'blockMath', latex });
        found = true;
        continue;
      }
      if (isMathElement(child, 'oMath')) {
        const latex = ommlToLatex(child);
        if (latex) tokens.push({ kind: 'inlineMath', latex });
        found = true;
        continue;
      }
      visit(child);
    }
  };
  visit(element);
  if (!found) {
    const latex = ommlToLatex(element);
    if (latex) tokens.push({ kind: 'inlineMath', latex });
  }
}

function collectParagraphTokens(paragraph: XmlElement): ParagraphToken[] {
  const tokens: ParagraphToken[] = [];
  const visit = (element: XmlElement): void => {
    for (const child of element.children) {
      if (!isElement(child)) continue;
      if (isDrawingElement(child, 't')) {
        const text = textContent(child);
        if (text) tokens.push({ kind: 'text', text });
        continue;
      }
      if (isDrawingElement(child, 'br')) {
        tokens.push({ kind: 'text', text: '\n' });
        continue;
      }
      if (isMathElement(child, 'oMathPara')) {
        const latex = ommlToLatex(child);
        if (latex) tokens.push({ kind: 'blockMath', latex });
        continue;
      }
      if (isMathElement(child, 'oMath')) {
        const latex = ommlToLatex(child);
        if (latex) tokens.push({ kind: 'inlineMath', latex });
        continue;
      }
      if (isMathWrapper(child)) {
        collectMathWrapperTokens(child, tokens);
        continue;
      }
      if (isDrawingElement(child, 'r') || isDrawingElement(child, 'fld')) {
        if (hasMathDescendant(child)) {
          visit(child);
        } else {
          const text = collectDrawingText(child);
          if (text) tokens.push({ kind: 'text', text });
        }
        continue;
      }
      if (
        isDrawingElement(child, 'pPr') ||
        isDrawingElement(child, 'endParaRPr') ||
        isDrawingElement(child, 'rPr')
      ) {
        continue;
      }
      if (child.localName === 'AlternateContent') {
        // 兼容 mc:AlternateContent 包装的公式/文本：只取一个分支，避免重复。
        const choice = directChild(child, 'Choice');
        const fallback = directChild(child, 'Fallback');
        const chosen = choice ?? fallback;
        if (chosen) visit(chosen);
        continue;
      }
      // 兼容包裹 run 的扩展容器（如超链接/修订包装），只下钻含文本或公式的节点。
      if (hasMathDescendant(child) || hasDrawingText(child)) visit(child);
    }
  };
  visit(paragraph);
  return tokens;
}

type ParagraphPiece =
  | { readonly kind: 'text'; readonly text: string }
  | { readonly kind: 'blockMath'; readonly latex: string };

function tokensToPieces(tokens: readonly ParagraphToken[]): ParagraphPiece[] {
  const pieces: ParagraphPiece[] = [];
  let current = '';
  const flush = (): void => {
    if (current !== '') {
      pieces.push({ kind: 'text', text: current });
      current = '';
    }
  };
  for (const token of tokens) {
    if (token.kind === 'text') {
      current += token.text;
    } else if (token.kind === 'inlineMath') {
      current += `$${token.latex}$`;
    } else {
      flush();
      pieces.push({ kind: 'blockMath', latex: token.latex });
    }
  }
  flush();
  return pieces;
}

/** 将段落 token 压成单行/行内文本；标题与表格单元格中把块级公式退化为行内。 */
function tokensToInlineText(tokens: readonly ParagraphToken[]): string {
  let output = '';
  for (const token of tokens) {
    if (token.kind === 'text') output += token.text;
    else output += `$${token.latex}$`;
  }
  return output;
}

function normalizeParagraphText(raw: string): string {
  const lines = raw
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.replace(/^[ \t\u00a0]+|[ \t\u00a0]+$/g, ''));
  let start = 0;
  let end = lines.length;
  while (start < end && lines[start] === '') start += 1;
  while (end > start && lines[end - 1] === '') end -= 1;
  return lines.slice(start, end).join('\n');
}

function listLevelOf(paragraph: XmlElement): number | null {
  const pPr = directChild(paragraph, 'pPr', 'a') ?? directChild(paragraph, 'pPr');
  if (!pPr) return null;
  const hasLevel = pPr.attrs['lvl'] !== undefined;
  const hasBullet = Boolean(
    findDescendant(pPr, 'buChar', 'a') ??
      findDescendant(pPr, 'buAutoNum', 'a') ??
      findDescendant(pPr, 'buChar') ??
      findDescendant(pPr, 'buAutoNum')
  );
  if (!hasLevel && !hasBullet) return null;
  const parsed = pPr.attrs['lvl'] === undefined ? 0 : Number.parseInt(pPr.attrs['lvl']!, 10);
  if (!Number.isFinite(parsed) || parsed < 0) return 0;
  return Math.min(parsed, 8);
}

interface ListItem {
  readonly level: number;
  readonly text: string;
}

function flushList(items: ListItem[], blocks: string[]): void {
  if (items.length === 0) return;
  const lines: string[] = [];
  for (const item of items) {
    const indent = '  '.repeat(item.level);
    const parts = item.text.split('\n');
    lines.push(`${indent}- ${parts[0] ?? ''}`);
    for (let index = 1; index < parts.length; index += 1) {
      const continuation = parts[index]!;
      lines.push(continuation ? `${indent}  ${continuation}` : '');
    }
  }
  blocks.push(lines.join('\n'));
  items.length = 0;
}

function appendParagraphBlocks(
  paragraph: XmlElement,
  blocks: string[],
  listBuffer: ListItem[]
): void {
  const level = listLevelOf(paragraph);
  const pieces = tokensToPieces(collectParagraphTokens(paragraph));

  if (level !== null) {
    for (const piece of pieces) {
      if (piece.kind === 'blockMath') {
        flushList(listBuffer, blocks);
        blocks.push(`$$${piece.latex}$$`);
      } else {
        const text = normalizeParagraphText(piece.text);
        if (text) listBuffer.push({ level, text });
      }
    }
    return;
  }

  const rendered: string[] = [];
  for (const piece of pieces) {
    if (piece.kind === 'blockMath') {
      rendered.push(`$$${piece.latex}$$`);
    } else {
      const text = normalizeParagraphText(piece.text);
      if (text) rendered.push(text);
    }
  }
  // 空段落不打断连续列表。
  if (rendered.length === 0) return;
  flushList(listBuffer, blocks);
  blocks.push(...rendered);
}

function isTitlePlaceholder(shape: XmlElement): boolean {
  const nvSpPr = directChild(shape, 'nvSpPr', 'p') ?? findDescendant(shape, 'nvSpPr', 'p');
  if (!nvSpPr) return false;
  const placeholder = findDescendant(nvSpPr, 'ph', 'p') ?? findDescendant(nvSpPr, 'ph');
  if (!placeholder) return false;
  const type = (placeholder.attrs['type'] ?? '').trim();
  return type === 'title' || type === 'ctrTitle';
}

function drawingParagraphs(txBody: XmlElement): XmlElement[] {
  return elementChildren(txBody).filter((child) => isDrawingElement(child, 'p'));
}

function collectTextShapeBlocks(shape: XmlElement, isTitle: boolean): string[] {
  const txBody = findDescendant(shape, 'txBody', 'p') ?? findDescendant(shape, 'txBody');
  if (!txBody) return [];
  const paragraphs = drawingParagraphs(txBody);
  if (paragraphs.length === 0) return [];

  if (isTitle) {
    const parts: string[] = [];
    for (const paragraph of paragraphs) {
      const text = tokensToInlineText(collectParagraphTokens(paragraph))
        .replace(/\s+/g, ' ')
        .trim();
      if (text) parts.push(text);
    }
    const title = parts.join(' ').trim();
    return title ? [`### ${title}`] : [];
  }

  const blocks: string[] = [];
  const listBuffer: ListItem[] = [];
  for (const paragraph of paragraphs) {
    appendParagraphBlocks(paragraph, blocks, listBuffer);
  }
  flushList(listBuffer, blocks);
  return blocks;
}

function renderTableCell(cell: XmlElement): string {
  const txBody = findDescendant(cell, 'txBody', 'a') ?? findDescendant(cell, 'txBody');
  if (!txBody) return '';
  const parts: string[] = [];
  for (const paragraph of drawingParagraphs(txBody)) {
    const text = tokensToInlineText(collectParagraphTokens(paragraph))
      .replace(/\s+/g, ' ')
      .trim();
    if (text) parts.push(text);
  }
  return parts.join(' ');
}

function renderTable(table: XmlElement): string | null {
  const rows = elementChildren(table).filter((child) => isDrawingElement(child, 'tr'));
  if (rows.length === 0) return null;
  const matrix = rows.map((row) =>
    elementChildren(row)
      .filter((child) => isDrawingElement(child, 'tc'))
      .map((cell) => renderTableCell(cell))
  );
  if (!matrix.some((row) => row.some((cell) => cell.trim().length > 0))) return null;
  return renderMarkdownTable(matrix) || null;
}

export interface SlideRenderContext {
  readonly pageNumber: number;
  readonly slideDir: string;
  readonly slideRelationships: ReadonlyMap<string, Relationship>;
}

interface MutableRenderContext extends SlideRenderContext {
  imageIndex: number;
}

function renderImage(picture: XmlElement, context: MutableRenderContext): string {
  context.imageIndex += 1;
  const imageNumber = context.imageIndex;

  const cNvPr = findDescendant(picture, 'cNvPr', 'p') ?? findDescendant(picture, 'cNvPr');
  const name = (cNvPr?.attrs['name'] ?? '').replace(/\s+/g, ' ').trim();

  const blip = findDescendant(picture, 'blip', 'a') ?? findDescendant(picture, 'blip');
  const embed = blip
    ? (blip.attrs['r:embed'] ??
      attrByLocalName(blip, 'embed', 'r') ??
      attrByLocalName(blip, 'embed'))
    : undefined;

  let mediaFileName = '';
  if (embed) {
    const relationship = context.slideRelationships.get(embed);
    if (relationship && !relationship.external) {
      const mediaPath = resolvePartPath(context.slideDir, relationship.target);
      if (mediaPath) {
        const base = mediaPath.split('/').pop() ?? '';
        mediaFileName = decodePartPath(base);
      }
    }
  }

  const label = name || mediaFileName || '图片';
  return `> 图片位置：第 ${context.pageNumber} 页幻灯片 · 第 ${imageNumber} 张（${label}）`;
}

function walkSlideTree(element: XmlElement, blocks: string[], context: MutableRenderContext): void {
  const { localName } = element;

  if (localName === 'AlternateContent') {
    // 同一内容通常同时出现在 Choice 与 Fallback，只取一个分支避免重复输出。
    const children = elementChildren(element);
    const choice = children.find((child) => child.localName === 'Choice');
    const fallback = children.find((child) => child.localName === 'Fallback');
    const chosen = choice ?? fallback;
    if (chosen) {
      for (const child of elementChildren(chosen)) walkSlideTree(child, blocks, context);
    }
    return;
  }

  if (localName === 'spTree' || localName === 'grpSp') {
    for (const child of elementChildren(element)) walkSlideTree(child, blocks, context);
    return;
  }

  if (localName === 'sp' || localName === 'cxnSp') {
    const isTitle = localName === 'sp' && isTitlePlaceholder(element);
    blocks.push(...collectTextShapeBlocks(element, isTitle));
    return;
  }

  if (localName === 'pic') {
    blocks.push(renderImage(element, context));
    return;
  }

  if (localName === 'graphicFrame') {
    for (const table of findDescendants(element, 'tbl', 'a')) {
      const rendered = renderTable(table);
      if (rendered) blocks.push(rendered);
    }
  }
}

/** 按 spTree 文档顺序渲染单页幻灯片为 Markdown 块。 */
export function renderSlideBlocks(
  slideDocument: XmlElement,
  context: SlideRenderContext
): string[] {
  const blocks: string[] = [];
  const mutableContext: MutableRenderContext = { ...context, imageIndex: 0 };
  const spTree =
    findDescendant(slideDocument, 'spTree', 'p') ?? findDescendant(slideDocument, 'spTree');
  if (spTree) walkSlideTree(spTree, blocks, mutableContext);
  return blocks.filter((block) => block.trim().length > 0);
}
