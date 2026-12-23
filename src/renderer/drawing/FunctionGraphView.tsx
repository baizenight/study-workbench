import { useId, useMemo } from 'react';
import {
  MAX_DRAWING_SOURCE_LENGTH,
  buildFunctionGraphScene,
  parseFunctionGraphJson,
  type FunctionGraphScene
} from '../../shared/drawings';
import {
  VIEW_HEIGHT,
  VIEW_WIDTH,
  formatTick,
  niceTicks,
  roundCoord
} from './chart-utils';
import { describeError } from './describe-error';

const PAD_LEFT = 46;
const PAD_RIGHT = 16;
const PAD_TOP = 18;
const PAD_BOTTOM = 34;
const PLOT_LEFT = PAD_LEFT;
const PLOT_TOP = PAD_TOP;
const PLOT_WIDTH = VIEW_WIDTH - PAD_LEFT - PAD_RIGHT;
const PLOT_HEIGHT = VIEW_HEIGHT - PAD_TOP - PAD_BOTTOM;
const CURVE_CLASS_COUNT = 6;

type PreparedFunctionGraph =
  | { ok: true; scene: FunctionGraphScene }
  | { ok: false; detail: string };

function prepareFunctionGraph(source: string): PreparedFunctionGraph {
  if (source.length > MAX_DRAWING_SOURCE_LENGTH) {
    return { ok: false, detail: '函数图源码不能超过 8000 个字符' };
  }
  try {
    const spec = parseFunctionGraphJson(source);
    const scene = buildFunctionGraphScene(spec);
    const { xMin, xMax, yMin, yMax } = scene.bounds;
    if (
      !Number.isFinite(xMin) ||
      !Number.isFinite(xMax) ||
      !Number.isFinite(yMin) ||
      !Number.isFinite(yMax) ||
      !(xMin < xMax) ||
      !(yMin < yMax)
    ) {
      return { ok: false, detail: '函数图坐标范围无效' };
    }
    return { ok: true, scene };
  } catch (error) {
    return { ok: false, detail: describeError(error) };
  }
}

interface FunctionGraphViewProps {
  source: string;
  title?: string;
}

