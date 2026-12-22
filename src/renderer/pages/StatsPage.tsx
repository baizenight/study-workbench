import { useMemo, useState, type MouseEvent } from 'react';
import '../styles/stats.css';
import {
  STATS_RANGE_DAYS,
  buildDailyStudySeries,
  buildSubjectShares,
  formatStatsDateLabel,
  isDateKey,
  shiftDateKey,
  type StatsRangeDays
} from '../../shared/stats';
import { formatEffectiveDuration, toLocalDateKey } from '../../shared/timer';
import { Icon } from '../components/Icon';
import { PageShell } from '../components/PageShell';
import { SubjectShareChart } from '../components/stats/SubjectShareChart';
import { TrendLineChart } from '../components/stats/TrendLineChart';
import { ROUTES, navigate } from '../router';
import { useTimerController } from '../timer/TimerContext';

const RANGE_LABELS: Record<StatsRangeDays, string> = {
  7: '最近 7 天',
  30: '最近 30 天'
};

function handleGoTimerClick(event: MouseEvent<HTMLAnchorElement>): void {
  event.preventDefault();
  navigate(ROUTES.timer);
}

function GoTimerLink(): React.JSX.Element {
  return (
    <a className="study-stats-cta" href="#/timer" onClick={handleGoTimerClick}>
      去计时
      <Icon name="arrow-right" size={14} />
    </a>
  );
}

function StatsEmptyState({ message }: { message: string }): React.JSX.Element {
  return (
    <div className="study-stats-empty">
      <span className="study-stats-empty-icon" aria-hidden="true">
        <Icon name="sparkle" size={20} />
      </span>
      <p className="study-stats-empty-message">{message}</p>
      <GoTimerLink />
    </div>
  );
}

