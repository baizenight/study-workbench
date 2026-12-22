import { useEffect, useState } from 'react';
import type { Mode } from '../../shared/domain';
import type { LibraryEntry, LibrarySourceContent } from '../../shared/library';
import {
  LIBRARY_MAX_PREVIEW_BYTES,
  libraryPreviewTooLargeMessage
} from '../../shared/library-limits';
import { getUserFacingErrorMessage } from '../error-message';

interface LibrarySourcePreviewProps {
  entry: LibraryEntry;
  mode: Mode;
  workspaceId: string;
}

export function LibrarySourcePreview({
  entry,
  mode,
  workspaceId
}: LibrarySourcePreviewProps): React.JSX.Element {
  const tooLarge = entry.size > LIBRARY_MAX_PREVIEW_BYTES;
  const [content, setContent] = useState<LibrarySourceContent | null>(null);
  const [oversizedBytes, setOversizedBytes] = useState<number | null>(null);
  const [loading, setLoading] = useState(!tooLarge);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [blobUrl, setBlobUrl] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setContent(null);
    setOversizedBytes(null);
    setError(null);
    if (entry.size > LIBRARY_MAX_PREVIEW_BYTES) {
      // 超过预览上限时不读取完整源文件，避免把超大文件载入渲染进程内存。
      setLoading(false);
      return;
    }
    setLoading(true);
    window.workbench
      .readLibrarySource({ mode, workspaceId, entryId: entry.id })
      .then((next) => {
        if (cancelled) return;
        if (next.bytes.byteLength > LIBRARY_MAX_PREVIEW_BYTES) {
          // 源文件可能在导入后被外部改大；实际字节超限时同样不预览、不创建 Blob。
          setOversizedBytes(next.bytes.byteLength);
          setContent(null);
        } else {
          setContent(next);
        }
        setLoading(false);
      })
      .catch((readError: unknown) => {
        if (cancelled) return;
        setError(getUserFacingErrorMessage(readError, '无法读取源文件'));
        setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [mode, workspaceId, entry.id, entry.size, attempt]);

  useEffect(() => {
    if (!content || content.bytes.byteLength > LIBRARY_MAX_PREVIEW_BYTES) {
      setBlobUrl(null);
      return;
    }
    const needsBlob =
      content.type === 'image' ||
      content.type === 'pdf' ||
      content.type === 'audio' ||
      content.type === 'video';
    if (!needsBlob || typeof URL.createObjectURL !== 'function') {
      setBlobUrl(null);
      return;
    }
    const copy = new Uint8Array(content.bytes.byteLength);
    copy.set(content.bytes);
    const blob = new Blob([copy.buffer], { type: content.mimeType });
    const url = URL.createObjectURL(blob);
    setBlobUrl(url);
    return () => {
      if (typeof URL.revokeObjectURL === 'function') URL.revokeObjectURL(url);
    };
  }, [content]);

  if (tooLarge || oversizedBytes !== null) {
    return (
      <p className="library-preview-hint">
        {libraryPreviewTooLargeMessage(oversizedBytes ?? entry.size)}
      </p>
    );
  }

  if (loading) {
    return <p className="library-preview-hint">正在载入源文件预览…</p>;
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

  if (!content) {
    return <p className="library-preview-hint">无法预览源文件。</p>;
  }

  if (content.type === 'txt' || content.type === 'md') {
    const text = new TextDecoder('utf-8').decode(content.bytes);
    return (
      <pre className="library-preview-text" aria-label={`源文件预览：${content.fileName}`}>
        {text}
      </pre>
    );
  }

  if (content.type === 'pptx') {
    return (
      <p className="library-preview-hint">
        PPTX 暂不支持内嵌预览，请使用「用系统默认应用打开」查看。
      </p>
    );
  }

  if (!blobUrl) {
    if (typeof URL.createObjectURL !== 'function') {
      return (
        <p className="library-preview-hint">当前环境不支持内嵌预览，请使用「用系统默认应用打开」查看。</p>
      );
    }
    return <p className="library-preview-hint">正在准备预览…</p>;
  }

  if (content.type === 'image') {
    return (
      <img
        className="library-preview-image"
        src={blobUrl ?? undefined}
        alt={`图片预览：${content.fileName}`}
      />
    );
  }

  if (content.type === 'audio') {
    return (
      <audio
        className="library-preview-audio"
        controls
        src={blobUrl ?? undefined}
        aria-label={`音频预览：${content.fileName}`}
      />
    );
  }

  if (content.type === 'video') {
    return (
      <video
        className="library-preview-video"
        controls
        src={blobUrl ?? undefined}
        aria-label={`视频预览：${content.fileName}`}
      />
    );
  }

  return (
    <iframe
      className="library-preview-pdf"
      title={`PDF 预览：${content.fileName}`}
      src={blobUrl ?? undefined}
    />
  );
}
