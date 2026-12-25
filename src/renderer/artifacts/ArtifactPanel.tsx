import { useEffect, useRef, useState } from 'react';
import type { ArtifactContent, ArtifactKind, ArtifactSummary } from '../../shared/artifacts';
import type { ChatScope } from '../../shared/chat';
import type { WorkbenchApi } from '../../shared/contract';
import { formatFileSize } from '../../shared/library-limits';
import { DrawingView } from '../drawing';
import { getUserFacingErrorMessage } from '../error-message';
import { SafeMarkdown } from '../markdown';
import { MarkdownErrorBoundary } from '../markdown/ErrorBoundary';
import { useModalFocus } from '../useModalFocus';
import './artifacts.css';

const ARTIFACT_KIND_LABELS: Readonly<Record<ArtifactKind, string>> = {
  markdown: 'Markdown 笔记',
  mermaid: 'Mermaid 图',
  svg: 'SVG 图',
  function: '函数图',
  geometry: '几何图'
};

const MISSING_LIST_API_MESSAGE = '当前环境不支持加载产物文件';
const MISSING_READ_API_MESSAGE = '当前环境不支持读取产物文件';
const MISSING_EXPORT_API_MESSAGE = '导出失败：当前环境不支持导出产物文件';
const MISSING_OPEN_API_MESSAGE = '打开失败：当前环境不支持打开产物文件';

type ListState =
  | { status: 'loading' }
  | { status: 'ready'; artifacts: ArtifactSummary[] }
  | { status: 'error'; message: string };

interface ActionStatus {
  kind: 'success' | 'error';
  message: string;
}

type PendingAction = 'export' | 'open' | null;

export interface ArtifactPanelProps {
  scope: ChatScope;
  open: boolean;
  onClose: () => void;
}

function getWorkbenchApi(): Partial<WorkbenchApi> | null {
  if (typeof window === 'undefined') return null;
  return (window.workbench as Partial<WorkbenchApi> | undefined) ?? null;
}

function formatUpdatedAt(updatedAt: string): string {
  const date = new Date(updatedAt);
  if (Number.isNaN(date.getTime())) return updatedAt;
  return date.toLocaleString('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false
  });
}

/**
 * 产物文件面板：列出当前工作区 artifacts/ 下的产物，按类型预览并提供导出/打开。
 * 所有能力仅经 preload 暴露的 workbench 方法访问，不直接接触任意文件路径。
 */
export function ArtifactPanel({
  scope,
  open,
  onClose
}: ArtifactPanelProps): React.JSX.Element | null {
  if (!open) return null;
  return <ArtifactPanelDialog scope={scope} onClose={onClose} />;
}

interface ArtifactPanelDialogProps {
  scope: ChatScope;
  onClose: () => void;
}

