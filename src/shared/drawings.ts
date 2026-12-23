/**
 * 纯函数、无 DOM 的绘图规格与求值核心：
 * 后端内置绘图工具与渲染端共享，负责安全校验、表达式求值、规格归一化与几何计算。
 */

export const DRAWING_KINDS = ['mermaid', 'svg', 'function', 'geometry'] as const;
export type DrawingKind = (typeof DRAWING_KINDS)[number];

export const MAX_DRAWING_SOURCE_LENGTH = 8000;
export const DEFAULT_FUNCTION_SAMPLES = 160;

export interface FunctionGraphSpec {
  title?: string;
  expressions: string[];
  xMin: number;
  xMax: number;
  yMin?: number;
  yMax?: number;
  samples?: number;
}

export interface GeometryPoint {
  id: string;
  x: number;
  y: number;
  label?: string;
}

export interface GeometrySegment {
  from: string;
  to: string;
  label?: string;
  dashed?: boolean;
}

export interface GeometryCircle {
  center: string;
  radius: number;
  label?: string;
}

export interface GeometryBounds {
  xMin: number;
  xMax: number;
  yMin: number;
  yMax: number;
}

export interface GeometrySpec {
  title?: string;
  bounds?: GeometryBounds;
  points: GeometryPoint[];
  segments?: GeometrySegment[];
  circles?: GeometryCircle[];
}

export class DrawingInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DrawingInputError';
  }
}

export function drawingKindFromLanguage(language: string | null | undefined): DrawingKind | null {
  if (typeof language !== 'string') return null;
  return (DRAWING_KINDS as readonly string[]).includes(language) ? (language as DrawingKind) : null;
}

// ---------------------------------------------------------------------------
// 表达式解析与求值（递归下降，不使用 eval / new Function）
// ---------------------------------------------------------------------------

const MAX_EXPRESSION_LENGTH = 120;
const MAX_AST_NODES = 256;
const MAX_COORDINATE = 1e6;

const FUNCTION_NAMES = [
  'sin',
  'cos',
  'tan',
  'asin',
  'acos',
  'atan',
  'sqrt',
  'abs',
  'exp',
  'ln',
  'log'
] as const;
type FunctionName = (typeof FUNCTION_NAMES)[number];
const FUNCTION_NAME_SET: ReadonlySet<string> = new Set(FUNCTION_NAMES);

type BinaryOperator = '+' | '-' | '*' | '/' | '^';

type AstNode =
  | { type: 'number'; value: number }
  | { type: 'variable' }
  | { type: 'unary'; op: '+' | '-'; arg: AstNode }
  | { type: 'binary'; op: BinaryOperator; left: AstNode; right: AstNode }
  | { type: 'call'; name: FunctionName; arg: AstNode };

type Token =
  | { type: 'number'; value: number; pos: number }
  | { type: 'ident'; value: string; pos: number }
  | { type: 'op'; value: '+' | '-' | '*' | '/' | '^' | '(' | ')'; pos: number }
  | { type: 'eof'; pos: number };

