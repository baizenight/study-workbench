/**
 * 函数图场景构建与几何图包围盒计算。
 */

import { compileExpression } from './expression';
import { normalizeFunctionGraphSpec } from './function-spec';
import { normalizeGeometrySpec } from './geometry-spec';
import {
  DEFAULT_FUNCTION_SAMPLES,
  type FunctionGraphSpec,
  type GeometryBounds,
  type GeometryPoint,
  type GeometrySpec
} from './types';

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
