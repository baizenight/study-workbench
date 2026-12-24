import { useEffect, useRef, useState } from 'react';
import type { Mode } from '../../shared/domain';
import {
  WORKSPACE_FILE_GROUPS,
  type WorkspaceFileGroup,
  type WorkspaceFileKind,
  type WorkspaceFilesSnapshot
} from '../../shared/workspace-files';
import { getUserFacingErrorMessage } from '../error-message';
import { Icon, type IconName } from './Icon';
import { WorkspaceFilePreview } from './WorkspaceFilePreview';

interface WorkspaceFilesSidebarProps {
  mode: Mode;
  workspaceId: string;
  onEditMarkdown?: (path: string) => void;
  onCreateMarkdown?: () => void;
}

const GROUP_LABELS: Record<WorkspaceFileGroup, string> = {
  dossier: '学习档案',
  artifact: '产物文件',
  'library-source': '资料库资料',
  'library-digest': '消化产物',
  'library-index': '资料库索引'
};

function entrySignature(entry: WorkspaceFilesSnapshot['files'][number]): string {
  return [entry.path, entry.name, entry.size, entry.modifiedAt, entry.kind, entry.group].join('|');
}

const KIND_ICONS: Record<WorkspaceFileKind, IconName> = {
  image: 'sparkle',
  markdown: 'library',
  html: 'panel-right',
  pdf: 'library',
  audio: 'waveform',
  video: 'play',
  text: 'sliders',
  unsupported: 'folder'
};

