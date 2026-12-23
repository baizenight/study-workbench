/**
 * 绘图源码安全校验（Mermaid / SVG / 函数图 / 几何图）。
 */

import { parseFunctionGraphJson, serializeFunctionGraphSpec } from './function-spec';
import { parseGeometryJson, serializeGeometrySpec } from './geometry-spec';
import {
  DrawingInputError,
  MAX_DRAWING_SOURCE_LENGTH,
  type DrawingKind
} from './types';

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
      if (source.length > MAX_DRAWING_SOURCE_LENGTH) {
        throw new DrawingInputError('绘图源码不能超过 8000 个字符');
      }
      return serializeFunctionGraphSpec(parseFunctionGraphJson(source));
    }
    case 'geometry': {
      if (typeof source !== 'string') {
        throw new DrawingInputError('绘图源码必须是文本');
      }
      if (source.length > MAX_DRAWING_SOURCE_LENGTH) {
        throw new DrawingInputError('绘图源码不能超过 8000 个字符');
      }
      return serializeGeometrySpec(parseGeometryJson(source));
    }
    default:
      throw new DrawingInputError('不支持的绘图类型');
  }
}