export function StatsPage(): React.JSX.Element {
  const controller = useTimerController();
  const [rangeDays, setRangeDays] = useState<StatsRangeDays>(7);
  const todayKey = toLocalDateKey(new Date());
  const [selectedDate, setSelectedDate] = useState<string>(() => toLocalDateKey(new Date()));

  const { records, subjects } = controller;

  const trendSeries = useMemo(
    () => buildDailyStudySeries(records, todayKey, rangeDays),
    [records, todayKey, rangeDays]
  );
  const trendTotalSeconds = useMemo(
    () => trendSeries.reduce((sum, entry) => sum + entry.totalSeconds, 0),
    [trendSeries]
  );
  const trendStudyDays = useMemo(
    () => trendSeries.filter((entry) => entry.totalSeconds > 0).length,
    [trendSeries]
  );

  const shares = useMemo(
    () => buildSubjectShares(records, subjects, selectedDate),
    [records, subjects, selectedDate]
  );
  const shareTotalSeconds = useMemo(
    () => shares.reduce((sum, share) => sum + share.effectiveSeconds, 0),
    [shares]
  );

  if (controller.loadError) {
    return (
      <PageShell title="学习统计">
        <div className="study-stats-load-error" role="alert">
          <p className="study-stats-load-error-message">{controller.loadError}</p>
          <button
            type="button"
            className="button button-primary"
            onClick={() => {
              void controller.reload().catch(() => undefined);
            }}
          >
            重试
          </button>
        </div>
      </PageShell>
    );
  }

  if (!controller.ready) {
    return (
      <PageShell title="学习统计">
        <p className="study-stats-loading" role="status">
          正在载入学习统计…
        </p>
      </PageShell>
    );
  }

  const isToday = selectedDate === todayKey;
  const selectedDateLabel = formatStatsDateLabel(selectedDate);

  const handleDateChange = (next: string): void => {
    if (!isDateKey(next)) return;
    setSelectedDate(next > todayKey ? todayKey : next);
  };

  const goPreviousDay = (): void => {
    setSelectedDate((current) => shiftDateKey(current, -1));
  };

  const goNextDay = (): void => {
    setSelectedDate((current) => (current >= todayKey ? current : shiftDateKey(current, 1)));
  };

  return (
    <PageShell
      title="学习统计"
      className="study-stats-page"
      meta={
        <span className="context-line study-stats-page-meta">
          <Icon name="clock" size={13} />
          仅基于计时记录 · 共 {records.length} 条
        </span>
      }
    >
      <div className="study-stats-layout">
        <section className="study-stats-card" aria-labelledby="study-stats-trend-heading">
          <div className="study-stats-card-head">
            <div className="study-stats-card-title-group">
              <span className="study-stats-card-icon" aria-hidden="true">
                <Icon name="trend-up" size={18} />
              </span>
              <div>
                <h2 id="study-stats-trend-heading" className="study-stats-card-title">
                  学习趋势
                </h2>
                <p className="study-stats-card-subtitle">按天汇总有效学习时长</p>
              </div>
            </div>

            <div className="study-stats-range-group" role="group" aria-label="趋势时间范围">
              {STATS_RANGE_DAYS.map((days) => {
                const active = days === rangeDays;
                return (
                  <button
                    key={days}
                    type="button"
                    className={
                      active
                        ? 'study-stats-range-button study-stats-range-button-active'
                        : 'study-stats-range-button'
                    }
                    aria-pressed={active}
                    onClick={() => setRangeDays(days)}
                  >
                    {RANGE_LABELS[days]}
                  </button>
                );
              })}
            </div>
          </div>

          <dl className="study-stats-summary">
            <div className="study-stats-summary-item">
              <dt className="study-stats-summary-label">区间累计</dt>
              <dd className="study-stats-summary-value">
                {formatEffectiveDuration(trendTotalSeconds)}
              </dd>
            </div>
            <div className="study-stats-summary-item">
              <dt className="study-stats-summary-label">学习天数</dt>
              <dd className="study-stats-summary-value">{trendStudyDays} 天</dd>
            </div>
          </dl>

          {trendTotalSeconds > 0 ? (
            <div className="study-stats-chart-frame">
              <TrendLineChart series={trendSeries} rangeDays={rangeDays} />
            </div>
          ) : (
            <StatsEmptyState
              message={`${RANGE_LABELS[rangeDays]}还没有计时记录，完成一次计时后这里会展示每日学习时长折线图。`}
            />
          )}
        </section>

        <section className="study-stats-card" aria-labelledby="study-stats-pie-heading">
          <div className="study-stats-card-head">
            <div className="study-stats-card-title-group">
              <span className="study-stats-card-icon study-stats-card-icon-warm" aria-hidden="true">
                <Icon name="bar-chart" size={18} />
              </span>
              <div>
                <h2 id="study-stats-pie-heading" className="study-stats-card-title">
                  科目占比
                </h2>
                <p className="study-stats-card-subtitle">
                  <span className="study-stats-selected-date">{selectedDateLabel}</span>
                  {isToday ? <span className="study-stats-today-tag">今天</span> : null}
                </p>
              </div>
            </div>

            <div className="study-stats-date-controls" role="group" aria-label="选择统计日期">
              <button
                type="button"
                className="study-stats-date-nav"
                aria-label="前一天"
                onClick={goPreviousDay}
              >
                前一天
              </button>
              <input
                type="date"
                className="study-stats-date-input"
                aria-label="选择日期"
                value={selectedDate}
                max={todayKey}
                onChange={(event) => handleDateChange(event.target.value)}
              />
              <button
                type="button"
                className="study-stats-date-nav"
                aria-label="后一天"
                disabled={selectedDate >= todayKey}
                onClick={goNextDay}
              >
                后一天
              </button>
            </div>
          </div>

          <dl className="study-stats-summary">
            <div className="study-stats-summary-item">
              <dt className="study-stats-summary-label">当日累计</dt>
              <dd className="study-stats-summary-value">
                {formatEffectiveDuration(shareTotalSeconds)}
              </dd>
            </div>
          </dl>

          {shareTotalSeconds > 0 ? (
            <div className="study-stats-pie-body">
              <SubjectShareChart shares={shares} selectedDate={selectedDate} />
            </div>
          ) : (
            <StatsEmptyState
              message={`${selectedDateLabel}还没有计时记录，完成一次计时后这里会展示各科目时长占比。`}
            />
          )}
        </section>
      </div>
    </PageShell>
  );
}
