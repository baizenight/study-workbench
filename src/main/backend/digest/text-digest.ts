/**
 * TXT / Markdown 本地消化解析器。
 *
 * 纯函数，不读写文件：输入原始字节与标题，输出结构化 Markdown 消化产物。
 * 解析器只做格式归一化与结构化，不执行、不摘要、不改写正文语义。
 */

import { throwIfAborted } from './errors';
import { renderMarkdownTable } from './table';
import { decodeText, hasBinaryBytes, hasBinaryText, hasUtf16Bom } from './text/encoding';
import { isListLine, normalizeListBlock } from './text/lists';

export interface DigestTextOptions {
  readonly title: string;
  readonly type: 'txt' | 'md';
  readonly signal?: AbortSignal;
}

const EMPTY_CONTENT_ERROR = '文件内容为空，无法生成消化产物';
const BINARY_CONTENT_ERROR = '文件不是可读的文本';

const ATX_HEADING = /^#{1,6}[ \t]+\S/u;
const CJK_CHAR = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/u;
const SENTENCE_END = /[。！？；.!?;]$/u;
const PURE_MATH_CHAR =
  /^[A-Za-z0-9\s+\-*/=^_()\[\]{}.,<>|!\\\u00b1\u00d7\u00f7\u0370-\u03ff\u2190-\u22ff]+$/u;
const SINGLE_NUMBERED_HEADING = /^(\d+)\.\s+\S/u;
const MULTI_NUMBERED_HEADING = /^(\d+(?:\.\d+)+)\.?\s+\S/u;
const CHAPTER_HEADING = /^第[0-9一二三四五六七八九十百千万零〇两]+(?:部分|章|篇|部)/u;
const SECTION_HEADING = /^第[0-9一二三四五六七八九十百千万零〇两]+节/u;

export function digestTextDocument(bytes: Uint8Array, options: DigestTextOptions): string {
  throwIfAborted(options.signal);
  const utf16Bom = hasUtf16Bom(bytes);
  if (!utf16Bom && hasBinaryBytes(bytes)) throw new Error(BINARY_CONTENT_ERROR);
  const text = decodeText(bytes, options.type === 'txt');
  if (utf16Bom && hasBinaryText(text)) throw new Error(BINARY_CONTENT_ERROR);
  return options.type === 'md' ? digestMarkdown(text, options) : digestPlainText(text, options);
}

function trimEdgeBlankLines(lines: readonly string[]): string[] {
  let start = 0;
  let end = lines.length;
  while (start < end && lines[start]!.trim() === '') start += 1;
  while (end > start && lines[end - 1]!.trim() === '') end -= 1;
  return lines.slice(start, end);
}

function normalizeNewlines(text: string): string {
  return text.replace(/\r\n?/g, '\n');
}

function normalizeLines(text: string): string[] {
  return normalizeNewlines(text)
    .split('\n')
    .map((line) => line.replace(/[\t \u3000]+$/u, ''));
}

/** Markdown 保留段内两个及以上行尾空格形成的硬换行，其余行尾空白归一化清理。 */
function normalizeMarkdownLines(text: string): string[] {
  const lines = trimEdgeBlankLines(normalizeNewlines(text).split('\n'));
  return lines.map((line, index) => {
    if (line.trim() === '') return '';
    const withoutTrailing = line.replace(/[\t \u3000]+$/u, '');
    const next = lines[index + 1];
    const preservesHardBreak = next !== undefined && next.trim() !== '' && / {2,}$/u.test(line);
    return preservesHardBreak ? `${withoutTrailing}  ` : withoutTrailing;
  });
}

function digestMarkdown(text: string, options: DigestTextOptions): string {
  const lines = normalizeMarkdownLines(text);
  if (lines.length === 0) throw new Error(EMPTY_CONTENT_ERROR);
  const firstNonEmpty = lines.find((line) => line.trim() !== '') ?? '';
  const body = lines.join('\n').replace(/\n+$/u, '');
  if (ATX_HEADING.test(firstNonEmpty)) return `${body}\n`;
  return `# ${options.title}\n\n${body}\n`;
}

