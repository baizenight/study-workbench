/**
 * TXT / Markdown 本地消化解析器。
 *
 * 纯函数，不读写文件：输入原始字节与标题，输出结构化 Markdown 消化产物。
 * 解析器只做格式归一化与结构化，不执行、不摘要、不改写正文语义。
 */

export interface DigestTextOptions {
  readonly title: string;
  readonly type: 'txt' | 'md';
  readonly signal?: AbortSignal;
}

const EMPTY_CONTENT_ERROR = '文件内容为空，无法生成消化产物';
const BINARY_CONTENT_ERROR = '文件不是可读的文本';
const ABORTED_ERROR = '消化已取消';

const ATX_HEADING = /^#{1,6}[ \t]+\S/u;
const CJK_CHAR = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/u;
const SENTENCE_END = /[。！？；.!?;]$/u;
const PURE_MATH_CHAR =
  /^[A-Za-z0-9\s+\-*/=^_()\[\]{}.,<>|!\\\u00b1\u00d7\u00f7\u0370-\u03ff\u2190-\u22ff]+$/u;
const SINGLE_NUMBERED_HEADING = /^(\d+)\.\s+\S/u;
const MULTI_NUMBERED_HEADING = /^(\d+(?:\.\d+)+)\.?\s+\S/u;
const CHAPTER_HEADING = /^第[0-9一二三四五六七八九十百千万零〇两]+(?:部分|章|篇|部)/u;
const SECTION_HEADING = /^第[0-9一二三四五六七八九十百千万零〇两]+节/u;
const UNORDERED_LIST = /^[-*+]\s+\S/u;
const ORDERED_LIST = /^\d+\.\s+\S/u;

export function digestTextDocument(bytes: Uint8Array, options: DigestTextOptions): string {
  throwIfAborted(options.signal);
  if (hasBinaryContent(bytes)) throw new Error(BINARY_CONTENT_ERROR);
  return options.type === 'md'
    ? digestMarkdown(bytes, options)
    : digestPlainText(bytes, options);
}

function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted) throw new Error(ABORTED_ERROR);
}

/** 含 NUL 或明显控制字节比例过高的内容按二进制处理。 */
function hasBinaryContent(bytes: Uint8Array): boolean {
  let controlCount = 0;
  for (let index = 0; index < bytes.length; index += 1) {
    const byte = bytes[index]!;
    if (byte === 0) return true;
    const isAllowedWhitespace = byte === 0x09 || byte === 0x0a || byte === 0x0d || byte === 0x0c;
    if (byte === 0x7f || (byte < 0x20 && !isAllowedWhitespace)) controlCount += 1;
  }
  if (controlCount === 0) return false;
  return controlCount > 4 || controlCount / bytes.length > 0.02;
}

function decodeUtf8(bytes: Uint8Array): string {
  try {
    return new TextDecoder('utf-8', { fatal: false }).decode(bytes);
  } catch {
    return Buffer.from(bytes).toString('utf8');
  }
}

function countReplacementChars(text: string): number {
  let count = 0;
  for (const char of text) {
    if (char === '\uFFFD') count += 1;
  }
  return count;
}

/**
 * UTF-8 解码并去除 BOM。
 * TXT 允许在替换字符较多时回退 GB18030；回退失败时保留 UTF-8 结果，保证不崩溃。
 */
function decodeText(bytes: Uint8Array, allowGb18030Fallback: boolean): string {
  let text = decodeUtf8(bytes);
  if (allowGb18030Fallback) {
    const replacements = countReplacementChars(text);
    if (replacements > 0 && replacements / Math.max(text.length, 1) >= 0.05) {
      try {
        const fallback = new TextDecoder('gb18030', { fatal: false }).decode(bytes);
        if (countReplacementChars(fallback) < replacements) text = fallback;
      } catch {
        // 环境不支持 GB18030 时保留 UTF-8 解码结果
      }
    }
  }
  return text.startsWith('\uFEFF') ? text.slice(1) : text;
}

function normalizeLines(text: string): string[] {
  return text
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.replace(/[\t \u3000]+$/u, ''));
}

function trimEdgeBlankLines(lines: readonly string[]): string[] {
  let start = 0;
  let end = lines.length;
  while (start < end && lines[start]!.trim() === '') start += 1;
  while (end > start && lines[end - 1]!.trim() === '') end -= 1;
  return lines.slice(start, end);
}

function digestMarkdown(bytes: Uint8Array, options: DigestTextOptions): string {
  const lines = trimEdgeBlankLines(normalizeLines(decodeText(bytes, false)));
  if (lines.length === 0) throw new Error(EMPTY_CONTENT_ERROR);
  const firstNonEmpty = lines.find((line) => line.trim() !== '') ?? '';
  const body = lines.join('\n').replace(/\n+$/u, '');
  if (ATX_HEADING.test(firstNonEmpty)) return `${body}\n`;
  return `# ${options.title}\n\n${body}\n`;
}

function digestPlainText(bytes: Uint8Array, options: DigestTextOptions): string {
  const lines = normalizeLines(decodeText(bytes, true));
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
        blocks.push(formatTable(rows));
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

    // 列表保留，连续列表项合并为同一块
    if (isListLine(trimmed)) {
      flushParagraph();
      const listLines: string[] = [];
      let cursor = index;
      while (cursor < lines.length) {
        const rawCandidate = lines[cursor]!;
        const candidate = rawCandidate.trim();
        if (candidate === '') break;
        if (isListLine(candidate) || (/^\s+\S/u.test(rawCandidate) && listLines.length > 0)) {
          listLines.push(candidate);
          cursor += 1;
          continue;
        }
        break;
      }
      blocks.push(listLines.join('\n'));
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
  if (isOrderedListLine(prev) || isOrderedListLine(next)) return false;
  if (UNORDERED_LIST.test(prev) || UNORDERED_LIST.test(next)) return false;
  return true;
}

function isOrderedListLine(line: string): boolean {
  return ORDERED_LIST.test(line);
}

function isListLine(line: string): boolean {
  return UNORDERED_LIST.test(line) || ORDERED_LIST.test(line);
}

function escapeTableCell(cell: string): string {
  return cell.replace(/\|/gu, '\\|');
}

function formatTable(rows: readonly string[][]): string {
  const columnCount = rows.reduce((max, row) => Math.max(max, row.length), 2);
  const normalized = rows.map((row) => {
    const cells: string[] = [];
    for (let column = 0; column < columnCount; column += 1) {
      cells.push(escapeTableCell(row[column] ?? ''));
    }
    return cells;
  });
  const header = normalized[0] ?? [];
  const separator = Array.from({ length: columnCount }, () => '---');
  const tableLines = [
    `| ${header.join(' | ')} |`,
    `| ${separator.join(' | ')} |`
  ];
  for (let index = 1; index < normalized.length; index += 1) {
    tableLines.push(`| ${normalized[index]!.join(' | ')} |`);
  }
  return tableLines.join('\n');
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
