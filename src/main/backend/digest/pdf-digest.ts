import { inflateRawSync, inflateSync } from 'node:zlib';

/**
 * PDF 文字层本地解析器（零依赖，仅使用 Node 内置 zlib）。
 *
 * 流程：验证文件头 -> 线性扫描间接对象（字符串/字典/流/对象流）-> 加密检查 ->
 * 按页面树收集页面 -> 解码内容流并解释文本/图片操作符 -> 按坐标重排为行 ->
 * 输出结构化 Markdown（标题、表格、公式、图片位置、页码）。
 *
 * 所有面向用户的失败都通过 PdfError 抛出可读中文消息；顶层兜底把意外异常包装为 Error，
 * 并设置了对象/页数/流解压/操作符/文本项等上限，防止畸形 PDF 导致挂死或内存失控。
 */

const MAX_PAGES = 2000;
const MAX_OBJECTS = 200_000;
const MAX_PARSE_DEPTH = 64;
const MAX_ARRAY_ITEMS = 500_000;
const MAX_DICT_ENTRIES = 100_000;
const MAX_STREAM_BYTES = 64 * 1024 * 1024;
const MAX_TOTAL_DECOMPRESSED_BYTES = 256 * 1024 * 1024;
const MAX_INPUT_BYTES = 256 * 1024 * 1024;
const MAX_CONTENT_OPERANDS = 4096;
const MAX_OPERATORS_PER_PAGE = 2_000_000;
const MAX_TEXT_ITEMS_PER_PAGE = 200_000;
const MAX_CMAP_TOKENS = 2_000_000;
const MAX_CMAP_ENTRIES = 500_000;
const MAX_FORM_DEPTH = 8;
const MAX_GS_DEPTH = 1024;
const MAX_FORMULA_LINE_LENGTH = 120;
const MAX_OBJSTM_COUNT = 100_000;
/** TJ 数字小于等于该值（千分之一字号）时视为词间空格。 */
const TJ_SPACE_THRESHOLD = -200;

class PdfError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PdfError';
  }
}

function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted) throw new PdfError('消化已取消');
}

function isWhitespaceCode(code: number): boolean {
  return code === 0 || code === 9 || code === 10 || code === 12 || code === 13 || code === 32;
}

function isWhitespaceChar(ch: string | undefined): boolean {
  if (ch === undefined || ch.length === 0) return false;
  return isWhitespaceCode(ch.charCodeAt(0));
}

function isDelimiterCode(code: number): boolean {
  return (
    code === 40 || // (
    code === 41 || // )
    code === 60 || // <
    code === 62 || // >
    code === 91 || // [
    code === 93 || // ]
    code === 123 || // {
    code === 125 || // }
    code === 47 || // /
    code === 37 // %
  );
}

function isDelimiterChar(ch: string | undefined): boolean {
  if (ch === undefined || ch.length === 0) return false;
  return isDelimiterCode(ch.charCodeAt(0));
}

function isTokenBoundary(text: string, pos: number): boolean {
  if (pos >= text.length) return true;
  const code = text.charCodeAt(pos);
  return isWhitespaceCode(code) || isDelimiterCode(code);
}

function bytesToLatin1(bytes: Uint8Array): string {
  if (bytes.byteLength === 0) return '';
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('latin1');
}

function latin1SliceToBytes(text: string, start: number, end: number): Uint8Array {
  const length = Math.max(0, end - start);
  const out = new Uint8Array(length);
  for (let index = 0; index < length; index += 1) {
    out[index] = text.charCodeAt(start + index) & 0xff;
  }
  return out;
}

/* -------------------------------------------------------------------------- */
/* PDF 对象模型与对象解析                                                     */
/* -------------------------------------------------------------------------- */

type PdfValue =
  | number
  | boolean
  | null
  | PdfName
  | PdfString
  | PdfRef
  | PdfDict
  | PdfStream
  | PdfValue[];

class PdfName {
  constructor(readonly name: string) {}
}

class PdfString {
  constructor(readonly bytes: Uint8Array) {}
}

class PdfRef {
  constructor(
    readonly num: number,
    readonly gen: number
  ) {}
}

class PdfDict {
  readonly entries = new Map<string, PdfValue>();

  get(key: string): PdfValue | undefined {
    return this.entries.get(key);
  }

  has(key: string): boolean {
    return this.entries.has(key);
  }
}

class PdfStream {
  constructor(
    readonly dict: PdfDict,
    readonly raw: Uint8Array
  ) {}
}

class PdfFile {
  readonly objects = new Map<number, PdfValue>();

  resolve(value: PdfValue | undefined): PdfValue | undefined {
    let current = value;
    let guard = 0;
    while (current instanceof PdfRef) {
      guard += 1;
      if (guard > 32) return undefined;
      current = this.objects.get(current.num);
    }
    return current;
  }
}

interface LiteralStringResult {
  readonly bytes: Uint8Array;
  readonly next: number;
}

/** 解析 PDF 字面字符串，处理转义、嵌套括号、八进制与跨行。 */
function readLiteralString(text: string, start: number): LiteralStringResult {
  let pos = start + 1; // 跳过 '('
  const length = text.length;
  const out: number[] = [];
  let depth = 1;

  while (pos < length) {
    const ch = text[pos]!;
    if (ch === '\\') {
      pos += 1;
      if (pos >= length) break;
      const esc = text[pos]!;
      pos += 1;
      switch (esc) {
        case 'n':
          out.push(10);
          break;
        case 'r':
          out.push(13);
          break;
        case 't':
          out.push(9);
          break;
        case 'b':
          out.push(8);
          break;
        case 'f':
          out.push(12);
          break;
        case '(':
          out.push(40);
          break;
        case ')':
          out.push(41);
          break;
        case '\\':
          out.push(92);
          break;
        case '\r':
          if (text[pos] === '\n') pos += 1;
          break;
        case '\n':
          break;
        default: {
          if (esc >= '0' && esc <= '7') {
            let octal = esc;
            let digits = 1;
            while (digits < 3 && pos < length) {
              const nextCh = text[pos]!;
              if (nextCh >= '0' && nextCh <= '7') {
                octal += nextCh;
                pos += 1;
                digits += 1;
              } else {
                break;
              }
            }
            out.push(parseInt(octal, 8) & 0xff);
          } else {
            out.push(esc.charCodeAt(0) & 0xff);
          }
          break;
        }
      }
      continue;
    }

    if (ch === '(') {
      depth += 1;
      out.push(40);
      pos += 1;
      continue;
    }
    if (ch === ')') {
      depth -= 1;
      pos += 1;
      if (depth === 0) return { bytes: Uint8Array.from(out), next: pos };
      out.push(41);
      continue;
    }
    if (ch === '\r') {
      pos += 1;
      if (text[pos] === '\n') pos += 1;
      out.push(10);
      continue;
    }
    if (ch === '\n') {
      pos += 1;
      out.push(10);
      continue;
    }
    out.push(ch.charCodeAt(0) & 0xff);
    pos += 1;
  }

  return { bytes: Uint8Array.from(out), next: pos };
}

function hexDigitValue(ch: string): number {
  const code = ch.charCodeAt(0);
  if (code >= 48 && code <= 57) return code - 48;
  if (code >= 65 && code <= 70) return code - 55;
  if (code >= 97 && code <= 102) return code - 87;
  return -1;
}

/** 解析 PDF 十六进制字符串，奇数位自动补 0。 */
function readHexString(text: string, start: number): LiteralStringResult {
  let pos = start + 1; // 跳过 '<'
  const length = text.length;
  const out: number[] = [];
  let high: number | null = null;

  while (pos < length) {
    const ch = text[pos]!;
    pos += 1;
    if (ch === '>') break;
    if (isWhitespaceCode(ch.charCodeAt(0))) continue;
    const value = hexDigitValue(ch);
    if (value < 0) continue;
    if (high === null) {
      high = value;
    } else {
      out.push((high << 4) | value);
      high = null;
    }
  }
  if (high !== null) out.push(high << 4);
  return { bytes: Uint8Array.from(out), next: pos };
}

/** PDF 对象值解析器：数字/名字/字符串/数组/字典/间接引用。 */
class ValueParser {
  pos: number;

  constructor(
    private readonly text: string,
    start = 0
  ) {
    this.pos = start;
  }

  atEnd(): boolean {
    return this.pos >= this.text.length;
  }

  skipWs(): void {
    const text = this.text;
    while (this.pos < text.length) {
      const code = text.charCodeAt(this.pos);
      if (isWhitespaceCode(code)) {
        this.pos += 1;
        continue;
      }
      if (code === 37) {
        // 注释 % 直到行尾
        this.pos += 1;
        while (this.pos < text.length) {
          const c = text.charCodeAt(this.pos);
          if (c === 10 || c === 13) break;
          this.pos += 1;
        }
        continue;
      }
      break;
    }
  }

  parseValue(depth = 0): PdfValue {
    if (depth > MAX_PARSE_DEPTH) throw new PdfError('PDF 结构嵌套过深');
    this.skipWs();
    if (this.pos >= this.text.length) throw new PdfError('PDF 对象不完整');

    const ch = this.text[this.pos]!;
    if (ch === '/') return new PdfName(this.parseName());
    if (ch === '(') {
      const result = readLiteralString(this.text, this.pos);
      this.pos = result.next;
      return new PdfString(result.bytes);
    }
    if (ch === '<') {
      if (this.text[this.pos + 1] === '<') return this.parseDict(depth);
      const result = readHexString(this.text, this.pos);
      this.pos = result.next;
      return new PdfString(result.bytes);
    }
    if (ch === '[') return this.parseArray(depth);
    if (ch === ']' || ch === '>' || ch === ')' || ch === '{' || ch === '}') {
      throw new PdfError('PDF 对象格式错误');
    }
    if (ch === '+' || ch === '-' || ch === '.' || (ch >= '0' && ch <= '9')) {
      return this.parseNumberOrRef();
    }

    const start = this.pos;
    while (this.pos < this.text.length) {
      const code = this.text.charCodeAt(this.pos);
      if (isWhitespaceCode(code) || isDelimiterCode(code)) break;
      this.pos += 1;
    }
    if (this.pos === start) throw new PdfError('PDF 对象格式错误');
    const word = this.text.slice(start, this.pos);
    if (word === 'true') return true;
    if (word === 'false') return false;
    if (word === 'null') return null;
    throw new PdfError(`PDF 对象包含无法识别的关键字：${word.slice(0, 24)}`);
  }

