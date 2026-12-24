import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent
} from 'react';
import { MODE_LABELS, selectedWorkspaceForMode, type Snapshot } from '../../shared/domain';
import type { MarkdownEditorFile } from '../../shared/markdown-editor';
import { ChatPanel } from '../chat/ChatPanel';
import { ComingSoonPanel } from '../components/ComingSoonPanel';
import { Icon } from '../components/Icon';
import { WorkspaceFilesSidebar } from '../components/WorkspaceFilesSidebar';
import { CreateMarkdownDialog } from '../editor/CreateMarkdownDialog';
import { MarkdownEditorPanel } from '../editor/MarkdownEditorPanel';
import { useUnsavedGuard } from '../unsaved-guard';

const RIGHT_PANEL_ID = 'chat-right-panel';
const PANEL_WIDTH_STORAGE_KEY = 'study-workbench:right-panel-width';
const PANEL_DEFAULT_WIDTH = 340;
const PANEL_MIN_WIDTH = 280;
const PANEL_MAX_WIDTH = 640;
const PANEL_KEYBOARD_STEP = 24;

function clampPanelWidth(width: number): number {
  if (!Number.isFinite(width)) return PANEL_DEFAULT_WIDTH;
  return Math.min(PANEL_MAX_WIDTH, Math.max(PANEL_MIN_WIDTH, Math.round(width)));
}

function readStoredPanelWidth(): number {
  try {
    const stored = window.localStorage.getItem(PANEL_WIDTH_STORAGE_KEY);
    if (stored !== null) {
      const parsed = Number.parseFloat(stored);
      if (Number.isFinite(parsed)) return clampPanelWidth(parsed);
    }
  } catch {
    // localStorage 不可用时退回默认宽度。
  }
  return PANEL_DEFAULT_WIDTH;
}

function persistPanelWidth(width: number): void {
  try {
    window.localStorage.setItem(PANEL_WIDTH_STORAGE_KEY, String(width));
  } catch {
    // localStorage 不可用时仅在本次会话内生效。
  }
}

interface EditorState {
  scopeKey: string;
  path: string;
  token: number;
}

