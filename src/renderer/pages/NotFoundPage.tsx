import { ComingSoonPanel } from '../components/ComingSoonPanel';
import { PageShell } from '../components/PageShell';
import { ROUTES, navigate } from '../router';

export function NotFoundPage(): React.JSX.Element {
  return (
    <PageShell title="页面不存在">
      <ComingSoonPanel
        badge="404"
        title="找不到这个页面"
        description="这个地址没有对应的页面，可能已经变更或输入有误。"
      >
        <button type="button" className="button button-primary" onClick={() => navigate(ROUTES.home)}>
          返回主页
        </button>
      </ComingSoonPanel>
    </PageShell>
  );
}