export function WorkspaceFilesSidebar({
  mode,
  workspaceId,
  onEditMarkdown,
  onCreateMarkdown
}: WorkspaceFilesSidebarProps): React.JSX.Element {
  const [snapshot, setSnapshot] = useState<WorkspaceFilesSnapshot | null>(null);
  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const [refreshToken, setRefreshToken] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [reloadToken, setReloadToken] = useState(0);
  const [refreshing, setRefreshing] = useState(false);
  const refreshSeqRef = useRef(0);
  const snapshotRef = useRef<WorkspaceFilesSnapshot | null>(null);
  const selectedPathRef = useRef<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    let hasSnapshot = false;
    refreshSeqRef.current += 1;

    snapshotRef.current = null;
    selectedPathRef.current = null;
    setSnapshot(null);
    setSelectedPath(null);
    setError(null);
    setLoading(true);
    setRefreshing(false);

    const applySnapshot = (next: WorkspaceFilesSnapshot, bumpRefresh: boolean): void => {
      const previousSnapshot = snapshotRef.current;
      const previousPath = selectedPathRef.current;
      const previousSelected =
        previousSnapshot && previousPath
          ? previousSnapshot.files.find((file) => file.path === previousPath) ?? null
          : null;
      const nextPath =
        previousPath !== null && next.files.some((file) => file.path === previousPath)
          ? previousPath
          : next.files[0]?.path ?? null;
      const nextSelected =
        nextPath !== null ? next.files.find((file) => file.path === nextPath) ?? null : null;
      const selectedChanged =
        previousSelected === null ||
        nextSelected === null ||
        entrySignature(previousSelected) !== entrySignature(nextSelected);

      hasSnapshot = true;
      snapshotRef.current = next;
      selectedPathRef.current = nextPath;
      setSnapshot(next);
      setSelectedPath(nextPath);
      if (bumpRefresh && selectedChanged) setRefreshToken((value) => value + 1);
      setError(null);
      setLoading(false);
    };

    const workbench = window.workbench;
    if (
      !workbench ||
      typeof workbench.onWorkspaceFilesChanged !== 'function' ||
      typeof workbench.watchWorkspaceFiles !== 'function'
    ) {
      setLoading(false);
      setError('当前环境无法加载工作区文件。');
      return () => {
        cancelled = true;
      };
    }

    // 先订阅再 watch，避免 watch 返回与首次变更事件之间丢失更新。
    const unsubscribe = workbench.onWorkspaceFilesChanged((event) => {
      if (cancelled) return;
      if (event.mode !== mode || event.workspaceId !== workspaceId) return;
      if (event.snapshot.mode !== mode || event.snapshot.workspaceId !== workspaceId) return;
      refreshSeqRef.current += 1;
      setRefreshing(false);
      applySnapshot(event.snapshot, true);
    });

    workbench
      .watchWorkspaceFiles({ mode, workspaceId })
      .then((next) => {
        if (cancelled || hasSnapshot) return;
        if (next.mode !== mode || next.workspaceId !== workspaceId) return;
        applySnapshot(next, false);
      })
      .catch((watchError: unknown) => {
        if (cancelled) return;
        setError(getUserFacingErrorMessage(watchError, '无法监听工作区文件'));
        setLoading(false);
      });

    return () => {
      cancelled = true;
      refreshSeqRef.current += 1;
      if (typeof unsubscribe === 'function') unsubscribe();
      try {
        void workbench.unwatchWorkspaceFiles({ mode, workspaceId }).catch(() => undefined);
      } catch {
        // 清理阶段忽略测试替身未返回 Promise 等非致命错误。
      }
    };
  }, [mode, workspaceId, reloadToken]);

  const snapshotMatchesScope =
    snapshot !== null && snapshot.mode === mode && snapshot.workspaceId === workspaceId;
  const activeSnapshot = snapshotMatchesScope ? snapshot : null;
  const scopeSwitching = snapshot !== null && !snapshotMatchesScope;
  const files = activeSnapshot?.files ?? [];

  const groupedFiles = WORKSPACE_FILE_GROUPS.map((group) => ({
    group,
    label: GROUP_LABELS[group],
    files: files.filter((file) => file.group === group)
  })).filter((section) => section.files.length > 0);

  const selected =
    selectedPath === null
      ? null
      : files.find((file) => file.path === selectedPath) ?? null;

  const handleRetry = (): void => {
    setLoading(true);
    setError(null);
    setReloadToken((value) => value + 1);
  };

  const handleRefresh = (): void => {
    const workbench = window.workbench;
    if (!workbench || typeof workbench.getWorkspaceFiles !== 'function') {
      setError('当前环境无法刷新工作区文件。');
      return;
    }
    const requestSeq = refreshSeqRef.current + 1;
    refreshSeqRef.current = requestSeq;
    setRefreshing(true);
    workbench
      .getWorkspaceFiles({ mode, workspaceId })
      .then((next) => {
        if (refreshSeqRef.current !== requestSeq) {
          setRefreshing(false);
          return;
        }
        if (next.mode !== mode || next.workspaceId !== workspaceId) {
          setRefreshing(false);
          return;
        }
        const nextPath =
          selectedPathRef.current !== null &&
          next.files.some((file) => file.path === selectedPathRef.current)
            ? selectedPathRef.current
            : next.files[0]?.path ?? null;
        snapshotRef.current = next;
        selectedPathRef.current = nextPath;
        setSnapshot(next);
        setSelectedPath(nextPath);
        setRefreshToken((value) => value + 1);
        setError(null);
        setRefreshing(false);
      })
      .catch((refreshError: unknown) => {
        if (refreshSeqRef.current !== requestSeq) {
          setRefreshing(false);
          return;
        }
        setError(getUserFacingErrorMessage(refreshError, '无法刷新工作区文件'));
        setRefreshing(false);
      });
  };

  const showInitialLoading = (activeSnapshot === null && loading) || scopeSwitching;
  const showInitialError = activeSnapshot === null && !showInitialLoading && error !== null;

  return (
    <div className="workspace-files-sidebar">
      <header className="workspace-files-header">
        <div className="workspace-files-heading">
          <h2 className="workspace-files-title">工作区文件</h2>
          <span className="workspace-files-live">
            <span className="workspace-files-live-dot" aria-hidden="true" />
            实时刷新
          </span>
        </div>
        <div className="workspace-files-header-actions">
          {onCreateMarkdown ? (
            <button
              type="button"
              className="icon-button workspace-files-new"
              aria-label="新建 Markdown 文件"
              title="新建 Markdown 文件"
              onClick={onCreateMarkdown}
              disabled={scopeSwitching}
            >
              <Icon name="plus" size={16} />
            </button>
          ) : null}
          <button
            type="button"
            className="icon-button workspace-files-refresh"
            aria-label="刷新工作区文件"
            title="刷新工作区文件"
            onClick={handleRefresh}
            disabled={loading || refreshing || scopeSwitching}
          >
            <Icon name="refresh" size={16} />
          </button>
        </div>
      </header>

      {showInitialLoading ? (
        <p className="workspace-files-hint" role="status">
          正在载入工作区文件…
        </p>
      ) : null}

      {showInitialError ? (
        <div className="workspace-files-error" role="alert">
          <p>{error}</p>
          <button type="button" className="button button-small" onClick={handleRetry}>
            重试
          </button>
        </div>
      ) : null}

      {activeSnapshot !== null ? (
        <div className="workspace-files-body">
          {error ? (
            <div className="workspace-files-error" role="alert">
              <p>{error}</p>
              <button type="button" className="button button-small" onClick={handleRetry}>
                重试
              </button>
            </div>
          ) : null}

          {files.length === 0 ? (
            <p className="workspace-files-empty">当前工作区暂无可预览文件</p>
          ) : (
            <div className="workspace-files-list" aria-busy={refreshing || undefined}>
              {groupedFiles.map((section) => (
                <div key={section.group} className="workspace-files-group">
                  <h3 className="workspace-files-group-title">{section.label}</h3>
                  <ul className="workspace-files-group-list">
                    {section.files.map((file) => {
                      const isSelected = file.path === selectedPath;
                      return (
                        <li key={file.path}>
                          <button
                            type="button"
                            className={`workspace-files-item${
                              isSelected ? ' workspace-files-item-selected' : ''
                            }`}
                            title={file.path}
                            aria-current={isSelected ? 'true' : undefined}
                            onClick={() => {
                              selectedPathRef.current = file.path;
                              setSelectedPath(file.path);
                            }}
                          >
                            <Icon
                              name={KIND_ICONS[file.kind]}
                              size={15}
                              className="workspace-files-item-icon"
                            />
                            <span className="workspace-files-item-name">{file.name}</span>
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                </div>
              ))}
            </div>
          )}

          <div className="workspace-files-preview">
            {selected ? (
              <WorkspaceFilePreview
                key={`${mode}:${workspaceId}:${selected.path}`}
                mode={mode}
                workspaceId={workspaceId}
                entry={selected}
                refreshToken={refreshToken}
                onEdit={
                  onEditMarkdown &&
                  selected.kind === 'markdown' &&
                  (selected.group === 'dossier' || selected.group === 'artifact')
                    ? () => onEditMarkdown(selected.path)
                    : undefined
                }
              />
            ) : (
              <p className="workspace-files-hint">选择一个文件查看预览</p>
            )}
          </div>
        </div>
      ) : null}
    </div>
  );
}
