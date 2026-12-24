import { useMemo } from 'react';
import {
  buildDailyStudySeries,
  buildStudyOverview,
  formatStatsShortDate
} from '../../../shared/stats';
import { formatEffectiveDuration, toLocalDateKey } from '../../../shared/timer';
import { ROUTES } from '../../router';
import { useTimerController } from '../../timer/TimerContext';
import { Icon } from '../Icon';
import { RouteLink } from '../RouteLink';
import { TrendChart } from '../TrendChart';

export function HomeStatsCard(): React.JSX.Element {
  const { records, ready, loadError, reload } = useTimerController();
  const today = toLocalDateKey(new Date());
  const overview = useMemo(() => buildStudyOverview(records, today), [records, today]);
  const points = useMemo(
    () =>
      buildDailyStudySeries(records, today, 7).map((day) => ({
        label: formatStatsShortDate(day.date),
        value: day.totalSeconds
      })),
    [records, today]
  );

  return (
    <section className="card stats-card" aria-label="统计">
      <header className="card-header">
        <h2 className="card-title">
          <RouteLink to={ROUTES.stats} className="card-title-link">
            统计
          </RouteLink>
        </h2>
        <RouteLink to={ROUTES.stats} className="card-link">
          学习统计
          <Icon name="arrow-right" size={14} />
        </RouteLink>
      </header>
      {loadError ? (
        <div className="timer-action-error" role="alert">
          <span className="timer-action-error-text">{loadError}</span>
          <button
            type="button"
            className="timer-control"
            onClick={() => {
              void reload().catch(() => undefined);
            }}
          >
            重试
          </button>
        </div>
      ) : !ready ? (
        <p className="stats-caption" role="status">
          正在载入统计…
        </p>
      ) : (
        <>
          <div className="stats-summary">
            <span className="stats-value">{formatEffectiveDuration(overview.todaySeconds)}</span>
            <span className="stats-delta">
              <Icon name="trend-up" size={14} />
              学习 {overview.studyDays} 天
            </span>
          </div>
          <p className="stats-caption">
            今日累计学习 · 共 {overview.recordCount} 条计时记录
          </p>
          <TrendChart points={points} />
        </>
      )}
    </section>
  );
}
