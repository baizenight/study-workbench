import {
  formatSharePercentage,
  formatStatsDateLabel,
  type SubjectShare
} from '../../../shared/stats';
import { formatEffectiveDuration } from '../../../shared/timer';

const PIE_SIZE = 200;
const PIE_CENTER = PIE_SIZE / 2;
const PIE_RADIUS = 82;
const SLICE_COLOR_COUNT = 8;

interface Slice {
  share: SubjectShare;
  sliceClass: number;
  path: string;
}

function roundCoordinate(value: number): number {
  return Math.round(value * 100) / 100;
}

function polarPoint(angle: number, radius: number): { x: number; y: number } {
  return {
    x: roundCoordinate(PIE_CENTER + radius * Math.cos(angle)),
    y: roundCoordinate(PIE_CENTER + radius * Math.sin(angle))
  };
}

function buildSlicePath(startAngle: number, endAngle: number): string {
  const start = polarPoint(startAngle, PIE_RADIUS);
  const end = polarPoint(endAngle, PIE_RADIUS);
  const largeArc = endAngle - startAngle > Math.PI ? 1 : 0;
  return `M ${PIE_CENTER} ${PIE_CENTER} L ${start.x} ${start.y} A ${PIE_RADIUS} ${PIE_RADIUS} 0 ${largeArc} 1 ${end.x} ${end.y} Z`;
}

function sliceClassFor(index: number): number {
  return (index % SLICE_COLOR_COUNT) + 1;
}

function SliceTitle({
  share
}: {
  share: SubjectShare;
}): React.JSX.Element {
  return (
    <title>{`${share.label}：${formatEffectiveDuration(share.effectiveSeconds)}（${formatSharePercentage(
      share.percentage
    )}）`}</title>
  );
}

interface SubjectShareChartProps {
  shares: readonly SubjectShare[];
  selectedDate: string;
}

export function SubjectShareChart({
  shares,
  selectedDate
}: SubjectShareChartProps): React.JSX.Element | null {
  const totalSeconds = shares.reduce((sum, share) => sum + share.effectiveSeconds, 0);
  if (shares.length === 0 || totalSeconds <= 0) {
    return null;
  }

  const pieLabel = `${formatStatsDateLabel(selectedDate)}科目占比饼图`;
  const singleShare = shares.length === 1 ? shares[0] : undefined;

  let cursor = -Math.PI / 2;
  const slices: Slice[] = singleShare
    ? []
    : shares.map((share, index) => {
        const startAngle = cursor;
        const endAngle = cursor + (share.effectiveSeconds / totalSeconds) * Math.PI * 2;
        cursor = endAngle;
        return {
          share,
          sliceClass: sliceClassFor(index),
          path: buildSlicePath(startAngle, endAngle)
        };
      });

  return (
    <>
      <svg
        className="study-stats-pie-chart"
        viewBox={`0 0 ${PIE_SIZE} ${PIE_SIZE}`}
        role="img"
        aria-label={pieLabel}
      >
        {singleShare ? (
          <circle
            className={`study-stats-pie-slice study-stats-pie-slice-${sliceClassFor(0)}`}
            cx={PIE_CENTER}
            cy={PIE_CENTER}
            r={PIE_RADIUS}
          >
            <SliceTitle share={singleShare} />
          </circle>
        ) : (
          slices.map((slice) => (
            <path
              key={slice.share.subjectId}
              className={`study-stats-pie-slice study-stats-pie-slice-${slice.sliceClass}`}
              d={slice.path}
            >
              <SliceTitle share={slice.share} />
            </path>
          ))
        )}
      </svg>

      <ul className="study-stats-pie-legend" aria-label="科目占比图例">
        {shares.map((share, index) => (
          <li key={share.subjectId} className="study-stats-pie-legend-item">
            <span
              className={`study-stats-pie-swatch study-stats-pie-slice-${sliceClassFor(index)}`}
              aria-hidden="true"
            />
            <span className="study-stats-pie-legend-label">{share.label}</span>
            <span className="study-stats-pie-legend-duration">
              {formatEffectiveDuration(share.effectiveSeconds)}
            </span>
            <span className="study-stats-pie-legend-percentage">
              {formatSharePercentage(share.percentage)}
            </span>
          </li>
        ))}
      </ul>
    </>
  );
}