const NUMBER_PATTERN = /^(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?/;
const IDENT_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*/;

function tokenizeExpression(input: string): Token[] {
  const tokens: Token[] = [];
  let index = 0;
  while (index < input.length) {
    const char = input[index]!;
    if (/\s/.test(char)) {
      index += 1;
      continue;
    }
    const rest = input.slice(index);
    const numberMatch = NUMBER_PATTERN.exec(rest);
    if (numberMatch) {
      const raw = numberMatch[0];
      const value = Number(raw);
      if (!Number.isFinite(value)) {
        throw new DrawingInputError(`表达式中的数字超出范围: ${raw}`);
      }
      tokens.push({ type: 'number', value, pos: index });
      index += raw.length;
      continue;
    }
    const identMatch = IDENT_PATTERN.exec(rest);
    if (identMatch) {
      const raw = identMatch[0];
      tokens.push({ type: 'ident', value: raw, pos: index });
      index += raw.length;
      continue;
    }
    if (
      char === '+' ||
      char === '-' ||
      char === '*' ||
      char === '/' ||
      char === '^' ||
      char === '(' ||
      char === ')'
    ) {
      tokens.push({ type: 'op', value: char, pos: index });
      index += 1;
      continue;
    }
    throw new DrawingInputError(`表达式包含无法识别的字符: ${char}`);
  }
  tokens.push({ type: 'eof', pos: input.length });
  return tokens;
}

function parseTokens(tokens: Token[]): AstNode {
  let cursor = 0;
  let nodeCount = 0;

  const peek = (): Token => tokens[cursor] ?? { type: 'eof', pos: tokens.length };
  const makeNode = (node: AstNode): AstNode => {
    nodeCount += 1;
    if (nodeCount > MAX_AST_NODES) {
      throw new DrawingInputError('表达式过于复杂');
    }
    return node;
  };

  const parseExpression = (): AstNode => {
    let node = parseTerm();
    for (;;) {
      const token = peek();
      if (token.type === 'op' && (token.value === '+' || token.value === '-')) {
        cursor += 1;
        const right = parseTerm();
        node = makeNode({ type: 'binary', op: token.value, left: node, right });
      } else {
        return node;
      }
    }
  };

  const parseTerm = (): AstNode => {
    let node = parseUnary();
    for (;;) {
      const token = peek();
      if (token.type === 'op' && (token.value === '*' || token.value === '/')) {
        cursor += 1;
        const right = parseUnary();
        node = makeNode({ type: 'binary', op: token.value, left: node, right });
      } else {
        return node;
      }
    }
  };

  const parseUnary = (): AstNode => {
    const token = peek();
    if (token.type === 'op' && (token.value === '+' || token.value === '-')) {
      cursor += 1;
      const arg = parseUnary();
      return makeNode({ type: 'unary', op: token.value, arg });
    }
    return parsePower();
  };

  const parsePower = (): AstNode => {
    const base = parsePrimary();
    const token = peek();
    if (token.type === 'op' && token.value === '^') {
      cursor += 1;
      // 右结合，并允许指数位置出现一元负号：2^-3、2^3^2。
      const exponent = parseUnary();
      return makeNode({ type: 'binary', op: '^', left: base, right: exponent });
    }
    return base;
  };

  const parsePrimary = (): AstNode => {
    const token = peek();
    if (token.type === 'number') {
      cursor += 1;
      return makeNode({ type: 'number', value: token.value });
    }
    if (token.type === 'ident') {
      cursor += 1;
      if (token.value === 'x') {
        return makeNode({ type: 'variable' });
      }
      if (token.value === 'pi') {
        return makeNode({ type: 'number', value: Math.PI });
      }
      if (token.value === 'e') {
        return makeNode({ type: 'number', value: Math.E });
      }
      if (FUNCTION_NAME_SET.has(token.value)) {
        const next = peek();
        if (next.type !== 'op' || next.value !== '(') {
          throw new DrawingInputError(`函数 ${token.value} 后需要括号`);
        }
        cursor += 1;
        const arg = parseExpression();
        const closing = peek();
        if (closing.type !== 'op' || closing.value !== ')') {
          throw new DrawingInputError(`函数 ${token.value} 的括号不匹配`);
        }
        cursor += 1;
        return makeNode({ type: 'call', name: token.value as FunctionName, arg });
      }
      throw new DrawingInputError(`未知的标识符: ${token.value}`);
    }
    if (token.type === 'op' && token.value === '(') {
      cursor += 1;
      const inner = parseExpression();
      const closing = peek();
      if (closing.type !== 'op' || closing.value !== ')') {
        throw new DrawingInputError('括号不匹配');
      }
      cursor += 1;
      return inner;
    }
    if (token.type === 'eof') {
      throw new DrawingInputError('表达式不完整');
    }
    throw new DrawingInputError(`表达式在第 ${token.pos + 1} 个字符处出现意外符号`);
  };

  const ast = parseExpression();
  const trailing = peek();
  if (trailing.type !== 'eof') {
    throw new DrawingInputError(`表达式包含多余内容: 第 ${trailing.pos + 1} 个字符`);
  }
  return ast;
}

function evaluateNode(node: AstNode, x: number): number {
  switch (node.type) {
    case 'number':
      return node.value;
    case 'variable':
      return x;
    case 'unary': {
      const value = evaluateNode(node.arg, x);
      return node.op === '-' ? -value : value;
    }
    case 'binary': {
      const left = evaluateNode(node.left, x);
      const right = evaluateNode(node.right, x);
      switch (node.op) {
        case '+':
          return left + right;
        case '-':
          return left - right;
        case '*':
          return left * right;
        case '/':
          return right === 0 ? Number.NaN : left / right;
        case '^':
          return Math.pow(left, right);
      }
      break;
    }
    case 'call': {
      const arg = evaluateNode(node.arg, x);
      switch (node.name) {
        case 'sin':
          return Math.sin(arg);
        case 'cos':
          return Math.cos(arg);
        case 'tan':
          return Math.tan(arg);
        case 'asin':
          return Math.asin(arg);
        case 'acos':
          return Math.acos(arg);
        case 'atan':
          return Math.atan(arg);
        case 'sqrt':
          return arg < 0 ? Number.NaN : Math.sqrt(arg);
        case 'abs':
          return Math.abs(arg);
        case 'exp':
          return Math.exp(arg);
        case 'ln':
          return arg <= 0 ? Number.NaN : Math.log(arg);
        case 'log':
          return arg <= 0 ? Number.NaN : Math.log10(arg);
      }
      break;
    }
  }
  return Number.NaN;
}

export function compileExpression(expression: string): (x: number) => number {
  if (typeof expression !== 'string') {
    throw new DrawingInputError('表达式必须是文本');
  }
  const trimmed = expression.trim();
  if (trimmed.length === 0) {
    throw new DrawingInputError('表达式不能为空');
  }
  if (trimmed.length > MAX_EXPRESSION_LENGTH) {
    throw new DrawingInputError(`表达式不能超过 ${MAX_EXPRESSION_LENGTH} 个字符`);
  }
  const ast = parseTokens(tokenizeExpression(trimmed));
  return (x: number): number => evaluateNode(ast, x);
}

export function evaluateExpression(expression: string, x: number): number {
  return compileExpression(expression)(x);
}

// ---------------------------------------------------------------------------
// 通用校验助手
// ---------------------------------------------------------------------------

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseOptionalTitle(value: unknown, fieldName: string): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'string') {
    throw new DrawingInputError(`${fieldName}必须是文本`);
  }
  const trimmed = value.trim();
  if (trimmed.length > 120) {
    throw new DrawingInputError(`${fieldName}不能超过 120 个字符`);
  }
  return trimmed.length > 0 ? trimmed : undefined;
}