export function FunctionGraphView({ source, title }: FunctionGraphViewProps): React.JSX.Element {
  const prepared = useMemo(() => prepareFunctionGraph(source), [source]);
  const instanceId = useId();
  const clipId = `drawing-function-clip-${instanceId.replace(/[^a-zA-Z0-9_-]/g, '') || 'plot'}`;
  const captionTitle = title?.trim();

  if (!prepared.ok) {
    return (
      <div className="drawing-view drawing-function" data-drawing-view="function">
        {captionTitle ? <div className="drawing-caption">{captionTitle}</div> : null}
        <div className="drawing-error" role="alert">
          <p className="drawing-error-title">函数图配置无效</p>
          <p className="drawing-error-detail">{prepared.detail}</p>
          <pre className="drawing-error-source">
            <code>{source}</code>
          </pre>
        </div>
      </div>
    );
  }

  const { scene } = prepared;
  const resolvedTitle = captionTitle || scene.title || '函数图';
  const { bounds } = scene;
  const xSpan = bounds.xMax - bounds.xMin;
  const ySpan = bounds.yMax - bounds.yMin;
  const mapX = (x: number): number => PLOT_LEFT + ((x - bounds.xMin) / xSpan) * PLOT_WIDTH;
  const mapY = (y: number): number => PLOT_TOP + ((bounds.yMax - y) / ySpan) * PLOT_HEIGHT;

  const xTicks = niceTicks(bounds.xMin, bounds.xMax, 6);
  const yTicks = niceTicks(bounds.yMin, bounds.yMax, 5);
  const hasDrawablePoints = scene.curves.some((curve) =>
    curve.segments.some((segment) => segment.length > 0)
  );

  return (
    <div className="drawing-view drawing-function" data-drawing-view="function">
      <div className="drawing-caption">{resolvedTitle}</div>
      <svg
        className="drawing-chart drawing-function-chart"
        viewBox={`0 0 ${VIEW_WIDTH} ${VIEW_HEIGHT}`}
        role="img"
        aria-label={resolvedTitle}
      >
        <title>{resolvedTitle}</title>
        <defs>
          <clipPath id={clipId}>
            <rect x={PLOT_LEFT} y={PLOT_TOP} width={PLOT_WIDTH} height={PLOT_HEIGHT} rx={8} />
          </clipPath>
        </defs>

        <g aria-hidden="true">
          <rect
            className="drawing-plot-bg"
            x={PLOT_LEFT}
            y={PLOT_TOP}
            width={PLOT_WIDTH}
            height={PLOT_HEIGHT}
            rx={8}
          />
          {xTicks.map((value) => {
            const x = roundCoord(mapX(value));
            return (
              <line
                key={`grid-x-${value}`}
                className="drawing-grid"
                x1={x}
                y1={PLOT_TOP}
                x2={x}
                y2={PLOT_TOP + PLOT_HEIGHT}
              />
            );
          })}
          {yTicks.map((value) => {
            const y = roundCoord(mapY(value));
            return (
              <line
                key={`grid-y-${value}`}
                className="drawing-grid"
                x1={PLOT_LEFT}
                y1={y}
                x2={PLOT_LEFT + PLOT_WIDTH}
                y2={y}
              />
            );
          })}
          {bounds.yMin <= 0 && 0 <= bounds.yMax ? (
            <line
              className="drawing-axis"
              x1={PLOT_LEFT}
              y1={roundCoord(mapY(0))}
              x2={PLOT_LEFT + PLOT_WIDTH}
              y2={roundCoord(mapY(0))}
            />
          ) : null}
          {bounds.xMin <= 0 && 0 <= bounds.xMax ? (
            <line
              className="drawing-axis"
              x1={roundCoord(mapX(0))}
              y1={PLOT_TOP}
              x2={roundCoord(mapX(0))}
              y2={PLOT_TOP + PLOT_HEIGHT}
            />
          ) : null}
          {xTicks.map((value) => (
            <text
              key={`tick-x-${value}`}
              className="drawing-tick"
              x={roundCoord(mapX(value))}
              y={VIEW_HEIGHT - 12}
              textAnchor="middle"
            >
              {formatTick(value)}
            </text>
          ))}
          {yTicks.map((value) => (
            <text
              key={`tick-y-${value}`}
              className="drawing-tick"
              x={PLOT_LEFT - 8}
              y={roundCoord(mapY(value) + 3.5)}
              textAnchor="end"
            >
              {formatTick(value)}
            </text>
          ))}
        </g>

        <g clipPath={`url(#${clipId})`}>
          {scene.curves.map((curve, curveIndex) => {
            const curveClass = `drawing-curve-${curveIndex % CURVE_CLASS_COUNT}`;
            return (
              <g key={`${curveIndex}-${curve.expression}`} data-expression={curve.expression}>
                {curve.segments.map((segment, segmentIndex) => {
                  const points = segment.filter(
                    (point) => Number.isFinite(point.x) && Number.isFinite(point.y)
                  );
                  if (points.length === 0) return null;
                  if (points.length === 1) {
                    const only = points[0];
                    if (!only) return null;
                    return (
                      <circle
                        key={segmentIndex}
                        className={`drawing-curve-point ${curveClass}`}
                        cx={roundCoord(mapX(only.x))}
                        cy={roundCoord(mapY(only.y))}
                        r={2}
                      />
                    );
                  }
                  const polylinePoints = points
                    .map((point) => `${roundCoord(mapX(point.x))},${roundCoord(mapY(point.y))}`)
                    .join(' ');
                  return (
                    <polyline
                      key={segmentIndex}
                      className={`drawing-curve ${curveClass}`}
                      points={polylinePoints}
                      fill="none"
                      vectorEffect="non-scaling-stroke"
                    />
                  );
                })}
              </g>
            );
          })}
        </g>
      </svg>

      {hasDrawablePoints ? null : (
        <p className="drawing-empty" role="status">
          当前范围内没有可绘制的点
        </p>
      )}

      {scene.curves.length > 0 ? (
        <ul className="drawing-legend" aria-label="函数表达式图例">
          {scene.curves.map((curve, curveIndex) => (
            <li key={`${curveIndex}-${curve.expression}`} className="drawing-legend-item">
              <span
                className={`drawing-legend-swatch drawing-curve-${curveIndex % CURVE_CLASS_COUNT}`}
                aria-hidden="true"
              />
              <code className="drawing-legend-code">{curve.expression}</code>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
