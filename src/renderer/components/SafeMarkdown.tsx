import type { ReactNode } from 'react';

export interface SafeMarkdownProps {
  markdown: string;
}

interface BracketTarget {
  label: string;
  url: string;
  endIndex: number;
}

interface FenceOpen {
  marker: string;
  length: number;
  language: string;
}

interface MathBlockMatch {
  expr: string;
  nextIndex: number;
}

interface MathInlineMatch {
  expr: string;
  endIndex: number;
}

interface HeadingMatch {
  level: number;
  text: string;
}

interface ListMarker {
  indent: number;
  ordered: boolean;
  orderNumber: number;
  content: string;
}

type TableAlignment = 'left' | 'center' | 'right' | null;

const HTML_TAG_PATTERN = /^<\/?[A-Za-z][A-Za-z0-9-]*(?:\s+[^<>]*?)?\s*\/?>/;
const HTML_COMMENT_PATTERN = /^<!--[\s\S]*?-->/;
const ESCAPABLE_CHARS = '\\`*_{}[]()#+-.!$|<>~';

function isBlank(line: string): boolean {
  return line.trim().length === 0;
}

function leadingIndent(line: string): number {
  let width = 0;
  for (const char of line) {
    if (char === ' ') width += 1;
    else if (char === '\t') width += 4;
    else break;
  }
  return width;
}

