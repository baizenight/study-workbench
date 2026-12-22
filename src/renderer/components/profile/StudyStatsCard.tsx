import type { MouseEvent } from 'react';
import { buildStudyOverview } from '../../../shared/stats';
import { formatEffectiveDuration, toLocalDateKey } from '../../../shared/timer';
import { navigate, ROUTES } from '../../router';
import { useTimerController } from '../../timer/TimerContext';
import { Icon } from '../Icon';

export function StudyStatsCard(): React.JSX.Element {
  const { ready, loadError, reload, records } = useTimerController();

  const handleOpenStats = (event: MouseEvent<HTMLAnchorElement>): void => {
    event.preventDefault();
    navigate(ROUTES.stats);
  };

  const handleRetry = (): void => {
    void reload().catch(() => undefined);
  };

  const overview = buildStudyOverview(records, toLocalDateKey(new Date()));

  return (
    <section className="profile-card profile-stats-card" aria-labelledby="profile-stats-title">
      <header className="profile-card-header">
        <h2 id="profile-stats-title" className="profile-card-title">
          学习统计
        </h2>
        <a href="#/stats" className="card-link profile-stats-link" onClick={handleOpenStats}>
          查看学习统计
          <Icon name="arrow-right" size={13} />
        </a>
      </header>

      {loadError !== null ? (
        <div className="profile-stats-error">
          <p className="form-error profile-stats-alert" role="alert">
            {loadError}
          </p>
          <button type="button" className="button button-ghost button-small" onClick={handleRetry}>
            重试
          </button>
        </div>
      ) : !ready ? (
        <p className="profile-hint profile-stats-status" role="status">
          正在载入学习数据…
        </p>
      ) : (
        <>
          <div className="profile-stats-overview">
            <div className="profile-stats-primary">
              <span className="profile-stats-label">累计学习时长</span>
              <span className="profile-stats-value">
                {formatEffectiveDuration(overview.totalSeconds)}
              </span>
            </div>
            <dl className="profile-stats-metrics">
              <div className="profile-stats-metric">
                <dt className="profile-stats-metric-label">今日学习</dt>
                <dd className="profile-stats-metric-value">
                  {formatEffectiveDuration(overview.todaySeconds)}
                </dd>
              </div>
              <div className="profile-stats-metric">
                <dt className="profile-stats-metric-label">学习天数</dt>
                <dd className="profile-stats-metric-value">{overview.studyDays} 天</dd>
              </div>
            </dl>
          </div>
          {overview.recordCount === 0 ? (
            <p className="profile-hint profile-stats-empty">
              还没有计时记录，开始一次计时后这里会显示你的累计学习时长
            </p>
          ) : null}
        </>
      )}
    </section>
  );
}
