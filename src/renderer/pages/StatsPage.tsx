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
    <a className="stats-cta" href="#/timer" onClick={handleGoTimerClick}>
      去计时
      <Icon name="arrow-right" size={14} />
    </a>
  );
}

function StatsEmptyState({ message }: { message: string }): React.JSX.Element {
  return (
    <div className="stats-empty">
      <span className="stats-empty-icon" aria-hidden="true">
        <Icon name="sparkle" size={20} />
      </span>
      <p className="stats-empty-message">{message}</p>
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
        <div className="stats-load-error" role="alert">
          <p className="stats-load-error-message">{controller.loadError}</p>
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
        <p className="stats-loading" role="status">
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
      className="stats-page"
      meta={
        <span className="context-line stats-page-meta">
          <Icon name="clock" size={13} />
          仅基于计时记录 · 共 {records.length} 条
        </span>
      }
    >
      <div className="stats-layout">
        <section className="stats-card stats-trend-card" aria-labelledby="stats-trend-heading">
          <div className="stats-card-head">
            <div className="stats-card-title-group">
              <span className="stats-card-icon" aria-hidden="true">
                <Icon name="trend-up" size={18} />
              </span>
              <div>
                <h2 id="stats-trend-heading" className="stats-card-title">
                  学习趋势
                </h2>
                <p className="stats-card-subtitle">按天汇总有效学习时长</p>
              </div>
            </div>

            <div className="stats-range-group" role="group" aria-label="趋势时间范围">
              {STATS_RANGE_DAYS.map((days) => {
                const active = days === rangeDays;
                return (
                  <button
                    key={days}
                    type="button"
                    className={
                      active
                        ? 'stats-range-button stats-range-button-active'
                        : 'stats-range-button'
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

          <dl className="stats-summary">
            <div className="stats-summary-item">
              <dt className="stats-summary-label">区间累计</dt>
              <dd className="stats-summary-value">
                {formatEffectiveDuration(trendTotalSeconds)}
              </dd>
            </div>
            <div className="stats-summary-item">
              <dt className="stats-summary-label">学习天数</dt>
              <dd className="stats-summary-value">{trendStudyDays} 天</dd>
            </div>
          </dl>

          {trendTotalSeconds > 0 ? (
            <div className="stats-chart-frame">
              <TrendLineChart series={trendSeries} rangeDays={rangeDays} />
            </div>
          ) : (
            <StatsEmptyState
              message={`${RANGE_LABELS[rangeDays]}还没有计时记录，完成一次计时后这里会展示每日学习时长折线图。`}
            />
          )}
        </section>

        <section className="stats-card stats-pie-card" aria-labelledby="stats-pie-heading">
          <div className="stats-card-head">
            <div className="stats-card-title-group">
              <span className="stats-card-icon stats-card-icon-warm" aria-hidden="true">
                <Icon name="bar-chart" size={18} />
              </span>
              <div>
                <h2 id="stats-pie-heading" className="stats-card-title">
                  科目占比
                </h2>
                <p className="stats-card-subtitle">
                  <span className="stats-selected-date">{selectedDateLabel}</span>
                  {isToday ? <span className="stats-today-tag">今天</span> : null}
                </p>
              </div>
            </div>

            <div className="stats-date-controls" role="group" aria-label="选择统计日期">
              <button
                type="button"
                className="stats-date-nav"
                aria-label="前一天"
                onClick={goPreviousDay}
              >
                前一天
              </button>
              <input
                type="date"
                className="stats-date-input"
                aria-label="选择日期"
                value={selectedDate}
                max={todayKey}
                onChange={(event) => handleDateChange(event.target.value)}
              />
              <button
                type="button"
                className="stats-date-nav"
                aria-label="后一天"
                disabled={selectedDate >= todayKey}
                onClick={goNextDay}
              >
                后一天
              </button>
            </div>
          </div>

          <dl className="stats-summary">
            <div className="stats-summary-item">
              <dt className="stats-summary-label">当日累计</dt>
              <dd className="stats-summary-value">
                {formatEffectiveDuration(shareTotalSeconds)}
              </dd>
            </div>
          </dl>

          {shareTotalSeconds > 0 ? (
            <div className="stats-pie-body">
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