  private parseNumberOrRef(): PdfValue {
    const first = this.readNumber();
    const afterFirst = this.pos;

    if (Number.isInteger(first) && first >= 0) {
      this.skipWs();
      if (this.pos < this.text.length) {
        const code = this.text.charCodeAt(this.pos);
        if (code >= 48 && code <= 57) {
          let second: number;
          try {
            second = this.readNumber();
          } catch {
            this.pos = afterFirst;
            return first;
          }
          if (Number.isInteger(second) && second >= 0) {
            this.skipWs();
            if (this.text[this.pos] === 'R' && isTokenBoundary(this.text, this.pos + 1)) {
              this.pos += 1;
              return new PdfRef(first, second);
            }
          }
        }
      }
      this.pos = afterFirst;
    }

    return first;
  }

  private readNumber(): number {
    const text = this.text;
    const start = this.pos;
    let pos = start;
    if (text[pos] === '+' || text[pos] === '-') pos += 1;
    let digits = 0;
    let dotSeen = false;
    while (pos < text.length) {
      const code = text.charCodeAt(pos);
      if (code >= 48 && code <= 57) {
        digits += 1;
        pos += 1;
      } else if (code === 46 && !dotSeen) {
        dotSeen = true;
        pos += 1;
      } else {
        break;
      }
    }
    if (digits === 0) throw new PdfError('PDF 数字格式错误');
    const value = Number(text.slice(start, pos));
    if (!Number.isFinite(value)) throw new PdfError('PDF 数字格式错误');
    this.pos = pos;
    return value;
  }

  parseName(): string {
    const text = this.text;
    if (text[this.pos] !== '/') throw new PdfError('PDF 名字格式错误');
    this.pos += 1;
    let result = '';
    while (this.pos < text.length) {
      const code = text.charCodeAt(this.pos);
      if (isWhitespaceCode(code) || isDelimiterCode(code)) break;
      if (code === 35) {
        // #xx 十六进制转义
        const hex = text.slice(this.pos + 1, this.pos + 3);
        if (/^[0-9A-Fa-f]{2}$/.test(hex)) {
          result += String.fromCharCode(parseInt(hex, 16));
          this.pos += 3;
          continue;
        }
      }
      result += text[this.pos]!;
      this.pos += 1;
    }
    return result;
  }

  private parseArray(depth: number): PdfValue[] {
    this.pos += 1; // [
    const items: PdfValue[] = [];
    for (;;) {
      this.skipWs();
      if (this.pos >= this.text.length) throw new PdfError('PDF 数组未闭合');
      if (this.text[this.pos] === ']') {
        this.pos += 1;
        return items;
      }
      items.push(this.parseValue(depth + 1));
      if (items.length > MAX_ARRAY_ITEMS) throw new PdfError('PDF 数组元素过多');
    }
  }

  private parseDict(depth: number): PdfDict {
    this.pos += 2; // <<
    const dict = new PdfDict();
    let count = 0;
    for (;;) {
      this.skipWs();
      if (this.pos >= this.text.length) throw new PdfError('PDF 字典未闭合');
      if (this.text[this.pos] === '>' && this.text[this.pos + 1] === '>') {
        this.pos += 2;
        return dict;
      }
      if (this.text[this.pos] !== '/') throw new PdfError('PDF 字典键必须是名字');
      const key = this.parseName();
      this.skipWs();
      if (this.pos >= this.text.length) throw new PdfError('PDF 字典未闭合');
      let value: PdfValue;
      if (this.text[this.pos] === '>' && this.text[this.pos + 1] === '>') {
        value = null;
      } else {
        value = this.parseValue(depth + 1);
      }
      dict.entries.set(key, value);
      count += 1;
      if (count > MAX_DICT_ENTRIES) throw new PdfError('PDF 字典条目过多');
    }
  }
}

function findStreamDataStart(text: string, keywordEnd: number): number {
  let pos = keywordEnd;
  while (pos < text.length && (text[pos] === ' ' || text[pos] === '\t')) pos += 1;
  if (text[pos] === '\r') {
    pos += 1;
    if (text[pos] === '\n') pos += 1;
  } else if (text[pos] === '\n') {
    pos += 1;
  }
  return pos;
}

interface StreamRange {
  readonly start: number;
  readonly end: number;
  readonly afterEndstream: number;
}

function locateStreamData(
  text: string,
  dataStart: number,
  dict: PdfDict,
  objects: ReadonlyMap<number, PdfValue>
): StreamRange {
  let lengthValue = dict.get('Length');
  if (lengthValue instanceof PdfRef) {
    const resolved = objects.get(lengthValue.num);
    lengthValue = typeof resolved === 'number' ? resolved : undefined;
  }

  if (
    typeof lengthValue === 'number' &&
    Number.isFinite(lengthValue) &&
    lengthValue >= 0 &&
    dataStart + lengthValue <= text.length
  ) {
    const end = dataStart + lengthValue;
    let probe = end;
    while (probe < text.length && isWhitespaceCode(text.charCodeAt(probe))) probe += 1;
    if (text.startsWith('endstream', probe)) {
      return { start: dataStart, end, afterEndstream: probe + 9 };
    }
  }

  // /Length 缺失或不可靠时退回搜索 endstream。
  const index = text.indexOf('endstream', dataStart);
  if (index < 0) {
    return { start: dataStart, end: text.length, afterEndstream: text.length };
  }
  let end = index;
  if (end > dataStart && text[end - 1] === '\n') {
    end -= 1;
    if (end > dataStart && text[end - 1] === '\r') end -= 1;
  } else if (end > dataStart && text[end - 1] === '\r') {
    end -= 1;
  }
  return { start: dataStart, end, afterEndstream: index + 9 };
}

interface ParsedStructure {
  readonly file: PdfFile;
  readonly rootDicts: PdfDict[];
}

const OBJECT_HEADER_REGEX = /(\d+)[\x00\t\n\f\r ]+(\d+)[\x00\t\n\f\r ]*obj\b/g;
const TRAILER_REGEX = /trailer\b/g;

function parsePdfStructure(pdfText: string, signal: AbortSignal | undefined): ParsedStructure {
  const file = new PdfFile();
  let cursor = 0;
  let guard = 0;

  while (cursor < pdfText.length) {
    OBJECT_HEADER_REGEX.lastIndex = cursor;
    const match = OBJECT_HEADER_REGEX.exec(pdfText);
    if (!match) break;

    const headerStart = match.index;
    const headerEnd = headerStart + match[0].length;
    const objectNumber = Number(match[1]);
    const generation = Number(match[2]);
    let nextCursor = headerEnd;

    if (
      Number.isSafeInteger(objectNumber) &&
      objectNumber > 0 &&
      Number.isSafeInteger(generation) &&
      generation >= 0 &&
      generation <= 65535
    ) {
      const parser = new ValueParser(pdfText, headerEnd);
      let parsedOk = false;
      let parsedValue: PdfValue = null;

      try {
        parser.skipWs();
        const value = parser.parseValue(0);
        parser.skipWs();
        if (
          value instanceof PdfDict &&
          pdfText.startsWith('stream', parser.pos) &&
          isTokenBoundary(pdfText, parser.pos + 6)
        ) {
          const dataStart = findStreamDataStart(pdfText, parser.pos + 6);
          const range = locateStreamData(pdfText, dataStart, value, file.objects);
          const raw = latin1SliceToBytes(pdfText, range.start, range.end);
          parsedValue = new PdfStream(value, raw);
          nextCursor = range.afterEndstream;
        } else {
          parsedValue = value;
          nextCursor = parser.pos;
        }
        parsedOk = true;
      } catch {
        // 单个畸形对象跳过，继续扫描；最后若无页面再抛可读错误。
        parsedOk = false;
        nextCursor = headerEnd;
      }

      if (parsedOk) {
        file.objects.set(objectNumber, parsedValue);
        if (file.objects.size > MAX_OBJECTS) throw new PdfError('PDF 对象数量超过上限');
      }
    }

    if (nextCursor <= headerStart) nextCursor = headerEnd;
    cursor = nextCursor;
    guard += 1;
    if (guard > 2_000_000) throw new PdfError('PDF 对象数量超过上限');
    if (guard % 256 === 0) throwIfAborted(signal);
  }

  const trailers: PdfDict[] = [];
  let trailerGuard = 0;
  for (;;) {
    const match = TRAILER_REGEX.exec(pdfText);
    if (!match) break;
    trailerGuard += 1;
    if (trailerGuard > 100_000) break;
    const parser = new ValueParser(pdfText, match.index + match[0].length);
    try {
      parser.skipWs();
      const value = parser.parseValue(0);
      if (value instanceof PdfDict) trailers.push(value);
    } catch {
      // 忽略畸形 trailer。
    }
  }

  const rootDicts: PdfDict[] = [...trailers];
  for (const value of file.objects.values()) {
    if (value instanceof PdfStream) {
      const type = asName(file, value.dict.get('Type'));
      if (type === 'XRef') rootDicts.push(value.dict);
    } else if (value instanceof PdfDict) {
      const type = asName(file, value.get('Type'));
      if (type === 'XRef') rootDicts.push(value);
    }
  }

  return { file, rootDicts };
}

/* -------------------------------------------------------------------------- */
/* 流解码                                                                     */
/* -------------------------------------------------------------------------- */

interface DecodeContext {
  totalDecodedBytes: number;
}

function asName(file: PdfFile, value: PdfValue | undefined): string | undefined {
  const resolved = file.resolve(value);
  return resolved instanceof PdfName ? resolved.name : undefined;
}

function asNumber(file: PdfFile, value: PdfValue | undefined): number | undefined {
  const resolved = file.resolve(value);
  return typeof resolved === 'number' && Number.isFinite(resolved) ? resolved : undefined;
}