function parseOptionalLabel(value: unknown, fieldName: string): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'string') {
    throw new DrawingInputError(`${fieldName}必须是文本`);
  }
  const trimmed = value.trim();
  if (trimmed.length > 60) {
    throw new DrawingInputError(`${fieldName}不能超过 60 个字符`);
  }
  return trimmed.length > 0 ? trimmed : undefined;
}

function parseBoundedNumber(value: unknown, fieldName: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new DrawingInputError(`${fieldName}必须是有限数字`);
  }
  if (value < -MAX_COORDINATE || value > MAX_COORDINATE) {
    throw new DrawingInputError(`${fieldName}必须在 -1000000 到 1000000 之间`);
  }
  return value;
}

// ---------------------------------------------------------------------------
// 函数图规格
// ---------------------------------------------------------------------------

function normalizeFunctionGraphSpec(input: unknown): FunctionGraphSpec {
  if (!isRecord(input)) {
    throw new DrawingInputError('函数图配置必须是对象');
  }
  const title = parseOptionalTitle(input.title, '函数图标题');

  if (!Array.isArray(input.expressions)) {
    throw new DrawingInputError('函数图必须包含表达式列表');
  }
  if (input.expressions.length < 1 || input.expressions.length > 6) {
    throw new DrawingInputError('函数图表达式数量必须在 1 到 6 之间');
  }
  const expressions: string[] = [];
  for (let i = 0; i < input.expressions.length; i += 1) {
    const raw = input.expressions[i];
    if (typeof raw !== 'string') {
      throw new DrawingInputError(`第 ${i + 1} 个表达式必须是文本`);
    }
    const trimmed = raw.trim();
    if (trimmed.length === 0) {
      throw new DrawingInputError(`第 ${i + 1} 个表达式不能为空`);
    }
    if (trimmed.length > MAX_EXPRESSION_LENGTH) {
      throw new DrawingInputError(`第 ${i + 1} 个表达式不能超过 ${MAX_EXPRESSION_LENGTH} 个字符`);
    }
    compileExpression(trimmed);
    expressions.push(trimmed);
  }

  const xMin = parseBoundedNumber(input.xMin, '函数图 xMin');
  const xMax = parseBoundedNumber(input.xMax, '函数图 xMax');
  if (xMin >= xMax) {
    throw new DrawingInputError('函数图 xMin 必须小于 xMax');
  }

  const hasYMin = input.yMin !== undefined;
  const hasYMax = input.yMax !== undefined;
  if (hasYMin !== hasYMax) {
    throw new DrawingInputError('函数图 yMin 与 yMax 必须同时提供');
  }
  let yMin: number | undefined;
  let yMax: number | undefined;
  if (hasYMin && hasYMax) {
    yMin = parseBoundedNumber(input.yMin, '函数图 yMin');
    yMax = parseBoundedNumber(input.yMax, '函数图 yMax');
    if (yMin >= yMax) {
      throw new DrawingInputError('函数图 yMin 必须小于 yMax');
    }
  }

  let samples = DEFAULT_FUNCTION_SAMPLES;
  if (input.samples !== undefined) {
    if (typeof input.samples !== 'number' || !Number.isInteger(input.samples)) {
      throw new DrawingInputError('函数图采样数必须是整数');
    }
    if (input.samples < 8 || input.samples > 400) {
      throw new DrawingInputError('函数图采样数必须在 8 到 400 之间');
    }
    samples = input.samples;
  }

  return {
    ...(title !== undefined ? { title } : {}),
    expressions,
    xMin,
    xMax,
    ...(yMin !== undefined && yMax !== undefined ? { yMin, yMax } : {}),
    samples
  };
}

