import { useState } from 'react';
import { MODE_LABELS, type Snapshot } from '../../shared/domain';
import { formatStatsDateLabel } from '../../shared/stats';
import { toLocalDateKey } from '../../shared/timer';
import type { WorkbenchActions } from '../actions';
import { useChat } from '../chat/ChatProvider';
import { Icon } from '../components/Icon';
import { HomeStatsCard } from '../components/home/HomeStatsCard';
import { HomeTimerCard } from '../components/home/HomeTimerCard';
import { TodoCard } from '../components/todo/TodoCard';
import { getUserFacingErrorMessage } from '../error-message';
import { InspirationCard } from '../inspiration/InspirationCard';
import { usePresets } from '../presets/PresetProvider';
import { ROUTES, navigate } from '../router';

const HOME_PRESET_TONES = ['purple', 'warm', 'mint'] as const;

export interface HomePageProps {
  snapshot: Snapshot;
  actions: WorkbenchActions;
}

export function HomePage({ snapshot, actions }: HomePageProps): React.JSX.Element {
  const {
    pinnedPresets,
    loading: presetsLoading,
    error: presetsError,
    actions: presetActions
  } = usePresets();
  const chat = useChat();
  const [entryBusy, setEntryBusy] = useState(false);
  const [entryError, setEntryError] = useState<string | null>(null);
  const today = toLocalDateKey(new Date());

  const enterPreset = async (presetId: string | null): Promise<void> => {
    if (entryBusy) return;
    setEntryBusy(true);
    setEntryError(null);
    try {
      await actions.enterHomePreset(presetId === null ? {} : { presetId });
      void chat.actions.reload();
      navigate(ROUTES.workspace);
    } catch (error) {
      setEntryError(getUserFacingErrorMessage(error, '无法进入预设，请重试'));
    } finally {
      setEntryBusy(false);
    }
  };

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
          {formatStatsDateLabel(today)} · {MODE_LABELS[snapshot.settings.activeMode]}模式
        </p>
        <h2 className="hero-title">你好，今天想学什么？</h2>
        <p className="hero-subtitle">
          选一个置顶预设直接开始，或用快速开始继续最近使用的学习预设。
        </p>
        <Icon name="sparkles" className="hero-sparkles" />
        <div className="hero-actions">
          <div className="hero-presets" aria-busy={entryBusy}>
            {presetsLoading && pinnedPresets.length === 0 ? (
              <p className="hero-presets-status" role="status">
                正在载入置顶预设…
              </p>
            ) : null}
            {!presetsLoading && !presetsError && pinnedPresets.length === 0 ? (
              <p className="hero-presets-status">尚未置顶预设，可在预设管理中设置</p>
            ) : null}
            {pinnedPresets.map((preset, index) => (
              <button
                key={preset.id}
                type="button"
                className="preset-button"
                disabled={entryBusy}
                onClick={() => void enterPreset(preset.id)}
              >
                <span
                  className={`preset-tile preset-tile-${
                    HOME_PRESET_TONES[index % HOME_PRESET_TONES.length]
                  }`}
                >
                  <span className="preset-icon">{preset.icon || preset.name.slice(0, 1)}</span>
                </span>
                <span className="preset-text">
                  <span className="preset-name">{preset.name}</span>
                  <span className="preset-meta">
                    {preset.description || (preset.builtin ? '内置预设' : '自定义预设')}
                  </span>
                </span>
              </button>
            ))}
          </div>
          <button
            type="button"
            className="hero-cta"
            disabled={entryBusy}
            onClick={() => void enterPreset(null)}
          >
            <span className="hero-cta-icon">
              <Icon name="play" />
            </span>
            <span className="hero-cta-text">
              <span className="hero-cta-title">快速开始</span>
              <span className="hero-cta-subtitle">沿用最近一次使用的预设进入备考</span>
            </span>
            <span className="hero-cta-arrow">
              <Icon name="arrow-right" />
            </span>
          </button>
        </div>
        {presetsError ? (
          <div className="hero-entry-error" role="alert">
            <span>{presetsError}</span>
            <button
              type="button"
              className="hero-entry-error-action"
              onClick={() => {
                void presetActions.reload().catch(() => undefined);
              }}
            >
              重试
            </button>
          </div>
        ) : null}
        {entryError ? (
          <p className="hero-entry-error" role="alert">
            {entryError}
          </p>
        ) : null}
      </section>

      <div className="home-grid">
        <TodoCard />
        <HomeTimerCard />
        <div className="home-side-column">
          <HomeStatsCard />
          <InspirationCard />
        </div>
      </div>
    </section>
  );
}
