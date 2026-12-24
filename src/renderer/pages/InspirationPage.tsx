import { useEffect } from 'react';
import { formatInspirationSource } from '../../shared/inspiration';
import { Icon } from '../components/Icon';
import { useInspiration } from '../inspiration/InspirationProvider';
import '../styles/inspiration.css';

/**
 * 每日灵感页：首次打开时触发一次按日缓存的生成；支持换一批、取消、失败重试与无模型引导。
 * 所有生成都由本页显式挂载触发，不依赖后台定时器。
 */
export function InspirationPage(): React.JSX.Element {
  const { snapshot, phase, message, busy, ensureLoaded, refresh, retry, cancel } =
    useInspiration();

  useEffect(() => {
    ensureLoaded();
  }, [ensureLoaded]);

  const items = snapshot?.items ?? [];
  const isLoading = busy || phase === 'loading' || phase === 'idle';
  const sourceLabel = snapshot?.source ? formatInspirationSource(snapshot.source) : null;
  const canRefresh = !busy && (items.length > 0 || phase === 'ready' || phase === 'error');

  return (
    <section className="page inspiration-page" aria-labelledby="page-heading">
      <header className="page-header">
        <div className="inspiration-page-heading">
          <h1 id="page-heading" className="page-title">
            每日灵感
          </h1>
          <p className="inspiration-page-subtitle">
            根据你最近的学习内容，由模型生成 3–5 条「专有名词 + 一句话解释」。
          </p>
        </div>
        <div className="page-meta inspiration-page-actions">
          {busy ? (
            <button type="button" className="button button-small" onClick={() => void cancel()}>
              取消生成
            </button>
          ) : null}
          <button
            type="button"
            className="button button-primary button-small"
            onClick={() => void refresh()}
            disabled={!canRefresh}
          >
            换一批
            <Icon name="refresh" size={14} />
          </button>
        </div>
      </header>

      {isLoading ? (
        <div className="inspiration-state" role="status">
          <Icon name="sparkle" size={16} />
          <span>{items.length > 0 ? '正在换一批…' : '正在生成今日灵感…'}</span>
        </div>
      ) : null}

      {phase === 'needs-model' ? (
        <section className="card inspiration-guidance-card" role="status" aria-label="模型配置引导">
          <h2 className="inspiration-section-title">尚未配置可用模型</h2>
          <p className="inspiration-message">
            {message ?? '请先在「个人 → 模型设置」中添加并配置默认模型。'}
          </p>
          <p className="inspiration-hint">
            每日灵感需要调用你配置的模型生成。前往「个人 → 模型设置」添加模型并设为默认后，即可生成今日灵感。
          </p>
          <div className="inspiration-guidance-actions">
            <a className="button button-primary" href="#/profile">
              去配置模型
            </a>
            <button type="button" className="button" onClick={() => void retry()} disabled={busy}>
              重新检查
            </button>
          </div>
        </section>
      ) : null}

      {phase === 'error' ? (
        <div className="inspiration-error inspiration-error-page" role="alert">
          <p>{message ?? '生成每日灵感失败，请重试'}</p>
          <button type="button" className="button button-small" onClick={() => void retry()} disabled={busy}>
            重试
          </button>
        </div>
      ) : null}

      {items.length > 0 ? (
        <ol className="inspiration-page-list">
          {items.map((item, index) => (
            <li key={`${item.term}-${index}`} className="card inspiration-page-item">
              <span className="inspiration-number">{String(index + 1).padStart(2, '0')}</span>
              <div className="inspiration-body">
                <h2 className="inspiration-title">{item.term}</h2>
                <p className="inspiration-text">{item.explanation}</p>
              </div>
            </li>
          ))}
        </ol>
      ) : null}

      {!isLoading && phase !== 'needs-model' && phase !== 'error' && items.length === 0 ? (
        <p className="inspiration-hint">暂时没有可展示的灵感，请点击「换一批」重试。</p>
      ) : null}

      <footer className="inspiration-page-footer">
        <span>
          {sourceLabel
            ? `${sourceLabel} · 已缓存本地`
            : '每日首次打开时生成并缓存本地，不会在后台自动生成。'}
        </span>
        {snapshot?.modelName ? <span>模型：{snapshot.modelName}</span> : null}
      </footer>
    </section>
  );
}