export function parseFunctionGraphSpec(input: unknown): FunctionGraphSpec {
  return normalizeFunctionGraphSpec(input);
}

export function parseFunctionGraphJson(text: string): FunctionGraphSpec {
  if (typeof text !== 'string') {
    throw new DrawingInputError('函数图配置不是有效的 JSON');
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new DrawingInputError('函数图配置不是有效的 JSON');
  }
  return parseFunctionGraphSpec(parsed);
}

export function serializeFunctionGraphSpec(spec: FunctionGraphSpec): string {
  return JSON.stringify(normalizeFunctionGraphSpec(spec));
}

// ---------------------------------------------------------------------------
// 几何规格
// ---------------------------------------------------------------------------

const POINT_ID_PATTERN = /^[A-Za-z][A-Za-z0-9_]{0,31}$/;

function normalizeGeometryBounds(value: unknown): GeometryBounds {
  if (!isRecord(value)) {
    throw new DrawingInputError('几何图 bounds 必须是对象');
  }
  const { xMin, xMax, yMin, yMax } = value;
  if (
    typeof xMin !== 'number' ||
    !Number.isFinite(xMin) ||
    typeof xMax !== 'number' ||
    !Number.isFinite(xMax) ||
    typeof yMin !== 'number' ||
    !Number.isFinite(yMin) ||
    typeof yMax !== 'number' ||
    !Number.isFinite(yMax)
  ) {
    throw new DrawingInputError('几何图 bounds 必须包含有限数字 xMin、xMax、yMin、yMax');
  }
  if (xMin >= xMax) {
    throw new DrawingInputError('几何图 bounds 的 xMin 必须小于 xMax');
  }
  if (yMin >= yMax) {
    throw new DrawingInputError('几何图 bounds 的 yMin 必须小于 yMax');
  }
  return { xMin, xMax, yMin, yMax };
}

