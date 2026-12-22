import { inflateRawSync } from 'node:zlib';

/**
 * PPTX 本地解析器（ticket 13）：零第三方依赖。
 * 直接在内存中读取 OOXML ZIP 包（stored/deflate），用轻量 XML 解析器按 spTree 文档顺序
 * 抽取标题占位符、正文/多级列表、表格、OMML 公式与图片位置，输出结构化 Markdown。
 * 纯函数：不读写磁盘，不修改传入字节。
 */

const CORRUPT_ZIP_MESSAGE = '不是有效的 PPTX 文件（ZIP 结构损坏）';
const MISSING_PRESENTATION_MESSAGE = 'PPTX 文件结构不完整（缺少 ppt/presentation.xml）';
const CANCEL_MESSAGE = '消化已取消';
const PRESENTATION_PART = 'ppt/presentation.xml';

/** ZIP 防御上限：条目数、单条目解压大小、总解压大小。 */
const MAX_ZIP_ENTRIES = 4096;
const MAX_ENTRY_UNCOMPRESSED_BYTES = 64 * 1024 * 1024;
const MAX_TOTAL_UNCOMPRESSED_BYTES = 256 * 1024 * 1024;
const MAX_XML_DEPTH = 512;
const MAX_SLIDES = 1000;

function corruptZipError(): Error {
  return new Error(CORRUPT_ZIP_MESSAGE);
}

function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted) throw new Error(CANCEL_MESSAGE);
}

// ---------------------------------------------------------------------------
// ZIP 读取（EOCD -> 中央目录 -> 本地文件头 -> stored/deflate 解压 + CRC 校验）
// ---------------------------------------------------------------------------

const CRC32_TABLE = ((): Uint32Array => {
  const table = new Uint32Array(256);
  for (let index = 0; index < 256; index += 1) {
    let value = index;
    for (let bit = 0; bit < 8; bit += 1) {
      value = (value & 1) !== 0 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    }
    table[index] = value >>> 0;
  }
  return table;
})();