function digestPlainText(text: string, options: DigestTextOptions): string {
  const lines = normalizeLines(text);
  if (lines.every((line) => line.trim() === '')) throw new Error(EMPTY_CONTENT_ERROR);

  const blocks: string[] = [];
  let paragraph = '';
  const flushParagraph = (): void => {
    if (paragraph) {
      blocks.push(paragraph);
      paragraph = '';
    }
  };

  let index = 0;
  while (index < lines.length) {
    throwIfAborted(options.signal);
    const line = lines[index]!;
    const trimmed = line.trim();

    if (trimmed === '') {
      flushParagraph();
      index += 1;
      continue;
    }

    // 已有 Markdown 标题行保留原文与层级
    if (ATX_HEADING.test(trimmed)) {
      flushParagraph();
      blocks.push(trimmed);
      index += 1;
      if (index < lines.length && underlineDepth(lines[index]) !== undefined) index += 1;
      continue;
    }

    // 下划线标题：=== -> ##，--- -> ###
    const nextLine = index + 1 < lines.length ? lines[index + 1] : undefined;
    const underline = underlineDepth(nextLine);
    if (
      underline !== undefined &&
      !trimmed.includes('\t') &&
      !isListLine(trimmed)
    ) {
      flushParagraph();
      blocks.push(`${'#'.repeat(underline)} ${trimmed}`);
      index += 2;
      continue;
    }

    // 连续多列 tab 分隔行 -> GFM 表格
    if (line.includes('\t')) {
      const rows: string[][] = [];
      let cursor = index;
      while (cursor < lines.length) {
        const rowLine = lines[cursor]!;
        if (!rowLine.includes('\t')) break;
        const cells = rowLine.split('\t').map((cell) => cell.trim());
        if (cells.length < 2) break;
        rows.push(cells);
        cursor += 1;
      }
      if (rows.length > 0) {
        flushParagraph();
        blocks.push(renderMarkdownTable(rows));
        index = cursor;
        continue;
      }
    }

    // 中文章节 / 小节
    const chineseDepth = classifyChineseHeading(trimmed);
    if (chineseDepth !== undefined) {
      flushParagraph();
      blocks.push(`${'#'.repeat(chineseDepth)} ${trimmed}`);
      index += 1;
      continue;
    }

    // 多级数字编号标题，如 1.1 / 1.1.1
    const multiNumbered = MULTI_NUMBERED_HEADING.exec(trimmed);
    if (multiNumbered && isShortHeadingLine(trimmed)) {
      const depth = Math.min(multiNumbered[1]!.split('.').length + 1, 4);
      flushParagraph();
      blocks.push(`${'#'.repeat(depth)} ${trimmed}`);
      index += 1;
      continue;
    }

    // 单级数字编号标题与有序列表存在形式重叠，按短行、无句末标点且不与列表相邻判别
    if (
      SINGLE_NUMBERED_HEADING.test(trimmed) &&
      isSingleNumberedHeading(lines, index, trimmed)
    ) {
      flushParagraph();
      blocks.push(`## ${trimmed}`);
      index += 1;
      continue;
    }

    // 列表保留，连续列表项合并为同一块，嵌套缩进归一化为两空格层级
    if (isListLine(trimmed)) {
      flushParagraph();
      const rawListLines: string[] = [];
      let cursor = index;
      while (cursor < lines.length) {
        const rawCandidate = lines[cursor]!;
        const candidate = rawCandidate.trim();
        if (candidate === '') break;
        if (isListLine(candidate) || (/^\s+\S/u.test(rawCandidate) && rawListLines.length > 0)) {
          rawListLines.push(rawCandidate);
          cursor += 1;
          continue;
        }
        break;
      }
      blocks.push(normalizeListBlock(rawListLines).join('\n'));
      index = cursor;
      continue;
    }

    // 单独成行的 $$ 公式块
    if (trimmed === '$$') {
      let cursor = index + 1;
      while (cursor < lines.length && lines[cursor]!.trim() !== '$$') cursor += 1;
      const inner = lines
        .slice(index + 1, cursor)
        .map((item) => item.trim())
        .filter(Boolean);
      if (cursor < lines.length && inner.length > 0) {
        flushParagraph();
        blocks.push(formatDisplayFormula(inner.join('\n')));
        index = cursor + 1;
        continue;
      }
    }

    // 独立公式行规范化
    const formula = normalizeFormulaLine(trimmed);
    if (formula !== undefined) {
      flushParagraph();
      blocks.push(formula);
      index += 1;
      continue;
    }

    // 其余非空行合并成段落
    if (!paragraph) paragraph = trimmed;
    else paragraph = joinParagraph(paragraph, trimmed);
    index += 1;
  }
  flushParagraph();

  const body = blocks.join('\n\n');
  return body ? `# ${options.title}\n\n${body}\n` : `# ${options.title}\n`;
}

function underlineDepth(line: string | undefined): 2 | 3 | undefined {
  if (!line) return undefined;
  const trimmed = line.trim();
  if (/^={3,}$/u.test(trimmed)) return 2;
  if (/^-{3,}$/u.test(trimmed)) return 3;
  return undefined;
}

function isShortHeadingLine(line: string): boolean {
  if (line.length > 50) return false;
  return !SENTENCE_END.test(line);
}

function classifyChineseHeading(line: string): 2 | 3 | undefined {
  if (!isShortHeadingLine(line)) return undefined;
  if (SECTION_HEADING.test(line)) return 3;
  if (CHAPTER_HEADING.test(line)) return 2;
  return undefined;
}

function isSingleNumberedHeading(lines: readonly string[], index: number, line: string): boolean {
  if (!isShortHeadingLine(line)) return false;
  const prev = index > 0 ? lines[index - 1]!.trim() : '';
  const next = index + 1 < lines.length ? lines[index + 1]!.trim() : '';
  if (isListLine(prev) || isListLine(next)) return false;
  return true;
}

function formatDisplayFormula(content: string): string {
  return `$$\n${content.trim()}\n$$`;
}

function normalizeFormulaLine(line: string): string | undefined {
  const displayDollar = /^\$\$(.+?)\$\$$/u.exec(line);
  if (displayDollar) return formatDisplayFormula(displayDollar[1]!);
  const displayBracket = /^\\\[(.+?)\\\]$/u.exec(line);
  if (displayBracket) return formatDisplayFormula(displayBracket[1]!);
  const inlineParen = /^\\\((.+?)\\\)$/u.exec(line);
  if (inlineParen) return `$${inlineParen[1]!.trim()}$`;
  if (isPureMathLine(line)) return formatDisplayFormula(line);
  return undefined;
}

/** 纯数学短行：无中文、含等号且只由数学表达式字符组成。 */
function isPureMathLine(line: string): boolean {
  if (line.length === 0 || line.length > 80) return false;
  if (CJK_CHAR.test(line)) return false;
  if (!line.includes('=')) return false;
  if (!/[A-Za-z0-9\u0370-\u03ff]/u.test(line)) return false;
  return PURE_MATH_CHAR.test(line);
}

function joinParagraph(left: string, right: string): string {
  const needsSpace =
    /[A-Za-z0-9)\].,;:!?]$/u.test(left) && /^[A-Za-z0-9(\[]/u.test(right);
  return needsSpace ? `${left} ${right}` : `${left}${right}`;
}