function asDict(file: PdfFile, value: PdfValue | undefined): PdfDict | undefined {
  const resolved = file.resolve(value);
  if (resolved instanceof PdfDict) return resolved;
  if (resolved instanceof PdfStream) return resolved.dict;
  return undefined;
}

function isOutputLimitError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const candidate = error as { code?: unknown; message?: unknown };
  return (
    candidate.code === 'ERR_BUFFER_TOO_LARGE' ||
    (typeof candidate.message === 'string' && candidate.message.includes('maxOutputLength'))
  );
}

function inflatePdfBuffer(data: Uint8Array): Uint8Array {
  try {
    return new Uint8Array(inflateSync(data, { maxOutputLength: MAX_STREAM_BYTES }));
  } catch (error) {
    if (isOutputLimitError(error)) throw new PdfError('PDF 流解压大小超过上限');
    try {
      return new Uint8Array(inflateRawSync(data, { maxOutputLength: MAX_STREAM_BYTES }));
    } catch (rawError) {
      if (isOutputLimitError(rawError)) throw new PdfError('PDF 流解压大小超过上限');
      throw new PdfError('PDF 流解压失败');
    }
  }
}

function paethPredictor(left: number, up: number, upLeft: number): number {
  const estimate = left + up - upLeft;
  const leftDistance = Math.abs(estimate - left);
  const upDistance = Math.abs(estimate - up);
  const upLeftDistance = Math.abs(estimate - upLeft);
  if (leftDistance <= upDistance && leftDistance <= upLeftDistance) return left;
  if (upDistance <= upLeftDistance) return up;
  return upLeft;
}

function applyPdfPredictor(data: Uint8Array, file: PdfFile, parms: PdfDict | undefined): Uint8Array {
  if (!parms) return data;
  const predictor = Math.trunc(asNumber(file, parms.get('Predictor')) ?? 1);
  if (predictor <= 1) return data;
  const colors = Math.max(1, Math.trunc(asNumber(file, parms.get('Colors')) ?? 1));
  const bitsPerComponent = Math.max(1, Math.trunc(asNumber(file, parms.get('BitsPerComponent')) ?? 8));
  const columns = Math.max(1, Math.trunc(asNumber(file, parms.get('Columns')) ?? 1));
  const bytesPerPixel = Math.max(1, Math.ceil((colors * bitsPerComponent) / 8));
  const rowBytes = Math.ceil((columns * colors * bitsPerComponent) / 8);
  if (rowBytes <= 0) return data;

  if (predictor === 2) {
    if (bitsPerComponent !== 8 || data.length % rowBytes !== 0) return data;
    const out = new Uint8Array(data);
    for (let row = 0; row < out.length; row += rowBytes) {
      for (let col = bytesPerPixel; col < rowBytes; col += 1) {
        out[row + col] = (out[row + col]! + out[row + col - bytesPerPixel]!) & 0xff;
      }
    }
    return out;
  }
  if (predictor < 10 || predictor > 15) {
    throw new PdfError('不支持的 PDF 流预测器');
  }
  const stride = rowBytes + 1;
  if (data.length % stride !== 0) return data;
  const rows = Math.floor(data.length / stride);
  const out = new Uint8Array(rows * rowBytes);
  let previousRow = new Uint8Array(rowBytes);
  for (let row = 0; row < rows; row += 1) {
    const filterType = data[row * stride]!;
    const rowStart = row * stride + 1;
    const current = new Uint8Array(rowBytes);
    for (let index = 0; index < rowBytes; index += 1) {
      const raw = data[rowStart + index]!;
      const left = index >= bytesPerPixel ? current[index - bytesPerPixel]! : 0;
      const up = previousRow[index]!;
      const upLeft = index >= bytesPerPixel ? previousRow[index - bytesPerPixel]! : 0;
      let value: number;
      switch (filterType) {
        case 0:
          value = raw;
          break;
        case 1:
          value = raw + left;
          break;
        case 2:
          value = raw + up;
          break;
        case 3:
          value = raw + ((left + up) >> 1);
          break;
        case 4:
          value = raw + paethPredictor(left, up, upLeft);
          break;
        default:
          value = raw;
          break;
      }
      current[index] = value & 0xff;
    }
    out.set(current, row * rowBytes);
    previousRow = current;
  }
  return out;
}

function decodeAsciiHex(data: Uint8Array): Uint8Array {
  const out: number[] = [];
  let high: number | null = null;
  for (const byte of data) {
    if (byte === 62) break; // '>'
    if (isWhitespaceCode(byte)) continue;
    const value = hexDigitValue(String.fromCharCode(byte));
    if (value < 0) continue;
    if (high === null) {
      high = value;
    } else {
      out.push((high << 4) | value);
      high = null;
    }
    if (out.length > MAX_STREAM_BYTES) throw new PdfError('PDF 流解压大小超过上限');
  }
  if (high !== null) out.push(high << 4);
  return Uint8Array.from(out);
}

function decodeAscii85(data: Uint8Array): Uint8Array {
  const out: number[] = [];
  let group: number[] = [];
  const pushGroup = (count: number): void => {
    let value = 0;
    for (let index = 0; index < 5; index += 1) {
      value = value * 85 + (group[index] ?? 84);
    }
    const bytes = [
      Math.floor(value / 16777216) & 0xff,
      Math.floor(value / 65536) & 0xff,
      Math.floor(value / 256) & 0xff,
      value & 0xff
    ];
    for (let index = 0; index < count; index += 1) out.push(bytes[index]!);
    if (out.length > MAX_STREAM_BYTES) throw new PdfError('PDF 流解压大小超过上限');
    group = [];
  };

  for (let pos = 0; pos < data.length; pos += 1) {
    const byte = data[pos]!;
    if (isWhitespaceCode(byte)) continue;
    if (byte === 126) break; // '~>'
    if (byte === 122 && group.length === 0) {
      // 'z'
      out.push(0, 0, 0, 0);
      if (out.length > MAX_STREAM_BYTES) throw new PdfError('PDF 流解压大小超过上限');
      continue;
    }
    if (byte < 33 || byte > 117) continue;
    if (byte === 60 && group.length === 0) continue; // 忽略 '<~' 开头里的 '<'
    group.push(byte - 33);
    if (group.length === 5) pushGroup(4);
  }
  if (group.length > 1) pushGroup(group.length - 1);
  return Uint8Array.from(out);
}

function decodeRunLength(data: Uint8Array): Uint8Array {
  const out: number[] = [];
  let pos = 0;
  while (pos < data.length) {
    const lengthByte = data[pos]!;
    pos += 1;
    if (lengthByte === 128) break;
    if (lengthByte < 128) {
      const count = lengthByte + 1;
      for (let index = 0; index < count && pos < data.length; index += 1) {
        out.push(data[pos]!);
        pos += 1;
      }
    } else {
      if (pos >= data.length) break;
      const byte = data[pos]!;
      pos += 1;
      const count = 257 - lengthByte;
      for (let index = 0; index < count; index += 1) out.push(byte);
    }
    if (out.length > MAX_STREAM_BYTES) throw new PdfError('PDF 流解压大小超过上限');
  }
  return Uint8Array.from(out);
}

function decodeLzw(data: Uint8Array, earlyChange: number): Uint8Array {
  let bitPosition = 0;
  const totalBits = data.length * 8;
  const readBits = (width: number): number | null => {
    if (bitPosition + width > totalBits) return null;
    let value = 0;
    for (let index = 0; index < width; index += 1) {
      const byte = data[Math.floor(bitPosition / 8)]!;
      const bit = (byte >> (7 - (bitPosition % 8))) & 1;
      value = (value << 1) | bit;
      bitPosition += 1;
    }
    return value;
  };

  let table: Uint8Array[] = [];
  let codeWidth = 9;
  let nextCode = 258;
  const resetTable = (): void => {
    table = [];
    for (let index = 0; index < 256; index += 1) table.push(Uint8Array.of(index));
    table.push(new Uint8Array(0), new Uint8Array(0));
    codeWidth = 9;
    nextCode = 258;
  };
  resetTable();

  const out: number[] = [];
  let previous: Uint8Array | null = null;
  for (;;) {
    const code = readBits(codeWidth);
    if (code === null) break;
    if (code === 256) {
      resetTable();
      previous = null;
      continue;
    }
    if (code === 257) break;
    let entry: Uint8Array;
    if (code < table.length && table[code]) {
      entry = table[code]!;
    } else if (code === nextCode && previous) {
      entry = new Uint8Array(previous.length + 1);
      entry.set(previous);
      entry[previous.length] = previous[0]!;
    } else {
      break;
    }
    for (const byte of entry) out.push(byte);
    if (out.length > MAX_STREAM_BYTES) throw new PdfError('PDF 流解压大小超过上限');
    if (previous) {
      const newEntry = new Uint8Array(previous.length + 1);
      newEntry.set(previous);
      newEntry[previous.length] = entry[0]!;
      table[nextCode] = newEntry;
      nextCode += 1;
      if (nextCode + earlyChange === 1 << codeWidth && codeWidth < 12) codeWidth += 1;
    }
    previous = entry;
  }
  return Uint8Array.from(out);
}