function crc32(data: Uint8Array): number {
  let crc = 0xffffffff;
  for (let index = 0; index < data.length; index += 1) {
    crc = CRC32_TABLE[(crc ^ data[index]!) & 0xff]! ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/** 校验并规范化 ZIP 条目名；拒绝绝对路径、盘符与路径穿越。 */
function normalizeZipEntryName(rawName: string): string | null {
  if (!rawName || rawName.includes('\0')) return null;
  const name = rawName.replace(/\\/g, '/');
  if (name.startsWith('/') || /^[A-Za-z]:/.test(name)) return null;
  if (name.split('/').some((segment) => segment === '..')) return null;
  return name;
}

const UTF8_DECODER = new TextDecoder('utf-8');

function decodeUtf8(bytes: Uint8Array): string {
  return UTF8_DECODER.decode(bytes);
}

function readUint16(view: DataView, offset: number): number {
  return view.getUint16(offset, true);
}

function readUint32(view: DataView, offset: number): number {
  return view.getUint32(offset, true);
}

function readZipEntries(bytes: Uint8Array): Map<string, Uint8Array> {
  const length = bytes.byteLength;
  if (length < 22) throw corruptZipError();
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  // EOCD 固定在文件尾部，最多带 65535 字节注释；优先匹配注释长度恰好到文件末尾的签名。
  let eocdOffset = -1;
  let fallbackOffset = -1;
  const scanStart = Math.max(0, length - 22 - 0xffff);
  for (let offset = length - 22; offset >= scanStart; offset -= 1) {
    if (readUint32(view, offset) !== 0x06054b50) continue;
    const commentLength = readUint16(view, offset + 20);
    if (offset + 22 + commentLength === length) {
      eocdOffset = offset;
      break;
    }
    if (fallbackOffset === -1) fallbackOffset = offset;
  }
  if (eocdOffset === -1) eocdOffset = fallbackOffset;
  if (eocdOffset < 0) throw corruptZipError();

  const diskNumber = readUint16(view, eocdOffset + 4);
  const centralDisk = readUint16(view, eocdOffset + 6);
  const entriesOnDisk = readUint16(view, eocdOffset + 8);
  const totalEntries = readUint16(view, eocdOffset + 10);
  const centralSize = readUint32(view, eocdOffset + 12);
  const centralOffset = readUint32(view, eocdOffset + 16);

  if (diskNumber !== 0 || centralDisk !== 0 || entriesOnDisk !== totalEntries) {
    throw corruptZipError();
  }
  if (
    totalEntries === 0xffff ||
    centralSize === 0xffffffff ||
    centralOffset === 0xffffffff
  ) {
    // 不支持 ZIP64：资料库导入的 PPTX 远小于 4GB。
    throw corruptZipError();
  }
  if (totalEntries > MAX_ZIP_ENTRIES) throw corruptZipError();
  if (centralOffset > length || centralOffset + centralSize > length) {
    throw corruptZipError();
  }

  const files = new Map<string, Uint8Array>();
  let cursor = centralOffset;
  let totalUncompressed = 0;

  for (let index = 0; index < totalEntries; index += 1) {
    if (cursor + 46 > length || readUint32(view, cursor) !== 0x02014b50) {
      throw corruptZipError();
    }
    const flags = readUint16(view, cursor + 8);
    const method = readUint16(view, cursor + 10);
    const crc = readUint32(view, cursor + 16);
    const compressedSize = readUint32(view, cursor + 20);
    const uncompressedSize = readUint32(view, cursor + 24);
    const nameLength = readUint16(view, cursor + 28);
    const extraLength = readUint16(view, cursor + 30);
    const commentLength = readUint16(view, cursor + 32);
    const localHeaderOffset = readUint32(view, cursor + 42);
    const nextCursor = cursor + 46 + nameLength + extraLength + commentLength;
    if (nextCursor > length) throw corruptZipError();

    // 不支持加密条目，也不接受 ZIP64 的 0xFFFFFFFF 占位。
    if ((flags & 0x1) !== 0) throw corruptZipError();
    if (method !== 0 && method !== 8) throw corruptZipError();
    if (
      compressedSize === 0xffffffff ||
      uncompressedSize === 0xffffffff ||
      localHeaderOffset === 0xffffffff
    ) {
      throw corruptZipError();
    }
    if (uncompressedSize > MAX_ENTRY_UNCOMPRESSED_BYTES) throw corruptZipError();
    totalUncompressed += uncompressedSize;
    if (totalUncompressed > MAX_TOTAL_UNCOMPRESSED_BYTES) throw corruptZipError();

    const rawName = decodeUtf8(bytes.subarray(cursor + 46, cursor + 46 + nameLength));
    const entryName = normalizeZipEntryName(rawName);
    if (entryName === null) throw corruptZipError();
    cursor = nextCursor;
    if (entryName.endsWith('/')) continue;

    if (localHeaderOffset + 30 > length) throw corruptZipError();
    if (readUint32(view, localHeaderOffset) !== 0x04034b50) throw corruptZipError();
    const localFlags = readUint16(view, localHeaderOffset + 6);
    const localMethod = readUint16(view, localHeaderOffset + 8);
    if ((localFlags & 0x1) !== 0 || localMethod !== method) throw corruptZipError();
    const localNameLength = readUint16(view, localHeaderOffset + 26);
    const localExtraLength = readUint16(view, localHeaderOffset + 28);
    const dataStart = localHeaderOffset + 30 + localNameLength + localExtraLength;
    if (dataStart > length || compressedSize > length - dataStart) {
      throw corruptZipError();
    }
    const compressed = bytes.subarray(dataStart, dataStart + compressedSize);

    let data: Uint8Array;
    if (method === 0) {
      if (compressedSize !== uncompressedSize) throw corruptZipError();
      data = compressed.slice();
    } else {
      try {
        // 除声明大小外再用 maxOutputLength 兜底，防止伪造声明大小的解压炸弹。
        const inflated = inflateRawSync(compressed, {
          maxOutputLength: Math.max(1, uncompressedSize)
        });
        data = new Uint8Array(inflated.buffer, inflated.byteOffset, inflated.byteLength);
      } catch {
        throw corruptZipError();
      }
    }
    if (data.length !== uncompressedSize) throw corruptZipError();
    if (crc32(data) !== crc) throw corruptZipError();
    files.set(entryName, data);
  }

  return files;
}

// ---------------------------------------------------------------------------
// 轻量 XML 解析器：保留命名空间前缀、属性、CDATA/注释/自闭合标签与实体解码
// ---------------------------------------------------------------------------

interface XmlElement {
  readonly name: string;
  readonly prefix: string;
  readonly localName: string;
  readonly attrs: Record<string, string>;
  readonly children: XmlNode[];
}

type XmlNode = XmlElement | string;

function decodeXmlEntities(text: string): string {
  if (!text.includes('&')) return text;
  return text.replace(
    /&(#(?:[xX][0-9a-fA-F]+|\d+)|amp|lt|gt|quot|apos);/g,
    (match, body: string): string => {
      switch (body) {
        case 'amp':
          return '&';
        case 'lt':
          return '<';
        case 'gt':
          return '>';
        case 'quot':
          return '"';
        case 'apos':
          return "'";
        default:
          break;
      }
      if (body.startsWith('#')) {
        const isHex = body[1] === 'x' || body[1] === 'X';
        const code = Number.parseInt(body.slice(isHex ? 2 : 1), isHex ? 16 : 10);
        if (
          Number.isInteger(code) &&
          code >= 0 &&
          code <= 0x10ffff &&
          !(code >= 0xd800 && code <= 0xdfff)
        ) {
          try {
            return String.fromCodePoint(code);
          } catch {
            return match;
          }
        }
      }
      return match;
    }
  );
}

function parseXml(source: string): XmlElement {
  const documentNode: XmlElement = {
    name: '#document',
    prefix: '',
    localName: '#document',
    attrs: Object.create(null) as Record<string, string>,
    children: []
  };
  const stack: XmlElement[] = [documentNode];
  const text = source.charCodeAt(0) === 0xfeff ? source.slice(1) : source;
  const length = text.length;
  let index = 0;

  const appendText = (value: string): void => {
    if (!value) return;
    stack[stack.length - 1]!.children.push(value);
  };

  while (index < length) {
    const lt = text.indexOf('<', index);
    if (lt === -1) {
      appendText(decodeXmlEntities(text.slice(index)));
      break;
    }
    if (lt > index) appendText(decodeXmlEntities(text.slice(index, lt)));
    index = lt;

    if (text.startsWith('<!--', index)) {
      const end = text.indexOf('-->', index + 4);
      if (end === -1) break;
      index = end + 3;
      continue;
    }
    if (text.startsWith('<![CDATA[', index)) {
      const end = text.indexOf(']]>', index + 9);
      if (end === -1) break;
      appendText(text.slice(index + 9, end));
      index = end + 3;
      continue;
    }
    if (text.startsWith('<?', index)) {
      const end = text.indexOf('?>', index + 2);
      if (end === -1) break;
      index = end + 2;
      continue;
    }
    if (text.startsWith('<!', index)) {
      // DOCTYPE 等声明：跳过配对 '>'（兼顾 [] 内部子集）。
      let cursor = index + 2;
      let bracketDepth = 0;
      while (cursor < length) {
        const char = text[cursor]!;
        if (char === '[') bracketDepth += 1;
        else if (char === ']') bracketDepth = Math.max(0, bracketDepth - 1);
        else if (char === '>' && bracketDepth === 0) {
          cursor += 1;
          break;
        }
        cursor += 1;
      }
      index = cursor;
      continue;
    }
    if (text.startsWith('</', index)) {
      const end = text.indexOf('>', index + 2);
      if (end === -1) break;
      const closeName = text.slice(index + 2, end).trim();
      for (let depth = stack.length - 1; depth >= 1; depth -= 1) {
        if (stack[depth]!.name === closeName) {
          stack.length = depth;
          break;
        }
      }
      index = end + 1;
      continue;
    }

    // 开始标签
    let cursor = index + 1;
    const nameStart = cursor;
    while (cursor < length && !/[\s/>]/.test(text[cursor]!)) cursor += 1;
    const name = text.slice(nameStart, cursor);
    if (!name) {
      index += 1;
      continue;
    }
    const attrs = Object.create(null) as Record<string, string>;
    let selfClosing = false;
    let closed = false;
    while (cursor < length) {
      while (cursor < length && /\s/.test(text[cursor]!)) cursor += 1;
      if (cursor >= length) break;
      const char = text[cursor]!;
      if (char === '>') {
        cursor += 1;
        closed = true;
        break;
      }
      if (char === '/' && text[cursor + 1] === '>') {
        cursor += 2;
        selfClosing = true;
        closed = true;
        break;
      }
      const attrStart = cursor;
      while (cursor < length && !/[\s=/>]/.test(text[cursor]!)) cursor += 1;
      const attrName = text.slice(attrStart, cursor);
      if (!attrName) {
        cursor += 1;
        continue;
      }
      while (cursor < length && /\s/.test(text[cursor]!)) cursor += 1;
      let attrValue = '';
      if (text[cursor] === '=') {
        cursor += 1;
        while (cursor < length && /\s/.test(text[cursor]!)) cursor += 1;
        const quote = text[cursor];
        if (quote === '"' || quote === "'") {
          cursor += 1;
          const valueStart = cursor;
          const end = text.indexOf(quote, cursor);
          if (end === -1) {
            attrValue = text.slice(valueStart);
            cursor = length;
          } else {
            attrValue = text.slice(valueStart, end);
            cursor = end + 1;
          }
        } else {
          const valueStart = cursor;
          while (cursor < length && !/[\s>]/.test(text[cursor]!)) cursor += 1;
          attrValue = text.slice(valueStart, cursor);
        }
      }
      attrs[attrName] = decodeXmlEntities(attrValue);
    }
    if (!closed) break;

    const colon = name.indexOf(':');
    const prefix = colon > 0 ? name.slice(0, colon) : '';
    const localName = colon > 0 ? name.slice(colon + 1) : name;
    const element: XmlElement = { name, prefix, localName, attrs, children: [] };
    stack[stack.length - 1]!.children.push(element);
    if (!selfClosing) {
      if (stack.length >= MAX_XML_DEPTH) {
        throw new Error('PPTX 文件结构损坏（XML 嵌套过深）');
      }
      stack.push(element);
    }
    index = cursor;
  }

  return documentNode;
}

function isElement(node: XmlNode): node is XmlElement {
  return typeof node !== 'string';
}

function elementChildren(element: XmlElement): XmlElement[] {
  return element.children.filter(isElement);
}

function directChild(
  element: XmlElement,
  localName: string,
  prefix?: string
): XmlElement | undefined {
  for (const child of element.children) {
    if (!isElement(child)) continue;
    if (child.localName !== localName) continue;
    if (prefix !== undefined && child.prefix !== prefix) continue;
    return child;
  }
  return undefined;
}

function findDescendant(
  element: XmlElement,
  localName: string,
  prefix?: string
): XmlElement | undefined {
  for (const child of element.children) {
    if (!isElement(child)) continue;
    if (child.localName === localName && (prefix === undefined || child.prefix === prefix)) {
      return child;
    }
    const nested = findDescendant(child, localName, prefix);
    if (nested) return nested;
  }
  return undefined;
}

function findDescendants(element: XmlElement, localName: string, prefix?: string): XmlElement[] {
  const result: XmlElement[] = [];
  const visit = (node: XmlElement): void => {
    for (const child of node.children) {
      if (!isElement(child)) continue;
      if (child.localName === localName && (prefix === undefined || child.prefix === prefix)) {
        result.push(child);
      }
      visit(child);
    }
  };
  visit(element);
  return result;
}

function attrByLocalName(
  element: XmlElement,
  localName: string,
  prefix?: string
): string | undefined {
  for (const [key, value] of Object.entries(element.attrs)) {
    const colon = key.indexOf(':');
    const keyPrefix = colon > 0 ? key.slice(0, colon) : '';
    const keyLocal = colon > 0 ? key.slice(colon + 1) : key;
    if (keyLocal !== localName) continue;
    if (prefix !== undefined && keyPrefix !== prefix) continue;
    return value;
  }
  return undefined;
}

function textContent(element: XmlElement): string {
  let output = '';
  for (const child of element.children) {
    output += isElement(child) ? textContent(child) : child;
  }
  return output;
}

// ---------------------------------------------------------------------------
// OOXML 渲染
// ---------------------------------------------------------------------------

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

/** 提取 OMML 中所有 m:t 文本（按文档顺序拼接），用于行内/块级公式。 */
function collectMathText(element: XmlElement): string {
  let output = '';
  const visit = (node: XmlNode): void => {
    if (!isElement(node)) return;
    if (node.localName === 't' && (node.prefix === 'm' || node.prefix === '')) {
      output += textContent(node);
      return;
    }
    for (const child of node.children) visit(child);
  };
  for (const child of element.children) visit(child);
  return output.replace(/\s+/g, ' ').trim();
}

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
        const latex = collectMathText(child);
        if (latex) tokens.push({ kind: 'blockMath', latex });
        found = true;
        continue;
      }
      if (isMathElement(child, 'oMath')) {
        const latex = collectMathText(child);
        if (latex) tokens.push({ kind: 'inlineMath', latex });
        found = true;
        continue;
      }
      visit(child);
    }
  };
  visit(element);
  if (!found) {
    const latex = collectMathText(element);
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
        const latex = collectMathText(child);
        if (latex) tokens.push({ kind: 'blockMath', latex });
        continue;
      }
      if (isMathElement(child, 'oMath')) {
        const latex = collectMathText(child);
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
  return elementChildren(txBody).filter(
    (child) => isDrawingElement(child, 'p')
  );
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
  const rows = elementChildren(table).filter(
    (child) => isDrawingElement(child, 'tr')
  );
  if (rows.length === 0) return null;

  const matrix: string[][] = [];
  let columns = 0;
  for (const row of rows) {
    const cells = elementChildren(row).filter((child) => isDrawingElement(child, 'tc'));
    const values = cells.map((cell) => renderTableCell(cell));
    matrix.push(values);
    columns = Math.max(columns, values.length);
  }
  if (columns === 0) return null;
  if (!matrix.some((row) => row.some((cell) => cell.trim().length > 0))) return null;

  const padded = matrix.map((row) => {
    const copy = row.slice();
    while (copy.length < columns) copy.push('');
    return copy;
  });
  const escapeCell = (cell: string): string => cell.replace(/\|/g, '\\|');
  const formatRow = (row: readonly string[]): string => `| ${row.map(escapeCell).join(' | ')} |`;
  const separator = `| ${Array.from({ length: columns }, () => '---').join(' | ')} |`;
  const lines = [formatRow(padded[0]!), separator];
  for (let index = 1; index < padded.length; index += 1) {
    lines.push(formatRow(padded[index]!));
  }
  return lines.join('\n');
}

