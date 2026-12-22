import { Icon } from '../components/Icon';
import { TimerRing } from '../components/TimerRing';
import { TrendChart } from '../components/TrendChart';
import {
  HOME_HERO,
  HOME_INSPIRATIONS,
  HOME_INSPIRATION_FOOTER,
  HOME_PRESETS,
  HOME_STATS,
  HOME_TIMER,
  HOME_TIMER_MODES,
  HOME_TODOS,
  HOME_TODO_DATE_LABEL,
  HOME_TODO_SUMMARY
} from './home-preview-data';

export function HomePage(): React.JSX.Element {
  return (
    <section className="page home-page" aria-labelledby="page-heading">
      <header className="page-header">
        <h1 id="page-heading" className="page-title">
          主页
        </h1>
      </header>

      <section className="hero-card" aria-label="欢迎">
        <p className="hero-eyebrow">
          <Icon name="sparkle" size={14} />
          {HOME_HERO.eyebrow}
        </p>
        <h2 className="hero-title">{HOME_HERO.title}</h2>
        <p className="hero-subtitle">{HOME_HERO.subtitle}</p>
        <Icon name="sparkles" className="hero-sparkles" />
        <div className="hero-actions">
          <div className="hero-presets">
            {HOME_PRESETS.map((preset) => (
              <button key={preset.id} type="button" className="preset-button" disabled>
                <span className={`preset-tile preset-tile-${preset.tone}`}>
                  <span className="preset-icon">{preset.glyph}</span>
                </span>
                <span className="preset-text">
                  <span className="preset-name">{preset.name}</span>
                  <span className="preset-meta">{preset.meta}</span>
                </span>
              </button>
            ))}
          </div>
          <button type="button" className="hero-cta" disabled>
            <span className="hero-cta-icon">
              <Icon name="play" />
            </span>
            <span className="hero-cta-text">
              <span className="hero-cta-title">{HOME_HERO.ctaTitle}</span>
              <span className="hero-cta-subtitle">{HOME_HERO.ctaSubtitle}</span>
            </span>
            <span className="hero-cta-arrow">
              <Icon name="arrow-right" />
            </span>
          </button>
        </div>
      </section>

      <div className="home-grid">
        <section className="card todo-card" aria-label="待办">
          <header className="card-header">
            <div className="card-title-group">
              <h2 className="card-title">待办</h2>
              <span className="card-pill">{HOME_TODO_SUMMARY.pillLabel}</span>
            </div>
            <button
              type="button"
              className="card-icon-button"
              aria-label="添加待办（占位）"
              disabled
            >
              <Icon name="plus" />
            </button>
          </header>
          <p className="card-subtitle">{HOME_TODO_DATE_LABEL}</p>
          <ul className="todo-list">
            {HOME_TODOS.map((todo) => (
              <li key={todo.id} className={todo.done ? 'todo-item todo-item-done' : 'todo-item'}>
                <span className="todo-check" aria-hidden="true">
                  {todo.done ? <Icon name="check" size={14} /> : null}
                </span>
                <span className="todo-text">{todo.text}</span>
                {todo.postponed ? <span className="tag-warning">顺延</span> : null}
              </li>
            ))}
          </ul>
          <div className="todo-footer">
            <div className="progress-track">
              <div className="progress-fill" />
            </div>
            <span>{HOME_TODO_SUMMARY.footerLabel}</span>
            <a className="card-link" href="#/todo">
              打开待办
              <Icon name="arrow-right" size={14} />
            </a>
          </div>
        </section>

        <section className="card timer-card" aria-label="计时器">
          <header className="card-header">
            <h2 className="card-title">计时器</h2>
            <a className="card-link" href="#/timer">
              计时页
              <Icon name="arrow-right" size={14} />
            </a>
          </header>
          <div className="segmented" role="group" aria-label="计时模式">
            {HOME_TIMER_MODES.map((mode) => (
              <button
                key={mode.id}
                type="button"
                className={
                  mode.active ? 'segmented-option segmented-option-active' : 'segmented-option'
                }
                aria-pressed={mode.active}
                disabled
              >
                {mode.label}
              </button>
            ))}
          </div>
          <div className="timer-ring-wrap">
            <TimerRing />
            <div className="timer-body">
              <p className="timer-status">
                <span className="timer-status-dot" aria-hidden="true" />
                {HOME_TIMER.status}
              </p>
              <p className="timer-time">{HOME_TIMER.time}</p>
              <p className="timer-round">{HOME_TIMER.round}</p>
            </div>
          </div>
          <p className="timer-subject">
            {HOME_TIMER.subjectLabel} <strong>{HOME_TIMER.subject}</strong>
            <Icon name="chevron-down" size={14} />
          </p>
          <div className="timer-controls">
            <button type="button" className="timer-control timer-control-primary" disabled>
              <Icon name="pause" />
              暂停
            </button>
            <button type="button" className="timer-control" disabled>
              <Icon name="stop" />
              结束
            </button>
          </div>
          <p className="timer-noise">
            <Icon name="waveform" size={14} />
            {HOME_TIMER.noise}
          </p>
        </section>

        <div className="home-side-column">
          <section className="card stats-card" aria-label="统计">
            <header className="card-header">
              <h2 className="card-title">统计</h2>
              <a className="card-link" href="#/stats">
                学习统计
                <Icon name="arrow-right" size={14} />
              </a>
            </header>
            <div className="stats-summary">
              <span className="stats-value">{HOME_STATS.value}</span>
              <span className="stats-delta">
                <Icon name="trend-up" size={14} />
                {HOME_STATS.delta}
              </span>
            </div>
            <p className="stats-caption">{HOME_STATS.caption}</p>
            <TrendChart />
          </section>

          <section className="card inspiration-card" aria-label="灵感">
            <header className="card-header">
              <div className="card-title-group">
                <h2 className="card-title">灵感</h2>
                <span className="card-pill">每日 4 条</span>
              </div>
              <a className="card-link" href="#/inspiration">
                每日灵感
                <Icon name="arrow-right" size={14} />
              </a>
            </header>
            <ol className="inspiration-list">
              {HOME_INSPIRATIONS.map((item, index) => (
                <li key={item.id} className="inspiration-item">
                  <span className="inspiration-number">
                    {String(index + 1).padStart(2, '0')}
                  </span>
                  <div className="inspiration-body">
                    <h3 className="inspiration-title">{item.title}</h3>
                    <p className="inspiration-text">{item.text}</p>
                  </div>
                </li>
              ))}
            </ol>
            <footer className="inspiration-footer">
              <span>{HOME_INSPIRATION_FOOTER}</span>
              <button type="button" className="inspiration-refresh" disabled>
                换一批
                <Icon name="refresh" size={14} />
              </button>
            </footer>
          </section>
        </div>
      </div>
    </section>
  );
}
