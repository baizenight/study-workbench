import type { ReactNode } from 'react';

export type IconName =
  | 'home'
  | 'todo'
  | 'timer'
  | 'more'
  | 'chevron-down'
  | 'chevron-right'
  | 'plus'
  | 'library'
  | 'user'
  | 'sun'
  | 'moon'
  | 'pencil'
  | 'trash'
  | 'message-plus'
  | 'folder'
  | 'minimize'
  | 'maximize'
  | 'restore'
  | 'close'
  | 'sparkle'
  | 'sparkles'
  | 'play'
  | 'pause'
  | 'stop'
  | 'waveform'
  | 'refresh'
  | 'arrow-right'
  | 'check'
  | 'trend-up'
  | 'bar-chart'
  | 'sliders'
  | 'panel-right'
  | 'clock';

const ICON_PATHS: Record<IconName, ReactNode> = {
  home: (
    <>
      <path d="M3.5 10.5 12 3.5l8.5 7" />
      <path d="M5.5 9.5V20h13V9.5" />
      <path d="M9.5 20v-5.5h5V20" />
    </>
  ),
  todo: (
    <>
      <rect x="4" y="4" width="16" height="16" rx="3" />
      <path d="m8 12 2.5 2.5L16 9" />
    </>
  ),
  timer: (
    <>
      <path d="M9.5 3.5h5" />
      <circle cx="12" cy="13.5" r="7" />
      <path d="M12 10v3.5l2.5 1.5" />
    </>
  ),
  more: (
    <>
      <rect x="4" y="4" width="6.5" height="6.5" rx="1.6" />
      <rect x="13.5" y="4" width="6.5" height="6.5" rx="1.6" />
      <rect x="4" y="13.5" width="6.5" height="6.5" rx="1.6" />
      <rect x="13.5" y="13.5" width="6.5" height="6.5" rx="1.6" />
    </>
  ),
  'chevron-down': <path d="m6 9 6 6 6-6" />,
  'chevron-right': <path d="m9 6 6 6-6 6" />,
  plus: <path d="M12 5v14M5 12h14" />,
  library: (
    <>
      <path d="M5 4.5h10.5A2.5 2.5 0 0 1 18 7v12.5H7A2.5 2.5 0 0 1 4.5 17V7A2.5 2.5 0 0 1 7 4.5Z" />
      <path d="M8 8.5h6M8 12h6" />
    </>
  ),
  user: (
    <>
      <circle cx="12" cy="8" r="4" />
      <path d="M4.5 20c1.3-3.5 4-5 7.5-5s6.2 1.5 7.5 5" />
    </>
  ),
  sun: (
    <>
      <circle cx="12" cy="12" r="4" />
      <path d="M12 2.5v2M12 19.5v2M4.5 4.5l1.4 1.4M18.1 18.1l1.4 1.4M2.5 12h2M19.5 12h2M4.5 19.5l1.4-1.4M18.1 5.9l1.4-1.4" />
    </>
  ),
  moon: <path d="M20 14.5A8 8 0 0 1 9.5 4 8.5 8.5 0 1 0 20 14.5Z" />,
  pencil: (
    <>
      <path d="m4.5 19.5 4.2-1 9.8-9.8a2.1 2.1 0 0 0-3-3L5.7 15.5l-1.2 4Z" />
      <path d="m13.5 7.5 3 3" />
    </>
  ),
  trash: (
    <>
      <path d="M4.5 7h15" />
      <path d="M9.5 7V4.5h5V7" />
      <path d="m6.5 7 .8 12.5h9.4L17.5 7" />
      <path d="M10 11v5M14 11v5" />
    </>
  ),
  'message-plus': (
    <>
      <path d="M4.5 6.5A2.5 2.5 0 0 1 7 4h10a2.5 2.5 0 0 1 2.5 2.5v7A2.5 2.5 0 0 1 17 16H9l-4.5 3.5V6.5Z" />
      <path d="M12 8v4M10 10h4" />
    </>
  ),
  folder: <path d="M3.5 7A2 2 0 0 1 5.5 5h4l2 2.5h7a2 2 0 0 1 2 2V18a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2V7Z" />,
  minimize: <path d="M5 12h14" />,
  maximize: <rect x="5" y="5" width="14" height="14" rx="2" />,
  restore: (
    <>
      <rect x="8" y="8" width="11" height="11" rx="2" />
      <path d="M5 16V6a2 2 0 0 1 2-2h9" />
    </>
  ),
  close: <path d="m6 6 12 12M18 6 6 18" />,
  sparkle: (
    <>
      <path d="M10.5 3.5c.6 4.4 2.1 5.9 6.5 6.5-4.4.6-5.9 2.1-6.5 6.5-.6-4.4-2.1-5.9-6.5-6.5 4.4-.6 5.9-2.1 6.5-6.5Z" />
      <path d="M17.5 14.5c.3 1.9 1 2.6 2.9 2.9-1.9.3-2.6 1-2.9 2.9-.3-1.9-1-2.6-2.9-2.9 1.9-.3 2.6-1 2.9-2.9Z" />
    </>
  ),
  sparkles: (
    <>
      <path d="M10 4c.6 4.1 2.3 5.8 6.4 6.4-4.1.6-5.8 2.3-6.4 6.4-.6-4.1-2.3-5.8-6.4-6.4C7.7 9.8 9.4 8.1 10 4Z" />
      <path d="M18 14c.3 2.1 1.2 3 3.3 3.3-2.1.3-3 1.2-3.3 3.3-.3-2.1-1.2-3-3.3-3.3 2.1-.3 3-1.2 3.3-3.3Z" />
      <path d="M18 3.5v3M16.5 5h3" />
    </>
  ),
  play: <path d="M8 5.5 18.5 12 8 18.5V5.5Z" />,
  pause: (
    <>
      <rect x="7" y="5.5" width="3" height="13" rx="1" />
      <rect x="14" y="5.5" width="3" height="13" rx="1" />
    </>
  ),
  stop: <rect x="6" y="6" width="12" height="12" rx="2.5" />,
  waveform: <path d="M4 10v4M8 7v10M12 4.5v15M16 8v8M20 10.5v3" />,
  refresh: (
    <>
      <path d="M20 12a8 8 0 1 1-8-8c2.24 0 4.38.89 5.99 2.43L20 8" />
      <path d="M20 3.5V8h-4.5" />
    </>
  ),
  'arrow-right': <path d="M4.5 12h15M13 5.5l6.5 6.5-6.5 6.5" />,
  check: <path d="m5 12.5 4.5 4.5L19 7.5" />,
  'trend-up': (
    <>
      <path d="m4 16 5.5-5.5 4 4L20 8" />
      <path d="M15 8h5v5" />
    </>
  ),
  'bar-chart': (
    <>
      <path d="M3.5 3.5v15a2 2 0 0 0 2 2h15" />
      <path d="M17.5 17V9" />
      <path d="M12.5 17V5.5" />
      <path d="M7.5 17v-3.5" />
    </>
  ),
  sliders: (
    <>
      <path d="M4.5 7h5M13.5 7h6" />
      <circle cx="11.5" cy="7" r="2" />
      <path d="M4.5 12h9M17.5 12h2" />
      <circle cx="15.5" cy="12" r="2" />
      <path d="M4.5 17h3M11.5 17h8" />
      <circle cx="9.5" cy="17" r="2" />
    </>
  ),
  'panel-right': (
    <>
      <rect x="3.5" y="4.5" width="17" height="15" rx="2" />
      <path d="M14.5 4.5v15" />
    </>
  ),
  clock: (
    <>
      <circle cx="12" cy="12" r="8" />
      <path d="M12 7.5V12l3 2" />
    </>
  )
};

interface IconProps {
  name: IconName;
  size?: number;
  className?: string;
}

export function Icon({ name, size = 18, className }: IconProps): React.JSX.Element {
  return (
    <svg
      aria-hidden="true"
      focusable="false"
      data-icon={name}
      className={className}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {ICON_PATHS[name]}
    </svg>
  );
}