function normalizeGeometrySpec(input: unknown): GeometrySpec {
  if (!isRecord(input)) {
    throw new DrawingInputError('几何图配置必须是对象');
  }
  const title = parseOptionalTitle(input.title, '几何图标题');
  const bounds = input.bounds === undefined ? undefined : normalizeGeometryBounds(input.bounds);

  if (!Array.isArray(input.points)) {
    throw new DrawingInputError('几何图必须包含点列表');
  }
  if (input.points.length < 1 || input.points.length > 80) {
    throw new DrawingInputError('几何图点数必须在 1 到 80 之间');
  }
  const points: GeometryPoint[] = [];
  const pointIds = new Set<string>();
  for (let i = 0; i < input.points.length; i += 1) {
    const raw = input.points[i];
    if (!isRecord(raw)) {
      throw new DrawingInputError(`第 ${i + 1} 个点必须是对象`);
    }
    if (typeof raw.id !== 'string' || !POINT_ID_PATTERN.test(raw.id)) {
      throw new DrawingInputError(`第 ${i + 1} 个点的 id 不合法`);
    }
    if (pointIds.has(raw.id)) {
      throw new DrawingInputError(`几何点 id 不能重复: ${raw.id}`);
    }
    const x = parseBoundedNumber(raw.x, `点 ${raw.id} 的 x 坐标`);
    const y = parseBoundedNumber(raw.y, `点 ${raw.id} 的 y 坐标`);
    const label = parseOptionalLabel(raw.label, `点 ${raw.id} 的标签`);
    pointIds.add(raw.id);
    points.push({
      id: raw.id,
      x,
      y,
      ...(label !== undefined ? { label } : {})
    });
  }

  let segments: GeometrySegment[] = [];
  if (input.segments !== undefined) {
    if (!Array.isArray(input.segments)) {
      throw new DrawingInputError('几何图 segments 必须是数组');
    }
    if (input.segments.length > 120) {
      throw new DrawingInputError('几何图线段数量不能超过 120');
    }
    segments = input.segments.map((raw, index): GeometrySegment => {
      if (!isRecord(raw)) {
        throw new DrawingInputError(`第 ${index + 1} 条线段必须是对象`);
      }
      const from = raw.from;
      const to = raw.to;
      if (typeof from !== 'string' || !pointIds.has(from)) {
        throw new DrawingInputError(`第 ${index + 1} 条线段的起点不是已存在的点`);
      }
      if (typeof to !== 'string' || !pointIds.has(to)) {
        throw new DrawingInputError(`第 ${index + 1} 条线段的终点不是已存在的点`);
      }
      if (from === to) {
        throw new DrawingInputError(`第 ${index + 1} 条线段的起点与终点不能相同`);
      }
      const label = parseOptionalLabel(raw.label, `第 ${index + 1} 条线段的标签`);
      if (raw.dashed !== undefined && typeof raw.dashed !== 'boolean') {
        throw new DrawingInputError(`第 ${index + 1} 条线段的 dashed 必须是布尔值`);
      }
      return {
        from,
        to,
        ...(label !== undefined ? { label } : {}),
        ...(typeof raw.dashed === 'boolean' ? { dashed: raw.dashed } : {})
      };
    });
  }

  let circles: GeometryCircle[] = [];
  if (input.circles !== undefined) {
    if (!Array.isArray(input.circles)) {
      throw new DrawingInputError('几何图 circles 必须是数组');
    }
    if (input.circles.length > 40) {
      throw new DrawingInputError('几何图圆数量不能超过 40');
    }
    circles = input.circles.map((raw, index): GeometryCircle => {
      if (!isRecord(raw)) {
        throw new DrawingInputError(`第 ${index + 1} 个圆必须是对象`);
      }
      const center = raw.center;
      if (typeof center !== 'string' || !pointIds.has(center)) {
        throw new DrawingInputError(`第 ${index + 1} 个圆的圆心不是已存在的点`);
      }
      const radius = raw.radius;
      if (typeof radius !== 'number' || !Number.isFinite(radius)) {
        throw new DrawingInputError(`第 ${index + 1} 个圆的半径必须是有限数字`);
      }
      if (radius <= 0 || radius > MAX_COORDINATE) {
        throw new DrawingInputError(`第 ${index + 1} 个圆的半径必须大于 0 且不超过 1000000`);
      }
      const label = parseOptionalLabel(raw.label, `第 ${index + 1} 个圆的标签`);
      return {
        center,
        radius,
        ...(label !== undefined ? { label } : {})
      };
    });
  }

  return {
    ...(title !== undefined ? { title } : {}),
    ...(bounds !== undefined ? { bounds } : {}),
    points,
    segments,
    circles
  };
}