function findClosingBackticks(text: string, from: number, runLength: number): number {
  let index = from;
  while (index < text.length) {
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

function findInlineMathClose(text: string, from: number): number {
  let index = from;
  while (index < text.length) {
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

function findClosingMarker(text: string, from: number, marker: string): number {
  let index = from;
  while (index < text.length - 1) {
    if (text[index] === '\\') {
      index += 2;
      continue;
    }
    if (text[index] === marker[0] && text[index + 1] === marker[1]) return index;
    index += 1;
  }
  return -1;
}

function findClosingSingleMarker(text: string, from: number, marker: string): number {
  let index = from;
  while (index < text.length) {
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
function parseBracketedTarget(text: string, start: number): BracketTarget | null {
  if (text[start] !== '[') return null;
  let depth = 1;
  let index = start + 1;
  let label = '';
  while (index < text.length) {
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

function isDangerousUrl(url: string): boolean {
  const compact = url.replace(/[\u0000-\u0020\u007f]+/g, '').toLowerCase();
  return /^(?:javascript|vbscript|data|file):/.test(compact);
}

function parseDollarMath(text: string, start: number): MathInlineMatch | null {
  if (text[start] !== '$') return null;
  if (text[start + 1] === '$') {
    const end = text.indexOf('$$', start + 2);
    if (end === -1) return null;
    const expr = text.slice(start + 2, end).trim();
    if (expr.length === 0) return null;
    return { expr, endIndex: end + 2 };
  }
  const end = findInlineMathClose(text, start + 1);
  if (end === -1) return null;
  const expr = text.slice(start + 1, end);
  if (expr.trim().length === 0) return null;
  return { expr, endIndex: end + 1 };
}

/**
 * 将行内 Markdown 解析为 React 节点。
 * 所有文本均由 React 自动转义；不生成 img/a 或任何带 href/src/style 的元素。
 */
function parseInline(text: string, keyPrefix: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  let buffer = '';
  let index = 0;
  let keyCounter = 0;

  const flushText = (): void => {
    if (buffer.length > 0) {
      nodes.push(buffer);
      buffer = '';
    }
  };
  const nextKey = (kind: string): string => `${keyPrefix}-${kind}-${keyCounter++}`;
  const pushNode = (node: ReactNode): void => {
    flushText();
    nodes.push(node);
  };

  while (index < text.length) {
    const char = text[index]!;

    if (char === '\\' && index + 1 < text.length) {
      const nextChar = text[index + 1]!;
      if (ESCAPABLE_CHARS.includes(nextChar)) {
        buffer += nextChar;
        index += 2;
        continue;
      }
    }

    // 原始 HTML 片段仅作为纯文本保留，不创建真实 DOM 元素。
    if (char === '<') {
      const rest = text.slice(index);
      const commentMatch = HTML_COMMENT_PATTERN.exec(rest);
      if (commentMatch) {
        buffer += commentMatch[0];
        index += commentMatch[0].length;
        continue;
      }
      const tagMatch = HTML_TAG_PATTERN.exec(rest);
      if (tagMatch) {
        buffer += tagMatch[0];
        index += tagMatch[0].length;
        continue;
      }
    }

    if (char === '`') {
      let runLength = 1;
      while (text[index + runLength] === '`') runLength += 1;
      const close = findClosingBackticks(text, index + runLength, runLength);
      if (close !== -1) {
        const content = text.slice(index + runLength, close);
        const codeKey = nextKey('code');
        pushNode(
          <code key={codeKey} className="library-md-inline-code">
            {content}
          </code>
        );
        index = close + runLength;
        continue;
      }
      buffer += text.slice(index, index + runLength);
      index += runLength;
      continue;
    }

    if (char === '!' && text[index + 1] === '[') {
      const target = parseBracketedTarget(text, index + 1);
      if (target) {
        const alt = target.label.trim();
        const placeholder = alt.length > 0 ? `图片：${alt}` : '图片';
        pushNode(
          <span key={nextKey('image')} className="library-md-image-placeholder">
            {placeholder}
          </span>
        );
        index = target.endIndex;
        continue;
      }
    }

    if (char === '[') {
      const target = parseBracketedTarget(text, index);
      if (target) {
        const labelKey = nextKey('link-label');
        const labelNodes = parseInline(target.label, labelKey);
        const url = target.url.trim();
        pushNode(
          <span key={nextKey('link')} className="library-md-link-text">
            {labelNodes}
            {url.length > 0 && !isDangerousUrl(url) ? (
              <span className="library-md-link-url">{` (${url})`}</span>
            ) : null}
          </span>
        );
        index = target.endIndex;
        continue;
      }
    }

    if (char === '$') {
      const math = parseDollarMath(text, index);
      if (math) {
        const expr = math.expr;
        pushNode(
          <span
            key={nextKey('math')}
            className="library-md-math-inline"
            role="math"
            aria-label={`行内公式：${expr}`}
          >
            {expr}
          </span>
        );
        index = math.endIndex;
        continue;
      }
    }

    if (
      (char === '*' && text[index + 1] === '*') ||
      (char === '_' && text[index + 1] === '_')
    ) {
      const marker = char + char;
      const close = findClosingMarker(text, index + 2, marker);
      if (close !== -1 && close > index + 2) {
        const inner = text.slice(index + 2, close);
        const strongKey = nextKey('strong');
        pushNode(
          <strong key={strongKey} className="library-md-strong">
            {parseInline(inner, strongKey)}
          </strong>
        );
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
        const close = findClosingSingleMarker(text, index + 1, char);
        if (close !== -1 && close > index + 1) {
          const inner = text.slice(index + 1, close);
          const emKey = nextKey('em');
          pushNode(
            <em key={emKey} className="library-md-em">
              {parseInline(inner, emKey)}
            </em>
          );
          index = close + 1;
          continue;
        }
      }
    }

    buffer += char;
    index += 1;
  }

  flushText();
  return nodes;
}

function matchHeading(line: string): HeadingMatch | null {
  const match = /^ {0,3}(#{1,6})(?:[ \t]+(.*?))?[ \t]*$/.exec(line);
  if (!match) return null;
  const hashes = match[1]!;
  const text = (match[2] ?? '').replace(/[ \t]+#+[ \t]*$/, '').trim();
  return { level: hashes.length, text };
}

function renderHeading(match: HeadingMatch, key: string): ReactNode {
  const children = parseInline(match.text, `${key}-inline`);
  switch (match.level) {
    case 1:
      return (
        <h1 key={key} className="library-md-heading">
          {children}
        </h1>
      );
    case 2:
      return (
        <h2 key={key} className="library-md-heading">
          {children}
        </h2>
      );
    case 3:
      return (
        <h3 key={key} className="library-md-heading">
          {children}
        </h3>
      );
    case 4:
      return (
        <h4 key={key} className="library-md-heading">
          {children}
        </h4>
      );
    case 5:
      return (
        <h5 key={key} className="library-md-heading">
          {children}
        </h5>
      );
    default:
      return (
        <h6 key={key} className="library-md-heading">
          {children}
        </h6>
      );
  }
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

function matchMathBlock(lines: string[], startIndex: number): MathBlockMatch | null {
  const trimmed = (lines[startIndex] ?? '').trim();
  if (!trimmed.startsWith('$$')) return null;

  if (trimmed === '$$') {
    const collected: string[] = [];
    let index = startIndex + 1;
    while (index < lines.length) {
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

function parseTableDelimiter(line: string): TableAlignment[] | null {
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

function splitTableRow(line: string): string[] {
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

function isTableStart(lines: string[], index: number): boolean {
  const headerLine = lines[index];
  if (headerLine === undefined || !headerLine.includes('|')) return false;
  const delimiterLine = lines[index + 1];
  if (delimiterLine === undefined) return false;
  const alignments = parseTableDelimiter(delimiterLine);
  if (!alignments) return false;
  return splitTableRow(headerLine).length === alignments.length;
}

function matchListMarker(line: string): ListMarker | null {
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

function alignmentClass(alignment: TableAlignment): string | undefined {
  return alignment === null ? undefined : `library-md-align-${alignment}`;
}

interface RenderedList {
  node: ReactNode;
  nextIndex: number;
}

function parseList(lines: string[], startIndex: number, keyPrefix: string): RenderedList | null {
  const first = matchListMarker(lines[startIndex] ?? '');
  if (!first) return null;
  const baseIndent = first.indent;
  const ordered = first.ordered;
  const startNumber = first.orderNumber;

  interface ListItemData {
    contentLines: string[];
    children: ReactNode[];
  }

  const items: ListItemData[] = [];
  let current: ListItemData | null = null;
  let index = startIndex;
  let nestedCounter = 0;

  while (index < lines.length) {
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
        const nested = parseList(lines, index, `${keyPrefix}-nested-${nestedCounter++}`);
        if (!nested) {
          index += 1;
          continue;
        }
        current.children.push(nested.node);
        index = nested.nextIndex;
        continue;
      }
      if (marker.ordered !== ordered) break;
      current = { contentLines: [marker.content], children: [] };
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

  const renderedItems = items.map((item, itemIndex) => {
    const itemKey = `${keyPrefix}-li-${itemIndex}`;
    return (
      <li key={itemKey}>
        {parseInline(item.contentLines.join(' '), `${itemKey}-inline`)}
        {item.children}
      </li>
    );
  });

  if (ordered) {
    return {
      node: (
        <ol
          key={`${keyPrefix}-ol`}
          className="library-md-list"
          start={startNumber !== 1 ? startNumber : undefined}
        >
          {renderedItems}
        </ol>
      ),
      nextIndex: index
    };
  }
  return {
    node: (
      <ul key={`${keyPrefix}-ul`} className="library-md-list">
        {renderedItems}
      </ul>
    ),
    nextIndex: index
  };
}

function renderTable(
  headerCells: string[],
  alignments: TableAlignment[],
  rows: string[][],
  key: string
): ReactNode {
  return (
    <div key={key} className="library-md-table-wrap">
      <table className="library-md-table">
        <thead>
          <tr>
            {headerCells.map((cell, cellIndex) => (
              <th key={cellIndex} className={alignmentClass(alignments[cellIndex] ?? null)}>
                {parseInline(cell, `${key}-th-${cellIndex}`)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, rowIndex) => (
            <tr key={rowIndex}>
              {headerCells.map((_, cellIndex) => (
                <td
                  key={cellIndex}
                  className={alignmentClass(alignments[cellIndex] ?? null)}
                >
                  {parseInline(row[cellIndex] ?? '', `${key}-td-${rowIndex}-${cellIndex}`)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function isBlockStart(lines: string[], index: number): boolean {
  const line = lines[index];
  if (line === undefined || isBlank(line)) return false;
  if (matchFenceOpen(line)) return true;
  if (matchMathBlock(lines, index)) return true;
  if (matchHeading(line)) return true;
  if (isHorizontalRule(line)) return true;
  if (/^ {0,3}>/.test(line)) return true;
  if (matchListMarker(line)) return true;
  if (isTableStart(lines, index)) return true;
  return false;
}

function parseBlocks(lines: string[], keyPrefix: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  let index = 0;
  let blockCounter = 0;
  const nextKey = (kind: string): string => `${keyPrefix}-${kind}-${blockCounter++}`;

  while (index < lines.length) {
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
      const codeKey = nextKey('code');
      nodes.push(
        <pre key={codeKey} className="library-md-code">
          <code className={fence.language ? `language-${fence.language}` : undefined}>
            {codeLines.join('\n')}
          </code>
        </pre>
      );
      continue;
    }

    const mathBlock = matchMathBlock(lines, index);
    if (mathBlock) {
      const expr = mathBlock.expr;
      nodes.push(
        <div
          key={nextKey('math')}
          className="library-md-math-block"
          role="math"
          aria-label={`块级公式：${expr}`}
        >
          <span className="library-md-math-text">{expr}</span>
        </div>
      );
      index = mathBlock.nextIndex;
      continue;
    }

    const heading = matchHeading(line);
    if (heading) {
      nodes.push(renderHeading(heading, nextKey('heading')));
      index += 1;
      continue;
    }

    if (isHorizontalRule(line)) {
      nodes.push(<hr key={nextKey('hr')} className="library-md-hr" />);
      index += 1;
      continue;
    }

    if (/^ {0,3}>/.test(line)) {
      const quoteLines: string[] = [];
      while (index < lines.length && /^ {0,3}>/.test(lines[index]!)) {
        quoteLines.push(lines[index]!.replace(/^ {0,3}> ?/, ''));
        index += 1;
      }
      const quoteKey = nextKey('quote');
      nodes.push(
        <blockquote key={quoteKey} className="library-md-blockquote">
          {parseBlocks(quoteLines, quoteKey)}
        </blockquote>
      );
      continue;
    }

    if (isTableStart(lines, index)) {
      const headerCells = splitTableRow(line);
      const alignments = parseTableDelimiter(lines[index + 1]!) ?? [];
      const rows: string[][] = [];
      index += 2;
      while (index < lines.length) {
        const rowLine = lines[index]!;
        if (isBlank(rowLine) || !rowLine.includes('|')) break;
        rows.push(splitTableRow(rowLine));
        index += 1;
      }
      nodes.push(renderTable(headerCells, alignments, rows, nextKey('table')));
      continue;
    }

    if (matchListMarker(line)) {
      const list = parseList(lines, index, nextKey('list'));
      if (list) {
        nodes.push(list.node);
        index = list.nextIndex;
        continue;
      }
    }

    const paragraphLines: string[] = [line.trim()];
    index += 1;
    while (index < lines.length) {
      const nextLine = lines[index]!;
      if (isBlank(nextLine)) break;
      if (isBlockStart(lines, index)) break;
      paragraphLines.push(nextLine.trim());
      index += 1;
    }
    const paragraphKey = nextKey('paragraph');
    nodes.push(
      <p key={paragraphKey} className="library-md-paragraph">
        {parseInline(paragraphLines.join(' '), paragraphKey)}
      </p>
    );
  }

  return nodes;
}

export function SafeMarkdown({ markdown }: SafeMarkdownProps): React.JSX.Element {
  const lines = markdown.replace(/\r\n?/g, '\n').split('\n');
  return <div className="library-digest-markdown">{parseBlocks(lines, 'safe-markdown')}</div>;
}
