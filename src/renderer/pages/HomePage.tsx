import { ComingSoonPanel } from '../components/ComingSoonPanel';
import { PageShell } from '../components/PageShell';

export function HomePage(): React.JSX.Element {
  return (
    <PageShell title="主页">
      <ComingSoonPanel
        title="你好，今天想学什么？"
        description="主页控制台将在后续版本呈现预设快捷入口、待办、计时器、学习统计与每日灵感。"
      />
    </PageShell>
  );
}
