import { useCallback, useEffect, useId, useMemo, useState } from 'react';
import {
  DOSSIER_REFERENCE_ID,
  DOSSIER_REFERENCE_TITLE,
  type ChatReference
} from '../../shared/chat';
import { DIGEST_STATUS_LABELS, LIBRARY_FILE_TYPE_LABELS, type LibraryEntry } from '../../shared/library';
import { parseDigestSegments, type DigestSegment } from '../../shared/reference-segments';
import { getUserFacingErrorMessage } from '../error-message';
import { Icon } from '../components/Icon';
import { useChat } from './ChatProvider';

interface LibraryReferenceSelectorProps {
  disabled?: boolean;
}

type LoadState = 'idle' | 'loading' | 'ready' | 'error';

const DOSSIER_SELECTION = `dossier:${DOSSIER_REFERENCE_ID}`;

export function LibraryReferenceSelector({
  disabled = false
}: LibraryReferenceSelectorProps): React.JSX.Element {
  const { scope, addReference } = useChat();
  const [open, setOpen] = useState(false);
  const [state, setState] = useState<LoadState>('idle');
  const [entries, setEntries] = useState<LibraryEntry[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [selectedEntryId, setSelectedEntryId] = useState<string | null>(null);
  const [segments, setSegments] = useState<DigestSegment[] | null>(null);
  const [segmentState, setSegmentState] = useState<LoadState>('idle');
  const [segmentError, setSegmentError] = useState<string | null>(null);
  const titleId = useId();
  const scopeKey = scope ? `${scope.mode}:${scope.workspaceId}` : '';

  useEffect(() => {
    setOpen(false);
    setSelectedEntryId(null);
    setSegments(null);
  }, [scopeKey]);

  const loadEntries = useCallback(async (): Promise<void> => {
    if (!scope) return;
    setState('loading');
    setError(null);
    try {
      if (typeof window.workbench.getLibrary !== 'function') {
        throw new Error('当前版本暂不支持读取资料库');
      }
      const snapshot = await window.workbench.getLibrary(scope);
      setEntries(snapshot.entries);
      setState('ready');
    } catch (loadError) {
      setEntries([]);
      setError(getUserFacingErrorMessage(loadError, '无法读取资料库'));
      setState('error');
    }
  }, [scope]);

  useEffect(() => {
    if (!open) return;
    void loadEntries();
  }, [open, loadEntries]);

  const selectedIsDossier = selectedEntryId === DOSSIER_SELECTION;

  useEffect(() => {
    setSegments(null);
    setSegmentError(null);
    if (!open || !scope || selectedEntryId === null) {
      setSegmentState('idle');
      return;
    }
    const entry = selectedIsDossier
      ? null
      : entries.find((item) => item.id === selectedEntryId);
    if (!selectedIsDossier && (!entry || entry.digest.status !== 'done')) {
      setSegmentState('idle');
      return;
    }
    let cancelled = false;
    setSegmentState('loading');
    const readMarkdown = (): Promise<string> => {
      if (selectedIsDossier) {
        if (typeof window.workbench.readMarkdownFile !== 'function') {
          return Promise.reject(new Error('当前版本暂不支持读取学习档案'));
        }
        return window.workbench
          .readMarkdownFile({ ...scope, path: '学习档案.md' })
          .then((file) => file.content);
      }
      return window.workbench
        .readLibraryDigest({ ...scope, entryId: entry!.id })
        .then((content) => content.markdown);
    };
    readMarkdown()
      .then((markdown) => {
        if (cancelled) return;
        setSegments(parseDigestSegments(markdown));
        setSegmentState('ready');
      })
      .catch((readError: unknown) => {
        if (cancelled) return;
        setSegments(null);
        setSegmentError(
          getUserFacingErrorMessage(
            readError,
            selectedIsDossier ? '无法读取学习档案' : '无法读取消化产物'
          )
        );
        setSegmentState('error');
      });
    return () => {
      cancelled = true;
    };
  }, [open, scope, selectedEntryId, selectedIsDossier, entries]);

  const close = useCallback(() => setOpen(false), []);
  const selectedEntry = useMemo(
    () => entries.find((entry) => entry.id === selectedEntryId) ?? null,
    [entries, selectedEntryId]
  );

  const choose = (entry: LibraryEntry, locator?: string): void => {
    const reference: ChatReference =
      locator === undefined ? { entryId: entry.id } : { entryId: entry.id, locator };
    addReference(reference, entry.title);
  };

  const chooseDossier = (locator?: string): void => {
    addReference(
      {
        kind: 'dossier',
        entryId: DOSSIER_REFERENCE_ID,
        ...(locator === undefined ? {} : { locator })
      },
      DOSSIER_REFERENCE_TITLE
    );
  };

  return (
    <>
      <button
        type="button"
        className="chat-tool-button"
        aria-label="引用资料"
        title="引用资料"
        disabled={disabled}
        onClick={() => setOpen(true)}
      >
        <Icon name="library" size={15} />
      </button>
      {open ? (
        <div
          className="modal-backdrop"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) close();
          }}
        >
          <div
            className="modal chat-reference-dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby={titleId}
          >
            <h2 id={titleId} className="modal-title">
              引用资料
            </h2>
            <p className="library-preview-hint">
              选择资料或指定段落；资料内容只会在发送该轮进入上下文。
            </p>
            {state === 'loading' ? (
              <p className="library-preview-hint">正在载入资料库…</p>
            ) : state === 'error' ? (
              <div className="chat-reference-error">
                <p className="library-preview-hint">{error}</p>
                <button
                  type="button"
                  className="button button-ghost"
                  onClick={() => {
                    void loadEntries();
                  }}
                >
                  重新载入
                </button>
              </div>
            ) : (
              <div className="chat-reference-picker">
                <ul className="chat-reference-list">
                  <li>
                    <button
                      type="button"
                      className={`chat-reference-entry${selectedIsDossier ? ' is-selected' : ''}`}
                      aria-label={`选择资料 ${DOSSIER_REFERENCE_TITLE}`}
                      onClick={() => setSelectedEntryId(DOSSIER_SELECTION)}
                    >
                      <span className="chat-reference-entry-title">
                        {DOSSIER_REFERENCE_TITLE}
                      </span>
                      <span className="chat-reference-entry-meta">当前工作区 · 学习档案</span>
                    </button>
                  </li>
                  {entries.map((entry) => (
                    <li key={entry.id}>
                      <button
                        type="button"
                        className={`chat-reference-entry${entry.id === selectedEntryId ? ' is-selected' : ''}`}
                        aria-label={`选择资料 ${entry.title}`}
                        disabled={entry.digest.status !== 'done'}
                        onClick={() => setSelectedEntryId(entry.id)}
                      >
                        <span className="chat-reference-entry-title">{entry.title}</span>
                        <span className="chat-reference-entry-meta">
                          {LIBRARY_FILE_TYPE_LABELS[entry.type]} ·{' '}
                          {DIGEST_STATUS_LABELS[entry.digest.status]}
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
                {entries.length === 0 && !selectedIsDossier ? (
                  <p className="library-preview-hint">
                    资料库为空，请先在「资料库」导入资料，或引用学习档案。
                  </p>
                ) : null}
                {selectedEntry || selectedIsDossier ? (
                  <div className="chat-reference-detail">
                    <div className="chat-reference-detail-head">
                      <strong>
                        《{selectedIsDossier ? DOSSIER_REFERENCE_TITLE : selectedEntry!.title}》
                      </strong>
                      <button
                        type="button"
                        className="button button-ghost"
                        onClick={() =>
                          selectedIsDossier ? chooseDossier() : choose(selectedEntry!)
                        }
                      >
                        {selectedIsDossier ? '引用整份学习档案' : '引用整份资料'}
                      </button>
                    </div>
                    {segmentState === 'loading' ? (
                      <p className="library-preview-hint">
                        {selectedIsDossier ? '正在读取学习档案…' : '正在读取消化产物…'}
                      </p>
                    ) : segmentState === 'error' ? (
                      <p className="library-preview-hint">{segmentError}</p>
                    ) : segments && segments.length > 0 ? (
                      <ul className="chat-reference-segments">
                        {segments.map((segment) => {
                          const label = selectedIsDossier
                            ? DOSSIER_REFERENCE_TITLE
                            : selectedEntry!.title;
                          return (
                            <li key={segment.locator}>
                              <button
                                type="button"
                                className="chat-reference-segment"
                                aria-label={`引用 ${label} ${segment.locator}`}
                                onClick={() =>
                                  selectedIsDossier
                                    ? chooseDossier(segment.locator)
                                    : choose(selectedEntry!, segment.locator)
                                }
                              >
                                <span className="chat-reference-segment-locator">
                                  {segment.locator}
                                </span>
                                <span className="chat-reference-segment-text">
                                  {segment.text.replace(/\s+/g, ' ').slice(0, 72)}
                                  {segment.text.length > 72 ? '…' : ''}
                                </span>
                              </button>
                            </li>
                          );
                        })}
                      </ul>
                    ) : segmentState === 'ready' ? (
                      <p className="library-preview-hint">暂无可定位的段落。</p>
                    ) : null}
                  </div>
                ) : null}
              </div>
            )}
            <div className="modal-actions">
              <button type="button" className="button button-ghost" onClick={close}>
                关闭
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </>
  );
}

export function PendingReferenceChips(): React.JSX.Element | null {
  const { pendingReferences, referenceLabels, removeReference } = useChat();
  if (pendingReferences.length === 0) return null;
  return (
    <div className="chat-reference-chips" aria-label="已引用资料">
      {pendingReferences.map((reference) => {
        const label =
          reference.kind === 'dossier'
            ? DOSSIER_REFERENCE_TITLE
            : (referenceLabels[reference.entryId] ?? reference.entryId);
        const key = `${reference.kind ?? ''}\u0000${reference.entryId}\u0000${reference.locator ?? ''}`;
        return (
          <span className="chat-reference-chip" key={key}>
            <span>
              《{label}》{reference.locator ? `· ${reference.locator}` : ''}
            </span>
            <button
              type="button"
              className="chat-reference-chip-remove"
              aria-label={`移除引用 ${label}${reference.locator ? ` ${reference.locator}` : ''}`}
              title="移除引用"
              onClick={() => removeReference(reference)}
            >
              <Icon name="close" size={12} />
            </button>
          </span>
        );
      })}
    </div>
  );
}
