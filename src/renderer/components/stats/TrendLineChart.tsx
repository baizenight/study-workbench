import {
  formatStatsDateLabel,
  formatStatsShortDate,
  type DailyStudyTotal,
  type StatsRangeDays
} from '../../../shared/stats';
import { formatEffectiveDuration } from '../../../shared/timer';

const CHART_WIDTH = 680;
const CHART_HEIGHT = 248;
const PADDING_LEFT = 86;
const PADDING_RIGHT = 22;
const PADDING_TOP = 20;
const PADDING_BOTTOM = 34;
const PLOT_WIDTH = CHART_WIDTH - PADDING_LEFT - PADDING_RIGHT;
const PLOT_HEIGHT = CHART_HEIGHT - PADDING_TOP - PADDING_BOTTOM;
const BASELINE_Y = PADDING_TOP + PLOT_HEIGHT;

/** 纵轴上限候选（秒）：让 0 / 一半 / 上限三条刻度都落在易读的时长上。 */
const AXIS_MAX_CANDIDATES = [
  60, 300, 600, 1200, 1800, 3600, 7200, 10800, 14400, 21600, 28800, 43200, 86400
] as const;

interface Point {
  entry: DailyStudyTotal;
  x: number;
  y: number;
}

function roundCoordinate(value: number): number {
  return Math.round(value * 100) / 100;
}

function resolveAxisMax(maxSeconds: number): number {
  for (const candidate of AXIS_MAX_CANDIDATES) {
    if (maxSeconds <= candidate) return candidate;
  }
  return Math.ceil(maxSeconds / 3600) * 3600;
}

function shouldShowDateLabel(index: number, count: number): boolean {
  if (count <= 7) return true;
  if (index === 0 || index === count - 1) return true;
  return index % 5 === 0;
}

function buildPoints(series: readonly DailyStudyTotal[], axisMax: number): Point[] {
  const count = series.length;
  const step = count > 1 ? PLOT_WIDTH / (count - 1) : 0;
  return series.map((entry, index) => {
    const x = roundCoordinate(count > 1 ? PADDING_LEFT + step * index : PADDING_LEFT + PLOT_WIDTH / 2);
    const ratio = axisMax > 0 ? Math.min(entry.totalSeconds, axisMax) / axisMax : 0;
    const y = roundCoordinate(BASELINE_Y - ratio * PLOT_HEIGHT);
    return { entry, x, y };
  });
}

function buildLinePath(points: readonly Point[]): string {
  return points
    .map((point, index) => `${index === 0 ? 'M' : 'L'} ${point.x} ${point.y}`)
    .join(' ');
}

function buildAreaPath(points: readonly Point[], linePath: string): string {
  const first = points[0];
  const last = points[points.length - 1];
  if (!first || !last || linePath === '') {
    return '';
  }
  return `${linePath} L ${last.x} ${BASELINE_Y} L ${first.x} ${BASELINE_Y} Z`;
}

interface TrendLineChartProps {
  series: readonly DailyStudyTotal[];
  rangeDays: StatsRangeDays;
}

export function TrendLineChart({ series, rangeDays }: TrendLineChartProps): React.JSX.Element | null {
  if (series.length === 0) {
    return null;
  }

  const maxSeconds = series.reduce((max, entry) => Math.max(max, entry.totalSeconds), 0);
  const axisMax = resolveAxisMax(maxSeconds);
  const points = buildPoints(series, axisMax);
  const linePath = buildLinePath(points);
  const areaPath = buildAreaPath(points, linePath);
  const ticks = [0, axisMax / 2, axisMax];
  const label = `最近 ${rangeDays} 天每日学习时长折线图`;

  return (
    <svg
      className="study-stats-line-chart"
      viewBox={`0 0 ${CHART_WIDTH} ${CHART_HEIGHT}`}
      role="img"
      aria-label={label}
    >
      <defs>
        <linearGradient id="study-stats-trend-line-gradient" x1="0" y1="0" x2="1" y2="0">
          <stop offset="0%" className="study-stats-line-stop-start" />
          <stop offset="100%" className="study-stats-line-stop-end" />
        </linearGradient>
        <linearGradient id="study-stats-trend-fill-gradient" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" className="study-stats-line-fill-stop-start" />
          <stop offset="100%" className="study-stats-line-fill-stop-end" />
        </linearGradient>
      </defs>

      <g aria-hidden="true">
        {ticks.map((value) => {
          const y = roundCoordinate(BASELINE_Y - (value / axisMax) * PLOT_HEIGHT);
          return (
            <g key={value}>
              <line
                className="study-stats-line-grid"
                x1={PADDING_LEFT}
                y1={y}
                x2={CHART_WIDTH - PADDING_RIGHT}
                y2={y}
              />
              <text
                className="study-stats-line-axis-label"
                x={PADDING_LEFT - 10}
                y={y + 4}
                textAnchor="end"
              >
                {formatEffectiveDuration(value)}
              </text>
            </g>
          );
        })}
      </g>

      <path className="study-stats-line-area" d={areaPath} />
      <path className="study-stats-line-path" d={linePath} />

      {points.map(({ entry, x, y }) => (
        <circle
          key={entry.date}
          className={
            entry.totalSeconds > 0
              ? 'study-stats-line-point'
              : 'study-stats-line-point study-stats-line-point-zero'
          }
          cx={x}
          cy={y}
          r={entry.totalSeconds > 0 ? 4.5 : 3}
          data-date={entry.date}
          data-seconds={entry.totalSeconds}
        >
          <title>{`${formatStatsDateLabel(entry.date)}：${formatEffectiveDuration(
            entry.totalSeconds
          )}`}</title>
        </circle>
      ))}

      <g aria-hidden="true">
        {points.map(({ entry, x }, index) =>
          shouldShowDateLabel(index, points.length) ? (
            <text
              key={entry.date}
              className="study-stats-line-axis-label"
              x={x}
              y={CHART_HEIGHT - 10}
              textAnchor="middle"
            >
              {formatStatsShortDate(entry.date)}
            </text>
          ) : null
        )}
      </g>
    </svg>
  );
}
