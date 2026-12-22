import { useEffect, useId, useState, type FormEvent } from 'react';
import {
  MAX_TIMER_MINUTES,
  MIN_TIMER_MINUTES,
  POMODORO_PHASE_LABELS,
  TIMER_MODES,
  TIMER_MODE_LABELS,
  type PomodoroPhase,
  type TimerMode,
  type TimerStatus
} from '../../../shared/timer';
import { getUserFacingErrorMessage } from '../../error-message';
import type { TimerControllerValue } from '../../timer/types';

const RING_RADIUS = 100;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;
const COUNTDOWN_PRESETS = [15, 25, 45, 60] as const;

/** 表盘进度环比例：空闲为 0；正计时按每分钟循环；倒计时/番茄钟为当前阶段已过去的比例。 */
export function computeRingProgress(controller: TimerControllerValue): number {
  const { mode, status, phase, displaySeconds, activeSession, settings } = controller;
  if (status === 'idle') return 0;

  if (mode === 'stopwatch') {
    const seconds = Math.max(0, displaySeconds);
    return (seconds % 60) / 60;
  }

  let totalSeconds: number;
  if (mode === 'countdown') {
    totalSeconds =
      activeSession?.mode === 'countdown'
        ? activeSession.countdownMs / 1000
        : settings.countdownMinutes * 60;
  } else {
    const session = activeSession?.mode === 'pomodoro' ? activeSession : null;
    if (session) {
      const currentPhase = phase ?? session.phase;
      totalSeconds =
        (currentPhase === 'focus' ? session.pomodoroFocusMs : session.pomodoroRestMs) / 1000;
    } else {
      const currentPhase = phase ?? 'focus';
      totalSeconds =
        (currentPhase === 'focus'
          ? settings.pomodoroFocusMinutes
          : settings.pomodoroRestMinutes) * 60;
    }
  }

  if (!Number.isFinite(totalSeconds) || totalSeconds <= 0) return 0;
  const remaining = Math.max(0, displaySeconds);
  return Math.min(1, Math.max(0, 1 - remaining / totalSeconds));
}

export function describeTimerStatus(
  mode: TimerMode,
  status: TimerStatus,
  phase: PomodoroPhase | null
): string {
  if (status === 'paused') return '已暂停';
  if (status === 'idle') return '准备开始';
  if (mode === 'pomodoro') {
    return phase === 'rest' ? '休息中' : '专注中';
  }
  return '计时中';
}

function parseMinutes(value: string): number {
  const trimmed = value.trim();
  if (trimmed === '') return Number.NaN;
  return Number(trimmed);
}

interface CountdownSettingsProps {
  controller: TimerControllerValue;
}

function CountdownSettings({ controller }: CountdownSettingsProps): React.JSX.Element {
  const disabled = !controller.canChangeMode;
  const [draft, setDraft] = useState<string>(() => String(controller.settings.countdownMinutes));
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setDraft(String(controller.settings.countdownMinutes));
  }, [controller.settings.countdownMinutes]);

  // 控制器也会把设置错误写入 actionError；本地错误与它相同时交给 actionError 统一展示与关闭。
  useEffect(() => {
    if (error !== null && error === controller.actionError) {
      setError(null);
    }
  }, [controller.actionError, error]);

  const visibleError = error && error !== controller.actionError ? error : null;

  const applyMinutes = async (value: string): Promise<void> => {
    if (disabled) return;
    setError(null);
    const minutes = parseMinutes(value);
    try {
      await controller.setCountdownMinutes(minutes);
      setDraft(String(Number.isFinite(minutes) ? minutes : controller.settings.countdownMinutes));
    } catch (applyError) {
      setError(getUserFacingErrorMessage(applyError, '保存倒计时时长失败，请重试'));
    }
  };

  const handleSubmit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    void applyMinutes(draft);
  };

  return (
    <div className="timer-settings-body">
      <form className="timer-settings-form" noValidate onSubmit={handleSubmit}>
        <div className="timer-field">
          <label className="timer-field-label" htmlFor="timer-countdown-minutes">
            倒计时时长（分钟）
          </label>
          <input
            id="timer-countdown-minutes"
            className="timer-number-input"
            type="number"
            inputMode="numeric"
            min={MIN_TIMER_MINUTES}
            max={MAX_TIMER_MINUTES}
            step={1}
            value={draft}
            disabled={disabled}
            onChange={(event) => setDraft(event.target.value)}
          />
        </div>
        <button
          type="submit"
          className="button button-primary button-small timer-apply-button"
          disabled={disabled}
        >
          应用
        </button>
      </form>
      <div className="timer-settings-presets" role="group" aria-label="倒计时快捷时长">
        {COUNTDOWN_PRESETS.map((preset) => (
          <button
            key={preset}
            type="button"
            className="timer-preset-button"
            disabled={disabled}
            onClick={() => {
              setDraft(String(preset));
              void applyMinutes(String(preset));
            }}
          >
            {preset} 分钟
          </button>
        ))}
      </div>
      {visibleError ? (
        <p className="form-error timer-settings-error" role="alert">
          {visibleError}
        </p>
      ) : null}
    </div>
  );
}

