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
  // 仅做基础输入与 <svg> 结构约束；安全判定统一交给共享策略 + 主进程严格解析/渲染端消毒。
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
