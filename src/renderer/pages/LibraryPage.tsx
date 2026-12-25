import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type DragEvent
} from 'react';
import {
  MODE_LABELS,
  selectedWorkspaceForMode,
  type Mode,
  type Snapshot,
  type Workspace
} from '../../shared/domain';
import {
  DIGEST_STATUS_LABELS,
  LIBRARY_ACCEPT_ATTRIBUTE,
  LIBRARY_FILE_TYPES,
  LIBRARY_FILE_TYPE_LABELS,
  matchesLibraryQuery,
  type LibraryEntry,
  type LibraryFileType,
  type LibraryImportFile,
  type LibrarySkippedFile,
  type LibrarySnapshot,
  type LibraryTypeFilter
} from '../../shared/library';
import {
  formatFileSize,
  formatLibrarySkippedSummary,
  LIBRARY_IMPORT_SKIP_REASONS,
  precheckLibraryImportFiles
} from '../../shared/library-limits';
import { ComingSoonPanel } from '../components/ComingSoonPanel';
import { DeleteLibraryEntryDialog } from '../components/DeleteLibraryEntryDialog';
import { InlineNameForm } from '../components/InlineNameForm';
import { LibraryDigestView } from '../components/LibraryDigestView';
import { LibraryIndexDialog } from '../components/LibraryIndexDialog';
import { LibrarySourcePreview } from '../components/LibrarySourcePreview';
import { PageShell } from '../components/PageShell';
import { collectDroppedFiles } from '../dropped-files';
import { getUserFacingErrorMessage } from '../error-message';
import { readFileBytes } from '../file-bytes';

type DetailTab = 'digest' | 'source';

const SCREENSHOT_EXT_BY_MIME: Record<string, string> = {
  'image/jpeg': '.jpg',
  'image/gif': '.gif',
  'image/webp': '.webp',
  'image/bmp': '.bmp',
  'image/svg+xml': '.svg'
};

const IMPORT_BUSY_NOTICE = '正在导入资料，请稍候再拖入或粘贴';
const DIGEST_POLL_WARNING = '刷新消化状态失败，将自动重试…';
const DIGEST_POLL_INITIAL_DELAY_MS = 300;
const DIGEST_POLL_MAX_DELAY_MS = 2000;
const DIGEST_POLL_BACKOFF_FACTOR = 2;

function pad2(value: number): string {
  return String(value).padStart(2, '0');
}

function formatScreenshotStamp(now: Date): string {
  return `${now.getFullYear()}${pad2(now.getMonth() + 1)}${pad2(now.getDate())}-${pad2(
    now.getHours()
  )}${pad2(now.getMinutes())}${pad2(now.getSeconds())}`;
}

function screenshotFileName(stamp: string, mimeType: string, index: number): string {
  const extension = SCREENSHOT_EXT_BY_MIME[mimeType.toLowerCase()] ?? '.png';
  const suffix = index > 0 ? `-${index + 1}` : '';
  return `粘贴截图-${stamp}${suffix}${extension}`;
}

export function LibraryPage({ snapshot }: { snapshot: Snapshot }): React.JSX.Element {
  const mode = snapshot.settings.activeMode;
  const workspace = selectedWorkspaceForMode(snapshot, mode);

  if (!workspace) {
    return (
      <PageShell title="资料库">
        <ComingSoonPanel
          icon="library"
          badge="工作区"
          title="请先选择或创建工作区"
          description="资料库归属于当前工作区。请在左侧选择或新建一个工作区后再打开资料库。"
        />
      </PageShell>
    );
  }

  return (
    <PageShell
      title="资料库"
      meta={
        <span className="context-line">
          当前工作区：{workspace.name}（{MODE_LABELS[mode]}）
        </span>
      }
    >
      <LibraryWorkspace key={`${mode}:${workspace.id}`} mode={mode} workspace={workspace} />
    </PageShell>
  );
}

