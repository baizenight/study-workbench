import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  DrawingInputError,
  MAX_DRAWING_SOURCE_LENGTH,
  parseGeometrySpec,
  validateDrawingSource
} from '../../src/shared/drawings';

const fixtureDir = path.resolve(__dirname, '../fixtures/drawings');

function readFixture(name: string): string {
  return readFileSync(path.join(fixtureDir, name), 'utf8');
}

describe('绘图规格边界与源码长度限制', () => {
  it('几何图 bounds 超出坐标幅度上限时拒绝', () => {
    const spec = JSON.parse(readFixture('geometry.json')) as {
      bounds?: { xMin: number; xMax: number; yMin: number; yMax: number };
    };
    const extreme = {
      ...spec,
      bounds: { xMin: -1e308, xMax: 1e308, yMin: -1, yMax: 1 }
    };
    expect(() => parseGeometrySpec(extreme)).toThrow(DrawingInputError);
    expect(() => parseGeometrySpec(extreme)).toThrow(/bounds.*xMin/);
  });

  it('函数图与几何图源码超过 8000 字符时拒绝', () => {
    const oversized = ' '.repeat(MAX_DRAWING_SOURCE_LENGTH + 1);
    expect(() => validateDrawingSource('function', oversized)).toThrow(/8000/);
    expect(() => validateDrawingSource('geometry', oversized)).toThrow(/8000/);
  });
});