function decodeStreamBytes(file: PdfFile, stream: PdfStream, context: DecodeContext): Uint8Array {
  const filters: string[] = [];
  const filterValue = file.resolve(stream.dict.get('Filter'));
  if (filterValue instanceof PdfName) {
    filters.push(filterValue.name);
  } else if (Array.isArray(filterValue)) {
    for (const item of filterValue) {
      const resolved = file.resolve(item);
      if (resolved instanceof PdfName) filters.push(resolved.name);
    }
  }

  let data = stream.raw;
  if (data.byteLength > MAX_STREAM_BYTES) throw new PdfError('PDF 流大小超过上限');

  if (filters.length > 0) {
    const parmsRaw = file.resolve(stream.dict.get('DecodeParms'));
    for (let index = 0; index < filters.length; index += 1) {
      const filter = filters[index]!;
      let parms: PdfDict | undefined;
      if (parmsRaw instanceof PdfDict) {
        parms = index === 0 ? parmsRaw : undefined;
      } else if (Array.isArray(parmsRaw)) {
        const entry = file.resolve(parmsRaw[index]);
        if (entry instanceof PdfDict) parms = entry;
      }

      switch (filter) {
        case 'FlateDecode':
        case 'Fl':
          data = inflatePdfBuffer(data);
          data = applyPdfPredictor(data, file, parms);
          break;
        case 'ASCIIHexDecode':
        case 'AHx':
          data = decodeAsciiHex(data);
          break;
        case 'ASCII85Decode':
        case 'A85':
          data = decodeAscii85(data);
          break;
        case 'RunLengthDecode':
        case 'RL':
          data = decodeRunLength(data);
          break;
        case 'LZWDecode':
        case 'LZW': {
          const early = asNumber(file, parms?.get('EarlyChange')) ?? 1;
          data = decodeLzw(data, early === 0 ? 0 : 1);
          data = applyPdfPredictor(data, file, parms);
          break;
        }
        default:
          throw new PdfError(`不支持的 PDF 流过滤器：${filter}`);
      }
      if (data.byteLength > MAX_STREAM_BYTES) throw new PdfError('PDF 流解压大小超过上限');
    }
  }

  context.totalDecodedBytes += data.byteLength;
  if (context.totalDecodedBytes > MAX_TOTAL_DECOMPRESSED_BYTES) {
    throw new PdfError('PDF 流解压总量超过上限');
  }
  return data;
}

/* -------------------------------------------------------------------------- */
/* 对象流与页面树                                                             */
/* -------------------------------------------------------------------------- */

function assertNotEncrypted(file: PdfFile, rootDicts: readonly PdfDict[]): void {
  for (const trailer of rootDicts) {
    if (trailer.has('Encrypt')) throw new PdfError('PDF 已加密，无法提取文字层');
  }
  for (const value of file.objects.values()) {
    const dict = value instanceof PdfStream ? value.dict : value instanceof PdfDict ? value : undefined;
    if (dict && dict.has('Encrypt')) throw new PdfError('PDF 已加密，无法提取文字层');
  }
}

function expandObjectStreams(file: PdfFile, decodeContext: DecodeContext, signal: AbortSignal | undefined): void {
  const objectStreams: PdfStream[] = [];
  for (const value of file.objects.values()) {
    if (value instanceof PdfStream && asName(file, value.dict.get('Type')) === 'ObjStm') {
      objectStreams.push(value);
    }
  }

  for (const stream of objectStreams) {
    throwIfAborted(signal);
    const decoded = decodeStreamBytes(file, stream, decodeContext);
    const text = bytesToLatin1(decoded);
    const count = asNumber(file, stream.dict.get('N'));
    const first = asNumber(file, stream.dict.get('First'));
    if (
      count === undefined ||
      first === undefined ||
      !Number.isInteger(count) ||
      !Number.isInteger(first) ||
      count < 0 ||
      count > MAX_OBJSTM_COUNT ||
      first < 0 ||
      first > text.length
    ) {
      continue;
    }

    const headerText = text.slice(0, first);
    const numbers = headerText.match(/-?\d+/g)?.map((entry) => Number(entry)) ?? [];
    if (numbers.length < count * 2) continue;

    const entries: Array<{ num: number; offset: number }> = [];
    for (let index = 0; index < count; index += 1) {
      const num = numbers[index * 2];
      const offset = numbers[index * 2 + 1];
      if (
        num === undefined ||
        offset === undefined ||
        !Number.isSafeInteger(num) ||
        num <= 0 ||
        !Number.isSafeInteger(offset) ||
        offset < 0
      ) {
        continue;
      }
      entries.push({ num, offset });
    }

    const orderedEntries = [...entries].sort(
      (left, right) => left.offset - right.offset || left.num - right.num
    );
    for (let index = 0; index < orderedEntries.length; index += 1) {
      const entry = orderedEntries[index]!;
      const start = first + entry.offset;
      const nextStart =
        index + 1 < orderedEntries.length
          ? first + orderedEntries[index + 1]!.offset
          : text.length;
      const end = Math.min(text.length, Math.max(start, nextStart));
      if (start >= end) continue;
      const parser = new ValueParser(text.slice(start, end), 0);
      try {
        const value = parser.parseValue(0);
        if (!file.objects.has(entry.num)) file.objects.set(entry.num, value);
      } catch {
        // 跳过对象流内的畸形对象。
      }
    }
  }
}

interface CollectedPage {
  readonly dict: PdfDict;
  readonly resources: PdfDict | undefined;
}

function findCatalog(file: PdfFile, rootDicts: readonly PdfDict[]): PdfDict | undefined {
  for (const rootDict of rootDicts) {
    const root = asDict(file, rootDict.get('Root'));
    if (root) return root;
  }
  let catalog: PdfDict | undefined;
  for (const value of file.objects.values()) {
    if (value instanceof PdfDict && asName(file, value.get('Type')) === 'Catalog') {
      catalog = value;
    }
  }
  return catalog;
}

function collectPages(
  file: PdfFile,
  rootDicts: readonly PdfDict[],
  signal: AbortSignal | undefined
): CollectedPage[] {
  const pages: CollectedPage[] = [];
  const catalog = findCatalog(file, rootDicts);

  if (catalog) {
    const rootPagesValue = file.resolve(catalog.get('Pages'));
    const rootPages = rootPagesValue instanceof PdfDict ? rootPagesValue : undefined;
    if (rootPages) {
      const visited = new Set<PdfDict>();
      const walk = (node: PdfDict, inheritedResources: PdfDict | undefined, depth: number): void => {
        if (depth > MAX_PARSE_DEPTH || visited.has(node)) return;
        visited.add(node);
        const type = asName(file, node.get('Type'));
        const resources = asDict(file, node.get('Resources')) ?? inheritedResources;
        if (type === 'Pages') {
          const kidsValue = file.resolve(node.get('Kids'));
          if (Array.isArray(kidsValue)) {
            for (const kid of kidsValue) {
              const child = file.resolve(kid);
              if (child instanceof PdfDict) walk(child, resources, depth + 1);
            }
          }
          return;
        }
        if (type === 'Page') {
          if (pages.length >= MAX_PAGES) throw new PdfError(`PDF 页数超过上限（${MAX_PAGES} 页）`);
          pages.push({ dict: node, resources });
        }
      };
      walk(rootPages, undefined, 0);
    }
  }

  if (pages.length === 0) {
    // 无 Catalog/Pages 时退化：按对象号排序所有 /Type /Page。
    const fallback: Array<{ num: number; page: CollectedPage }> = [];
    for (const [num, value] of file.objects) {
      const resolved = file.resolve(value);
      if (resolved instanceof PdfDict && asName(file, resolved.get('Type')) === 'Page') {
        fallback.push({
          num,
          page: { dict: resolved, resources: asDict(file, resolved.get('Resources')) }
        });
      }
    }
    fallback.sort((left, right) => left.num - right.num);
    for (const item of fallback) {
      if (pages.length >= MAX_PAGES) throw new PdfError(`PDF 页数超过上限（${MAX_PAGES} 页）`);
      pages.push(item.page);
    }
  }

  if (pages.length === 0) throw new PdfError('PDF 结构损坏：未找到页面');
  throwIfAborted(signal);
  return pages;
}

/* -------------------------------------------------------------------------- */
/* 内容流词法分析                                                             */
/* -------------------------------------------------------------------------- */

type RawContentToken =
  | { readonly kind: 'number'; readonly value: number }
  | { readonly kind: 'string'; readonly value: Uint8Array }
  | { readonly kind: 'name'; readonly value: string }
  | { readonly kind: 'punct'; readonly value: string }
  | { readonly kind: 'operator'; readonly value: string };

class ContentLexer {
  pos = 0;
  private readonly length: number;

  constructor(private readonly text: string) {
    this.length = text.length;
  }

  skipWsAndComments(): void {
    while (this.pos < this.length) {
      const code = this.text.charCodeAt(this.pos);
      if (isWhitespaceCode(code)) {
        this.pos += 1;
        continue;
      }
      if (code === 37) {
        this.pos += 1;
        while (this.pos < this.length) {
          const c = this.text.charCodeAt(this.pos);
          if (c === 10 || c === 13) break;
          this.pos += 1;
        }
        continue;
      }
      break;
    }
  }

  nextToken(): RawContentToken | null {
    for (;;) {
      this.skipWsAndComments();
      if (this.pos >= this.length) return null;
      const text = this.text;
      const ch = text[this.pos]!;

      if (ch === '(') {
        const result = readLiteralString(text, this.pos);
        this.pos = result.next;
        return { kind: 'string', value: result.bytes };
      }
      if (ch === '<') {
        if (text[this.pos + 1] === '<') {
          this.pos += 2;
          return { kind: 'punct', value: '<<' };
        }
        const result = readHexString(text, this.pos);
        this.pos = result.next;
        return { kind: 'string', value: result.bytes };
      }
      if (ch === '>') {
        if (text[this.pos + 1] === '>') {
          this.pos += 2;
          return { kind: 'punct', value: '>>' };
        }
        this.pos += 1;
        return { kind: 'punct', value: '>' };
      }
      if (ch === '[') {
        this.pos += 1;
        return { kind: 'punct', value: '[' };
      }
      if (ch === ']') {
        this.pos += 1;
        return { kind: 'punct', value: ']' };
      }
      if (ch === '{' || ch === '}') {
        this.pos += 1;
        return { kind: 'punct', value: ch };
      }
      if (ch === ')' ) {
        this.pos += 1;
        continue;
      }
      if (ch === '/') {
        return { kind: 'name', value: this.readName() };
      }
      if (ch === '+' || ch === '-' || ch === '.' || (ch >= '0' && ch <= '9')) {
        const numberValue = this.tryReadNumber();
        if (numberValue !== null) return { kind: 'number', value: numberValue };
      }

      const start = this.pos;
      while (this.pos < this.length) {
        const code = text.charCodeAt(this.pos);
        if (isWhitespaceCode(code) || isDelimiterCode(code)) break;
        this.pos += 1;
      }
      if (this.pos === start) {
        const skipped = text[this.pos] ?? '';
        this.pos += 1;
        return { kind: 'punct', value: skipped };
      }
      return { kind: 'operator', value: text.slice(start, this.pos) };
    }
  }

