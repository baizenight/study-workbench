import { TIMER_MODES, TIMER_MODE_LABELS } from '../../../shared/timer';
import { ROUTES } from '../../router';
import { useTimerController } from '../../timer/TimerContext';
import type { TimerControllerValue } from '../../timer/types';
import { Icon } from '../Icon';
import { RouteLink } from '../RouteLink';
import { TimerRing } from '../TimerRing';
import {
  computeRingProgress,
  describePomodoroRound,
  describeTimerStatus
} from '../timer/TimerDial';

function describeRound(controller: TimerControllerValue): string {
  if (controller.mode === 'pomodoro') {
    return describePomodoroRound(controller) ?? '第 1 轮 · 25:00 专注';
  }
  if (controller.mode === 'countdown') {
    return `倒计时 · 共 ${controller.settings.countdownMinutes} 分钟`;
  }
  return '切换页面不会中断计时';
}

export function HomeTimerCard(): React.JSX.Element {
  const controller = useTimerController();
  const {
    ready,
    loadError,
    reload,
    subjects,
    activeSession,
    settings,
    status,
    mode,
    phase,
    displayClock,
    selectedSubjectId,
    canStart,
    canChangeMode,
    actionError,
    clearActionError,
    selectSubject,
    setMode,
    toggle,
    end
  } = controller;

  const statusText = describeTimerStatus(mode, status, phase);
  const selectable = ready && canChangeMode;
  const startable = ready && canStart;
  const selectValue = activeSession ? activeSession.subjectId : (selectedSubjectId ?? '');
  const primaryLabel = status === 'idle' ? '开始' : status === 'running' ? '暂停' : '继续';
  const guidance =
    ready && status === 'idle' && !startable && !loadError
      ? subjects.length > 0
        ? '请先选择学习科目后再开始计时'
        : '请先在计时页添加学习科目后再开始计时'
      : null;

  return (
    <section className="card timer-card" aria-label="计时器">
      <header className="card-header">
        <h2 className="card-title">
          <RouteLink to={ROUTES.timer} className="card-title-link">
            计时器
          </RouteLink>
        </h2>
        <RouteLink to={ROUTES.timer} className="card-link">
          计时页
          <Icon name="arrow-right" size={14} />
        </RouteLink>
      </header>

      <div className="segmented" role="group" aria-label="计时模式">
        {TIMER_MODES.map((item) => {
          const active = item === mode;
          return (
            <button
              key={item}
              type="button"
              className={active ? 'segmented-option segmented-option-active' : 'segmented-option'}
              aria-pressed={active}
              disabled={!selectable}
              onClick={() => {
                if (!selectable || active) return;
                void setMode(item).catch(() => undefined);
              }}
            >
              {TIMER_MODE_LABELS[item]}
            </button>
          );
        })}
      </div>

      <div className="timer-ring-wrap">
        <TimerRing progress={computeRingProgress(controller)} />
        <div className="timer-body">
          <p className="timer-status">
            <span className="timer-status-dot" aria-hidden="true" />
            {statusText}
          </p>
          <p className="timer-time" role="timer" aria-label={`计时表盘 ${displayClock}`}>
            {displayClock}
          </p>
          <p className="timer-round">{describeRound(controller)}</p>
        </div>
      </div>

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
      ) : (
        <>
          <div className="timer-subject timer-subject-editor">
            <span className="timer-subject-label">本次科目</span>
            <select
              className="timer-subject-select"
              aria-label="选择计时科目"
              value={selectValue}
              disabled={!selectable}
              onChange={(event) => {
                const next = event.target.value;
                void selectSubject(next === '' ? null : next).catch(() => undefined);
              }}
            >
              <option value="">
                {subjects.length > 0 ? '请选择学习科目' : '暂无科目'}
              </option>
              {subjects.map((subject) => (
                <option key={subject.id} value={subject.id}>
                  {subject.name}
                </option>
              ))}
            </select>
          </div>

          {guidance ? (
            <p className="timer-guidance" role="status">
              {guidance}
            </p>
          ) : null}

          <div className="timer-controls">
            <button
              type="button"
              className="timer-control timer-control-primary"
              disabled={status === 'idle' && !startable}
              onClick={() => {
                if (status === 'idle' && !startable) return;
                void toggle().catch(() => undefined);
              }}
            >
              <Icon name={status === 'running' ? 'pause' : 'play'} />
              {primaryLabel}
            </button>
            <button
              type="button"
              className="timer-control"
              disabled={status === 'idle'}
              onClick={() => {
                void end().catch(() => undefined);
              }}
            >
              <Icon name="stop" />
              结束
            </button>
          </div>
        </>
      )}

      {actionError ? (
        <div className="timer-action-error" role="alert">
          <span className="timer-action-error-text">{actionError}</span>
          <button type="button" className="timer-control" onClick={clearActionError}>
            关闭
          </button>
        </div>
      ) : null}

      <p className="timer-noise">
        <Icon name="waveform" size={14} />
        白噪音在计时页设置与播放
      </p>
    </section>
  );
}