export function parseGeometrySpec(input: unknown): GeometrySpec {
  return normalizeGeometrySpec(input);
}

export function parseGeometryJson(text: string): GeometrySpec {
  if (typeof text !== 'string') {
    throw new DrawingInputError('几何图配置不是有效的 JSON');
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new DrawingInputError('几何图配置不是有效的 JSON');
  }
  return parseGeometrySpec(parsed);
}

export function serializeGeometrySpec(spec: GeometrySpec): string {
  return JSON.stringify(normalizeGeometrySpec(spec));
}

// ---------------------------------------------------------------------------
// 源码安全校验
// ---------------------------------------------------------------------------

const SVG_FORBIDDEN_PATTERNS: ReadonlyArray<{ pattern: RegExp; message: string }> = [
  { pattern: /<script\b/i, message: 'SVG 源码不能包含 script 标签' },
  { pattern: /\son[a-z]+\s*=/i, message: 'SVG 源码不能包含事件处理属性' },
  { pattern: /javascript\s*:/i, message: 'SVG 源码不能包含 javascript 协议' },
  { pattern: /<foreignObject\b/i, message: 'SVG 源码不能包含 foreignObject 标签' },
  { pattern: /<(iframe|object|embed)\b/i, message: 'SVG 源码不能包含 iframe、object 或 embed 标签' }
];

function normalizeTextSource(source: unknown, label: string): string {
  if (typeof source !== 'string') {
    throw new DrawingInputError(`${label}源码必须是文本`);
  }
  const trimmed = source.trim();
  if (trimmed.length === 0) {
    throw new DrawingInputError(`${label}源码不能为空`);
  }
  if (trimmed.includes('\u0000')) {
    throw new DrawingInputError(`${label}源码不能包含 NUL 字符`);
  }
  if (trimmed.length > MAX_DRAWING_SOURCE_LENGTH) {
    throw new DrawingInputError(`${label}源码不能超过 ${MAX_DRAWING_SOURCE_LENGTH} 个字符`);
  }
  return trimmed;
}

function validateSvgSource(source: unknown): string {
  const trimmed = normalizeTextSource(source, 'SVG');
  for (const { pattern, message } of SVG_FORBIDDEN_PATTERNS) {
    if (pattern.test(trimmed)) {
      throw new DrawingInputError(message);
    }
  }
  const selfClosing = /<svg(?:\s+[^>]*)?\/>/i.test(trimmed);
  const hasOpenTag = /<svg[\s>]/i.test(trimmed) || selfClosing;
  const hasCloseTag = /<\/svg\s*>/i.test(trimmed);
  if (!hasOpenTag || (!hasCloseTag && !selfClosing)) {
    throw new DrawingInputError('SVG 源码必须包含完整的 <svg> 根元素');
  }
  return trimmed;
}

export function validateDrawingSource(kind: DrawingKind, source: unknown): string {
  switch (kind) {
    case 'mermaid':
      return normalizeTextSource(source, 'Mermaid');
    case 'svg':
      return validateSvgSource(source);
    case 'function': {
      if (typeof source !== 'string') {
        throw new DrawingInputError('绘图源码必须是文本');
      }
      return serializeFunctionGraphSpec(parseFunctionGraphJson(source));
    }
    case 'geometry': {
      if (typeof source !== 'string') {
        throw new DrawingInputError('绘图源码必须是文本');
      }
      return serializeGeometrySpec(parseGeometryJson(source));
    }
    default:
      throw new DrawingInputError('不支持的绘图类型');
  }
}

// ---------------------------------------------------------------------------
// 函数图场景构建
// ---------------------------------------------------------------------------

export interface FunctionCurve {
  expression: string;
  segments: Array<Array<{ x: number; y: number }>>;
}

export interface FunctionGraphScene {
  title?: string;
  bounds: { xMin: number; xMax: number; yMin: number; yMax: number };
  curves: FunctionCurve[];
}