  private readName(): string {
    const text = this.text;
    this.pos += 1; // '/'
    let result = '';
    while (this.pos < this.length) {
      const code = text.charCodeAt(this.pos);
      if (isWhitespaceCode(code) || isDelimiterCode(code)) break;
      if (code === 35) {
        const hex = text.slice(this.pos + 1, this.pos + 3);
        if (/^[0-9A-Fa-f]{2}$/.test(hex)) {
          result += String.fromCharCode(parseInt(hex, 16));
          this.pos += 3;
          continue;
        }
      }
      result += text[this.pos]!;
      this.pos += 1;
    }
    return result;
  }

  private tryReadNumber(): number | null {
    const text = this.text;
    const start = this.pos;
    let pos = start;
    if (text[pos] === '+' || text[pos] === '-') pos += 1;
    let digits = 0;
    let dotSeen = false;
    while (pos < this.length) {
      const code = text.charCodeAt(pos);
      if (code >= 48 && code <= 57) {
        digits += 1;
        pos += 1;
      } else if (code === 46 && !dotSeen) {
        dotSeen = true;
        pos += 1;
      } else {
        break;
      }
    }
    if (digits === 0) return null;
    const value = Number(text.slice(start, pos));
    if (!Number.isFinite(value)) return null;
    this.pos = pos;
    return value;
  }

  readInlineImage(): { width: number; height: number } {
    let width = 0;
    let height = 0;
    let expectingKey = true;
    let key = '';
    const text = this.text;

    for (;;) {
      const token = this.nextToken();
      if (!token) break;
      if (token.kind === 'operator') {
        if (token.value === 'ID') break;
        if (token.value === 'EI') return { width, height };
        if (!expectingKey && (token.value === 'true' || token.value === 'false' || token.value === 'null')) {
          key = '';
          expectingKey = true;
        }
        continue;
      }
      if (token.kind === 'punct') {
        if (token.value === '[') {
          this.skipInlineGroup('[');
          key = '';
          expectingKey = true;
          continue;
        }
        if (token.value === '<<') {
          this.skipInlineGroup('<<');
          key = '';
          expectingKey = true;
          continue;
        }
        continue;
      }
      if (expectingKey) {
        if (token.kind === 'name') {
          key = token.value;
          expectingKey = false;
        }
        continue;
      }
      if (token.kind === 'number') {
        if (key === 'W' || key === 'Width') width = token.value;
        else if (key === 'H' || key === 'Height') height = token.value;
      }
      key = '';
      expectingKey = true;
    }

    // ID 后紧跟一个空白字节，随后是内联图像数据。
    if (this.pos < this.length && isWhitespaceChar(text[this.pos])) {
      const whitespace = text[this.pos]!;
      this.pos += 1;
      if (whitespace === '\r' && text[this.pos] === '\n') this.pos += 1;
    }

    const dataStart = this.pos;
    let searchFrom = dataStart;
    while (searchFrom < this.length) {
      const index = text.indexOf('EI', searchFrom);
      if (index < 0) break;
      const before = index > dataStart ? text[index - 1]! : ' ';
      const after = index + 2 < this.length ? text[index + 2]! : ' ';
      if (
        isWhitespaceChar(before) &&
        (index + 2 >= this.length || isWhitespaceChar(after) || isDelimiterChar(after))
      ) {
        this.pos = index + 2;
        return { width, height };
      }
      searchFrom = index + 2;
    }
    this.pos = this.length;
    return { width, height };
  }

  private skipInlineGroup(open: '[' | '<<'): void {
    const stack: string[] = [open];
    while (stack.length > 0) {
      const token = this.nextToken();
      if (!token) break;
      if (token.kind !== 'punct') continue;
      if (token.value === '[' || token.value === '<<') stack.push(token.value);
      else if (token.value === ']' && stack[stack.length - 1] === '[') stack.pop();
      else if (token.value === '>>' && stack[stack.length - 1] === '<<') stack.pop();
    }
  }
}

/* -------------------------------------------------------------------------- */
/* 字体解码：ToUnicode CMap、Type0 双字节与 WinAnsi 回退                       */
/* -------------------------------------------------------------------------- */

interface CMapCodespace {
  readonly length: number;
  readonly low: number;
  readonly high: number;
}

interface ParsedCMap {
  readonly codespaces: CMapCodespace[];
  readonly map: Map<string, string>;
}

function bytesToCode(bytes: Uint8Array): { length: number; value: number } | null {
  if (bytes.length === 0 || bytes.length > 4) return null;
  let value = 0;
  for (const byte of bytes) value = value * 256 + byte;
  return { length: bytes.length, value };
}

function codeKey(length: number, value: number): string {
  return `${length}:${value}`;
}

function readBigEndian(bytes: Uint8Array, offset: number, length: number): number {
  let value = 0;
  for (let index = 0; index < length; index += 1) {
    value = value * 256 + (bytes[offset + index] ?? 0);
  }
  return value;
}

function decodeUtf16Be(bytes: Uint8Array): string {
  if (bytes.length === 0) return '';
  let result = '';
  for (let index = 0; index + 1 < bytes.length; index += 2) {
    result += String.fromCharCode((bytes[index]! << 8) | bytes[index + 1]!);
  }
  if (bytes.length % 2 === 1) result += String.fromCharCode(bytes[bytes.length - 1]!);
  return result;
}

function decodeUtf16BeWithOffset(bytes: Uint8Array, offset: number): string {
  const units: number[] = [];
  for (let index = 0; index + 1 < bytes.length; index += 2) {
    units.push((bytes[index]! << 8) | bytes[index + 1]!);
  }
  if (bytes.length % 2 === 1) units.push(bytes[bytes.length - 1]!);
  if (units.length === 0) return '';
  let carry = offset;
  let index = units.length - 1;
  while (carry > 0 && index >= 0) {
    const sum = units[index]! + carry;
    units[index] = sum & 0xffff;
    carry = Math.floor(sum / 0x10000);
    index -= 1;
  }
  return String.fromCharCode(...units);
}

function skipCMapDestination(tokens: readonly RawContentToken[], index: number): number {
  const token = tokens[index];
  if (!token) return index;
  if (token.kind === 'punct' && token.value === '[') {
    let depth = 1;
    let current = index + 1;
    while (current < tokens.length && depth > 0) {
      const item = tokens[current]!;
      if (item.kind === 'punct' && item.value === '[') depth += 1;
      else if (item.kind === 'punct' && item.value === ']') depth -= 1;
      current += 1;
    }
    return current;
  }
  return index + 1;
}

function parseToUnicodeCMap(text: string): ParsedCMap {
  const tokens: RawContentToken[] = [];
  const lexer = new ContentLexer(text);
  for (;;) {
    const token = lexer.nextToken();
    if (!token) break;
    tokens.push(token);
    if (tokens.length > MAX_CMAP_TOKENS) throw new PdfError('PDF 字体映射表过大');
  }

  const codespaces: CMapCodespace[] = [];
  const map = new Map<string, string>();
  const addEntry = (key: string, value: string): void => {
    if (!map.has(key) && map.size >= MAX_CMAP_ENTRIES) throw new PdfError('PDF 字体映射表过大');
    map.set(key, value);
  };
  const isOperator = (token: RawContentToken | undefined, value: string): boolean =>
    token?.kind === 'operator' && token.value === value;

  let index = 0;
  while (index < tokens.length) {
    const token = tokens[index]!;
    if (isOperator(token, 'begincodespacerange')) {
      index += 1;
      let pending: Uint8Array | null = null;
      while (index < tokens.length && !isOperator(tokens[index], 'endcodespacerange')) {
        const current = tokens[index]!;
        index += 1;
        if (current.kind !== 'string') continue;
        if (!pending) {
          pending = current.value;
          continue;
        }
        const low = bytesToCode(pending);
        const high = bytesToCode(current.value);
        if (low && high && low.length === high.length) {
          codespaces.push({ length: low.length, low: low.value, high: high.value });
        }
        pending = null;
      }
      if (isOperator(tokens[index], 'endcodespacerange')) index += 1;
      continue;
    }

    if (isOperator(token, 'beginbfchar')) {
      index += 1;
      let pending: Uint8Array | null = null;
      while (index < tokens.length && !isOperator(tokens[index], 'endbfchar')) {
        const current = tokens[index]!;
        index += 1;
        if (current.kind !== 'string') continue;
        if (!pending) {
          pending = current.value;
          continue;
        }
        const source = bytesToCode(pending);
        if (source) addEntry(codeKey(source.length, source.value), decodeUtf16Be(current.value));
        pending = null;
      }
      if (isOperator(tokens[index], 'endbfchar')) index += 1;
      continue;
    }

    if (isOperator(token, 'beginbfrange')) {
      index += 1;
      while (index < tokens.length && !isOperator(tokens[index], 'endbfrange')) {
        const lowToken = tokens[index]!;
        if (lowToken.kind !== 'string') {
          index += 1;
          continue;
        }
        index += 1;
        const highToken = tokens[index];
        if (!highToken || isOperator(highToken, 'endbfrange')) continue;
        if (highToken.kind !== 'string') {
          index += 1;
          continue;
        }
        index += 1;
        const low = bytesToCode(lowToken.value);
        const high = bytesToCode(highToken.value);
        if (!low || !high || low.length !== high.length || high.value < low.value) {
          index = skipCMapDestination(tokens, index);
          continue;
        }
        const count = high.value - low.value + 1;
        if (count > MAX_CMAP_ENTRIES) {
          index = skipCMapDestination(tokens, index);
          continue;
        }
        const destination = tokens[index];
        if (!destination || isOperator(destination, 'endbfrange')) continue;
        if (destination.kind === 'string') {
          index += 1;
          for (let offset = 0; offset < count; offset += 1) {
            addEntry(
              codeKey(low.length, low.value + offset),
              decodeUtf16BeWithOffset(destination.value, offset)
            );
          }
        } else if (destination.kind === 'punct' && destination.value === '[') {
          index += 1;
          let offset = 0;
          while (index < tokens.length) {
            const item = tokens[index]!;
            if (item.kind === 'punct' && item.value === ']') {
              index += 1;
              break;
            }
            index += 1;
            if (item.kind !== 'string') continue;
            if (offset < count) {
              addEntry(codeKey(low.length, low.value + offset), decodeUtf16Be(item.value));
              offset += 1;
            }
          }
        } else {
          index += 1;
        }
      }
      if (isOperator(tokens[index], 'endbfrange')) index += 1;
      continue;
    }

    index += 1;
  }

  return { codespaces, map };
}

