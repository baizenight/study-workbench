import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_FUNCTION_SAMPLES,
  DRAWING_KINDS,
  DrawingInputError,
  MAX_DRAWING_SOURCE_LENGTH,
  buildFunctionGraphScene,
  compileExpression,
  drawingKindFromLanguage,
  evaluateExpression,
  geometryBounds,
  parseFunctionGraphJson,
  parseFunctionGraphSpec,
  parseGeometryJson,
  parseGeometrySpec,
  serializeFunctionGraphSpec,
  serializeGeometrySpec,
  validateDrawingSource,
  type FunctionGraphSpec,
  type GeometrySpec
} from '../../src/shared/drawings';

function fixture(name: string): string {
  return readFileSync(path.resolve('tests/fixtures/drawings', name), 'utf8');
}

function expectDrawingError(fn: () => unknown, messagePattern?: RegExp): void {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(DrawingInputError);
    expect((error as Error).name).toBe('DrawingInputError');
    if (messagePattern) {
      expect((error as Error).message).toMatch(messagePattern);
    }
    return;
  }
  throw new Error('Expected DrawingInputError to be thrown');
}

describe('drawing kind mapping', () => {
  it('declares the four drawing kinds', () => {
    expect(DRAWING_KINDS).toEqual(['mermaid', 'svg', 'function', 'geometry']);
  });

  it('maps exact lowercase language names only', () => {
    expect(drawingKindFromLanguage('mermaid')).toBe('mermaid');
    expect(drawingKindFromLanguage('svg')).toBe('svg');
    expect(drawingKindFromLanguage('function')).toBe('function');
    expect(drawingKindFromLanguage('geometry')).toBe('geometry');
    expect(drawingKindFromLanguage('Mermaid')).toBeNull();
    expect(drawingKindFromLanguage(' mermaid ')).toBeNull();
    expect(drawingKindFromLanguage('function-graph')).toBeNull();
    expect(drawingKindFromLanguage('')).toBeNull();
    expect(drawingKindFromLanguage(null)).toBeNull();
    expect(drawingKindFromLanguage(undefined)).toBeNull();
  });

  it('exposes the documented constants', () => {
    expect(MAX_DRAWING_SOURCE_LENGTH).toBe(8000);
    expect(DEFAULT_FUNCTION_SAMPLES).toBe(160);
  });
});