function LibraryWorkspace({
  mode,
  workspace
}: {
  mode: Mode;
  workspace: Workspace;
}): React.JSX.Element {
  const [library, setLibrary] = useState<LibrarySnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detailTab, setDetailTab] = useState<DetailTab>('digest');
  const [searchQuery, setSearchQuery] = useState('');
  const [typeFilter, setTypeFilter] = useState<LibraryTypeFilter>('all');
  const [importing, setImporting] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [digestPollWarning, setDigestPollWarning] = useState<string | null>(null);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<LibraryEntry | null>(null);
  const [indexMarkdown, setIndexMarkdown] = useState<string | null>(null);
  const [retrying, setRetrying] = useState(false);
  const importingRef = useRef(false);
  const retryingRef = useRef(false);
  const indexRequestRef = useRef(0);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const folderInputRef = useRef<HTMLInputElement>(null);

  const clearBanners = useCallback((): void => {
    setNotice(null);
    setActionError(null);
  }, []);

  const showNotice = useCallback((message: string): void => {
    setNotice(message);
    setActionError(null);
  }, []);

  const showActionError = useCallback((message: string): void => {
    setActionError(message);
    setNotice(null);
  }, []);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setLoadError(null);
    window.workbench
      .getLibrary({ mode, workspaceId: workspace.id })
      .then((next) => {
        if (cancelled) return;
        setLibrary(next);
        setLoading(false);
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        setLoadError(getUserFacingErrorMessage(error, '载入资料库失败'));
        setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [mode, workspace.id, loadAttempt]);

  useEffect(() => {
    const input = folderInputRef.current;
    if (!input) return;
    input.setAttribute('webkitdirectory', '');
    input.setAttribute('directory', '');
  }, []);

  useEffect(() => {
    if (!library) return;
    setSelectedId((current) =>
      current && library.entries.some((entry) => entry.id === current)
        ? current
        : library.entries[0]?.id ?? null
    );
  }, [library]);

  const hasDigesting = library?.entries.some((entry) => entry.digest.status === 'digesting') ?? false;

  useEffect(() => {
    if (!hasDigesting) {
      setDigestPollWarning(null);
      return;
    }
    let cancelled = false;
    let timer: number | undefined;
    let delay = DIGEST_POLL_INITIAL_DELAY_MS;
    const tick = async (): Promise<void> => {
      try {
        const next = await window.workbench.getLibrary({ mode, workspaceId: workspace.id });
        if (cancelled) return;
        setLibrary(next);
        setDigestPollWarning(null);
        if (!next.entries.some((entry) => entry.digest.status === 'digesting')) return;
      } catch {
        // 保留上一次快照，提示用户并继续自动重试。
        if (cancelled) return;
        setDigestPollWarning(DIGEST_POLL_WARNING);
      }
      delay = Math.min(delay * DIGEST_POLL_BACKOFF_FACTOR, DIGEST_POLL_MAX_DELAY_MS);
      timer = window.setTimeout(() => void tick(), delay);
    };
    timer = window.setTimeout(() => void tick(), delay);
    return () => {
      cancelled = true;
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [hasDigesting, mode, workspace.id]);

  const importFiles = useCallback(
    async (
      files: File[],
      droppedSkipped: LibrarySkippedFile[] = []
    ): Promise<void> => {
      if (importingRef.current) {
        showNotice(IMPORT_BUSY_NOTICE);
        return;
      }
      if (files.length === 0) return;
      importingRef.current = true;
      setImporting(true);
      clearBanners();
      try {
        // 先按数量、单文件大小与整批总大小做预检，超限文件不读取字节。
        const precheck = precheckLibraryImportFiles(files);
        const payloads: LibraryImportFile[] = [];
        const skipped: LibrarySkippedFile[] = [...droppedSkipped, ...precheck.skipped];
        for (const file of precheck.accepted) {
          try {
            payloads.push({ name: file.name, bytes: await readFileBytes(file) });
          } catch {
            // 单个文件读取失败只跳过该文件，其余文件继续导入。
            skipped.push({ name: file.name, reason: LIBRARY_IMPORT_SKIP_REASONS.unreadableFile });
          }
        }

        let importedIds: string[] = [];
        if (payloads.length > 0) {
          const result = await window.workbench.importLibraryFiles({
            mode,
            workspaceId: workspace.id,
            files: payloads
          });
          setLibrary(result.snapshot);
          setLoadError(null);
          importedIds = result.importedIds;
          skipped.push(...result.skipped);
        }

        const parts: string[] = [];
        if (importedIds.length > 0) {
          parts.push(`已导入 ${importedIds.length} 份资料`);
        }
        if (skipped.length > 0) {
          parts.push(formatLibrarySkippedSummary(skipped));
        }
        if (parts.length > 0) showNotice(parts.join('；'));
        if (importedIds.length > 0) {
          setSelectedId(importedIds[0]!);
          setDetailTab('digest');
        }
      } catch (error) {
        showActionError(getUserFacingErrorMessage(error, '导入资料失败'));
      } finally {
        importingRef.current = false;
        setImporting(false);
      }
    },
    [clearBanners, mode, showActionError, showNotice, workspace.id]
  );

  useEffect(() => {
    const handlePaste = (event: ClipboardEvent): void => {
      const data = event.clipboardData;
      if (!data) return;
      const target = event.target;
      const editable =
        target instanceof HTMLElement &&
        target.closest('input, textarea, [contenteditable="true"]') !== null;
      if (editable) {
        const types = Array.from(data.types ?? []);
        if (types.includes('text/plain')) return;
      }
      const files = Array.from(data.files ?? []);
      if (files.length === 0 && data.items) {
        for (const item of Array.from(data.items)) {
          if (item.kind !== 'file') continue;
          const file = item.getAsFile();
          if (file) files.push(file);
        }
      }
      const images = files.filter((file) => file.type.startsWith('image/'));
      if (images.length === 0) return;
      event.preventDefault();
      const stamp = formatScreenshotStamp(new Date());
      const renamed = images.map(
        (file, index) =>
          new File([file], screenshotFileName(stamp, file.type, index), {
            type: file.type || 'image/png'
          })
      );
      void importFiles(renamed);
    };
    window.addEventListener('paste', handlePaste);
    return () => window.removeEventListener('paste', handlePaste);
  }, [importFiles]);

  const handleFileInput = (event: ChangeEvent<HTMLInputElement>): void => {
    const files = Array.from(event.target.files ?? []);
    event.target.value = '';
    void importFiles(files);
  };

  const handleDragOver = (event: DragEvent<HTMLDivElement>): void => {
    const transfer = event.dataTransfer;
    if (!transfer) return;
    const types = Array.from(transfer.types ?? []);
    if (types.length > 0 && !types.includes('Files')) return;
    event.preventDefault();
    transfer.dropEffect = 'copy';
    setDragging(true);
  };

  const handleDragLeave = (event: DragEvent<HTMLDivElement>): void => {
    const related = event.relatedTarget as Node | null;
    if (related && event.currentTarget.contains(related)) return;
    setDragging(false);
  };

  const handleDrop = (event: DragEvent<HTMLDivElement>): void => {
    event.preventDefault();
    setDragging(false);
    const transfer = event.dataTransfer;
    if (!transfer) return;
    if (importingRef.current) {
      showNotice(IMPORT_BUSY_NOTICE);
      return;
    }
    void (async () => {
      const { files, skipped } = await collectDroppedFiles(transfer);
      if (importingRef.current) {
        showNotice(IMPORT_BUSY_NOTICE);
        return;
      }
      if (files.length === 0) {
        showNotice(skipped.length > 0 ? formatLibrarySkippedSummary(skipped) : '没有可导入的文件');
        return;
      }
      await importFiles(files, skipped);
    })();
  };

  const handleOpenIndex = async (): Promise<void> => {
    setRenamingId(null);
    setDeleteTarget(null);
    clearBanners();
    const requestId = indexRequestRef.current + 1;
    indexRequestRef.current = requestId;
    try {
      const content = await window.workbench.readLibraryIndex({
        mode,
        workspaceId: workspace.id
      });
      if (indexRequestRef.current !== requestId) return;
      setActionError(null);
      setIndexMarkdown(content.markdown);
    } catch (error) {
      if (indexRequestRef.current !== requestId) return;
      showActionError(getUserFacingErrorMessage(error, '无法读取索引文件'));
    }
  };

  const handleOpenRename = (entryId: string): void => {
    indexRequestRef.current += 1;
    setIndexMarkdown(null);
    setRenamingId(entryId);
  };

  const handleOpenDelete = (entry: LibraryEntry): void => {
    indexRequestRef.current += 1;
    setIndexMarkdown(null);
    setDeleteTarget(entry);
  };

  const handleOpenSource = async (entry: LibraryEntry): Promise<void> => {
    clearBanners();
    try {
      await window.workbench.openLibrarySource({
        mode,
        workspaceId: workspace.id,
        entryId: entry.id
      });
      setActionError(null);
    } catch (error) {
      showActionError(getUserFacingErrorMessage(error, '无法用系统默认应用打开该文件'));
    }
  };

  const handleRevealSource = async (entry: LibraryEntry): Promise<void> => {
    clearBanners();
    try {
      await window.workbench.revealLibrarySource({
        mode,
        workspaceId: workspace.id,
        entryId: entry.id
      });
      setActionError(null);
    } catch (error) {
      showActionError(getUserFacingErrorMessage(error, '无法在资源管理器中定位源文件'));
    }
  };

  const handleRetry = async (entry: LibraryEntry): Promise<void> => {
    if (retryingRef.current) return;
    retryingRef.current = true;
    setRetrying(true);
    clearBanners();
    try {
      const next = await window.workbench.retryLibraryDigest({
        mode,
        workspaceId: workspace.id,
        entryId: entry.id
      });
      setLibrary(next);
      showNotice(`已重新开始消化「${entry.title}」`);
    } catch (error) {
      showActionError(getUserFacingErrorMessage(error, '重新消化失败'));
    } finally {
      retryingRef.current = false;
      setRetrying(false);
    }
  };

  const handleRename = async (entry: LibraryEntry, title: string): Promise<void> => {
    clearBanners();
    try {
      const next = await window.workbench.renameLibraryEntry({
        mode,
        workspaceId: workspace.id,
        entryId: entry.id,
        title
      });
      setLibrary(next);
      setActionError(null);
      setRenamingId(null);
    } catch (error) {
      // 重命名错误由内联表单就地展示，同时清除页面级提示避免过期横幅残留。
      setNotice(null);
      throw error;
    }
  };

  const handleDelete = async (entry: LibraryEntry): Promise<void> => {
    clearBanners();
    try {
      const next = await window.workbench.deleteLibraryEntry({
        mode,
        workspaceId: workspace.id,
        entryId: entry.id
      });
      setLibrary(next);
      setRenamingId(null);
      setDeleteTarget(null);
      showNotice(`已删除「${entry.title}」，对应消化产物与索引条目已清理`);
    } catch (error) {
      // 删除错误由确认对话框就地展示，同时清除页面级提示避免过期横幅残留。
      setNotice(null);
      throw error;
    }
  };

  const visibleEntries = useMemo(
    () => (library?.entries ?? []).filter((entry) => matchesLibraryQuery(entry, searchQuery, typeFilter)),
    [library, searchQuery, typeFilter]
  );

  const selectedEntry = library?.entries.find((entry) => entry.id === selectedId) ?? null;
  const showList = library !== null && loadError === null;
  const currentLibrary = showList ? library : null;

  return (
    <>
      <div
        className="library-workbench"
        aria-busy={loading && library === null}
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        onDrop={handleDrop}
      >
        <div className="library-toolbar" role="toolbar" aria-label="资料库工具条">
          <div className="library-toolbar-group">
            <button
              type="button"
              className="button button-primary"
              onClick={() => fileInputRef.current?.click()}
              disabled={importing}
            >
              {importing ? '正在导入…' : '导入文件'}
            </button>
            <button
              type="button"
              className="button"
              onClick={() => folderInputRef.current?.click()}
              disabled={importing}
            >
              导入文件夹
            </button>
            <input
              ref={fileInputRef}
              type="file"
              multiple
              accept={LIBRARY_ACCEPT_ATTRIBUTE}
              className="library-file-input"
              aria-label="选择文件导入"
              tabIndex={-1}
              onChange={handleFileInput}
            />
            <input
              ref={folderInputRef}
              type="file"
              multiple
              className="library-file-input"
              aria-label="选择文件夹导入"
              tabIndex={-1}
              onChange={handleFileInput}
            />
          </div>
          <div className="library-toolbar-group library-toolbar-filters">
            <input
              type="search"
              className="text-input library-search"
              aria-label="搜索资料"
              placeholder="按名称搜索资料"
              value={searchQuery}
              onChange={(event) => setSearchQuery(event.target.value)}
            />
            <select
              className="text-input library-type-filter"
              aria-label="按类型筛选"
              value={typeFilter}
              onChange={(event) => setTypeFilter(event.target.value as LibraryTypeFilter)}
            >
              <option value="all">全部类型</option>
              {LIBRARY_FILE_TYPES.map((type: LibraryFileType) => (
                <option key={type} value={type}>
                  {LIBRARY_FILE_TYPE_LABELS[type]}
                </option>
              ))}
            </select>
            <button type="button" className="button" onClick={() => void handleOpenIndex()}>
              索引文件
            </button>
          </div>
        </div>
        <p className="library-import-hint">
          支持 PDF、TXT、MD、图片、PPTX、音频、视频；可多选、拖入文件或文件夹，也可直接粘贴截图。
        </p>
        {notice ? (
          <p className="library-notice" role="status">
            {notice}
          </p>
        ) : null}
        {actionError ? (
          <p className="form-error library-action-error" role="alert">
            {actionError}
          </p>
        ) : null}
        {digestPollWarning ? (
          <p className="form-error library-action-error" role="status">
            {digestPollWarning}
          </p>
        ) : null}

        <div className="library-body">
          <section className="library-list-pane" aria-label="资料列表区域">
            <h2 className="library-pane-title">资料</h2>
            {loading && library === null ? (
              <p className="library-preview-hint">正在载入资料库…</p>
            ) : null}
            {loadError ? (
              <div className="library-load-error" role="alert">
                <p>{loadError}</p>
                <button
                  type="button"
                  className="button button-small"
                  onClick={() => setLoadAttempt((value) => value + 1)}
                >
                  重试
                </button>
              </div>
            ) : null}
            {currentLibrary ? (
              currentLibrary.entries.length === 0 ? (
                <div className="library-empty">
                  <p className="library-empty-title">资料库还是空的</p>
                  <p className="library-empty-hint">
                    点击「导入文件」或「导入文件夹」，也可以把文件拖到这里，或直接粘贴截图。
                  </p>
                </div>
              ) : visibleEntries.length === 0 ? (
                <p className="library-preview-hint">没有符合条件的资料。</p>
              ) : (
                <ul className="library-list" aria-label="资料列表">
                  {visibleEntries.map((entry) => {
                    const selected = entry.id === selectedId;
                    return (
                      <li key={entry.id}>
                        <button
                          type="button"
                          className={`library-entry${selected ? ' library-entry-selected' : ''}`}
                          aria-pressed={selected}
                          aria-label={`${entry.title}（${LIBRARY_FILE_TYPE_LABELS[entry.type]}，${
                            DIGEST_STATUS_LABELS[entry.digest.status]
                          }）`}
                          onClick={() => {
                            setSelectedId(entry.id);
                            setRenamingId(null);
                          }}
                        >
                          <span className="library-entry-head">
                            <span className="library-entry-title">{entry.title}</span>
                            <span className="library-type-badge">
                              {LIBRARY_FILE_TYPE_LABELS[entry.type]}
                            </span>
                          </span>
                          <span className="library-entry-meta">
                            <span className={`library-status library-status-${entry.digest.status}`}>
                              {DIGEST_STATUS_LABELS[entry.digest.status]}
                            </span>
                            <span>{entry.importedAt.slice(0, 10)}</span>
                            <span>{formatFileSize(entry.size)}</span>
                          </span>
                          {entry.digest.summary ? (
                            <span className="library-entry-summary">{entry.digest.summary}</span>
                          ) : null}
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )
            ) : null}
          </section>

          <section className="library-detail-pane" aria-label="资料详情">
            {selectedEntry ? (
              <>
                <div className="library-detail-header">
                  <div className="library-detail-heading">
                    <h2 className="library-detail-title">{selectedEntry.title}</h2>
                    <p className="library-detail-meta">
                      {selectedEntry.fileName} · {LIBRARY_FILE_TYPE_LABELS[selectedEntry.type]} ·{' '}
                      {formatFileSize(selectedEntry.size)} · 导入于{' '}
                      {selectedEntry.importedAt.slice(0, 10)}
                    </p>
                    <p className="library-detail-digest-line">
                      <span
                        className={`library-status library-status-${selectedEntry.digest.status}`}
                      >
                        {DIGEST_STATUS_LABELS[selectedEntry.digest.status]}
                      </span>
                      {selectedEntry.digest.status === 'failed' && selectedEntry.digest.error ? (
                        <span className="library-detail-error">
                          ：{selectedEntry.digest.error}
                        </span>
                      ) : null}
                    </p>
                  </div>
                  <div className="library-detail-actions">
                    <button
                      type="button"
                      className="button button-small"
                      onClick={() => void handleOpenSource(selectedEntry)}
                    >
                      用系统默认应用打开
                    </button>
                    <button
                      type="button"
                      className="button button-small"
                      onClick={() => void handleRevealSource(selectedEntry)}
                    >
                      在资源管理器中定位
                    </button>
                    <button
                      type="button"
                      className="button button-small"
                      onClick={() => handleOpenRename(selectedEntry.id)}
                      disabled={renamingId === selectedEntry.id}
                    >
                      重命名
                    </button>
                    <button
                      type="button"
                      className="button button-small"
                      onClick={() => void handleRetry(selectedEntry)}
                      disabled={selectedEntry.digest.status === 'digesting' || retrying}
                    >
                      重新消化
                    </button>
                    <button
                      type="button"
                      className="button button-danger button-small"
                      onClick={() => handleOpenDelete(selectedEntry)}
                    >
                      删除
                    </button>
                  </div>
                </div>

                {renamingId === selectedEntry.id ? (
                  <InlineNameForm
                    key={selectedEntry.id}
                    inputLabel="重命名资料"
                    initialValue={selectedEntry.title}
                    submitLabel="保存"
                    row
                    onCancel={() => setRenamingId(null)}
                    onSubmit={(value) => handleRename(selectedEntry, value)}
                  />
                ) : null}

                <div className="library-tabs" role="tablist" aria-label="资料详情视图">
                  <button
                    type="button"
                    role="tab"
                    id="library-tab-digest"
                    aria-selected={detailTab === 'digest'}
                    aria-controls="library-tabpanel"
                    className={`library-tab${detailTab === 'digest' ? ' library-tab-active' : ''}`}
                    onClick={() => setDetailTab('digest')}
                  >
                    消化产物
                  </button>
                  <button
                    type="button"
                    role="tab"
                    id="library-tab-source"
                    aria-selected={detailTab === 'source'}
                    aria-controls="library-tabpanel"
                    className={`library-tab${detailTab === 'source' ? ' library-tab-active' : ''}`}
                    onClick={() => setDetailTab('source')}
                  >
                    源文件预览
                  </button>
                </div>
                <div
                  className="library-tab-panel"
                  id="library-tabpanel"
                  role="tabpanel"
                  aria-labelledby={
                    detailTab === 'digest' ? 'library-tab-digest' : 'library-tab-source'
                  }
                >
                  {detailTab === 'digest' ? (
                    <LibraryDigestView
                      entry={selectedEntry}
                      mode={mode}
                      workspaceId={workspace.id}
                    />
                  ) : (
                    <LibrarySourcePreview
                      key={`${selectedEntry.id}:${selectedEntry.fileName}`}
                      entry={selectedEntry}
                      mode={mode}
                      workspaceId={workspace.id}
                    />
                  )}
                </div>
              </>
            ) : (
              <p className="library-preview-hint">
                {currentLibrary && currentLibrary.entries.length === 0
                  ? '导入资料后可在这里查看消化产物与源文件预览。'
                  : '从左侧选择一份资料，查看消化产物或源文件预览。'}
              </p>
            )}
          </section>
        </div>

        {dragging ? (
          <div className="library-drop-overlay" aria-hidden="true">
            <p>松开鼠标，导入文件或文件夹</p>
          </div>
        ) : null}
      </div>

      {indexMarkdown !== null ? (
        <LibraryIndexDialog markdown={indexMarkdown} onClose={() => setIndexMarkdown(null)} />
      ) : null}
      {deleteTarget ? (
        <DeleteLibraryEntryDialog
          entry={deleteTarget}
          onCancel={() => setDeleteTarget(null)}
          onDelete={handleDelete}
        />
      ) : null}
    </>
  );
}
