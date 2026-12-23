/**
 * 规格归一化共用的输入校验助手。
 */

import { DrawingInputError } from './types';

export const MAX_COORDINATE = 1e6;

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function parseOptionalTitle(value: unknown, fieldName: string): string | undefined {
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

export function parseOptionalLabel(value: unknown, fieldName: string): string | undefined {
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

export function parseBoundedNumber(value: unknown, fieldName: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new DrawingInputError(`${fieldName}必须是有限数字`);
  }
  if (value < -MAX_COORDINATE || value > MAX_COORDINATE) {
    throw new DrawingInputError(`${fieldName}必须在 -1000000 到 1000000 之间`);
  }
  return value;
}