export function WorkspacePage({ snapshot }: { snapshot: Snapshot }): React.JSX.Element {
  const [rightPanelOpen, setRightPanelOpen] = useState(true);
  const [panelWidth, setPanelWidth] = useState(readStoredPanelWidth);
  const [editor, setEditor] = useState<EditorState | null>(null);
  const [createDialogOpen, setCreateDialogOpen] = useState(false);
  const editorTokenRef = useRef(0);
  const dragCleanupRef = useRef<(() => void) | null>(null);
  const guard = useUnsavedGuard();
  const mode = snapshot.settings.activeMode;
  const isExploration = mode === 'exploration';
  const workspace = selectedWorkspaceForMode(snapshot, mode);
  const scopeKey = workspace ? `${mode}:${workspace.id}` : null;
  const activeEditor = editor && scopeKey && editor.scopeKey === scopeKey ? editor : null;
  const scopeKeyRef = useRef(scopeKey);
  scopeKeyRef.current = scopeKey;
  const activeEditorRef = useRef<EditorState | null>(activeEditor);
  activeEditorRef.current = activeEditor;

  useEffect(() => {
    setEditor(null);
    setCreateDialogOpen(false);
  }, [scopeKey]);

  const openEditor = useCallback((path: string): void => {
    const key = scopeKeyRef.current;
    if (!key) return;
    editorTokenRef.current += 1;
    setEditor({ scopeKey: key, path, token: editorTokenRef.current });
  }, []);

  const requestOpenEditor = useCallback(
    (path: string): void => {
      const current = activeEditorRef.current;
      if (current && current.path === path) return;
      if (current && guard && guard.isActive()) {
        void guard.confirmLeave().then((allowed) => {
          if (allowed) openEditor(path);
        });
        return;
      }
      openEditor(path);
    },
    [guard, openEditor]
  );

  const requestCreateMarkdown = useCallback((): void => {
    const current = activeEditorRef.current;
    if (current && guard && guard.isActive()) {
      void guard.confirmLeave().then((allowed) => {
        if (!allowed) return;
        setEditor(null);
        setCreateDialogOpen(true);
      });
      return;
    }
    setCreateDialogOpen(true);
  }, [guard]);

  const handleCreated = useCallback(
    (doc: MarkdownEditorFile): void => {
      setCreateDialogOpen(false);
      openEditor(doc.path);
    },
    [openEditor]
  );

  useEffect(() => {
    persistPanelWidth(panelWidth);
  }, [panelWidth]);

  useEffect(() => {
    return () => {
      dragCleanupRef.current?.();
      dragCleanupRef.current = null;
    };
  }, []);

  useEffect(() => {
    if (rightPanelOpen) return;
    dragCleanupRef.current?.();
    dragCleanupRef.current = null;
  }, [rightPanelOpen]);

  const updatePanelWidth = useCallback((width: number) => {
    setPanelWidth(clampPanelWidth(width));
  }, []);

  const handleResizeStart = useCallback(
    (event: PointerEvent<HTMLDivElement>) => {
      if (event.pointerType === 'mouse' && event.button !== 0) return;
      event.preventDefault();
      dragCleanupRef.current?.();
      const startX = event.clientX;
      const startWidth = panelWidth;
      const pointerId = event.pointerId;
      const captureElement = event.currentTarget;
      try {
        captureElement.setPointerCapture?.(pointerId);
      } catch {
        // 某些环境（测试/旧浏览器）不支持指针捕获，仍由 window 监听兜底。
      }
      const handlePointerMove = (moveEvent: globalThis.PointerEvent): void => {
        if (moveEvent.pointerId !== pointerId) return;
        const delta = startX - moveEvent.clientX;
        setPanelWidth(clampPanelWidth(startWidth + delta));
      };
      function stopDragging(stopEvent?: globalThis.PointerEvent): void {
        if (stopEvent && stopEvent.pointerId !== pointerId) return;
        window.removeEventListener('pointermove', handlePointerMove);
        window.removeEventListener('pointerup', stopDragging);
        window.removeEventListener('pointercancel', stopDragging);
        window.removeEventListener('blur', handleWindowBlur);
        try {
          if (captureElement.hasPointerCapture?.(pointerId)) {
            captureElement.releasePointerCapture(pointerId);
          }
        } catch {
          // 释放捕获失败不影响监听器清理。
        }
        dragCleanupRef.current = null;
      }
      function handleWindowBlur(): void {
        stopDragging();
      }
      window.addEventListener('pointermove', handlePointerMove);
      window.addEventListener('pointerup', stopDragging);
      window.addEventListener('pointercancel', stopDragging);
      window.addEventListener('blur', handleWindowBlur);
      dragCleanupRef.current = () => stopDragging();
    },
    [panelWidth]
  );

  const handleResizeKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLDivElement>) => {
      let nextWidth: number | null = null;
      if (event.key === 'ArrowLeft') nextWidth = panelWidth + PANEL_KEYBOARD_STEP;
      if (event.key === 'ArrowRight') nextWidth = panelWidth - PANEL_KEYBOARD_STEP;
      if (event.key === 'Home') nextWidth = PANEL_MIN_WIDTH;
      if (event.key === 'End') nextWidth = PANEL_MAX_WIDTH;
      if (nextWidth === null) return;
      event.preventDefault();
      updatePanelWidth(nextWidth);
    },
    [panelWidth, updatePanelWidth]
  );

  const workspaceStyle = {
    '--chat-right-panel-width': `${panelWidth}px`
  } as CSSProperties;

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
      <div className="chat-workspace" style={workspaceStyle}>
        <div className="chat-column">
          <div className="chat-column-view" hidden={activeEditor !== null}>
            <div className="chat-panel">
              {workspace && !isExploration ? (
                <ChatPanel />
              ) : workspace ? (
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
          </div>
          {activeEditor && workspace ? (
            <MarkdownEditorPanel
              key={`${scopeKey}:${activeEditor.path}:${activeEditor.token}`}
              mode={mode}
              workspaceId={workspace.id}
              path={activeEditor.path}
              onClose={() => setEditor(null)}
            />
          ) : null}
        </div>
        {rightPanelOpen ? (
          <>
            <div
              className="chat-right-panel-resizer"
              role="separator"
              aria-orientation="vertical"
              aria-label="调整右侧栏宽度"
              aria-valuemin={PANEL_MIN_WIDTH}
              aria-valuemax={PANEL_MAX_WIDTH}
              aria-valuenow={panelWidth}
              tabIndex={0}
              title="拖动或使用方向键调整右侧栏宽度"
              onPointerDown={handleResizeStart}
              onKeyDown={handleResizeKeyDown}
            />
            <aside id={RIGHT_PANEL_ID} className="chat-right-panel" aria-label="右侧栏">
              <div className="chat-right-panel-header">
                <span className="chat-right-panel-eyebrow">右侧栏</span>
                <span className="badge">实时预览</span>
              </div>
              {workspace ? (
                <WorkspaceFilesSidebar
                  key={`${mode}:${workspace.id}`}
                  mode={mode}
                  workspaceId={workspace.id}
                  onEditMarkdown={requestOpenEditor}
                  onCreateMarkdown={requestCreateMarkdown}
                />
              ) : (
                <p className="chat-right-panel-empty">新建工作区后可在这里预览工作区文件。</p>
              )}
            </aside>
          </>
        ) : null}
      </div>
      {createDialogOpen && workspace ? (
        <CreateMarkdownDialog
          mode={mode}
          workspaceId={workspace.id}
          onCancel={() => setCreateDialogOpen(false)}
          onCreated={handleCreated}
        />
      ) : null}
    </section>
  );
}
