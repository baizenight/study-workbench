import { useMemo } from 'react';
import {
  MAX_DRAWING_SOURCE_LENGTH,
  geometryBounds,
  parseGeometryJson,
  type GeometryBounds,
  type GeometrySpec
} from '../../shared/drawings';
import {
  VIEW_HEIGHT,
  VIEW_WIDTH,
  formatTick,
  niceTicks,
  roundCoord
} from './chart-utils';
import { describeError } from './describe-error';

const PAD_LEFT = 36;
const PAD_RIGHT = 20;
const PAD_TOP = 20;
const PAD_BOTTOM = 32;
const PLOT_LEFT = PAD_LEFT;
const PLOT_TOP = PAD_TOP;
const PLOT_WIDTH = VIEW_WIDTH - PAD_LEFT - PAD_RIGHT;
const PLOT_HEIGHT = VIEW_HEIGHT - PAD_TOP - PAD_BOTTOM;

interface PreparedGeometry {
  ok: true;
  spec: GeometrySpec;
  bounds: GeometryBounds;
}

type PreparedGeometryResult = PreparedGeometry | { ok: false; detail: string };

function prepareGeometry(source: string): PreparedGeometryResult {
  if (source.length > MAX_DRAWING_SOURCE_LENGTH) {
    return { ok: false, detail: '几何图源码不能超过 8000 个字符' };
  }
  try {
    const spec = parseGeometryJson(source);
    const bounds = geometryBounds(spec);
    const { xMin, xMax, yMin, yMax } = bounds;
    if (
      !Number.isFinite(xMin) ||
      !Number.isFinite(xMax) ||
      !Number.isFinite(yMin) ||
      !Number.isFinite(yMax) ||
      !(xMin < xMax) ||
      !(yMin < yMax)
    ) {
      return { ok: false, detail: '几何图坐标范围无效' };
    }
    return { ok: true, spec, bounds };
  } catch (error) {
    return { ok: false, detail: describeError(error) };
  }
}

interface GeometryFigureViewProps {
  source: string;
  title?: string;
}

