import { MODE_LABELS, selectedWorkspaceForMode, type Snapshot } from '../../shared/domain';
import { ComingSoonPanel } from '../components/ComingSoonPanel';
import { PageShell } from '../components/PageShell';

export function LibraryPage({ snapshot }: { snapshot: Snapshot }): React.JSX.Element {
  const mode = snapshot.settings.activeMode;
  const workspace = selectedWorkspaceForMode(snapshot, mode);

  if (!workspace) {
    return (
      <PageShell title="资料库">
        <ComingSoonPanel
          icon="library"
          title="请先选择或创建工作区"
          description="资料库归属于当前工作区。请在左侧选择或新建一个工作区后再打开资料库。"
        />
      </PageShell>
    );
  }

  return (
    <PageShell title="资料库" meta={<span className="context-line">当前工作区：{workspace.name}（{MODE_LABELS[mode]}）</span>}>
      <ComingSoonPanel
        icon="library"
        title="工作区资料库"
        description="源文件导入、消化产物、索引文件与产物文件将在后续版本呈现在这里。"
      />
    </PageShell>
  );
}