interface FontDecoder {
  decode(bytes: Uint8Array): string;
}

let cachedWinAnsiDecoder: TextDecoder | null = null;

function decodeWinAnsi(bytes: Uint8Array): string {
  if (bytes.length === 0) return '';
  try {
    if (!cachedWinAnsiDecoder) cachedWinAnsiDecoder = new TextDecoder('windows-1252');
    return cachedWinAnsiDecoder.decode(bytes);
  } catch {
    return bytesToLatin1(bytes);
  }
}

const WIN_ANSI_FONT_DECODER: FontDecoder = {
  decode: (bytes) => decodeWinAnsi(bytes)
};

function decodeType0Fallback(bytes: Uint8Array): string {
  if (bytes.length % 2 === 0) return decodeUtf16Be(bytes);
  return (
    decodeUtf16Be(bytes.subarray(0, bytes.length - 1)) +
    decodeWinAnsi(bytes.subarray(bytes.length - 1))
  );
}

function chooseCodeLength(
  bytes: Uint8Array,
  offset: number,
  cmap: ParsedCMap,
  defaultLength: number
): number {
  const remaining = bytes.length - offset;
  const lengths =
    cmap.codespaces.length > 0
      ? Array.from(new Set(cmap.codespaces.map((range) => range.length))).sort((a, b) => a - b)
      : [defaultLength];
  for (const length of lengths) {
    if (length <= 0 || length > remaining) continue;
    if (cmap.codespaces.length === 0) return length;
    const value = readBigEndian(bytes, offset, length);
    const matched = cmap.codespaces.some(
      (range) => range.length === length && value >= range.low && value <= range.high
    );
    if (matched) return length;
  }
  return Math.max(1, Math.min(remaining, defaultLength));
}

function createFontDecoder(file: PdfFile, fontDict: PdfDict, decodeContext: DecodeContext): FontDecoder {
  const subtype = asName(file, fontDict.get('Subtype'));
  const isType0 = subtype === 'Type0';
  const defaultLength = isType0 ? 2 : 1;

  let cmap: ParsedCMap | null = null;
  const toUnicodeValue = file.resolve(fontDict.get('ToUnicode'));
  if (toUnicodeValue instanceof PdfStream) {
    const decoded = decodeStreamBytes(file, toUnicodeValue, decodeContext);
    cmap = parseToUnicodeCMap(bytesToLatin1(decoded));
  }

  if (!cmap || (cmap.map.size === 0 && cmap.codespaces.length === 0)) {
    return isType0 ? { decode: (bytes) => decodeType0Fallback(bytes) } : WIN_ANSI_FONT_DECODER;
  }

  const parsed = cmap;
  return {
    decode(bytes: Uint8Array): string {
      let result = '';
      let offset = 0;
      while (offset < bytes.length) {
        const length = chooseCodeLength(bytes, offset, parsed, defaultLength);
        const value = readBigEndian(bytes, offset, length);
        const mapped = parsed.map.get(codeKey(length, value));
        if (mapped !== undefined) {
          result += mapped;
        } else if (isType0) {
          result += decodeUtf16Be(bytes.subarray(offset, offset + length));
        } else {
          result += decodeWinAnsi(bytes.subarray(offset, offset + length));
        }
        offset += length;
      }
      return result;
    }
  };
}

/* -------------------------------------------------------------------------- */
/* 内容流解释器                                                               */
/* -------------------------------------------------------------------------- */

type Matrix = [number, number, number, number, number, number];
type ContentOperand =
  | number
  | boolean
  | null
  | PdfName
  | PdfString
  | ContentOperand[]
  | Map<string, ContentOperand>;

function identityMatrix(): Matrix {
  return [1, 0, 0, 1, 0, 0];
}

function translationMatrix(tx: number, ty: number): Matrix {
  return [1, 0, 0, 1, tx, ty];
}

function multiplyMatrix(first: Matrix, second: Matrix): Matrix {
  const [a1, b1, c1, d1, e1, f1] = first;
  const [a2, b2, c2, d2, e2, f2] = second;
  return [
    a1 * a2 + b1 * c2,
    a1 * b2 + b1 * d2,
    c1 * a2 + d1 * c2,
    c1 * b2 + d1 * d2,
    e1 * a2 + f1 * c2 + e2,
    e1 * b2 + f1 * d2 + f2
  ];
}

function readContentArray(lexer: ContentLexer): ContentOperand[] {
  const items: ContentOperand[] = [];
  for (;;) {
    const token = lexer.nextToken();
    if (!token) break;
    if (token.kind === 'punct' && token.value === ']') break;
    if (token.kind === 'number') items.push(token.value);
    else if (token.kind === 'string') items.push(new PdfString(token.value));
    else if (token.kind === 'name') items.push(new PdfName(token.value));
    else if (token.kind === 'operator') {
      if (token.value === 'true') items.push(true);
      else if (token.value === 'false') items.push(false);
      else if (token.value === 'null') items.push(null);
    } else if (token.kind === 'punct' && token.value === '[') {
      items.push(readContentArray(lexer));
    } else if (token.kind === 'punct' && token.value === '<<') {
      readContentDict(lexer);
      items.push(new Map());
    }
    if (items.length > MAX_ARRAY_ITEMS) throw new PdfError('PDF 数组元素过多');
  }
  return items;
}

function readContentDict(lexer: ContentLexer): Map<string, ContentOperand> {
  let depth = 1;
  for (;;) {
    const token = lexer.nextToken();
    if (!token) break;
    if (token.kind !== 'punct') continue;
    if (token.value === '<<') depth += 1;
    else if (token.value === '>>') {
      depth -= 1;
      if (depth === 0) break;
    }
  }
  return new Map();
}

function readContentOperand(
  lexer: ContentLexer,
  token: RawContentToken
): ContentOperand | undefined {
  if (token.kind === 'number') return token.value;
  if (token.kind === 'string') return new PdfString(token.value);
  if (token.kind === 'name') return new PdfName(token.value);
  if (token.kind === 'operator') {
    if (token.value === 'true') return true;
    if (token.value === 'false') return false;
    if (token.value === 'null') return null;
    return undefined;
  }
  if (token.kind === 'punct') {
    if (token.value === '[') return readContentArray(lexer);
    if (token.value === '<<') return readContentDict(lexer);
  }
  return undefined;
}

function extractNumbers(operands: readonly ContentOperand[], count: number): number[] | null {
  if (operands.length < count) return null;
  const start = operands.length - count;
  const numbers: number[] = [];
  for (let index = 0; index < count; index += 1) {
    const value = operands[start + index];
    if (typeof value !== 'number' || !Number.isFinite(value)) return null;
    numbers.push(value);
  }
  return numbers;
}

function matrixFromNumbers(numbers: readonly number[] | null): Matrix | null {
  if (!numbers || numbers.length < 6) return null;
  const a = numbers[0];
  const b = numbers[1];
  const c = numbers[2];
  const d = numbers[3];
  const e = numbers[4];
  const f = numbers[5];
  if (
    a === undefined ||
    b === undefined ||
    c === undefined ||
    d === undefined ||
    e === undefined ||
    f === undefined
  ) {
    return null;
  }
  return [a, b, c, d, e, f];
}

function estimateTextWidth(text: string, fontSize: number): number {
  let units = 0;
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    if (isWhitespaceCode(code)) units += 0.28;
    else if (code >= 0x2e80) units += 1;
    else units += 0.52;
  }
  return units * fontSize;
}

function imageTopY(matrix: Matrix): number {
  const corners: ReadonlyArray<readonly [number, number]> = [
    [0, 0],
    [1, 0],
    [0, 1],
    [1, 1]
  ];
  let top = matrix[5];
  for (const [x, y] of corners) {
    const transformedY = matrix[1] * x + matrix[3] * y + matrix[5];
    if (transformedY > top) top = transformedY;
  }
  return top;
}

interface TextItem {
  readonly x: number;
  readonly y: number;
  readonly fontSize: number;
  readonly text: string;
  readonly order: number;
}

interface ImageEvent {
  readonly y: number;
  readonly index: number;
  readonly width: number;
  readonly height: number;
  readonly order: number;
}

interface InterpretContext {
  readonly file: PdfFile;
  readonly decodeContext: DecodeContext;
  readonly fontCache: Map<PdfDict, FontDecoder>;
  readonly items: TextItem[];
  readonly images: ImageEvent[];
  order: number;
}

interface OperatorBudget {
  remaining: number;
}

