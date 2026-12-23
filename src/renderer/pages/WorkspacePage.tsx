import { MODE_LABELS, selectedWorkspaceForMode, type Snapshot } from '../../shared/domain';
import { ChatPanel } from '../chat/ChatPanel';
import { ComingSoonPanel } from '../components/ComingSoonPanel';
import { PageShell } from '../components/PageShell';

export function WorkspacePage({ snapshot }: { snapshot: Snapshot }): React.JSX.Element {
  const mode = snapshot.settings.activeMode;
  const workspace = selectedWorkspaceForMode(snapshot, mode);

  if (!workspace) {
    return (
      <PageShell title="工作区">
        <ComingSoonPanel
          icon="folder"
          title={`${MODE_LABELS[mode]}模式暂无工作区`}
          description="点击左侧工作区块的「+」新建工作区后开始使用。"
        />
      </PageShell>
    );
  }

  if (mode === 'exploration') {
    return (
      <PageShell title={workspace.name} meta={<span className="context-line">探索模式 · 工作区</span>}>
        <ComingSoonPanel
          icon="sparkle"
          badge="探索模式"
          title="探索模式 · 即将上线"
          description="探索模式的工作界面骨架已就位，后续版本将开放自由探索对话与学习能力。"
        />
      </PageShell>
    );
  }

  return (
    <PageShell
      className="chat-page"
      title={workspace.name}
      meta={<span className="context-line">备考模式 · 工作区</span>}
    >
      <ChatPanel />
    </PageShell>
  );
}
