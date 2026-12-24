import { useEffect, useMemo, useState } from 'react';
import type { Mode } from '../../shared/domain';
import {
  WORKSPACE_FILE_MAX_PREVIEW_BYTES,
  workspaceFileMimeTypeForPath,
  workspaceFileTooLargeMessage,
  type WorkspaceFileContent,
  type WorkspaceFileEntry
} from '../../shared/workspace-files';
import { getUserFacingErrorMessage } from '../error-message';
import { MarkdownErrorBoundary } from '../markdown/ErrorBoundary';
import { parseMarkdown } from '../markdown/parser';
import { SafeMarkdown } from './SafeMarkdown';
import { WorkspacePdfPreview } from './WorkspacePdfPreview';
import { buildSandboxedHtmlDocument } from './workspace-html-sandbox';

interface WorkspaceFilePreviewProps {
  mode: Mode;
  workspaceId: string;
  entry: WorkspaceFileEntry;
  refreshToken: number;
  /** Markdown 文件可交给编辑器打开；未提供时保持只读预览。 */
  onEdit?: () => void;
}

interface PreviewState {
  content: WorkspaceFileContent;
  blobUrl: string | null;
}

function isBlobPreviewKind(kind: WorkspaceFileEntry['kind']): boolean {
  return kind === 'image' || kind === 'audio' || kind === 'video';
}

function isTextLikeKind(kind: WorkspaceFileEntry['kind']): boolean {
  return kind === 'markdown' || kind === 'html' || kind === 'text';
}

/** 兼容 IPC 可能返回的 Uint8Array / Buffer / 其他 TypedArray / ArrayBuffer / 普通数组。 */
function normalizeBytes(
  input: WorkspaceFileContent['bytes'] | ArrayBuffer | ArrayBufferView | readonly number[]
): Uint8Array {
  if (input instanceof Uint8Array) return input;
  if (input instanceof ArrayBuffer) return new Uint8Array(input);
  if (ArrayBuffer.isView(input)) {
    return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
  }
  return Uint8Array.from(input as ArrayLike<number>);
}

function resolveBlobMimeType(content: WorkspaceFileContent, entry: WorkspaceFileEntry): string {
  const provided = content.mimeType.trim();
  if (provided.length > 0) return provided;
  if (entry.kind === 'image') return 'application/octet-stream';
  return workspaceFileMimeTypeForPath(entry.path, entry.kind) || 'application/octet-stream';
}

