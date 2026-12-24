import { useId } from 'react';

const RING_CENTER = 120;

export function TimerRing({ progress = 0 }: { progress?: number }): React.JSX.Element {
  const gradientId = useId();
  const safeProgress = Number.isFinite(progress) ? progress : 0;
  const percent = Math.round(Math.max(0, Math.min(1, safeProgress)) * 100);

  return (
    <svg
      className="timer-ring"
      viewBox="0 0 240 240"
      aria-hidden="true"
      focusable="false"
    >
      <defs>
        <linearGradient id={gradientId} x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" className="timer-ring-stop-start" />
          <stop offset="50%" className="timer-ring-stop-mid" />
          <stop offset="100%" className="timer-ring-stop-end" />
        </linearGradient>
      </defs>
      <circle
        className="timer-ring-outer"
        cx={RING_CENTER}
        cy={RING_CENTER}
        r={108}
        fill="none"
        strokeWidth={2}
        strokeDasharray="1 7"
        strokeLinecap="round"
      />
      <circle
        className="timer-ring-track"
        cx={RING_CENTER}
        cy={RING_CENTER}
        r={96}
        fill="none"
        strokeWidth={10}
      />
      <circle
        className="timer-ring-progress"
        cx={RING_CENTER}
        cy={RING_CENTER}
        r={96}
        fill="none"
        stroke={`url(#${gradientId})`}
        strokeWidth={10}
        strokeLinecap="round"
        pathLength={100}
        strokeDasharray={`${percent} ${100 - percent}`}
        opacity={percent > 0 ? 1 : 0}
        transform={`rotate(-90 ${RING_CENTER} ${RING_CENTER})`}
      />
    </svg>
  );
}