function ArtifactPanelDialog({ scope, onClose }: ArtifactPanelDialogProps): React.JSX.Element {
  const { mode, workspaceId } = scope;
  const dialogRef = useModalFocus<HTMLDivElement>();
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [listState, setListState] = useState<ListState>({ status: 'loading' });
  const [previewTarget, setPreviewTarget] = useState<ArtifactSummary | null>(null);
  const [previewContent, setPreviewContent] = useState<ArtifactContent | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [actionStatus, setActionStatus] = useState<ActionStatus | null>(null);
  const [pendingAction, setPendingAction] = useState<PendingAction>(null);
  const previewRequestRef = useRef(0);

  useEffect(() => {
    const handleKeyDown = (event: globalThis.KeyboardEvent): void => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [onClose]);

  useEffect(() => {
    return () => {
      previewRequestRef.current += 1;
    };
  }, []);

  useEffect(() => {
    previewRequestRef.current += 1;
    setPreviewTarget(null);
    setPreviewContent(null);
    setPreviewLoading(false);
    setPreviewError(null);
    setActionStatus(null);
    setPendingAction(null);
  }, [mode, workspaceId]);

  useEffect(() => {
    let cancelled = false;
    setListState({ status: 'loading' });

    const workbench = getWorkbenchApi();
    if (workbench === null || typeof workbench.listArtifacts !== 'function') {
      setListState({ status: 'error', message: MISSING_LIST_API_MESSAGE });
      return;
    }

    workbench
      .listArtifacts({ mode, workspaceId })
      .then(
        (snapshot) => {
          if (cancelled) return;
          const artifacts = Array.isArray(snapshot?.artifacts) ? snapshot.artifacts : [];
          setListState({ status: 'ready', artifacts });
        },
        (error: unknown) => {
          if (cancelled) return;
          setListState({
            status: 'error',
            message: getUserFacingErrorMessage(error, '无法加载产物文件')
          });
        }
      );

    return () => {
      cancelled = true;
    };
  }, [mode, workspaceId, loadAttempt]);

  const handleSelectArtifact = (artifact: ArtifactSummary): void => {
    const requestId = previewRequestRef.current + 1;
    previewRequestRef.current = requestId;
    setPreviewTarget(artifact);
    setPreviewContent(null);
    setPreviewLoading(true);
    setPreviewError(null);
    setActionStatus(null);
    setPendingAction(null);

    const workbench = getWorkbenchApi();
    if (workbench === null || typeof workbench.readArtifact !== 'function') {
      setPreviewLoading(false);
      setPreviewError(MISSING_READ_API_MESSAGE);
      return;
    }

    workbench
      .readArtifact({ mode, workspaceId, fileName: artifact.fileName })
      .then(
        (loaded) => {
          if (previewRequestRef.current !== requestId) return;
          setPreviewContent(loaded);
          setPreviewLoading(false);
        },
        (error: unknown) => {
          if (previewRequestRef.current !== requestId) return;
          setPreviewContent(null);
          setPreviewError(getUserFacingErrorMessage(error, '无法读取产物文件'));
          setPreviewLoading(false);
        }
      );
  };

  const previewArtifact = previewContent?.artifact ?? previewTarget;

  const handleExport = async (): Promise<void> => {
    if (previewArtifact === null || pendingAction !== null) return;
    setActionStatus(null);

    const workbench = getWorkbenchApi();
    if (workbench === null || typeof workbench.exportArtifact !== 'function') {
      setActionStatus({ kind: 'error', message: MISSING_EXPORT_API_MESSAGE });
      return;
    }

    const target = previewArtifact;
    setPendingAction('export');
    try {
      const result = await workbench.exportArtifact({
        mode,
        workspaceId,
        fileName: target.fileName
      });
      if (result?.exported === true) {
        setActionStatus({ kind: 'success', message: `已导出：${target.title}` });
      } else {
        setActionStatus({ kind: 'success', message: '已取消导出' });
      }
    } catch (error: unknown) {
      setActionStatus({
        kind: 'error',
        message: `导出失败：${getUserFacingErrorMessage(error, '请稍后重试')}`
      });
    } finally {
      setPendingAction(null);
    }
  };

  const handleOpen = async (): Promise<void> => {
    if (previewArtifact === null || pendingAction !== null) return;
    setActionStatus(null);

    const workbench = getWorkbenchApi();
    if (workbench === null || typeof workbench.openArtifact !== 'function') {
      setActionStatus({ kind: 'error', message: MISSING_OPEN_API_MESSAGE });
      return;
    }

    const target = previewArtifact;
    setPendingAction('open');
    try {
      await workbench.openArtifact({
        mode,
        workspaceId,
        fileName: target.fileName
      });
      setActionStatus({ kind: 'success', message: `已打开：${target.title}` });
    } catch (error: unknown) {
      setActionStatus({
        kind: 'error',
        message: `打开失败：${getUserFacingErrorMessage(error, '请稍后重试')}`
      });
    } finally {
      setPendingAction(null);
    }
  };

  const actionsDisabled = pendingAction !== null;

  return (
    <div
      className="artifact-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        ref={dialogRef}
        className="artifact-dialog"
        role="dialog"
        aria-modal="true"
        aria-label="产物文件"
        tabIndex={-1}
      >
        <header className="artifact-header">
          <h2 className="artifact-title">产物文件</h2>
          <div className="artifact-header-actions">
            <button
              type="button"
              className="button button-small"
              onClick={() => setLoadAttempt((value) => value + 1)}
            >
              刷新
            </button>
            <button type="button" className="button button-small" onClick={onClose}>
              关闭产物文件
            </button>
          </div>
        </header>
        <div className="artifact-body">
          <section className="artifact-list-pane" aria-label="产物文件列表区域">
            {listState.status === 'loading' ? (
              <p className="artifact-loading" role="status">
                正在加载产物文件…
              </p>
            ) : null}
            {listState.status === 'error' ? (
              <div className="artifact-error" role="alert">
                <p>{listState.message}</p>
                <p className="artifact-hint">点击上方「刷新」重试。</p>
              </div>
            ) : null}
            {listState.status === 'ready' && listState.artifacts.length === 0 ? (
              <p className="artifact-empty">还没有产物文件</p>
            ) : null}
            {listState.status === 'ready' && listState.artifacts.length > 0 ? (
              <ul className="artifact-list" aria-label="产物文件列表">
                {listState.artifacts.map((artifact) => {
                  const selected = previewArtifact?.fileName === artifact.fileName;
                  const kindLabel = ARTIFACT_KIND_LABELS[artifact.kind];
                  return (
                    <li key={artifact.fileName}>
                      <button
                        type="button"
                        className={`artifact-list-item${
                          selected ? ' artifact-list-item-selected' : ''
                        }`}
                        aria-pressed={selected}
                        aria-label={`${artifact.title}（${kindLabel}）`}
                        onClick={() => handleSelectArtifact(artifact)}
                      >
                        <span className="artifact-list-title">{artifact.title}</span>
                        <span className="artifact-list-meta">
                          <span className="artifact-kind-badge">{kindLabel}</span>
                          <span>{formatFileSize(artifact.sizeBytes)}</span>
                          <time dateTime={artifact.updatedAt}>
                            {formatUpdatedAt(artifact.updatedAt)}
                          </time>
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            ) : null}
          </section>
          <section className="artifact-preview-pane" aria-label="产物文件预览">
            {previewArtifact === null ? (
              <p className="artifact-preview-placeholder">选择左侧产物文件查看内容。</p>
            ) : (
              <>
                <div className="artifact-preview-header">
                  <div className="artifact-preview-heading">
                    <h3 className="artifact-preview-filename">{previewArtifact.fileName}</h3>
                    <p className="artifact-preview-meta">
                      {previewArtifact.title} · {ARTIFACT_KIND_LABELS[previewArtifact.kind]} ·{' '}
                      {formatFileSize(previewArtifact.sizeBytes)}
                    </p>
                  </div>
                  <div className="artifact-preview-actions">
                    <button
                      type="button"
                      className="button button-small"
                      onClick={() => void handleExport()}
                      disabled={actionsDisabled}
                    >
                      导出
                    </button>
                    <button
                      type="button"
                      className="button button-small"
                      onClick={() => void handleOpen()}
                      disabled={actionsDisabled}
                    >
                      打开
                    </button>
                  </div>
                </div>
                {actionStatus !== null ? (
                  <p
                    className={`artifact-action-status${
                      actionStatus.kind === 'error' ? ' artifact-action-error' : ''
                    }`}
                    role={actionStatus.kind === 'error' ? 'alert' : 'status'}
                  >
                    {actionStatus.message}
                  </p>
                ) : null}
                {previewLoading ? (
                  <p className="artifact-preview-loading" role="status">
                    正在读取产物文件…
                  </p>
                ) : null}
                {!previewLoading && previewError !== null ? (
                  <div className="artifact-preview-error" role="alert">
                    <p>{previewError}</p>
                  </div>
                ) : null}
                {!previewLoading && previewError === null && previewContent !== null ? (
                  <div className="artifact-preview-content">
                    <MarkdownErrorBoundary
                      key={`${previewArtifact.fileName}:${previewArtifact.kind}`}
                      fallbackMessage="产物渲染失败，请打开原文件查看"
                    >
                      {previewArtifact.kind === 'markdown' ? (
                        <div className="artifact-markdown">
                          <SafeMarkdown markdown={previewContent.content} drawings />
                        </div>
                      ) : (
                        <div className="artifact-drawing">
                          <DrawingView kind={previewArtifact.kind} source={previewContent.content} />
                        </div>
                      )}
                    </MarkdownErrorBoundary>
                  </div>
                ) : null}
              </>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}