describe('expression parser and evaluator', () => {
  it('respects operator precedence and associativity', () => {
    expect(evaluateExpression('1 + 2 * 3', 0)).toBe(7);
    expect(evaluateExpression('(1 + 2) * 3', 0)).toBe(9);
    expect(evaluateExpression('10 - 3 - 2', 0)).toBe(5);
    expect(evaluateExpression('8 / 4 / 2', 0)).toBe(1);
    expect(evaluateExpression('2 ^ 3 ^ 2', 0)).toBe(512);
    expect(evaluateExpression('-x^2', 3)).toBe(-9);
    expect(evaluateExpression('(-x)^2', 3)).toBe(9);
    expect(evaluateExpression('-2^2', 0)).toBe(-4);
    expect(evaluateExpression('+x', 2)).toBe(2);
    expect(evaluateExpression('--x', 2)).toBe(2);
    expect(evaluateExpression('2 * -3', 0)).toBe(-6);
    expect(evaluateExpression('2 ^ -1', 0)).toBe(0.5);
    expect(evaluateExpression('2 ^ (-2)', 0)).toBe(0.25);
  });

  it('parses decimals, scientific notation, constants and whitespace', () => {
    expect(evaluateExpression('  .5 + 1.5 ', 0)).toBe(2);
    expect(evaluateExpression('1.5e2 / 2', 0)).toBe(75);
    expect(evaluateExpression('2E-1 * 10', 0)).toBe(2);
    expect(evaluateExpression('pi', 0)).toBeCloseTo(Math.PI);
    expect(evaluateExpression('e', 0)).toBeCloseTo(Math.E);
    expect(evaluateExpression('x^2 / 4 - 2', 4)).toBe(2);
  });

  it('supports math functions', () => {
    expect(evaluateExpression('sin(pi / 2)', 0)).toBeCloseTo(1);
    expect(evaluateExpression('cos(0)', 0)).toBeCloseTo(1);
    expect(evaluateExpression('tan(0)', 0)).toBeCloseTo(0);
    expect(evaluateExpression('asin(1)', 0)).toBeCloseTo(Math.PI / 2);
    expect(evaluateExpression('acos(1)', 0)).toBeCloseTo(0);
    expect(evaluateExpression('atan(1)', 0)).toBeCloseTo(Math.PI / 4);
    expect(evaluateExpression('sqrt(9)', 0)).toBe(3);
    expect(evaluateExpression('abs(-4)', 0)).toBe(4);
    expect(evaluateExpression('exp(1)', 0)).toBeCloseTo(Math.E);
    expect(evaluateExpression('ln(e)', 0)).toBeCloseTo(1);
    expect(evaluateExpression('log(100)', 0)).toBeCloseTo(2);
    expect(evaluateExpression('sin(x)^2 + cos(x)^2', 1.234)).toBeCloseTo(1);
    expect(evaluateExpression('2 * sin(pi / 2) + sqrt(16)', 0)).toBeCloseTo(6);
  });

  it('returns NaN for domain errors instead of throwing', () => {
    expect(evaluateExpression('sqrt(-1)', 0)).toBeNaN();
    expect(evaluateExpression('sqrt(x)', -4)).toBeNaN();
    expect(evaluateExpression('log(0)', 0)).toBeNaN();
    expect(evaluateExpression('log(-5)', 0)).toBeNaN();
    expect(evaluateExpression('ln(0)', 0)).toBeNaN();
    expect(evaluateExpression('ln(-1)', 0)).toBeNaN();
    expect(evaluateExpression('1 / 0', 0)).toBeNaN();
    expect(evaluateExpression('x / 0', 3)).toBeNaN();
    expect(evaluateExpression('0 / 0', 0)).toBeNaN();
    expect(evaluateExpression('asin(2)', 0)).toBeNaN();
    expect(evaluateExpression('acos(-2)', 0)).toBeNaN();
  });

  it('rejects malformed expressions with DrawingInputError', () => {
    expectDrawingError(() => compileExpression(''));
    expectDrawingError(() => compileExpression('   '));
    expectDrawingError(() => compileExpression('foo + 1'));
    expectDrawingError(() => compileExpression('sin'));
    expectDrawingError(() => compileExpression('sin x'));
    expectDrawingError(() => compileExpression('unknown(2)'));
    expectDrawingError(() => compileExpression('1 +'));
    expectDrawingError(() => compileExpression('(1 + 2'));
    expectDrawingError(() => compileExpression('1 + 2)'));
    expectDrawingError(() => compileExpression('2x'));
    expectDrawingError(() => compileExpression('1 2'));
    expectDrawingError(() => compileExpression('x # 1'));
    expectDrawingError(() => compileExpression('sqrt(1, 2)'));
    expectDrawingError(() => compileExpression('x'.repeat(121)));
    expectDrawingError(() => compileExpression('SIN(0)'));
  });

  it('compiles reusable functions', () => {
    const fn = compileExpression('x^2 + 1');
    expect(fn(0)).toBe(1);
    expect(fn(3)).toBe(10);
    expect(fn(-2)).toBe(5);
  });

  it('accepts nested expressions within the length limit', () => {
    const nested = `${'sin('.repeat(10)}x${')'.repeat(10)}`;
    expect(evaluateExpression(nested, 0)).toBeCloseTo(0);
    const longSum = Array.from({ length: 39 }, () => 'x').join('+');
    expect(evaluateExpression(longSum, 1)).toBe(39);
  });
});