function interpretContent(
  contentText: string,
  resources: PdfDict | undefined,
  initialCtm: Matrix,
  depth: number,
  context: InterpretContext,
  formStack: Set<PdfStream>,
  budget: OperatorBudget
): void {
  const lexer = new ContentLexer(contentText);
  const fontMap = asDict(context.file, resources?.get('Font'));
  const xObjectMap = asDict(context.file, resources?.get('XObject'));

  let ctm = initialCtm;
  const graphicsStack: Matrix[] = [];
  let currentFontName: string | null = null;
  let fontSize = 0;
  let leading = 0;
  let charSpacing = 0;
  let wordSpacing = 0;
  let horizontalScale = 1;
  let rise = 0;
  let textMatrix = identityMatrix();
  let lineMatrix = identityMatrix();
  let operands: ContentOperand[] = [];

  const baseFontSize = (): number => (Math.abs(fontSize) > 0.01 ? Math.abs(fontSize) : 12);

  const resolveCurrentDecoder = (): FontDecoder => {
    if (currentFontName && fontMap) {
      const value = context.file.resolve(fontMap.get(currentFontName));
      const dict = value instanceof PdfDict ? value : value instanceof PdfStream ? value.dict : undefined;
      if (dict) {
        let decoder = context.fontCache.get(dict);
        if (!decoder) {
          decoder = createFontDecoder(context.file, dict, context.decodeContext);
          context.fontCache.set(dict, decoder);
        }
        return decoder;
      }
    }
    return WIN_ANSI_FONT_DECODER;
  };

  const textMatrixWithCtm = (): Matrix => {
    const withRise = rise !== 0 ? multiplyMatrix(translationMatrix(0, rise), textMatrix) : textMatrix;
    return multiplyMatrix(withRise, ctm);
  };

  const effectiveFontSize = (trm: Matrix): number => {
    const scale = Math.sqrt(Math.abs(trm[0] * trm[3] - trm[1] * trm[2]));
    return Math.max(1, baseFontSize() * (scale > 0.001 ? scale : 1));
  };

  const advanceText = (dx: number, dy: number): void => {
    if (dx !== 0 || dy !== 0) {
      textMatrix = multiplyMatrix(translationMatrix(dx, dy), textMatrix);
    }
  };

  const nextLine = (): void => {
    lineMatrix = multiplyMatrix(translationMatrix(0, -leading), lineMatrix);
    textMatrix = lineMatrix;
  };

  const recordImage = (width: number, height: number): void => {
    context.images.push({
      y: imageTopY(ctm),
      index: context.images.length + 1,
      width,
      height,
      order: context.order
    });
    context.order += 1;
  };

  const pushItem = (x: number, y: number, size: number, text: string): void => {
    if (text.trim().length === 0) return;
    context.items.push({ x, y, fontSize: size, text, order: context.order });
    context.order += 1;
    if (context.items.length > MAX_TEXT_ITEMS_PER_PAGE) {
      throw new PdfError('PDF 文本项数量超过上限');
    }
  };

  const showStringBytes = (bytes: Uint8Array): void => {
    const decoder = resolveCurrentDecoder();
    const trm = textMatrixWithCtm();
    const size = effectiveFontSize(trm);
    const decoded = decoder.decode(bytes);
    pushItem(trm[4], trm[5], size, decoded);
    const spaces = decoded.length - decoded.replace(/ /g, '').length;
    const advance =
      (estimateTextWidth(decoded, baseFontSize()) +
        charSpacing * decoded.length +
        wordSpacing * spaces) *
      horizontalScale;
    advanceText(advance, 0);
  };

  const showTJ = (array: readonly ContentOperand[]): void => {
    const decoder = resolveCurrentDecoder();
    const trm = textMatrixWithCtm();
    const size = effectiveFontSize(trm);
    const base = baseFontSize();
    let combined = '';
    let pendingSpace = false;

    for (const element of array) {
      if (typeof element === 'number' && Number.isFinite(element)) {
        advanceText((-element / 1000) * base * horizontalScale, 0);
        if (element <= TJ_SPACE_THRESHOLD && combined.length > 0 && !combined.endsWith(' ')) {
          pendingSpace = true;
        }
      } else if (element instanceof PdfString) {
        const piece = decoder.decode(element.bytes);
        if (piece.length > 0) {
          if (pendingSpace && combined.length > 0 && !combined.endsWith(' ') && !piece.startsWith(' ')) {
            combined += ' ';
          }
          pendingSpace = false;
          combined += piece;
          const spaces = piece.length - piece.replace(/ /g, '').length;
          const advance =
            (estimateTextWidth(piece, base) + charSpacing * piece.length + wordSpacing * spaces) *
            horizontalScale;
          advanceText(advance, 0);
        }
      }
    }
    pushItem(trm[4], trm[5], size, combined);
  };

  const invokeXObject = (name: string): void => {
    if (!xObjectMap) return;
    const value = context.file.resolve(xObjectMap.get(name));
    if (!(value instanceof PdfStream)) return;
    const stream = value;
    const subtype = asName(context.file, stream.dict.get('Subtype'));
    if (subtype === 'Image') {
      const width = asNumber(context.file, stream.dict.get('Width')) ?? 0;
      const height = asNumber(context.file, stream.dict.get('Height')) ?? 0;
      recordImage(width, height);
      return;
    }
    if (subtype !== 'Form') return;
    if (depth >= MAX_FORM_DEPTH || formStack.has(stream)) return;

    const decoded = decodeStreamBytes(context.file, stream, context.decodeContext);
    const formText = bytesToLatin1(decoded);
    const formResources = asDict(context.file, stream.dict.get('Resources')) ?? resources;
    const matrixValue = context.file.resolve(stream.dict.get('Matrix'));
    let formMatrix = identityMatrix();
    if (Array.isArray(matrixValue)) {
      const numbers = matrixValue
        .map((item) => context.file.resolve(item))
        .filter((item): item is number => typeof item === 'number' && Number.isFinite(item));
      formMatrix = matrixFromNumbers(numbers) ?? identityMatrix();
    }
    formStack.add(stream);
    try {
      interpretContent(
        formText,
        formResources,
        multiplyMatrix(formMatrix, ctm),
        depth + 1,
        context,
        formStack,
        budget
      );
    } finally {
      formStack.delete(stream);
    }
  };

  const handleOperator = (operator: string, args: readonly ContentOperand[]): void => {
    switch (operator) {
      case 'q': {
        if (graphicsStack.length >= MAX_GS_DEPTH) throw new PdfError('PDF 图形状态栈过深');
        graphicsStack.push(ctm);
        break;
      }
      case 'Q': {
        const previous = graphicsStack.pop();
        if (previous) ctm = previous;
        break;
      }
      case 'cm': {
        const matrix = matrixFromNumbers(extractNumbers(args, 6));
        if (matrix) ctm = multiplyMatrix(matrix, ctm);
        break;
      }
      case 'BT': {
        textMatrix = identityMatrix();
        lineMatrix = identityMatrix();
        break;
      }
      case 'ET':
        break;
      case 'Tf': {
        if (args.length >= 2) {
          const name = args[args.length - 2];
          const size = args[args.length - 1];
          if (name instanceof PdfName && typeof size === 'number' && Number.isFinite(size)) {
            currentFontName = name.name;
            fontSize = size;
          }
        }
        break;
      }
      case 'TL': {
        const numbers = extractNumbers(args, 1);
        if (numbers && numbers[0] !== undefined) leading = numbers[0];
        break;
      }
      case 'Tc': {
        const numbers = extractNumbers(args, 1);
        if (numbers && numbers[0] !== undefined) charSpacing = numbers[0];
        break;
      }
      case 'Tw': {
        const numbers = extractNumbers(args, 1);
        if (numbers && numbers[0] !== undefined) wordSpacing = numbers[0];
        break;
      }
      case 'Tz': {
        const numbers = extractNumbers(args, 1);
        if (numbers && numbers[0] !== undefined) horizontalScale = numbers[0] / 100;
        break;
      }
      case 'Ts': {
        const numbers = extractNumbers(args, 1);
        if (numbers && numbers[0] !== undefined) rise = numbers[0];
        break;
      }
      case 'Td':
      case 'TD': {
        const numbers = extractNumbers(args, 2);
        if (!numbers) break;
        const tx = numbers[0]!;
        const ty = numbers[1]!;
        lineMatrix = multiplyMatrix(translationMatrix(tx, ty), lineMatrix);
        textMatrix = lineMatrix;
        if (operator === 'TD') leading = -ty;
        break;
      }
      case 'Tm': {
        const matrix = matrixFromNumbers(extractNumbers(args, 6));
        if (matrix) {
          textMatrix = matrix;
          lineMatrix = matrix;
        }
        break;
      }
      case 'T*':
        nextLine();
        break;
      case 'Tj': {
        const last = args[args.length - 1];
        if (last instanceof PdfString) showStringBytes(last.bytes);
        break;
      }
      case 'TJ': {
        const last = args[args.length - 1];
        if (Array.isArray(last)) showTJ(last);
        break;
      }
      case "'": {
        const last = args[args.length - 1];
        if (last instanceof PdfString) {
          nextLine();
          showStringBytes(last.bytes);
        }
        break;
      }
      case '"': {
        if (args.length >= 3) {
          const word = args[args.length - 3];
          const char = args[args.length - 2];
          const text = args[args.length - 1];
          if (typeof word === 'number' && typeof char === 'number' && text instanceof PdfString) {
            wordSpacing = word;
            charSpacing = char;
            nextLine();
            showStringBytes(text.bytes);
          }
        }
        break;
      }
      case 'Do': {
        const last = args[args.length - 1];
        if (last instanceof PdfName) invokeXObject(last.name);
        break;
      }
      default:
        break;
    }
  };

  for (;;) {
    const token = lexer.nextToken();
    if (!token) break;
    const isKeywordOperand =
      token.kind === 'operator' &&
      (token.value === 'true' || token.value === 'false' || token.value === 'null');

    if (token.kind === 'operator' && !isKeywordOperand) {
      if (budget.remaining <= 0) throw new PdfError('PDF 内容流指令数量超过上限');
      budget.remaining -= 1;
      if (token.value === 'BI') {
        const inline = lexer.readInlineImage();
        recordImage(inline.width, inline.height);
        operands = [];
        continue;
      }
      handleOperator(token.value, operands);
      operands = [];
      continue;
    }

    const operand = readContentOperand(lexer, token);
    if (operand !== undefined) {
      operands.push(operand);
      if (operands.length > MAX_CONTENT_OPERANDS) throw new PdfError('PDF 内容流操作数过多');
    }
  }
}

/* -------------------------------------------------------------------------- */
/* 行聚合与 Markdown 渲染                                                     */
/* -------------------------------------------------------------------------- */

interface PdfLine {
  readonly y: number;
  readonly fontSize: number;
  readonly cells: string[];
  readonly text: string;
  readonly order: number;
}

