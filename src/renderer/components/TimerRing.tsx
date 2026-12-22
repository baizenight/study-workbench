const RING_CENTER = 120;
const DONE_PERCENT = 65;

export function TimerRing(): React.JSX.Element {
  return (
    <svg
      className="timer-ring"
      viewBox="0 0 240 240"
      aria-hidden="true"
      focusable="false"
    >
      <defs>
        <linearGradient id="timer-ring-gradient" x1="0%" y1="0%" x2="100%" y2="100%">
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
        stroke="url(#timer-ring-gradient)"
        strokeWidth={10}
        strokeLinecap="round"
        pathLength={100}
        strokeDasharray={`${DONE_PERCENT} ${100 - DONE_PERCENT}`}
        transform={`rotate(-90 ${RING_CENTER} ${RING_CENTER})`}
      />
    </svg>
  );
}