describe('function graph spec parsing', () => {
  it('normalizes defaults and trims fields', () => {
    const parsed = parseFunctionGraphSpec({
      title: '  二次函数  ',
      expressions: ['  x^2  ', 'sin(x)'],
      xMin: -5,
      xMax: 5
    });
    expect(parsed).toEqual({
      title: '二次函数',
      expressions: ['x^2', 'sin(x)'],
      xMin: -5,
      xMax: 5,
      samples: DEFAULT_FUNCTION_SAMPLES
    });
  });

  it('drops empty titles and preserves explicit optional bounds and samples', () => {
    const parsed = parseFunctionGraphSpec({
      title: '   ',
      expressions: ['x'],
      xMin: -1,
      xMax: 1,
      yMin: -2,
      yMax: 2,
      samples: 8
    });
    expect(parsed.title).toBeUndefined();
    expect('title' in parsed).toBe(false);
    expect(parsed.yMin).toBe(-2);
    expect(parsed.yMax).toBe(2);
    expect(parsed.samples).toBe(8);

    const maxSamples = parseFunctionGraphSpec({
      expressions: ['x'],
      xMin: -1,
      xMax: 1,
      samples: 400
    });
    expect(maxSamples.samples).toBe(400);
  });

  it('accepts the boundary values for expressions, ranges and counts', () => {
    const maxExpression = ['10', ...Array.from({ length: 59 }, () => 'x')].join('+');
    expect(maxExpression).toHaveLength(120);
    const parsed = parseFunctionGraphSpec({
      title: 't'.repeat(120),
      expressions: Array.from({ length: 6 }, () => maxExpression),
      xMin: -1e6,
      xMax: 1e6,
      yMin: -1e6,
      yMax: 1e6,
      samples: 400
    });
    expect(parsed.expressions).toHaveLength(6);
    expect(parsed.expressions[0]).toHaveLength(120);
  });

  it('rejects invalid inputs', () => {
    expectDrawingError(() => parseFunctionGraphSpec(null));
    expectDrawingError(() => parseFunctionGraphSpec([]));
    expectDrawingError(() => parseFunctionGraphSpec('x'));
    expectDrawingError(() => parseFunctionGraphSpec({ expressions: ['x'], xMin: -1, xMax: 1, title: 1 }));
    expectDrawingError(() => parseFunctionGraphSpec({ expressions: ['x'], xMin: -1, xMax: 1, title: 'a'.repeat(121) }));
    expectDrawingError(() => parseFunctionGraphSpec({ xMin: -1, xMax: 1 }));
    expectDrawingError(() => parseFunctionGraphSpec({ expressions: [], xMin: -1, xMax: 1 }));
    expectDrawingError(() =>
      parseFunctionGraphSpec({ expressions: ['x', 'x', 'x', 'x', 'x', 'x', 'x'], xMin: -1, xMax: 1 })
    );
    expectDrawingError(() => parseFunctionGraphSpec({ expressions: ['   '], xMin: -1, xMax: 1 }));
    expectDrawingError(() => parseFunctionGraphSpec({ expressions: ['x'.repeat(121)], xMin: -1, xMax: 1 }));
    expectDrawingError(() => parseFunctionGraphSpec({ expressions: ['foo(x)'], xMin: -1, xMax: 1 }));
    expectDrawingError(() => parseFunctionGraphSpec({ expressions: [1], xMin: -1, xMax: 1 }));
    expectDrawingError(() => parseFunctionGraphSpec({ expressions: ['x'], xMin: 0, xMax: 0 }));
    expectDrawingError(() => parseFunctionGraphSpec({ expressions: ['x'], xMin: 2, xMax: -2 }));
    expectDrawingError(() => parseFunctionGraphSpec({ expressions: ['x'], xMin: -1e6 - 1, xMax: 1 }));
    expectDrawingError(() => parseFunctionGraphSpec({ expressions: ['x'], xMin: -1, xMax: 1e6 + 1 }));
    expectDrawingError(() => parseFunctionGraphSpec({ expressions: ['x'], xMin: Number.NaN, xMax: 1 }));
    expectDrawingError(() => parseFunctionGraphSpec({ expressions: ['x'], xMin: -1, xMax: Infinity }));
    expectDrawingError(() => parseFunctionGraphSpec({ expressions: ['x'], xMin: '-1', xMax: 1 }));
    expectDrawingError(() => parseFunctionGraphSpec({ expressions: ['x'], xMin: -1, xMax: 1, yMin: -1 }));
    expectDrawingError(() => parseFunctionGraphSpec({ expressions: ['x'], xMin: -1, xMax: 1, yMax: 1 }));
    expectDrawingError(() => parseFunctionGraphSpec({ expressions: ['x'], xMin: -1, xMax: 1, yMin: 1, yMax: 1 }));
    expectDrawingError(() => parseFunctionGraphSpec({ expressions: ['x'], xMin: -1, xMax: 1, yMin: 2, yMax: 1 }));
    expectDrawingError(() =>
      parseFunctionGraphSpec({ expressions: ['x'], xMin: -1, xMax: 1, yMin: -1, yMax: 1e6 + 1 })
    );
    expectDrawingError(() => parseFunctionGraphSpec({ expressions: ['x'], xMin: -1, xMax: 1, samples: 7 }));
    expectDrawingError(() => parseFunctionGraphSpec({ expressions: ['x'], xMin: -1, xMax: 1, samples: 401 }));
    expectDrawingError(() => parseFunctionGraphSpec({ expressions: ['x'], xMin: -1, xMax: 1, samples: 80.5 }));
    expectDrawingError(() => parseFunctionGraphSpec({ expressions: ['x'], xMin: -1, xMax: 1, samples: '160' }));
  });
});

