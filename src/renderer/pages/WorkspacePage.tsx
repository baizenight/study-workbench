import { useState } from 'react';
import { MODE_LABELS, selectedWorkspaceForMode, type Snapshot } from '../../shared/domain';
import { ChatPanel } from '../chat/ChatPanel';
import { ComingSoonPanel } from '../components/ComingSoonPanel';
import { Icon } from '../components/Icon';

const RIGHT_PANEL_ID = 'chat-right-panel';

export function WorkspacePage({ snapshot }: { snapshot: Snapshot }): React.JSX.Element {
  const [rightPanelOpen, setRightPanelOpen] = useState(true);
  const mode = snapshot.settings.activeMode;
  const workspace = selectedWorkspaceForMode(snapshot, mode);
  const isExploration = mode === 'exploration';

  return (
    <section className="chat-page" aria-labelledby="page-heading">
      <header className="chat-page-topbar">
        <div className="chat-page-heading">
          <h1 id="page-heading" className="chat-page-title">
            {workspace?.name ?? '工作区'}
          </h1>
          <span className="chat-page-meta">{MODE_LABELS[mode]}模式 · 工作区</span>
        </div>
        <button
          type="button"
          className="icon-button chat-right-panel-toggle"
          aria-label={rightPanelOpen ? '收起右侧栏' : '展开右侧栏'}
          aria-expanded={rightPanelOpen}
          aria-controls={RIGHT_PANEL_ID}
          title={rightPanelOpen ? '收起右侧栏' : '展开右侧栏'}
          onClick={() => setRightPanelOpen((open) => !open)}
        >
          <Icon name="panel-right" size={17} />
        </button>
      </header>
      <div className="chat-workspace">
        <div className="chat-column">
          {workspace && !isExploration ? (
            <ChatPanel />
          ) : (
            <div className="chat-panel">
              {workspace ? (
                <ComingSoonPanel
                  icon="sparkle"
                  badge="探索模式"
                  title="探索模式 · 即将上线"
                  description="探索模式的工作界面骨架已就位，后续版本将开放自由探索对话与学习能力。"
                />
              ) : (
                <ComingSoonPanel
                  icon="folder"
                  badge={isExploration ? '探索模式 · 即将上线' : undefined}
                  title={`${MODE_LABELS[mode]}模式暂无工作区`}
                  description="点击左侧工作区块的「+」新建工作区后开始使用。"
                />
              )}
            </div>
          )}
        </div>
        <aside
          id={RIGHT_PANEL_ID}
          className="chat-right-panel"
          aria-label="右侧栏"
          hidden={!rightPanelOpen}
        >
          <div className="chat-right-panel-header">
            <span className="chat-right-panel-eyebrow">右侧栏</span>
            <span className="badge">即将上线</span>
          </div>
          <div className="chat-right-panel-empty">
            <span className="chat-right-panel-icon" aria-hidden="true">
              <Icon name="folder" size={22} />
            </span>
            <p className="chat-right-panel-title">右侧栏内容占位</p>
            <p className="chat-right-panel-description">文件与资料预览将在后续版本开放。</p>
          </div>
        </aside>
      </div>
    </section>
  );
}
