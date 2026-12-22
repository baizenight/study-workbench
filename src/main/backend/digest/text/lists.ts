/**
 * TXT 列表解析：识别无序 / 有序列表行，并把空格、制表符缩进归一化为两空格 Markdown 层级。
 */

const UNORDERED_LIST = /^[-*+]\s+\S/u;
const ORDERED_LIST = /^\d+\.\s+\S/u;
const TAB_WIDTH = 4;

export function isListLine(line: string): boolean {
  return UNORDERED_LIST.test(line) || ORDERED_LIST.test(line);
}

/** 按输入顺序归一化列表层级，保留列表项原文标记；非列表缩进行跟随最近的列表层级。 */
export function normalizeListBlock(rawLines: readonly string[]): string[] {
  const indents: number[] = [];
  return rawLines.map((rawLine) => {
    const content = rawLine.trim();
    const width = indentationWidth(rawLine);
    const level = isListLine(content)
      ? resolveListLevel(indents, width)
      : continuationLevel(indents, width);
    return `${'  '.repeat(level)}${content}`;
  });
}

function indentationWidth(line: string): number {
  let width = 0;
  for (const char of line) {
    if (char === ' ') width += 1;
    else if (char === '\t') width += TAB_WIDTH - (width % TAB_WIDTH);
    else break;
  }
  return width;
}

function resolveListLevel(indents: number[], width: number): number {
  if (indents.length === 0) {
    indents.push(width);
    return 0;
  }
  if (width > indents[indents.length - 1]!) {
    indents.push(width);
    return indents.length - 1;
  }
  while (indents.length > 1 && width < indents[indents.length - 1]!) indents.pop();
  const top = indents[indents.length - 1]!;
  if (width === top) return indents.length - 1;
  if (width > top) {
    indents.push(width);
    return indents.length - 1;
  }
  indents.splice(0, indents.length, width);
  return 0;
}

function continuationLevel(indents: readonly number[], width: number): number {
  if (indents.length === 0) return 0;
  if (width > indents[indents.length - 1]!) return indents.length;
  let level = 0;
  for (let index = 0; index < indents.length; index += 1) {
    if (indents[index]! <= width) level = index;
    else break;
  }
  return level;
}