interface PomodoroSettingsProps {
  controller: TimerControllerValue;
}

function PomodoroSettings({ controller }: PomodoroSettingsProps): React.JSX.Element {
  const disabled = !controller.canChangeMode;
  const [focusDraft, setFocusDraft] = useState<string>(() =>
    String(controller.settings.pomodoroFocusMinutes)
  );
  const [restDraft, setRestDraft] = useState<string>(() =>
    String(controller.settings.pomodoroRestMinutes)
  );
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setFocusDraft(String(controller.settings.pomodoroFocusMinutes));
  }, [controller.settings.pomodoroFocusMinutes]);

  useEffect(() => {
    setRestDraft(String(controller.settings.pomodoroRestMinutes));
  }, [controller.settings.pomodoroRestMinutes]);

  useEffect(() => {
    if (error !== null && error === controller.actionError) {
      setError(null);
    }
  }, [controller.actionError, error]);

  const visibleError = error && error !== controller.actionError ? error : null;

  const handleSubmit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    if (disabled) return;
    setError(null);
    const focus = parseMinutes(focusDraft);
    const rest = parseMinutes(restDraft);
    void (async () => {
      try {
        await controller.setPomodoroConfig(focus, rest);
        setFocusDraft(String(Number.isFinite(focus) ? focus : controller.settings.pomodoroFocusMinutes));
        setRestDraft(String(Number.isFinite(rest) ? rest : controller.settings.pomodoroRestMinutes));
      } catch (applyError) {
        setError(getUserFacingErrorMessage(applyError, '保存番茄钟时长失败，请重试'));
      }
    })();
  };

  return (
    <div className="timer-settings-body">
      <form className="timer-settings-form" noValidate onSubmit={handleSubmit}>
        <div className="timer-field">
          <label className="timer-field-label" htmlFor="timer-pomodoro-focus">
            专注时长（分钟）
          </label>
          <input
            id="timer-pomodoro-focus"
            className="timer-number-input"
            type="number"
            inputMode="numeric"
            min={MIN_TIMER_MINUTES}
            max={MAX_TIMER_MINUTES}
            step={1}
            value={focusDraft}
            disabled={disabled}
            onChange={(event) => setFocusDraft(event.target.value)}
          />
        </div>
        <div className="timer-field">
          <label className="timer-field-label" htmlFor="timer-pomodoro-rest">
            休息时长（分钟）
          </label>
          <input
            id="timer-pomodoro-rest"
            className="timer-number-input"
            type="number"
            inputMode="numeric"
            min={MIN_TIMER_MINUTES}
            max={MAX_TIMER_MINUTES}
            step={1}
            value={restDraft}
            disabled={disabled}
            onChange={(event) => setRestDraft(event.target.value)}
          />
        </div>
        <button
          type="submit"
          className="button button-primary button-small timer-apply-button"
          disabled={disabled}
        >
          应用
        </button>
      </form>
      {visibleError ? (
        <p className="form-error timer-settings-error" role="alert">
          {visibleError}
        </p>
      ) : null}
    </div>
  );
}

interface TimerDialProps {
  controller: TimerControllerValue;
  subjectLabel: string | null;
}

