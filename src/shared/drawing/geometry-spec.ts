/**
 * 几何图规格归一化与 JSON 序列化。
 */

import {
  isRecord,
  MAX_COORDINATE,
  parseBoundedNumber,
  parseOptionalLabel,
  parseOptionalTitle
} from './input-validation';
import {
  DrawingInputError,
  type GeometryBounds,
  type GeometryCircle,
  type GeometryPoint,
  type GeometrySegment,
  type GeometrySpec
} from './types';

const POINT_ID_PATTERN = /^[A-Za-z][A-Za-z0-9_]{0,31}$/;

function normalizeGeometryBounds(value: unknown): GeometryBounds {
  if (!isRecord(value)) {
    throw new DrawingInputError('几何图 bounds 必须是对象');
  }
  const xMin = parseBoundedNumber(value.xMin, '几何图 bounds 的 xMin');
  const xMax = parseBoundedNumber(value.xMax, '几何图 bounds 的 xMax');
  const yMin = parseBoundedNumber(value.yMin, '几何图 bounds 的 yMin');
  const yMax = parseBoundedNumber(value.yMax, '几何图 bounds 的 yMax');
  if (xMin >= xMax) {
    throw new DrawingInputError('几何图 bounds 的 xMin 必须小于 xMax');
  }
  if (yMin >= yMax) {
    throw new DrawingInputError('几何图 bounds 的 yMin 必须小于 yMax');
  }
  return { xMin, xMax, yMin, yMax };
}

export function normalizeGeometrySpec(input: unknown): GeometrySpec {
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
