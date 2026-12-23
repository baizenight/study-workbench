/**
 * 绘图核心共享类型、常量与错误类型。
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
