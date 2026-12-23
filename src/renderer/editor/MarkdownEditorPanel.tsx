import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import type { Mode } from '../../shared/domain';
import type { MarkdownEditorFile } from '../../shared/markdown-editor';
import { getUserFacingErrorMessage } from '../error-message';
import { MarkdownErrorBoundary } from '../markdown/ErrorBoundary';
import { SafeMarkdown } from '../components/SafeMarkdown';
import { useUnsavedGuard } from '../unsaved-guard';
import { MarkdownEditorSurface } from './MarkdownEditorSurface';
import { UnsavedChangesDialog } from './UnsavedChangesDialog';

type ViewMode = 'split' | 'edit' | 'preview';
type LoadPhase = 'loading' | 'ready' | 'error';

interface MarkdownEditorPanelProps {
  mode: Mode;
  workspaceId: string;
  path: string;
  onClose: () => void;
  onSaved?: (doc: MarkdownEditorFile) => void;
}

const VIEW_MODE_LABELS: Record<ViewMode, string> = {
  split: '分栏',
  edit: '编辑',
  preview: '预览'
};

const CONFLICT_MESSAGE = '文件已在磁盘上被修改，请重新载入后再保存';

/**
 * 应用内 Markdown 编辑器：CodeMirror 6 编辑 + 复用聊天 Markdown/数学渲染预览，
 * 保存经主进程安全接口原子写盘并触发右侧栏刷新；未保存修改经共享守卫提示。
 */
