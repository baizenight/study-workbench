import { PageShell } from '../components/PageShell';
import { ROUTES, navigate } from '../router';

export function NotFoundPage(): React.JSX.Element {
  return (
    <PageShell title="页面不存在">
      <div className="placeholder-panel">
        <span className="badge">404</span>
        <h2 className="placeholder-title">找不到这个页面</h2>
        <p className="placeholder-description">这个地址没有对应的页面，可能已经变更或输入有误。</p>
        <div className="placeholder-actions">
          <button type="button" className="button button-primary" onClick={() => navigate(ROUTES.home)}>
            返回主页
          </button>
        </div>
      </div>
    </PageShell>
  );
}
