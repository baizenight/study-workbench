/**
 * 函数图规格归一化与 JSON 序列化。
 */

import { compileExpression, MAX_EXPRESSION_LENGTH } from './expression';
import { isRecord, parseBoundedNumber, parseOptionalTitle } from './input-validation';
import {
  DEFAULT_FUNCTION_SAMPLES,
  DrawingInputError,
  type FunctionGraphSpec
} from './types';

export function normalizeFunctionGraphSpec(input: unknown): FunctionGraphSpec {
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