export function GeometryFigureView({ source, title }: GeometryFigureViewProps): React.JSX.Element {
  const prepared = useMemo(() => prepareGeometry(source), [source]);
  const captionTitle = title?.trim();

  if (!prepared.ok) {
    return (
      <div className="drawing-view drawing-geometry" data-drawing-view="geometry">
        {captionTitle ? <div className="drawing-caption">{captionTitle}</div> : null}
        <div className="drawing-error" role="alert">
          <p className="drawing-error-title">几何图配置无效</p>
          <p className="drawing-error-detail">{prepared.detail}</p>
          <pre className="drawing-error-source">
            <code>{source}</code>
          </pre>
        </div>
      </div>
    );
  }

  const { spec, bounds } = prepared;
  const resolvedTitle = captionTitle || spec.title || '几何图';
  const xSpan = bounds.xMax - bounds.xMin;
  const ySpan = bounds.yMax - bounds.yMin;
  const scale = Math.min(PLOT_WIDTH / xSpan, PLOT_HEIGHT / ySpan);
  const originX = PLOT_LEFT + (PLOT_WIDTH - xSpan * scale) / 2;
  const originY = PLOT_TOP + (PLOT_HEIGHT - ySpan * scale) / 2;
  const mapX = (x: number): number => originX + (x - bounds.xMin) * scale;
  const mapY = (y: number): number => originY + (bounds.yMax - y) * scale;

  const pointsById = new Map(spec.points.map((point) => [point.id, point] as const));
  const xTicks = niceTicks(bounds.xMin, bounds.xMax, 6);
  const yTicks = niceTicks(bounds.yMin, bounds.yMax, 5);
  const zeroX = bounds.xMin <= 0 && 0 <= bounds.xMax ? mapX(0) : null;
  const zeroY = bounds.yMin <= 0 && 0 <= bounds.yMax ? mapY(0) : null;

  return (
    <div className="drawing-view drawing-geometry" data-drawing-view="geometry">
      <div className="drawing-caption">{resolvedTitle}</div>
      <svg
        className="drawing-chart drawing-geometry-chart"
        viewBox={`0 0 ${VIEW_WIDTH} ${VIEW_HEIGHT}`}
        role="img"
        aria-label={resolvedTitle}
      >
        <title>{resolvedTitle}</title>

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
              <g key={`geo-grid-x-${value}`}>
                <line
                  className="drawing-grid"
                  x1={x}
                  y1={PLOT_TOP}
                  x2={x}
                  y2={PLOT_TOP + PLOT_HEIGHT}
                />
                <text
                  className="drawing-tick"
                  x={x}
                  y={VIEW_HEIGHT - 12}
                  textAnchor="middle"
                >
                  {formatTick(value)}
                </text>
              </g>
            );
          })}
          {yTicks.map((value) => {
            const y = roundCoord(mapY(value));
            return (
              <g key={`geo-grid-y-${value}`}>
                <line
                  className="drawing-grid"
                  x1={PLOT_LEFT}
                  y1={y}
                  x2={PLOT_LEFT + PLOT_WIDTH}
                  y2={y}
                />
                <text
                  className="drawing-tick"
                  x={PLOT_LEFT - 6}
                  y={roundCoord(y + 3.5)}
                  textAnchor="end"
                >
                  {formatTick(value)}
                </text>
              </g>
            );
          })}
          {zeroY !== null ? (
            <line
              className="drawing-axis"
              x1={PLOT_LEFT}
              y1={roundCoord(zeroY)}
              x2={PLOT_LEFT + PLOT_WIDTH}
              y2={roundCoord(zeroY)}
            />
          ) : null}
          {zeroX !== null ? (
            <line
              className="drawing-axis"
              x1={roundCoord(zeroX)}
              y1={PLOT_TOP}
              x2={roundCoord(zeroX)}
              y2={PLOT_TOP + PLOT_HEIGHT}
            />
          ) : null}
        </g>

        <g>
          {(spec.segments ?? []).map((segment, index) => {
            const from = pointsById.get(segment.from);
            const to = pointsById.get(segment.to);
            if (!from || !to) return null;
            const x1 = roundCoord(mapX(from.x));
            const y1 = roundCoord(mapY(from.y));
            const x2 = roundCoord(mapX(to.x));
            const y2 = roundCoord(mapY(to.y));
            return (
              <g key={`segment-${index}-${segment.from}-${segment.to}`}>
                <line
                  className={
                    segment.dashed
                      ? 'drawing-shape drawing-shape-dashed'
                      : 'drawing-shape'
                  }
                  x1={x1}
                  y1={y1}
                  x2={x2}
                  y2={y2}
                  strokeDasharray={segment.dashed ? '7 5' : undefined}
                  vectorEffect="non-scaling-stroke"
                />
                {segment.label ? (
                  <text
                    className="drawing-label"
                    x={roundCoord((x1 + x2) / 2)}
                    y={roundCoord((y1 + y2) / 2 - 8)}
                    textAnchor="middle"
                  >
                    {segment.label}
                  </text>
                ) : null}
              </g>
            );
          })}

          {(spec.circles ?? []).map((circle, index) => {
            const center = pointsById.get(circle.center);
            if (!center) return null;
            const cx = roundCoord(mapX(center.x));
            const cy = roundCoord(mapY(center.y));
            const radius = circle.radius * scale;
            if (!Number.isFinite(radius) || radius <= 0) return null;
            return (
              <g key={`circle-${index}-${circle.center}`}>
                <circle
                  className="drawing-shape drawing-circle"
                  cx={cx}
                  cy={cy}
                  r={roundCoord(radius)}
                  fill="none"
                  vectorEffect="non-scaling-stroke"
                />
                {circle.label ? (
                  <text
                    className="drawing-label"
                    x={cx}
                    y={roundCoord(Math.max(14, cy - radius - 8))}
                    textAnchor="middle"
                  >
                    {circle.label}
                  </text>
                ) : null}
              </g>
            );
          })}

          {spec.points.map((point) => {
            const cx = roundCoord(mapX(point.x));
            const cy = roundCoord(mapY(point.y));
            const label = point.label ?? point.id;
            const anchorEnd = cx > VIEW_WIDTH - 84;
            const labelX = roundCoord(anchorEnd ? cx - 8 : cx + 8);
            const labelY = roundCoord(Math.max(14, cy - 8));
            return (
              <g key={`point-${point.id}`}>
                <circle className="drawing-point" cx={cx} cy={cy} r={3.5} />
                <text
                  className="drawing-label drawing-point-label"
                  x={labelX}
                  y={labelY}
                  textAnchor={anchorEnd ? 'end' : 'start'}
                >
                  {label}
                </text>
              </g>
            );
          })}
        </g>
      </svg>
    </div>
  );
}