export function buildFunctionGraphScene(spec: FunctionGraphSpec): FunctionGraphScene {
  const normalized = normalizeFunctionGraphSpec(spec);
  const { expressions, xMin, xMax } = normalized;
  const samples = normalized.samples ?? DEFAULT_FUNCTION_SAMPLES;

  const sampled: Array<{ expression: string; points: Array<{ x: number; y: number } | null> }> = [];
  let finiteMin = Infinity;
  let finiteMax = -Infinity;
  let hasFinite = false;

  for (const expression of expressions) {
    const fn = compileExpression(expression);
    const points: Array<{ x: number; y: number } | null> = [];
    for (let i = 0; i <= samples; i += 1) {
      const x = i === samples ? xMax : xMin + ((xMax - xMin) * i) / samples;
      const y = fn(x);
      if (Number.isFinite(y)) {
        points.push({ x, y });
        if (y < finiteMin) finiteMin = y;
        if (y > finiteMax) finiteMax = y;
        hasFinite = true;
      } else {
        points.push(null);
      }
    }
    sampled.push({ expression, points });
  }

  let yMin: number;
  let yMax: number;
  if (normalized.yMin !== undefined && normalized.yMax !== undefined) {
    yMin = normalized.yMin;
    yMax = normalized.yMax;
  } else if (hasFinite) {
    const span = finiteMax - finiteMin;
    let pad = span > 0 ? span * 0.1 : Math.max(1, Math.abs(finiteMin) * 0.1);
    if (!Number.isFinite(pad)) {
      pad = 1;
    }
    yMin = finiteMin - pad;
    yMax = finiteMax + pad;
    if (!Number.isFinite(yMin)) yMin = finiteMin;
    if (!Number.isFinite(yMax)) yMax = finiteMax;
    if (!(yMin < yMax)) {
      const mid = finiteMin;
      yMin = mid - 1;
      yMax = mid + 1;
    }
  } else {
    yMin = -10;
    yMax = 10;
  }

  const bounds = { xMin, xMax, yMin, yMax };
  const yRange = yMax - yMin;
  const jumpThreshold = Math.max(50, yRange * 2);

  const curves: FunctionCurve[] = sampled.map(({ expression, points }) => {
    const segments: Array<Array<{ x: number; y: number }>> = [];
    let current: Array<{ x: number; y: number }> = [];
    let previous: { x: number; y: number } | null = null;
    for (const point of points) {
      if (point === null) {
        if (current.length > 0) {
          segments.push(current);
          current = [];
        }
        previous = null;
        continue;
      }
      if (previous !== null && Math.abs(point.y - previous.y) > jumpThreshold) {
        if (current.length > 0) {
          segments.push(current);
          current = [];
        }
      }
      current.push(point);
      previous = point;
    }
    if (current.length > 0) {
      segments.push(current);
    }
    return { expression, segments };
  });

  return {
    ...(normalized.title !== undefined ? { title: normalized.title } : {}),
    bounds,
    curves
  };
}

// ---------------------------------------------------------------------------
// 几何包围盒
// ---------------------------------------------------------------------------

export function geometryBounds(spec: GeometrySpec): GeometryBounds {
  const normalized = normalizeGeometrySpec(spec);
  if (normalized.bounds) {
    return { ...normalized.bounds };
  }

  const pointsById = new Map<string, GeometryPoint>();
  for (const point of normalized.points) {
    pointsById.set(point.id, point);
  }

  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  const include = (x: number, y: number): void => {
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  };

  for (const point of normalized.points) {
    include(point.x, point.y);
  }
  for (const circle of normalized.circles ?? []) {
    const center = pointsById.get(circle.center);
    if (!center) continue;
    include(center.x - circle.radius, center.y - circle.radius);
    include(center.x + circle.radius, center.y + circle.radius);
  }

  if (
    !Number.isFinite(minX) ||
    !Number.isFinite(maxX) ||
    !Number.isFinite(minY) ||
    !Number.isFinite(maxY)
  ) {
    return { xMin: -1, xMax: 1, yMin: -1, yMax: 1 };
  }

  const expand = (min: number, max: number): [number, number] => {
    if (!(min < max)) {
      const mid = (min + max) / 2;
      return [mid - 1, mid + 1];
    }
    const pad = (max - min) * 0.1;
    return [min - pad, max + pad];
  };

  const [xMin, xMax] = expand(minX, maxX);
  const [yMin, yMax] = expand(minY, maxY);
  return { xMin, xMax, yMin, yMax };
}