describe('function JSON parse and serialize', () => {
  it('parses JSON and rejects malformed JSON with a Chinese error', () => {
    const spec = parseFunctionGraphJson(fixture('function.json'));
    expect(spec.title).toBe('二次函数与正弦');
    expectDrawingError(
      () => parseFunctionGraphJson('{ not json'),
      /函数图配置不是有效的 JSON/
    );
  });

  it('round-trips canonical JSON', () => {
    const spec = parseFunctionGraphSpec({
      expressions: [' x '],
      xMin: -1,
      xMax: 1
    });
    const serialized = serializeFunctionGraphSpec(spec);
    expect(serialized).toBe(JSON.stringify(spec));
    expect(serializeFunctionGraphSpec(parseFunctionGraphJson(serialized))).toBe(serialized);
  });
});

describe('buildFunctionGraphScene', () => {
  it('samples every expression and preserves explicit bounds', () => {
    const spec = parseFunctionGraphSpec({
      title: '二次函数与正弦',
      expressions: ['x^2 / 4 - 2', 'sin(x)'],
      xMin: -6,
      xMax: 6,
      yMin: -4,
      yMax: 6,
      samples: 120
    });
    const scene = buildFunctionGraphScene(spec);
    expect(scene.title).toBe('二次函数与正弦');
    expect(scene.bounds).toEqual({ xMin: -6, xMax: 6, yMin: -4, yMax: 6 });
    expect(scene.curves).toHaveLength(2);
    expect(scene.curves[0]?.expression).toBe('x^2 / 4 - 2');
    expect(scene.curves[1]?.expression).toBe('sin(x)');
    for (const curve of scene.curves) {
      const points = curve.segments.flat();
      expect(curve.segments.length).toBe(1);
      expect(points).toHaveLength(121);
      expect(points[0]?.x).toBe(-6);
      expect(points[points.length - 1]?.x).toBe(6);
      expect(points.every((p) => Number.isFinite(p.x) && Number.isFinite(p.y))).toBe(true);
      for (let i = 1; i < points.length; i += 1) {
        expect(points[i]!.x).toBeGreaterThan(points[i - 1]!.x);
      }
    }
    const firstAtZero = scene.curves[0]!.segments[0]![60];
    expect(firstAtZero?.x).toBe(0);
    expect(firstAtZero?.y).toBeCloseTo(-2);
  });

  it('computes padded y bounds from finite samples and uses the default sample count', () => {
    const scene = buildFunctionGraphScene(
      parseFunctionGraphSpec({
        expressions: ['x'],
        xMin: 0,
        xMax: 10
      })
    );
    expect(scene.bounds).toEqual({ xMin: 0, xMax: 10, yMin: -1, yMax: 11 });
    expect(scene.curves[0]?.segments[0]).toHaveLength(DEFAULT_FUNCTION_SAMPLES + 1);
    expect(scene.title).toBeUndefined();
  });

  it('handles constant functions without degenerate bounds', () => {
    const scene = buildFunctionGraphScene(
      parseFunctionGraphSpec({
        expressions: ['5'],
        xMin: -1,
        xMax: 1
      })
    );
    expect(scene.bounds.yMin).toBeLessThan(5);
    expect(scene.bounds.yMax).toBeGreaterThan(5);
    expect(Number.isFinite(scene.bounds.yMin)).toBe(true);
    expect(Number.isFinite(scene.bounds.yMax)).toBe(true);
  });

  it('falls back to [-10, 10] when every sample is NaN', () => {
    const scene = buildFunctionGraphScene(
      parseFunctionGraphSpec({
        expressions: ['sqrt(-1)'],
        xMin: -2,
        xMax: 2,
        samples: 20
      })
    );
    expect(scene.bounds).toEqual({ xMin: -2, xMax: 2, yMin: -10, yMax: 10 });
    expect(scene.curves).toEqual([{ expression: 'sqrt(-1)', segments: [] }]);
  });

  it('splits curves on discontinuities and non-finite samples', () => {
    const scene = buildFunctionGraphScene(
      parseFunctionGraphSpec({
        expressions: ['1 / x', 'sqrt(x)'],
        xMin: -2,
        xMax: 2,
        yMin: -10,
        yMax: 10,
        samples: 40
      })
    );
    const reciprocal = scene.curves[0]!;
    expect(reciprocal.segments.length).toBeGreaterThanOrEqual(2);
    for (const segment of reciprocal.segments) {
      for (let i = 1; i < segment.length; i += 1) {
        expect(Math.abs(segment[i]!.y - segment[i - 1]!.y)).toBeLessThanOrEqual(50);
      }
    }
    expect(reciprocal.segments.flat().every((p) => Number.isFinite(p.y))).toBe(true);

    const sqrtCurve = scene.curves[1]!;
    const sqrtPoints = sqrtCurve.segments.flat();
    expect(sqrtPoints.length).toBeGreaterThan(0);
    expect(sqrtPoints.every((p) => p.x >= 0 && Number.isFinite(p.y))).toBe(true);
    expect(sqrtPoints[sqrtPoints.length - 1]?.x).toBe(2);
  });

  it('keeps explicit bounds unchanged even when curves exceed them', () => {
    const scene = buildFunctionGraphScene(
      parseFunctionGraphSpec({
        expressions: ['x^2'],
        xMin: -3,
        xMax: 3,
        yMin: -1,
        yMax: 1,
        samples: 12
      })
    );
    expect(scene.bounds).toEqual({ xMin: -3, xMax: 3, yMin: -1, yMax: 1 });
  });
});

