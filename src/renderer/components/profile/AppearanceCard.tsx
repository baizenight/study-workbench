import { useEffect, useRef, useState } from 'react';
import { THEMES, THEME_LABELS, type Snapshot, type Theme } from '../../../shared/domain';
import type { WorkbenchActions } from '../../actions';
import { getUserFacingErrorMessage } from '../../error-message';
import { Icon, type IconName } from '../Icon';

interface AppearanceCardProps {
  snapshot: Snapshot;
  actions: WorkbenchActions;
}

type Feedback = { kind: 'status' | 'alert'; message: string };

const THEME_ICONS: Record<Theme, IconName> = {
  dark: 'moon',
  light: 'sun'
};

export function AppearanceCard({ snapshot, actions }: AppearanceCardProps): React.JSX.Element {
  const [pendingTheme, setPendingTheme] = useState<Theme | null>(null);
  const [feedback, setFeedback] = useState<Feedback | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const activeTheme = snapshot.settings.theme;

  const handleSelectTheme = async (theme: Theme): Promise<void> => {
    if (pendingTheme !== null) return;
    setFeedback(null);
    setPendingTheme(theme);
    try {
      await actions.setTheme({ theme });
      if (mountedRef.current) {
        setFeedback({ kind: 'status', message: `外观已切换为${THEME_LABELS[theme]}` });
      }
    } catch (error) {
      if (mountedRef.current) {
        setFeedback({ kind: 'alert', message: getUserFacingErrorMessage(error) });
      }
    } finally {
      if (mountedRef.current) {
        setPendingTheme(null);
      }
    }
  };

  return (
    <section className="profile-card" aria-labelledby="profile-appearance-title">
      <header className="profile-card-header">
        <h2 id="profile-appearance-title" className="profile-card-title">
          外观
        </h2>
      </header>
      <p className="profile-hint">外观切换立即生效并在重启后保留。</p>
      <div className="profile-theme-options" role="group" aria-label="外观主题">
        {THEMES.map((theme) => {
          const active = activeTheme === theme;
          return (
            <button
              key={theme}
              type="button"
              className={`profile-theme-option${active ? ' is-active' : ''}`}
              aria-pressed={active}
              disabled={pendingTheme !== null}
              onClick={() => void handleSelectTheme(theme)}
            >
              <Icon name={THEME_ICONS[theme]} size={16} />
              <span>{THEME_LABELS[theme]}</span>
            </button>
          );
        })}
      </div>
      {feedback?.kind === 'status' ? (
        <p className="profile-feedback profile-feedback-status" role="status">
          {feedback.message}
        </p>
      ) : null}
      {feedback?.kind === 'alert' ? (
        <p className="form-error profile-feedback profile-feedback-alert" role="alert">
          {feedback.message}
        </p>
      ) : null}
    </section>
  );
}
