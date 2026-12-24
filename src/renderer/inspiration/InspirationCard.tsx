import { useEffect } from 'react';
import { formatInspirationSource } from '../../shared/inspiration';
import { Icon } from '../components/Icon';
import { RouteLink } from '../components/RouteLink';
import { ROUTES } from '../router';
import '../styles/inspiration.css';
import { useInspiration } from './InspirationProvider';

/**
 * 主页灵感卡：挂载时确保当日内容已生成/读取缓存；进行中、无模型、失败均给出可读反馈。
 * 未配置模型且无内容时「换一批」保持禁用，由引导链接前往个人页配置。
 */
export function InspirationCard(): React.JSX.Element {
  const { snapshot, phase, message, busy, ensureLoaded, refresh, retry, cancel } =
    useInspiration();

  useEffect(() => {
    ensureLoaded();
  }, [ensureLoaded]);

  const items = snapshot?.items ?? [];
  const visibleItems = items.slice(0, 2);
  const isLoading = busy || phase === 'loading' || phase === 'idle';
  const pillLabel = items.length > 0 ? `每日 ${items.length} 条` : '每日 3–5 条';
  const sourceLabel = snapshot?.source
    ? `${formatInspirationSource(snapshot.source)} · 已缓存本地`
    : '取自最近 7 天计时科目或最近使用的备考预设';

  return (
    <section className="card inspiration-card" aria-label="灵感">
      <header className="card-header">
        <div className="card-title-group">
          <h2 className="card-title">
            <RouteLink to={ROUTES.inspiration} className="card-title-link">
              灵感
            </RouteLink>
          </h2>
          <span className="card-pill">{pillLabel}</span>
        </div>
        <RouteLink to={ROUTES.inspiration} className="card-link">
          每日灵感
          <Icon name="arrow-right" size={14} />
        </RouteLink>
      </header>

      {visibleItems.length > 0 ? (
        <ol className="inspiration-list">
          {visibleItems.map((item, index) => (
            <li key={`${item.term}-${index}`} className="inspiration-item">
              <span className="inspiration-number">{String(index + 1).padStart(2, '0')}</span>
              <div className="inspiration-body">
                <h3 className="inspiration-title">{item.term}</h3>
                <p className="inspiration-text">{item.explanation}</p>
              </div>
            </li>
          ))}
        </ol>
      ) : null}

      {isLoading ? (
        <p className="inspiration-status" role="status">
          {items.length > 0 ? '正在换一批…' : '正在生成今日灵感…'}
        </p>
      ) : null}

      {phase === 'needs-model' ? (
        <div className="inspiration-guidance" role="status">
          <p>{message ?? '尚未配置可用模型，请先前往「个人 → 模型设置」添加并设为默认模型。'}</p>
          <a className="card-link" href="#/profile">
            去配置模型
            <Icon name="arrow-right" size={14} />
          </a>
        </div>
      ) : null}

      {phase === 'error' ? (
        <div className="inspiration-error" role="alert">
          <p>{message ?? '生成每日灵感失败，请重试'}</p>
          <button type="button" className="button button-small" onClick={() => void retry()} disabled={busy}>
            重试
          </button>
        </div>
      ) : null}

      <footer className="inspiration-footer">
        <span className="inspiration-source-text" title={sourceLabel}>
          {sourceLabel}
        </span>
        <div className="inspiration-actions">
          {busy && items.length > 0 ? (
            <button type="button" className="inspiration-cancel" onClick={() => void cancel()}>
              取消生成
            </button>
          ) : null}
          <button
            type="button"
            className="inspiration-refresh"
            disabled={busy || items.length === 0}
            onClick={() => void refresh()}
          >
            换一批
            <Icon name="refresh" size={14} />
          </button>
        </div>
      </footer>
    </section>
  );
}