interface Relationship {
  readonly target: string;
  readonly external: boolean;
}

function loadRelationships(
  files: ReadonlyMap<string, Uint8Array>,
  relsPath: string
): Map<string, Relationship> {
  const result = new Map<string, Relationship>();
  const relsBytes = files.get(relsPath);
  if (!relsBytes) return result;
  const documentNode = parseXml(decodeUtf8(relsBytes));
  for (const relationship of findDescendants(documentNode, 'Relationship')) {
    const id = relationship.attrs['Id'] ?? relationship.attrs['id'];
    const target = relationship.attrs['Target'] ?? relationship.attrs['target'];
    if (!id || !target) continue;
    const mode = relationship.attrs['TargetMode'] ?? relationship.attrs['targetMode'] ?? '';
    result.set(id, { target, external: mode.toLowerCase() === 'external' });
  }
  return result;
}

/** 将 OPC 关系目标解析为 ZIP 内规范路径；拒绝越出包根部的路径。 */
function resolvePartPath(baseDir: string, target: string): string | null {
  const value = target.trim().replace(/\\/g, '/');
  if (!value) return null;
  if (value.startsWith('//') || /^[A-Za-z]:/.test(value)) return null;
  const raw = value.startsWith('/') ? value.slice(1) : `${baseDir}/${value}`;
  const segments: string[] = [];
  for (const segment of raw.split('/')) {
    if (!segment || segment === '.') continue;
    if (segment === '..') {
      if (segments.length === 0) return null;
      segments.pop();
      continue;
    }
    segments.push(segment);
  }
  return segments.length > 0 ? segments.join('/') : null;
}

