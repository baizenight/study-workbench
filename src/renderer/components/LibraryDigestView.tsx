import { useEffect, useMemo, useState } from 'react';
import type { Mode } from '../../shared/domain';
import type { LibraryEntry } from '../../shared/library';
import { copyTextToClipboard } from '../clipboard';
import { getUserFacingErrorMessage } from '../error-message';
import { MarkdownErrorBoundary } from '../markdown/ErrorBoundary';
import { parseMarkdown } from '../markdown/parser';
import { SafeMarkdown } from './SafeMarkdown';

interface LibraryDigestViewProps {
  entry: LibraryEntry;
  mode: Mode;
  workspaceId: string;
}

type CopyState = 'idle' | 'copied' | 'failed';

export function LibraryDigestView({
  entry,
  mode,
  workspaceId
}: LibraryDigestViewProps): React.JSX.Element {
  const [markdown, setMarkdown] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [copyState, setCopyState] = useState<CopyState>('idle');

  useEffect(() => {
    setCopyState('idle');
    if (entry.digest.status !== 'done') {
      setMarkdown(null);
      setError(null);
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setError(null);
    window.workbench
      .readLibraryDigest({ mode, workspaceId, entryId: entry.id })
      .then((content) => {
        if (cancelled) return;
        setMarkdown(content.markdown);
        setLoading(false);
      })
      .catch((readError: unknown) => {
        if (cancelled) return;
        setMarkdown(null);
        setError(getUserFacingErrorMessage(readError, '无法读取消化产物'));
        setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [mode, workspaceId, entry.id, entry.digest.status, entry.digest.updatedAt, attempt]);

  const markdownDocument = useMemo(
    () => (markdown === null ? null : parseMarkdown(markdown)),
    [markdown]
  );

  if (entry.digest.status === 'digesting') {
    return <p className="library-preview-hint">正在消化中，请稍候…</p>;
  }

  if (entry.digest.status === 'failed') {
    return (
      <div className="library-digest-failed">
        <p>消化失败：{entry.digest.error ?? '未知原因'}</p>
        <p className="library-preview-hint">可点击上方「重新消化」重试。</p>
      </div>
    );
  }

  if (loading) {
    return <p className="library-preview-hint">正在载入消化产物…</p>;
  }

  if (error) {
    return (
      <div className="library-preview-error" role="alert">
        <p>{error}</p>
        <button
          type="button"
          className="button button-small"
          onClick={() => setAttempt((value) => value + 1)}
        >
          重试
        </button>
      </div>
    );
  }

  if (markdown === null) {
    return <p className="library-preview-hint">消化产物尚未生成。</p>;
  }

  const handleCopy = async (): Promise<void> => {
    const ok = await copyTextToClipboard(markdown);
    setCopyState(ok ? 'copied' : 'failed');
  };

  return (
    <div className="library-digest-view">
      <div className="library-digest-actions">
        <button
          type="button"
          className="button button-small"
          onClick={() => void handleCopy()}
        >
          复制 Markdown 原文
        </button>
        {copyState === 'copied' ? (
          <span className="library-copy-status" role="status">
            已复制
          </span>
        ) : null}
        {copyState === 'failed' ? (
          <span className="library-copy-status" role="alert">
            复制失败，请手动选择文本复制
          </span>
        ) : null}
      </div>
      <div className="library-digest-rendered" aria-label="消化产物渲染视图">
        <MarkdownErrorBoundary key={`${entry.id}:${entry.digest.updatedAt}`}>
          {markdownDocument ? <SafeMarkdown parsedDocument={markdownDocument} /> : null}
        </MarkdownErrorBoundary>
      </div>
      <pre className="library-digest-content" aria-label="消化产物 Markdown">
        {markdown}
      </pre>
    </div>
  );
}