describe('geometry spec parsing', () => {
  it('normalizes a full geometry spec', () => {
    const parsed = parseGeometrySpec({
      title: '  三角形  ',
      bounds: { xMin: -1, xMax: 5, yMin: -1, yMax: 4, extra: true },
      points: [
        { id: 'A', x: 0, y: 0, label: ' A ' },
        { id: 'B', x: 4, y: 0 },
        { id: 'C', x: 2, y: 3 }
      ],
      segments: [
        { from: 'A', to: 'B', dashed: true },
        { from: 'B', to: 'C', label: '边BC' }
      ],
      circles: [{ center: 'A', radius: 1.5, label: '圆A' }]
    });
    expect(parsed).toEqual({
      title: '三角形',
      bounds: { xMin: -1, xMax: 5, yMin: -1, yMax: 4 },
      points: [
        { id: 'A', x: 0, y: 0, label: 'A' },
        { id: 'B', x: 4, y: 0 },
        { id: 'C', x: 2, y: 3 }
      ],
      segments: [
        { from: 'A', to: 'B', dashed: true },
        { from: 'B', to: 'C', label: '边BC' }
      ],
      circles: [{ center: 'A', radius: 1.5, label: '圆A' }]
    });
  });

  it('defaults optional collections and omits empty title', () => {
    const parsed = parseGeometrySpec({
      title: '',
      points: [{ id: 'A', x: 1, y: 2 }]
    });
    expect(parsed).toEqual({
      points: [{ id: 'A', x: 1, y: 2 }],
      segments: [],
      circles: []
    });
    expect('title' in parsed).toBe(false);
    expect('bounds' in parsed).toBe(false);
  });

  it('accepts boundary counts and coordinate limits', () => {
    const points = Array.from({ length: 80 }, (_, i) => ({
      id: `P${i}`,
      x: i === 0 ? -1e6 : 1e6,
      y: i % 2 === 0 ? -1e6 : 1e6
    }));
    const segments = Array.from({ length: 120 }, (_, i) => ({
      from: `P${i % 80}`,
      to: `P${(i + 1) % 80}`
    }));
    const circles = Array.from({ length: 40 }, () => ({ center: 'P0', radius: 1e6 }));
    const parsed = parseGeometrySpec({
      title: 't'.repeat(120),
      points,
      segments,
      circles
    });
    expect(parsed.points).toHaveLength(80);
    expect(parsed.segments).toHaveLength(120);
    expect(parsed.circles).toHaveLength(40);
  });

  it('rejects invalid points, segments, circles, bounds and titles', () => {
    expectDrawingError(() => parseGeometrySpec(null));
    expectDrawingError(() => parseGeometrySpec([]));
    expectDrawingError(() => parseGeometrySpec({}));
    expectDrawingError(() => parseGeometrySpec({ points: [] }));
    expectDrawingError(() =>
      parseGeometrySpec({ title: 'a'.repeat(121), points: [{ id: 'A', x: 0, y: 0 }] })
    );
    expectDrawingError(() =>
      parseGeometrySpec({ title: 1, points: [{ id: 'A', x: 0, y: 0 }] })
    );
    expectDrawingError(() =>
      parseGeometrySpec({
        points: Array.from({ length: 81 }, (_, i) => ({ id: `P${i}`, x: 0, y: 0 }))
      })
    );
    expectDrawingError(() => parseGeometrySpec({ points: [{ id: '1A', x: 0, y: 0 }] }));
    expectDrawingError(() => parseGeometrySpec({ points: [{ id: 'A-B', x: 0, y: 0 }] }));
    expectDrawingError(() => parseGeometrySpec({ points: [{ id: 'A', x: 0, y: 0 }, { id: 'A', x: 1, y: 1 }] }));
    expectDrawingError(() => parseGeometrySpec({ points: [{ id: 'A'.repeat(33), x: 0, y: 0 }] }));
    expectDrawingError(() => parseGeometrySpec({ points: [{ id: 'A', x: Infinity, y: 0 }] }));
    expectDrawingError(() => parseGeometrySpec({ points: [{ id: 'A', x: 1e6 + 1, y: 0 }] }));
    expectDrawingError(() => parseGeometrySpec({ points: [{ id: 'A', x: 0, y: -1e6 - 1 }] }));
    expectDrawingError(() => parseGeometrySpec({ points: [{ id: 'A', x: 0, y: 0, label: 1 }] }));
    expectDrawingError(() =>
      parseGeometrySpec({ points: [{ id: 'A', x: 0, y: 0, label: 'x'.repeat(61) }] })
    );
    expectDrawingError(() =>
      parseGeometrySpec({
        points: [{ id: 'A', x: 0, y: 0 }],
        segments: Array.from({ length: 121 }, () => ({ from: 'A', to: 'A' }))
      })
    );
    expectDrawingError(() =>
      parseGeometrySpec({
        points: [{ id: 'A', x: 0, y: 0 }, { id: 'B', x: 1, y: 0 }],
        segments: [{ from: 'A', to: 'Z' }]
      })
    );
    expectDrawingError(() =>
      parseGeometrySpec({
        points: [{ id: 'A', x: 0, y: 0 }, { id: 'B', x: 1, y: 0 }],
        segments: [{ from: 'A', to: 'A' }]
      })
    );
    expectDrawingError(() =>
      parseGeometrySpec({
        points: [{ id: 'A', x: 0, y: 0 }, { id: 'B', x: 1, y: 0 }],
        segments: [{ from: 'A', to: 'B', dashed: 'yes' }]
      })
    );
    expectDrawingError(() =>
      parseGeometrySpec({
        points: [{ id: 'A', x: 0, y: 0 }, { id: 'B', x: 1, y: 0 }],
        segments: [{ from: 'A', to: 'B', label: 'x'.repeat(61) }]
      })
    );
    expectDrawingError(() =>
      parseGeometrySpec({
        points: [{ id: 'A', x: 0, y: 0 }],
        circles: [{ center: 'Z', radius: 1 }]
      })
    );
    expectDrawingError(() =>
      parseGeometrySpec({
        points: [{ id: 'A', x: 0, y: 0 }],
        circles: [{ center: 'A', radius: 0 }]
      })
    );
    expectDrawingError(() =>
      parseGeometrySpec({
        points: [{ id: 'A', x: 0, y: 0 }],
        circles: [{ center: 'A', radius: 1e6 + 1 }]
      })
    );
    expectDrawingError(() =>
      parseGeometrySpec({
        points: [{ id: 'A', x: 0, y: 0 }],
        circles: [{ center: 'A', radius: Number.NaN }]
      })
    );
    expectDrawingError(() =>
      parseGeometrySpec({
        points: [{ id: 'A', x: 0, y: 0 }],
        circles: Array.from({ length: 41 }, () => ({ center: 'A', radius: 1 }))
      })
    );
    expectDrawingError(() =>
      parseGeometrySpec({
        points: [{ id: 'A', x: 0, y: 0 }],
        circles: [{ center: 'A', radius: 1, label: 'x'.repeat(61) }]
      })
    );
    expectDrawingError(() =>
      parseGeometrySpec({
        points: [{ id: 'A', x: 0, y: 0 }],
        bounds: { xMin: 1, xMax: 1, yMin: 0, yMax: 1 }
      })
    );
    expectDrawingError(() =>
      parseGeometrySpec({
        points: [{ id: 'A', x: 0, y: 0 }],
        bounds: { xMin: 0, xMax: 1, yMin: 2, yMax: 1 }
      })
    );
    expectDrawingError(() =>
      parseGeometrySpec({
        points: [{ id: 'A', x: 0, y: 0 }],
        bounds: { xMin: 0, xMax: 1, yMin: 0 }
      })
    );
    expectDrawingError(() =>
      parseGeometrySpec({
        points: [{ id: 'A', x: 0, y: 0 }],
        bounds: { xMin: 0, xMax: Infinity, yMin: 0, yMax: 1 }
      })
    );
  });
});