export function TimerDial({ controller, subjectLabel }: TimerDialProps): React.JSX.Element {
  const gradientId = useId();
  const { mode, status, phase, round, displayClock } = controller;
  const progress = computeRingProgress(controller);

  const statusText = describeTimerStatus(mode, status, phase);
  const statusModifier =
    status === 'running'
      ? ' timer-status-running'
      : status === 'paused'
        ? ' timer-status-paused'
        : ' timer-status-idle';

  let phaseCaption: string | null = null;
  if (mode === 'pomodoro') {
    if (phase !== null) {
      phaseCaption = `第 ${Math.max(1, round)} 轮 · ${POMODORO_PHASE_LABELS[phase]}`;
    } else {
      phaseCaption = `专注 ${controller.settings.pomodoroFocusMinutes} 分钟 · 休息 ${controller.settings.pomodoroRestMinutes} 分钟`;
    }
  }

  const primaryLabel = status === 'idle' ? '开始' : status === 'running' ? '暂停' : '继续';

  const selectMode = (nextMode: TimerMode): void => {
    if (!controller.canChangeMode || nextMode === mode) return;
    void controller.setMode(nextMode).catch(() => undefined);
  };

  const handlePrimary = (): void => {
    if (status === 'idle') {
      if (!controller.canStart) return;
      void controller.start().catch(() => undefined);
      return;
    }
    if (status === 'running') {
      void controller.pause().catch(() => undefined);
      return;
    }
    void controller.resume().catch(() => undefined);
  };

  const handleEnd = (): void => {
    void controller.end().catch(() => undefined);
  };

  const showSelectGuidance =
    status === 'idle' && !controller.canStart && controller.subjects.length > 0;

  return (
    <section className="timer-card timer-dial-card" aria-labelledby="timer-dial-heading">
      <div className="timer-card-head">
        <h2 id="timer-dial-heading" className="timer-card-title">
          计时器
        </h2>
        <span className="timer-card-note">切换页面不会中断计时</span>
      </div>

      <div className="timer-mode-tabs" role="tablist" aria-label="计时模式">
        {TIMER_MODES.map((tabMode) => {
          const selected = tabMode === mode;
          return (
            <button
              key={tabMode}
              type="button"
              role="tab"
              aria-selected={selected}
              className={`timer-mode-tab${selected ? ' timer-mode-tab-active' : ''}`}
              disabled={!controller.canChangeMode}
              onClick={() => selectMode(tabMode)}
            >
              {TIMER_MODE_LABELS[tabMode]}
            </button>
          );
        })}
      </div>

      <div className="timer-dial">
        <svg className="timer-dial-ring" viewBox="0 0 240 240" aria-hidden="true" focusable="false">
          <defs>
            <linearGradient id={gradientId} x1="0%" y1="0%" x2="100%" y2="100%">
              <stop offset="0%" stopColor="var(--color-accent)" />
              <stop offset="100%" stopColor="var(--color-accent-warm)" />
            </linearGradient>
          </defs>
          <circle className="timer-ring-halo" cx="120" cy="120" r="114" />
          <circle className="timer-ring-track" cx="120" cy="120" r="100" />
          <circle
            className="timer-ring-progress"
            cx="120"
            cy="120"
            r={RING_RADIUS}
            stroke={`url(#${gradientId})`}
            strokeLinecap="round"
            strokeDasharray={RING_CIRCUMFERENCE}
            strokeDashoffset={RING_CIRCUMFERENCE * (1 - progress)}
            opacity={progress > 0.001 ? 1 : 0}
            transform="rotate(-90 120 120)"
          />
        </svg>
        <div className="timer-dial-content">
          <span className={`timer-status-chip${statusModifier}`}>
            <span className="timer-status-dot" aria-hidden="true" />
            <span>{statusText}</span>
          </span>
          <div className="timer-clock" role="timer" aria-label={`计时表盘 ${displayClock}`}>
            {displayClock}
          </div>
          {phaseCaption ? <p className="timer-dial-phase">{phaseCaption}</p> : null}
          <p className={`timer-dial-subject${subjectLabel ? '' : ' timer-dial-subject-empty'}`}>
            {subjectLabel ? (
              <>
                本次科目：<strong>{subjectLabel}</strong>
              </>
            ) : (
              '尚未选择学习科目'
            )}
          </p>
        </div>
      </div>

      <div className="timer-controls">
        <button
          type="button"
          className="button timer-control-primary"
          disabled={status === 'idle' && !controller.canStart}
          onClick={handlePrimary}
        >
          {primaryLabel}
        </button>
        {status !== 'idle' ? (
          <button type="button" className="button timer-control-end" onClick={handleEnd}>
            结束
          </button>
        ) : null}
      </div>

      {controller.actionError ? (
        <div className="timer-action-error" role="alert">
          <span className="timer-action-error-text">{controller.actionError}</span>
          <button type="button" className="timer-error-dismiss" onClick={controller.clearActionError}>
            关闭
          </button>
        </div>
      ) : null}

      {showSelectGuidance ? (
        <p className="timer-guidance" role="status">
          请先选择学习科目后再开始计时
        </p>
      ) : null}

      <div className="timer-settings">
        <h3 className="timer-settings-title">时长设置</h3>
        {mode === 'stopwatch' ? (
          <p className="timer-settings-hint">
            正计时从 0 开始累计有效学习时长，可随时暂停、继续或结束。
          </p>
        ) : null}
        {mode === 'countdown' ? <CountdownSettings controller={controller} /> : null}
        {mode === 'pomodoro' ? <PomodoroSettings controller={controller} /> : null}
      </div>
    </section>
  );
}