export function MarkdownEditorPanel({
  mode,
  workspaceId,
  path,
  onClose,
  onSaved
}: MarkdownEditorPanelProps): React.JSX.Element {
  const guard = useUnsavedGuard();
  const [phase, setPhase] = useState<LoadPhase>('loading');
  const [loadError, setLoadError] = useState<string | null>(null);
  const [reloadToken, setReloadToken] = useState(0);
  const [name, setName] = useState(() => path.split('/').pop() ?? path);
  const [revision, setRevision] = useState('');
  const [savedContent, setSavedContent] = useState('');
  const [value, setValue] = useState('');
  const [viewMode, setViewMode] = useState<ViewMode>('split');
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [savedNotice, setSavedNotice] = useState<string | null>(null);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [dialogBusy, setDialogBusy] = useState(false);
  const [previewEpoch, setPreviewEpoch] = useState(0);

  const valueRef = useRef(value);
  const revisionRef = useRef(revision);
  const savedContentRef = useRef(savedContent);
  const savingRef = useRef(false);
  const pendingResolveRef = useRef<((allowed: boolean) => void) | null>(null);
  valueRef.current = value;
  revisionRef.current = revision;
  savedContentRef.current = savedContent;

  const dirty = phase === 'ready' && value !== savedContent;
  const deferredValue = useDeferredValue(value);

  const loadDocument = useCallback(
    async (isCancelled: () => boolean = () => false): Promise<void> => {
      setPhase('loading');
      setLoadError(null);
      setSaveError(null);
      const workbench = window.workbench;
      if (!workbench || typeof workbench.readMarkdownFile !== 'function') {
        setPhase('error');
        setLoadError('当前环境无法读取 Markdown 文件。');
        return;
      }
      try {
        const doc = await workbench.readMarkdownFile({ mode, workspaceId, path });
        if (isCancelled()) return;
        setName(doc.name);
        setRevision(doc.revision);
        setSavedContent(doc.content);
        setValue(doc.content);
        revisionRef.current = doc.revision;
        savedContentRef.current = doc.content;
        valueRef.current = doc.content;
        setSavedNotice(null);
        setPreviewEpoch((epoch) => epoch + 1);
        setPhase('ready');
      } catch (readError) {
        if (isCancelled()) return;
        setPhase('error');
        setLoadError(getUserFacingErrorMessage(readError, '无法读取 Markdown 文件'));
      }
    },
    [mode, workspaceId, path]
  );

  useEffect(() => {
    let cancelled = false;
    void loadDocument(() => cancelled);
    return () => {
      cancelled = true;
    };
  }, [loadDocument, reloadToken]);

  useEffect(() => {
    return () => {
      // 卸载时让挂起的确认返回 false，避免遗留 Promise 悬挂。
      pendingResolveRef.current?.(false);
      pendingResolveRef.current = null;
    };
  }, []);

  const saveDocument = useCallback(async (): Promise<boolean> => {
    if (savingRef.current) return false;
    const workbench = window.workbench;
    if (!workbench || typeof workbench.saveMarkdownFile !== 'function') {
      setSaveError('当前环境无法保存 Markdown 文件。');
      return false;
    }
    if (valueRef.current === savedContentRef.current) {
      setSaveError(null);
      return true;
    }
    const contentToSave = valueRef.current;
    const expectedRevision = revisionRef.current;
    savingRef.current = true;
    setSaving(true);
    setSaveError(null);
    setSavedNotice(null);
    try {
      const saved = await workbench.saveMarkdownFile({
        mode,
        workspaceId,
        path,
        content: contentToSave,
        expectedRevision
      });
      revisionRef.current = saved.revision;
      savedContentRef.current = saved.content;
      setRevision(saved.revision);
      setSavedContent(saved.content);
      setName(saved.name);
      setSavedNotice('已保存到磁盘');
      onSaved?.(saved);
      return true;
    } catch (error) {
      setSaveError(getUserFacingErrorMessage(error, '无法保存 Markdown 文件'));
      return false;
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }, [mode, workspaceId, path, onSaved]);

  const confirmLeave = useCallback((): Promise<boolean> => {
    if (valueRef.current === savedContentRef.current) return Promise.resolve(true);
    if (pendingResolveRef.current) return Promise.resolve(false);
    return new Promise<boolean>((resolve) => {
      pendingResolveRef.current = resolve;
      setDialogBusy(false);
      setDialogOpen(true);
    });
  }, []);

  useEffect(() => {
    if (!dirty || !guard) return;
    return guard.register(confirmLeave);
  }, [dirty, guard, confirmLeave]);

  const resolveDialog = useCallback((allowed: boolean): void => {
    const resolve = pendingResolveRef.current;
    pendingResolveRef.current = null;
    setDialogOpen(false);
    setDialogBusy(false);
    resolve?.(allowed);
  }, []);

  const handleDialogSave = async (): Promise<void> => {
    if (dialogBusy || savingRef.current) return;
    setDialogBusy(true);
    const saved = await saveDocument();
    if (saved) resolveDialog(true);
    else setDialogBusy(false);
  };

  const handleRequestClose = (): void => {
    if (valueRef.current === savedContentRef.current) {
      onClose();
      return;
    }
    void confirmLeave().then((allowed) => {
      if (allowed) onClose();
    });
  };

  const handleReloadFromDisk = async (): Promise<void> => {
    setSaveError(null);
    setSavedNotice(null);
    const workbench = window.workbench;
    if (!workbench || typeof workbench.readMarkdownFile !== 'function') {
      setSaveError('当前环境无法重新载入 Markdown 文件。');
      return;
    }
    try {
      const doc = await workbench.readMarkdownFile({ mode, workspaceId, path });
      setName(doc.name);
      setRevision(doc.revision);
      setSavedContent(doc.content);
      setValue(doc.content);
      revisionRef.current = doc.revision;
      savedContentRef.current = doc.content;
      valueRef.current = doc.content;
      setPreviewEpoch((epoch) => epoch + 1);
      setSavedNotice('已重新载入磁盘内容');
    } catch (readError) {
      setSaveError(getUserFacingErrorMessage(readError, '无法重新载入 Markdown 文件'));
    }
  };

  const statusText = useMemo(() => {
    if (phase === 'loading') return '正在载入…';
    if (phase === 'error') return '载入失败';
    if (dirty) return '未保存修改';
    return savedNotice ?? '已保存';
  }, [phase, dirty, savedNotice]);

  const showConflictReload = saveError === CONFLICT_MESSAGE;
  const dialogBusyNow = dialogBusy || saving;

  return (
    <section
      className="markdown-editor-panel"
      aria-label={`Markdown 编辑器：${name}`}
      data-editor-path={path}
      data-editor-phase={phase}
    >
      <header className="markdown-editor-header">
        <div className="markdown-editor-heading">
          <button
            type="button"
            className="button button-ghost button-small markdown-editor-close"
            aria-label="关闭编辑器"
            title="返回工作区"
            onClick={handleRequestClose}
          >
            返回
          </button>
          <div className="markdown-editor-title-group">
            <span className="markdown-editor-eyebrow">Markdown 编辑器</span>
            <h2 className="markdown-editor-title" title={path}>
              {name}
            </h2>
            <span className="markdown-editor-path" title={path}>
              {path}
            </span>
          </div>
        </div>
        <div className="markdown-editor-actions">
          <div className="markdown-editor-view-switch" role="group" aria-label="编辑器视图">
            {(Object.keys(VIEW_MODE_LABELS) as ViewMode[]).map((modeKey) => (
              <button
                key={modeKey}
                type="button"
                className={`markdown-editor-view-button${
                  viewMode === modeKey ? ' markdown-editor-view-button-active' : ''
                }`}
                aria-pressed={viewMode === modeKey}
                onClick={() => setViewMode(modeKey)}
              >
                {VIEW_MODE_LABELS[modeKey]}
              </button>
            ))}
          </div>
          <button
            type="button"
            className="button button-primary button-small markdown-editor-save"
            aria-label="保存 Markdown"
            title="保存（Ctrl+S）"
            onClick={() => void saveDocument()}
            disabled={phase !== 'ready' || !dirty || saving}
          >
            {saving ? '保存中…' : '保存'}
          </button>
        </div>
      </header>

      <div className="markdown-editor-statusbar">
        <span
          className={`markdown-editor-status${dirty ? ' markdown-editor-status-dirty' : ''}`}
          role="status"
        >
          {statusText}
        </span>
        {phase === 'ready' ? (
          <span className="markdown-editor-counts">
            {value.length} 字符 · {value.split('\n').length} 行
          </span>
        ) : null}
      </div>

      {saveError ? (
        <div className="markdown-editor-error" role="alert">
          <p>{saveError}</p>
          {showConflictReload ? (
            <button
              type="button"
              className="button button-ghost button-small"
              onClick={() => void handleReloadFromDisk()}
            >
              重新载入磁盘内容
            </button>
          ) : null}
        </div>
      ) : null}

      {phase === 'loading' ? (
        <div className="markdown-editor-state" role="status">
          正在载入 Markdown 文件…
        </div>
      ) : null}

      {phase === 'error' ? (
        <div className="markdown-editor-state markdown-editor-state-error" role="alert">
          <p>{loadError ?? '无法读取 Markdown 文件'}</p>
          <div className="markdown-editor-state-actions">
            <button
              type="button"
              className="button button-primary button-small"
              onClick={() => setReloadToken((token) => token + 1)}
            >
              重试
            </button>
            <button type="button" className="button button-ghost button-small" onClick={onClose}>
              关闭
            </button>
          </div>
        </div>
      ) : null}

      {phase === 'ready' ? (
        <div className={`markdown-editor-body markdown-editor-view-${viewMode}`}>
          <div className="markdown-editor-pane markdown-editor-edit-pane" hidden={viewMode === 'preview'}>
            <MarkdownEditorSurface
              value={value}
              ariaLabel={`Markdown 编辑区：${name}`}
              onChange={(next) => {
                if (next === value) return;
                setValue(next);
                if (savedNotice !== null) setSavedNotice(null);
              }}
              onSave={() => {
                void saveDocument();
              }}
              remeasureKey={viewMode}
            />
          </div>
          <div
            className="markdown-editor-pane markdown-editor-preview-pane"
            hidden={viewMode === 'edit'}
          >
            <div className="markdown-editor-preview-header">
              <span>渲染预览</span>
              <span className="markdown-editor-preview-hint">实时同步当前草稿</span>
            </div>
            <div
              className="library-digest-rendered markdown-editor-preview"
              aria-label="Markdown 渲染预览"
            >
              <MarkdownErrorBoundary key={`${path}:${previewEpoch}`}>
                <SafeMarkdown markdown={deferredValue} />
              </MarkdownErrorBoundary>
            </div>
          </div>
        </div>
      ) : null}

      {dialogOpen ? (
        <UnsavedChangesDialog
          fileName={name}
          busy={dialogBusyNow}
          error={saveError}
          onSave={() => void handleDialogSave()}
          onDiscard={() => resolveDialog(true)}
          onCancel={() => resolveDialog(false)}
        />
      ) : null}
    </section>
  );
}