describe('geometryBounds', () => {
  it('returns a copy of explicit bounds', () => {
    const spec = parseGeometrySpec({
      bounds: { xMin: -5, xMax: 5, yMin: -2, yMax: 2 },
      points: [{ id: 'A', x: 0, y: 0 }]
    });
    const bounds = geometryBounds(spec);
    expect(bounds).toEqual({ xMin: -5, xMax: 5, yMin: -2, yMax: 2 });
    expect(bounds).not.toBe(spec.bounds);
    bounds.xMin = -99;
    expect(spec.bounds?.xMin).toBe(-5);
  });

  it('derives padded bounds from points and circle extents', () => {
    const rectOnly = geometryBounds(
      parseGeometrySpec({
        points: [
          { id: 'A', x: 0, y: 0 },
          { id: 'B', x: 4, y: 0 },
          { id: 'C', x: 4, y: 3 },
          { id: 'D', x: 0, y: 3 }
        ]
      })
    );
    expect(rectOnly.xMin).toBeCloseTo(-0.4);
    expect(rectOnly.xMax).toBeCloseTo(4.4);
    expect(rectOnly.yMin).toBeCloseTo(-0.3);
    expect(rectOnly.yMax).toBeCloseTo(3.3);

    const withCircle = geometryBounds(
      parseGeometrySpec({
        points: [{ id: 'A', x: 0, y: 0 }],
        circles: [{ center: 'A', radius: 2 }]
      })
    );
    expect(withCircle.xMin).toBeCloseTo(-2.4);
    expect(withCircle.xMax).toBeCloseTo(2.4);
    expect(withCircle.yMin).toBeCloseTo(-2.4);
    expect(withCircle.yMax).toBeCloseTo(2.4);
  });

  it('expands degenerate bounds around the midpoint', () => {
    const bounds = geometryBounds(
      parseGeometrySpec({
        points: [{ id: 'A', x: 2, y: 3 }]
      })
    );
    expect(bounds.xMin).toBe(1);
    expect(bounds.xMax).toBe(3);
    expect(bounds.yMin).toBe(2);
    expect(bounds.yMax).toBe(4);
    expect(Object.values(bounds).every(Number.isFinite)).toBe(true);
  });
});

