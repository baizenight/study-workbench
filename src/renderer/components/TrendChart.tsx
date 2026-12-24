import { memo, useId, useMemo } from 'react';

const CHART_WIDTH = 320;
const CHART_HEIGHT = 132;
const PADDING_X = 14;
const TOP_Y = 18;
const BASELINE_Y = 112;
const GRID_LINES: readonly number[] = [36, 60, 84, 108];

export interface TrendChartPoint {
  label: string;
  value: number;
}

interface ChartPoint {
  x: number;
  y: number;
}

function roundCoordinate(value: number): number {
  return Math.round(value * 100) / 100;
}

function buildChartPoints(points: readonly TrendChartPoint[]): ChartPoint[] {
  const count = points.length;
  if (count === 0) {
    return [];
  }

  const step = count > 1 ? (CHART_WIDTH - PADDING_X * 2) / (count - 1) : 0;
  const maxValue = Math.max(0, ...points.map((point) => point.value));
  const maxY = BASELINE_Y - TOP_Y;

  return points.map((point, index) => {
    const value = Math.max(0, Number.isFinite(point.value) ? point.value : 0);
    const ratio = maxValue > 0 ? value / maxValue : 0;
    return {
      x: roundCoordinate(PADDING_X + step * index),
      y: roundCoordinate(BASELINE_Y - ratio * maxY)
    };
  });
}

function clampY(value: number): number {
  return Math.min(BASELINE_Y, Math.max(TOP_Y, value));
}

function buildSmoothPath(points: readonly ChartPoint[]): string {
  const first = points[0];
  if (!first) {
    return '';
  }
  if (points.length === 1) {
    return `M ${first.x} ${first.y}`;
  }

  let path = `M ${first.x} ${first.y}`;
  for (let index = 0; index < points.length - 1; index += 1) {
    const previous = points[Math.max(index - 1, 0)];
    const current = points[index];
    const next = points[index + 1];
    const afterNext = points[Math.min(index + 2, points.length - 1)];
    if (!previous || !current || !next || !afterNext) {
      continue;
    }

    const control1X = current.x + (next.x - previous.x) / 6;
    const control1Y = clampY(current.y + (next.y - previous.y) / 6);
    const control2X = next.x - (afterNext.x - current.x) / 6;
    const control2Y = clampY(next.y - (afterNext.y - current.y) / 6);

    path +=
      ` C ${roundCoordinate(control1X)} ${roundCoordinate(control1Y)},` +
      ` ${roundCoordinate(control2X)} ${roundCoordinate(control2Y)},` +
      ` ${next.x} ${next.y}`;
  }

  return path;
}

function buildAreaPath(points: readonly ChartPoint[], linePath: string): string {
  const first = points[0];
  const last = points[points.length - 1];
  if (!first || !last || linePath === '') {
    return '';
  }
  return `${linePath} L ${last.x} ${BASELINE_Y} L ${first.x} ${BASELINE_Y} Z`;
}

function TrendChartComponent({
  points
}: {
  points: readonly TrendChartPoint[];
}): React.JSX.Element {
  const gradientId = useId();
  const { linePath, areaPath, lastPoint } = useMemo(() => {
    const chartPoints = buildChartPoints(points);
    const linePath = buildSmoothPath(chartPoints);
    return {
      linePath,
      areaPath: buildAreaPath(chartPoints, linePath),
      lastPoint: chartPoints[chartPoints.length - 1]
    };
  }, [points]);

  return (
    <>
      <svg
        className="trend-chart"
        viewBox={`0 0 ${CHART_WIDTH} ${CHART_HEIGHT}`}
        role="img"
        aria-label={`最近 ${points.length} 天每日学习时长趋势`}
        focusable="false"
      >
        <defs>
          <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" className="trend-chart-stop-start" />
            <stop offset="100%" className="trend-chart-stop-end" />
          </linearGradient>
        </defs>
        <g>
          {GRID_LINES.map((y) => (
            <line
              key={y}
              className="trend-chart-grid"
              x1={PADDING_X}
              y1={y}
              x2={CHART_WIDTH - PADDING_X}
              y2={y}
            />
          ))}
        </g>
        <path
          className="trend-chart-area"
          d={areaPath}
          fill={`url(#${gradientId})`}
          stroke="none"
        />
        <path
          className="trend-chart-line"
          d={linePath}
          fill="none"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        {lastPoint ? (
          <circle
            className="trend-chart-dot"
            cx={lastPoint.x}
            cy={lastPoint.y}
            r={4}
          />
        ) : null}
      </svg>
      <div className="trend-chart-axis">
        {points.map((point) => (
          <span key={point.label}>{point.label}</span>
        ))}
      </div>
    </>
  );
}

export const TrendChart = memo(TrendChartComponent);