function decodePartPath(path: string): string {
  try {
    return decodeURIComponent(path);
  } catch {
    return path;
  }
}

function findExistingPart(files: ReadonlyMap<string, Uint8Array>, path: string): string | null {
  if (files.has(path)) return path;
  const decoded = decodePartPath(path);
  if (files.has(decoded)) return decoded;
  return null;
}

function dirOfPart(partPath: string): string {
  const slash = partPath.lastIndexOf('/');
  return slash >= 0 ? partPath.slice(0, slash) : '';
}

function relsPathForPart(partPath: string): string {
  const slash = partPath.lastIndexOf('/');
  const dir = slash >= 0 ? partPath.slice(0, slash) : '';
  const base = slash >= 0 ? partPath.slice(slash + 1) : partPath;
  return dir ? `${dir}/_rels/${base}.rels` : `_rels/${base}.rels`;
}

interface RenderContext {
  readonly pageNumber: number;
  readonly slideDir: string;
  readonly slideRelationships: ReadonlyMap<string, Relationship>;
  imageIndex: number;
}

function renderImage(picture: XmlElement, context: RenderContext): string {
  context.imageIndex += 1;
  const imageNumber = context.imageIndex;

  const cNvPr = findDescendant(picture, 'cNvPr', 'p') ?? findDescendant(picture, 'cNvPr');
  const name = (cNvPr?.attrs['name'] ?? '').replace(/\s+/g, ' ').trim();

  const blip = findDescendant(picture, 'blip', 'a') ?? findDescendant(picture, 'blip');
  const embed = blip
    ? (blip.attrs['r:embed'] ?? attrByLocalName(blip, 'embed', 'r') ?? attrByLocalName(blip, 'embed'))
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

function walkSlideTree(element: XmlElement, blocks: string[], context: RenderContext): void {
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

function resolveSlideParts(
  files: ReadonlyMap<string, Uint8Array>,
  presentationDocument: XmlElement
): string[] {
  const relationships = loadRelationships(files, 'ppt/_rels/presentation.xml.rels');
  const sldIdLst = findDescendant(presentationDocument, 'sldIdLst', 'p') ?? findDescendant(presentationDocument, 'sldIdLst');

  if (sldIdLst && relationships.size > 0) {
    const slideIds = elementChildren(sldIdLst).filter((child) =>
      child.localName === 'sldId' && (child.prefix === 'p' || child.prefix === '')
    );
    const ordered: string[] = [];
    let allResolved = slideIds.length > 0;
    for (const slideId of slideIds) {
      const relId = slideId.attrs['r:id'] ?? attrByLocalName(slideId, 'id', 'r');
      if (!relId) {
        allResolved = false;
        continue;
      }
      const relationship = relationships.get(relId);
      if (!relationship || relationship.external) {
        allResolved = false;
        continue;
      }
      const targetPath = resolvePartPath('ppt', relationship.target);
      const existing = targetPath ? findExistingPart(files, targetPath) : null;
      if (!existing) {
        allResolved = false;
        continue;
      }
      ordered.push(existing);
    }
    if (allResolved) return ordered;
  }

  // 回退：按 ppt/slides/slideN.xml 的数字顺序排列。
  const fallback: Array<{ readonly part: string; readonly number: number }> = [];
  for (const name of files.keys()) {
    const match = /^ppt\/slides\/slide(\d+)\.xml$/.exec(name);
    if (!match) continue;
    fallback.push({ part: name, number: Number.parseInt(match[1]!, 10) });
  }
  fallback.sort((left, right) => {
    if (left.number !== right.number) return left.number - right.number;
    return left.part < right.part ? -1 : left.part > right.part ? 1 : 0;
  });
  return fallback.map((item) => item.part);
}

/**
 * 将 PPTX 字节解析为结构化 Markdown：
 * - 文档以 `# ${title}` 开头，每页以 `## 第 n 页幻灯片` 定位；
 * - 标题占位符输出 `###`，多级项目符号输出列表，表格输出 GFM 表格；
 * - OMML 公式按块级/行内保留，图片输出带幻灯片页码与序号的引用定位；
 * - 按 spTree 文档顺序输出，跳过空内容；signal 取消时抛出含“消化已取消”的错误。
 */
export function digestPptx(bytes: Uint8Array, options: { title: string; signal?: AbortSignal }): string {
  const { title, signal } = options;
  throwIfAborted(signal);

  const files = readZipEntries(bytes);
  throwIfAborted(signal);

  const presentationBytes = files.get(PRESENTATION_PART);
  if (!presentationBytes) throw new Error(MISSING_PRESENTATION_MESSAGE);
  const presentationDocument = parseXml(decodeUtf8(presentationBytes));
  const slideParts = resolveSlideParts(files, presentationDocument);
  if (slideParts.length > MAX_SLIDES) {
    throw new Error(`PPTX 幻灯片数量超过上限（最多 ${MAX_SLIDES} 页）`);
  }

  const blocks: string[] = [`# ${title}`];
  for (let index = 0; index < slideParts.length; index += 1) {
    throwIfAborted(signal);
    const partPath = slideParts[index]!;
    const pageNumber = index + 1;
    blocks.push(`## 第 ${pageNumber} 页幻灯片`);

    const slideBytes = files.get(partPath);
    if (!slideBytes) continue;
    const slideDocument = parseXml(decodeUtf8(slideBytes));
    const context: RenderContext = {
      pageNumber,
      slideDir: dirOfPart(partPath),
      slideRelationships: loadRelationships(files, relsPathForPart(partPath)),
      imageIndex: 0
    };
    const slideBlocks: string[] = [];
    const spTree =
      findDescendant(slideDocument, 'spTree', 'p') ?? findDescendant(slideDocument, 'spTree');
    if (spTree) walkSlideTree(spTree, slideBlocks, context);
    blocks.push(...slideBlocks.filter((block) => block.trim().length > 0));
  }

  return `${blocks.join('\n\n')}\n`;
}