describe('geometry JSON parse and serialize', () => {
  it('parses JSON and rejects malformed JSON with a Chinese error', () => {
    const spec = parseGeometryJson(fixture('geometry.json'));
    expect(spec.title).toBe('三角形与圆');
    expect(spec.points).toHaveLength(3);
    expectDrawingError(
      () => parseGeometryJson('not json'),
      /几何图配置不是有效的 JSON/
    );
  });

  it('round-trips canonical JSON', () => {
    const spec = parseGeometrySpec({
      points: [{ id: 'A', x: 0, y: 0 }]
    });
    const serialized = serializeGeometrySpec(spec);
    expect(serialized).toBe(JSON.stringify(spec));
    expect(serializeGeometrySpec(parseGeometryJson(serialized))).toBe(serialized);
  });
});

describe('validateDrawingSource', () => {
  it('validates and trims mermaid sources', () => {
    const source = '\n  flowchart TD\n    A[开始] --> B[结束]\n  ';
    expect(validateDrawingSource('mermaid', source)).toBe('flowchart TD\n    A[开始] --> B[结束]');
    expectDrawingError(() => validateDrawingSource('mermaid', '   '));
    expectDrawingError(() => validateDrawingSource('mermaid', 123));
    expectDrawingError(() => validateDrawingSource('mermaid', 'a'.repeat(MAX_DRAWING_SOURCE_LENGTH + 1)));
    expect(validateDrawingSource('mermaid', 'a'.repeat(MAX_DRAWING_SOURCE_LENGTH))).toHaveLength(
      MAX_DRAWING_SOURCE_LENGTH
    );
    expectDrawingError(() => validateDrawingSource('mermaid', 'flowchart TD\nA\u0000B'));
  });

  it('accepts clean SVG documents and rejects unsafe ones', () => {
    const svg = fixture('sample.svg');
    expect(validateDrawingSource('svg', `\n${svg}\n`)).toBe(svg.trim());
    expect(validateDrawingSource('svg', '<svg viewBox="0 0 10 10"/>')).toContain('<svg');
    expect(validateDrawingSource('svg', '<svg/>')).toBe('<svg/>');
    expect(validateDrawingSource('svg', '<svg viewBox="0 0 1 1"><rect/></svg>')).toContain('<svg');

    expectDrawingError(() => validateDrawingSource('svg', '   '));
    expectDrawingError(() => validateDrawingSource('svg', null));
    expectDrawingError(() => validateDrawingSource('svg', '<div>hello</div>'));
    expectDrawingError(() => validateDrawingSource('svg', '<svg><rect/>'));
    expectDrawingError(() => validateDrawingSource('svg', '<svg><rect/></sv'));
    expectDrawingError(() => validateDrawingSource('svg', 'text only'));
    expectDrawingError(() => validateDrawingSource('svg', '<svg><script>alert(1)</script></svg>'));
    expectDrawingError(() => validateDrawingSource('svg', '<svg><SCRIPT src="x"></SCRIPT></svg>'));
    expectDrawingError(() => validateDrawingSource('svg', '<svg onload = "alert(1)"></svg>'));
    expectDrawingError(() => validateDrawingSource('svg', '<svg><rect onclick="x()"/></svg>'));
    expectDrawingError(() => validateDrawingSource('svg', '<svg><a href="javascript : alert(1)"></a></svg>'));
    expectDrawingError(() => validateDrawingSource('svg', '<svg><foreignObject><div/></foreignObject></svg>'));
    expectDrawingError(() => validateDrawingSource('svg', '<svg><iframe src="x"></iframe></svg>'));
    expectDrawingError(() => validateDrawingSource('svg', '<svg><object data="x"></object></svg>'));
    expectDrawingError(() => validateDrawingSource('svg', '<svg><embed src="x"></embed></svg>'));
    expectDrawingError(() => validateDrawingSource('svg', `<svg>${'a'.repeat(MAX_DRAWING_SOURCE_LENGTH)}</svg>`));
    expectDrawingError(() => validateDrawingSource('svg', '<svg>\u0000</svg>'));
  });

  it('canonicalizes function and geometry JSON sources', () => {
    const functionText = fixture('function.json');
    const canonicalFunction = validateDrawingSource('function', functionText);
    expect(canonicalFunction).toBe(serializeFunctionGraphSpec(parseFunctionGraphJson(functionText)));

    const geometryText = fixture('geometry.json');
    const canonicalGeometry = validateDrawingSource('geometry', geometryText);
    expect(canonicalGeometry).toBe(serializeGeometrySpec(parseGeometryJson(geometryText)));

    expectDrawingError(() => validateDrawingSource('function', 'not json'), /函数图配置不是有效的 JSON/);
    expectDrawingError(() => validateDrawingSource('geometry', '{oops'), /几何图配置不是有效的 JSON/);
    expectDrawingError(() => validateDrawingSource('function', { xMin: -1, xMax: 1, expressions: ['x'] }));
    expectDrawingError(() => validateDrawingSource('geometry', 42));
    expectDrawingError(() => validateDrawingSource('function', '{"expressions":["x"],"xMin":1,"xMax":-1}'));
  });
});