interface LineCluster {
  readonly items: TextItem[];
  ySum: number;
  y: number;
  maxSize: number;
}

function normalizeText(text: string): string {
  return text.replace(/[\u0000-\u001f\u007f\s]+/g, ' ').trim();
}

const CJK_REGEX = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/;

function isCjkChar(ch: string): boolean {
  return CJK_REGEX.test(ch);
}

function needsSpaceBetween(previous: string, next: string): boolean {
  const last = previous[previous.length - 1];
  const first = next[0];
  if (!last || !first) return false;
  return !isCjkChar(last);
}

function joinParagraphText(previous: string, next: string): string {
  if (previous.length === 0) return next;
  if (next.length === 0) return previous;
  const last = previous[previous.length - 1];
  if (last && isCjkChar(last)) return previous + next;
  return `${previous} ${next}`;
}

function buildLines(items: readonly TextItem[]): PdfLine[] {
  const usable = items.filter((item) => item.text.trim().length > 0);
  const sorted = [...usable].sort((left, right) => right.y - left.y || left.x - right.x || left.order - right.order);
  const clusters: LineCluster[] = [];

  for (const item of sorted) {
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
    const ordered = [...cluster.items].sort((left, right) => left.x - right.x || left.order - right.order);
    const cells: string[] = [];
    let cell = '';
    let previousEnd = Number.NEGATIVE_INFINITY;
    let previousSize = 0;
    let weightedSize = 0;
    let totalChars = 0;
    let ySum = 0;
    let yCount = 0;
    let minOrder = Number.POSITIVE_INFINITY;

    for (const item of ordered) {
      const text = normalizeText(item.text);
      if (text.length === 0) continue;
      const itemSize = Math.max(1, item.fontSize);
      if (previousEnd === Number.NEGATIVE_INFINITY) {
        cell = text;
      } else {
        const referenceSize = Math.max(itemSize, previousSize, 1);
        const gap = item.x - previousEnd;
        const cellGap = Math.max(10, referenceSize);
        if (gap >= cellGap) {
          if (cell.length > 0) cells.push(cell);
          cell = text;
        } else if (cell.length > 0) {
          const addSpace = gap > Math.max(1, referenceSize * 0.15) && needsSpaceBetween(cell, text);
          cell += addSpace ? ` ${text}` : text;
        } else {
          cell = text;
        }
      }
      previousEnd = item.x + estimateTextWidth(item.text.trim(), itemSize);
      previousSize = itemSize;
      weightedSize += itemSize * text.length;
      totalChars += text.length;
      ySum += item.y;
      yCount += 1;
      if (item.order < minOrder) minOrder = item.order;
    }

    if (cell.length > 0) cells.push(cell);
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

function roundHalf(value: number): number {
  return Math.round(value * 2) / 2;
}

function computeBaseFontSize(linesByPage: readonly (readonly PdfLine[])[]): number {
  const sizes: number[] = [];
  for (const lines of linesByPage) {
    for (const line of lines) sizes.push(roundHalf(line.fontSize));
  }
  if (sizes.length === 0) return 12;

  const sorted = [...sizes].sort((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);
  const median =
    sorted.length % 2 === 1
      ? sorted[middle]!
      : ((sorted[middle - 1] ?? sorted[middle]!) + sorted[middle]!) / 2;

  const counts = new Map<number, number>();
  for (const size of sorted) counts.set(size, (counts.get(size) ?? 0) + 1);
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

const MATH_INDICATOR_REGEX = /[=≈≤≥∑∫√^_≠±×÷∞π∂∈∝]/;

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

function escapeTableCell(text: string): string {
  return text.replace(/\|/g, '\\|').replace(/\s+/g, ' ').trim();
}

function renderTable(rows: readonly PdfLine[]): string {
  const header = rows[0]!.cells.map(escapeTableCell);
  const lines = [
    `| ${header.join(' | ')} |`,
    `| ${header.map(() => '---').join(' | ')} |`
  ];
  for (const row of rows.slice(1)) {
    lines.push(`| ${row.cells.map(escapeTableCell).join(' | ')} |`);
  }
  return lines.join('\n');
}

interface PageEvent {
  readonly y: number;
  readonly order: number;
  readonly kind: 'line' | 'image';
  readonly line?: PdfLine;
  readonly image?: ImageEvent;
}

function renderPageBlocks(
  pageNumber: number,
  extraction: { readonly items: readonly TextItem[]; readonly images: readonly ImageEvent[] },
  lines: readonly PdfLine[],
  baseFontSize: number,
  headingSizes: readonly number[]
): string[] {
  const events: PageEvent[] = [];
  for (const line of lines) {
    events.push({ y: line.y, order: line.order, kind: 'line', line });
  }
  for (const image of extraction.images) {
    events.push({ y: image.y, order: image.order, kind: 'image', image });
  }
  events.sort((left, right) => right.y - left.y || left.order - right.order);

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

    // 表格识别：连续多行、每行 >= 2 个单元格、列数一致且至少 2 行。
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
      blocks.push(renderTable(tableRows));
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

function renderDocument(title: string, extracted: readonly { items: TextItem[]; images: ImageEvent[] }[]): string {
  const linesByPage = extracted.map((page) => buildLines(page.items));
  const baseFontSize = computeBaseFontSize(linesByPage);
  const headingSizeSet = new Set<number>();
  for (const lines of linesByPage) {
    for (const line of lines) {
      if (isHeadingSize(line.fontSize, baseFontSize)) headingSizeSet.add(roundHalf(line.fontSize));
    }
  }
  const headingSizes = Array.from(headingSizeSet).sort((left, right) => right - left);
  const cleanTitle = title.replace(/\s+/g, ' ').trim();
  const blocks: string[] = [`# ${cleanTitle}`];

  for (let index = 0; index < extracted.length; index += 1) {
    const page = extracted[index]!;
    blocks.push(`> 第 ${index + 1} 页`);
    blocks.push(
      ...renderPageBlocks(index + 1, page, linesByPage[index] ?? [], baseFontSize, headingSizes)
    );
  }

  return `${blocks.join('\n\n')}\n`;
}

function collectPageContentText(file: PdfFile, pageDict: PdfDict, decodeContext: DecodeContext): string {
  const contentsValue = file.resolve(pageDict.get('Contents'));
  if (contentsValue === undefined || contentsValue === null) return '';

  const streams: PdfStream[] = [];
  if (contentsValue instanceof PdfStream) {
    streams.push(contentsValue);
  } else if (Array.isArray(contentsValue)) {
    for (const item of contentsValue) {
      const resolved = file.resolve(item);
      if (resolved instanceof PdfStream) streams.push(resolved);
      else if (resolved !== undefined && resolved !== null) {
        throw new PdfError('PDF 内容流格式无效');
      }
    }
  } else {
    throw new PdfError('PDF 内容流格式无效');
  }

  const parts: string[] = [];
  for (const stream of streams) {
    try {
      const decoded = decodeStreamBytes(file, stream, decodeContext);
      parts.push(bytesToLatin1(decoded));
    } catch (error) {
      if (error instanceof PdfError) throw error;
      throw new PdfError('PDF 内容流解码失败');
    }
  }
  return parts.join('\n');
}

/**
 * 消化 PDF 字节中的文字层，输出结构化 Markdown。
 *
 * @param bytes PDF 文件内容
 * @param options.title 文档标题，作为一级标题输出
 * @param options.signal 取消信号（入口与页间检查）
 */
export function digestPdf(
  bytes: Uint8Array,
  options: { title: string; signal?: AbortSignal }
): string {
  try {
    throwIfAborted(options.signal);
    if (!(bytes instanceof Uint8Array)) throw new PdfError('不是有效的 PDF 文件');
    if (bytes.byteLength === 0) throw new PdfError('不是有效的 PDF 文件');
    if (bytes.byteLength > MAX_INPUT_BYTES) throw new PdfError('PDF 文件过大，无法解析');

    const pdfText = bytesToLatin1(bytes);
    const headerProbe = pdfText.slice(0, Math.min(pdfText.length, 1024));
    const headerIndex = headerProbe.indexOf('%PDF-');
    if (headerIndex < 0) throw new PdfError('不是有效的 PDF 文件');
    const versionChar = pdfText.charAt(headerIndex + 5);
    if (versionChar < '0' || versionChar > '9') throw new PdfError('不是有效的 PDF 文件');

    const { file, rootDicts } = parsePdfStructure(pdfText, options.signal);
    assertNotEncrypted(file, rootDicts);

    const decodeContext: DecodeContext = { totalDecodedBytes: 0 };
    expandObjectStreams(file, decodeContext, options.signal);
    const pages = collectPages(file, rootDicts, options.signal);

    const fontCache = new Map<PdfDict, FontDecoder>();
    const extracted: Array<{ items: TextItem[]; images: ImageEvent[] }> = [];
    let hasText = false;

    for (let pageIndex = 0; pageIndex < pages.length; pageIndex += 1) {
      throwIfAborted(options.signal);
      const page = pages[pageIndex]!;
      const contentText = collectPageContentText(file, page.dict, decodeContext);
      const items: TextItem[] = [];
      const images: ImageEvent[] = [];
      const interpretContext: InterpretContext = {
        file,
        decodeContext,
        fontCache,
        items,
        images,
        order: 0
      };
      interpretContent(
        contentText,
        page.resources,
        identityMatrix(),
        0,
        interpretContext,
        new Set<PdfStream>(),
        { remaining: MAX_OPERATORS_PER_PAGE }
      );
      extracted.push({ items, images });
      if (!hasText && items.some((item) => item.text.trim().length > 0)) hasText = true;
    }

    if (!hasText) throw new PdfError('PDF 缺少可提取的文字层（扫描件暂不支持 OCR）');
    return renderDocument(options.title, extracted);
  } catch (error) {
    if (error instanceof PdfError) throw error;
    if (error instanceof Error) {
      throw new Error(`PDF 解析失败：${error.message || error.name}`);
    }
    throw new Error('PDF 解析失败：未知错误');
  }
}
