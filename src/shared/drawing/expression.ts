/**
 * 表达式解析与求值（递归下降，不使用 eval / new Function）。
 */

import { DrawingInputError } from './types';

export const MAX_EXPRESSION_LENGTH = 120;
const MAX_AST_NODES = 256;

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