describe('drawing fixtures', () => {
  it('validates the mermaid fixture', () => {
    const source = fixture('mermaid.mmd');
    const validated = validateDrawingSource('mermaid', source);
    expect(validated).toBe(source.trim());
    expect(validated).toContain('flowchart');
    expect(validated).toMatch(/[\u4e00-\u9fff]/);
  });

  it('validates the SVG fixture and its declared viewBox', () => {
    const source = fixture('sample.svg');
    const validated = validateDrawingSource('svg', source);
    expect(validated).toContain('viewBox="0 0 200 120"');
    expect(validated).toMatch(/<rect\b/i);
    expect(validated).toMatch(/<circle\b/i);
    expect(validated).toMatch(/<line\b/i);
    expect(validated).toMatch(/<text\b/i);
  });

  it('validates the function fixture', () => {
    const canonical = validateDrawingSource('function', fixture('function.json'));
    const spec = JSON.parse(canonical) as FunctionGraphSpec;
    expect(spec).toEqual({
      title: '二次函数与正弦',
      expressions: ['x^2 / 4 - 2', 'sin(x)'],
      xMin: -6,
      xMax: 6,
      yMin: -4,
      yMax: 6,
      samples: 120
    });
    const scene = buildFunctionGraphScene(spec);
    expect(scene.curves).toHaveLength(2);
  });

  it('validates the geometry fixture', () => {
    const canonical = validateDrawingSource('geometry', fixture('geometry.json'));
    const spec = JSON.parse(canonical) as GeometrySpec;
    expect(spec.title).toBe('三角形与圆');
    expect(spec.points.map((p) => p.id)).toEqual(['A', 'B', 'C']);
    expect(spec.segments).toHaveLength(3);
    expect(spec.circles).toEqual([{ center: 'A', radius: 1.2, label: '圆A' }]);
    const bounds = geometryBounds(spec);
    expect(bounds.xMin).toBeLessThan(0);
    expect(bounds.xMax).toBeGreaterThan(4);
  });
});