export function WorkspaceFilePreview({
  mode,
  workspaceId,
  entry,
  refreshToken,
  onEdit
}: WorkspaceFilePreviewProps): React.JSX.Element {
  const entryTooLarge = entry.size > WORKSPACE_FILE_MAX_PREVIEW_BYTES;
  const blobKind = isBlobPreviewKind(entry.kind);
  const [preview, setPreview] = useState<PreviewState | null>(null);
  const [oversizedBytes, setOversizedBytes] = useState<number | null>(null);
  const [loading, setLoading] = useState(
    () => !entryTooLarge && entry.kind !== 'unsupported'
  );
  const [error, setError] = useState<string | null>(null);
  const [retryToken, setRetryToken] = useState(0);

  useEffect(() => {
    let cancelled = false;
    let objectUrl: string | null = null;

    setPreview(null);
    setOversizedBytes(null);
    setError(null);

    if (entryTooLarge || entry.kind === 'unsupported') {
      setLoading(false);
      return () => {
        cancelled = true;
      };
    }

    const workbench = window.workbench;
    if (!workbench || typeof workbench.readWorkspaceFile !== 'function') {
      setLoading(false);
      setError('当前环境无法读取文件内容。');
      return () => {
        cancelled = true;
      };
    }

    setLoading(true);
    workbench
      .readWorkspaceFile({ mode, workspaceId, path: entry.path })
      .then((next) => {
        if (cancelled) return;
        const bytes = normalizeBytes(next.bytes);
        if (bytes.byteLength > WORKSPACE_FILE_MAX_PREVIEW_BYTES) {
          setOversizedBytes(bytes.byteLength);
          setPreview(null);
          setLoading(false);
          return;
        }
        let blobUrl: string | null = null;
        if (blobKind && typeof URL.createObjectURL === 'function') {
          const copy = new Uint8Array(bytes.byteLength);
          copy.set(bytes);
          const mimeType = resolveBlobMimeType(next, entry);
          objectUrl = URL.createObjectURL(new Blob([copy.buffer], { type: mimeType }));
          blobUrl = objectUrl;
        }
        setPreview({ content: next, blobUrl });
        setLoading(false);
      })
      .catch((readError: unknown) => {
        if (cancelled) return;
        setPreview(null);
        setError(getUserFacingErrorMessage(readError, '无法读取文件内容'));
        setLoading(false);
      });

    return () => {
      cancelled = true;
      if (objectUrl !== null && typeof URL.revokeObjectURL === 'function') {
        URL.revokeObjectURL(objectUrl);
      }
    };
  }, [
    mode,
    workspaceId,
    entry.path,
    entry.size,
    entry.kind,
    entry.modifiedAt,
    entryTooLarge,
    blobKind,
    refreshToken,
    retryToken
  ]);

  const decodedText = useMemo(() => {
    if (!preview || !isTextLikeKind(entry.kind)) return null;
    return new TextDecoder('utf-8').decode(normalizeBytes(preview.content.bytes));
  }, [preview, entry.kind]);

  const parsedMarkdown = useMemo(
    () => (entry.kind === 'markdown' && decodedText !== null ? parseMarkdown(decodedText) : null),
    [entry.kind, decodedText]
  );

  const sandboxedHtml = useMemo(
    () => (entry.kind === 'html' && decodedText !== null ? buildSandboxedHtmlDocument(decodedText) : null),
    [entry.kind, decodedText]
  );

  if (entryTooLarge) {
    return <p className="workspace-files-hint">{workspaceFileTooLargeMessage(entry.size)}</p>;
  }

  if (entry.kind === 'unsupported') {
    return <p className="workspace-files-hint">暂不支持预览此类型文件。</p>;
  }

  if (oversizedBytes !== null) {
    return (
      <p className="workspace-files-hint">{workspaceFileTooLargeMessage(oversizedBytes)}</p>
    );
  }

  if (loading) {
    return (
      <p className="workspace-files-hint" role="status">
        正在载入文件预览…
      </p>
    );
  }

  if (error) {
    return (
      <div className="workspace-files-error" role="alert">
        <p>{error}</p>
        <button
          type="button"
          className="button button-small"
          onClick={() => setRetryToken((value) => value + 1)}
        >
          重试
        </button>
      </div>
    );
  }

  if (!preview) {
    return <p className="workspace-files-hint">无法预览文件。</p>;
  }

  if (entry.kind === 'markdown') {
    const markdownPreview = (
      <div
        className="library-digest-rendered workspace-file-markdown"
        aria-label={`Markdown 预览：${entry.name}`}
      >
        <MarkdownErrorBoundary key={`${entry.path}:${entry.modifiedAt}:${refreshToken}`}>
          {parsedMarkdown ? <SafeMarkdown parsedDocument={parsedMarkdown} /> : null}
        </MarkdownErrorBoundary>
      </div>
    );
    if (!onEdit) return markdownPreview;
    return (
      <div className="workspace-file-markdown-wrap">
        <div className="workspace-file-preview-actions">
          <button
            type="button"
            className="button button-ghost button-small workspace-file-edit-button"
            aria-label={`编辑 ${entry.name}`}
            onClick={onEdit}
          >
            编辑
          </button>
        </div>
        {markdownPreview}
      </div>
    );
  }

  if (entry.kind === 'html') {
    return (
      <div className="workspace-file-html">
        <p className="workspace-files-hint workspace-file-html-note">
          HTML 已在隔离沙箱中预览，脚本与外部资源访问均已禁用。
        </p>
        <iframe
          className="workspace-file-html-frame"
          title={`${entry.name} 预览`}
          sandbox=""
          srcDoc={sandboxedHtml ?? ''}
          referrerPolicy="no-referrer"
        />
      </div>
    );
  }

  if (entry.kind === 'text') {
    return (
      <pre className="workspace-file-text" aria-label={`文本预览：${entry.name}`}>
        {decodedText ?? ''}
      </pre>
    );
  }

  if (entry.kind === 'pdf') {
    return (
      <WorkspacePdfPreview
        name={entry.name}
        bytes={normalizeBytes(preview.content.bytes)}
      />
    );
  }

  if (!preview.blobUrl) {
    return <p className="workspace-files-hint">当前环境不支持内嵌预览。</p>;
  }

  const blobUrl = preview.blobUrl;

  if (entry.kind === 'image') {
    return (
      <img
        className="workspace-file-image"
        src={blobUrl}
        alt={`图片预览：${entry.name}`}
      />
    );
  }

  if (entry.kind === 'audio') {
    return (
      <audio
        className="workspace-file-audio"
        controls
        src={blobUrl}
        aria-label={`音频预览：${entry.name}`}
      />
    );
  }

  if (entry.kind === 'video') {
    return (
      <video
        className="workspace-file-video"
        controls
        src={blobUrl}
        aria-label={`视频预览：${entry.name}`}
      />
    );
  }

  return (
    <iframe
      className="workspace-file-pdf"
      title={`PDF 预览：${entry.name}`}
      src={blobUrl}
    />
  );
}
