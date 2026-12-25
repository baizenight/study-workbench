import type { ReactNode } from 'react';
import { Icon, type IconName } from './Icon';

interface ComingSoonPanelProps {
  title: string;
  description: string;
  badge?: string;
  icon?: IconName;
  children?: ReactNode;
}

export function ComingSoonPanel({
  title,
  description,
  badge,
  icon = 'sparkle',
  children
}: ComingSoonPanelProps): React.JSX.Element {
  return (
    <div className="placeholder-panel">
      <span className="placeholder-icon" aria-hidden="true">
        <Icon name={icon} size={22} />
      </span>
      {badge ? <span className="badge">{badge}</span> : null}
      <h2 className="placeholder-title">{title}</h2>
      <p className="placeholder-description">{description}</p>
      {children ? <div className="placeholder-actions">{children}</div> : null}
    </div>
  );
}
