import { useEffect, useRef, useState } from 'react';
import * as pdfjs from 'pdfjs-dist';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { getUserFacingErrorMessage } from '../error-message';

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;

const MAX_PREVIEW_PAGES = 12;

interface WorkspacePdfPreviewProps {
  name: string;
  bytes: Uint8Array;
}

interface PageLayout {
  pageNumber: number;
  width: number;
  height: number;
}

type PdfStatus = 'loading' | 'rendering' | 'ready' | 'error';

export function WorkspacePdfPreview({
  name,
  bytes
}: WorkspacePdfPreviewProps): React.JSX.Element {
  const [pdfDocument, setPdfDocument] = useState<PDFDocumentProxy | null>(null);
  const [pages, setPages] = useState<PageLayout[]>([]);
  const [totalPages, setTotalPages] = useState(0);
  const [status, setStatus] = useState<PdfStatus>('loading');
  const [error, setError] = useState<string | null>(null);
  const canvasRefs = useRef<Array<HTMLCanvasElement | null>>([]);

  useEffect(() => {
    let cancelled = false;
    let loadingTask: ReturnType<typeof pdfjs.getDocument> | null = null;
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);

    setPdfDocument(null);
    setPages([]);
    setTotalPages(0);
    setError(null);
    setStatus('loading');
    canvasRefs.current = [];

    void (async () => {
      try {
        loadingTask = pdfjs.getDocument({ data: copy });
        const document = await loadingTask.promise;
        if (cancelled) {
          void loadingTask.destroy();
          return;
        }
        const pageCount = Math.min(document.numPages, MAX_PREVIEW_PAGES);
        const layouts: PageLayout[] = [];
        for (let pageNumber = 1; pageNumber <= pageCount; pageNumber += 1) {
          const page = await document.getPage(pageNumber);
          if (cancelled) return;
          const viewport = page.getViewport({ scale: 1.5 });
          layouts.push({
            pageNumber,
            width: Math.ceil(viewport.width),
            height: Math.ceil(viewport.height)
          });
          page.cleanup();
        }
        if (cancelled) return;
        setPdfDocument(document);
        setTotalPages(document.numPages);
        setPages(layouts);
        setStatus('rendering');
      } catch (loadError: unknown) {
        if (cancelled) return;
        setError(getUserFacingErrorMessage(loadError, '无法解析 PDF 文件'));
        setStatus('error');
      }
    })();

    return () => {
      cancelled = true;
      void loadingTask?.destroy();
    };
  }, [bytes]);

  useEffect(() => {
    if (!pdfDocument || pages.length === 0) return;
    let cancelled = false;
    const tasks: Array<{ cancel: () => void }> = [];

    void (async () => {
      let rendered = 0;
      for (const layout of pages) {
        if (cancelled) return;
        const canvas = canvasRefs.current[layout.pageNumber - 1];
        if (!canvas) continue;
        try {
          const page = await pdfDocument.getPage(layout.pageNumber);
          if (cancelled) return;
          const viewport = page.getViewport({ scale: 1.5 });
          canvas.width = layout.width;
          canvas.height = layout.height;
          const task = page.render({ canvas, viewport });
          tasks.push(task);
          await task.promise;
          if (cancelled) return;
          page.cleanup();
          rendered += 1;
          if (rendered >= pages.length) setStatus('ready');
        } catch (renderError: unknown) {
          if (cancelled) return;
          setError(getUserFacingErrorMessage(renderError, '无法渲染 PDF 页面'));
          setStatus('error');
          return;
        }
      }
    })();

    return () => {
      cancelled = true;
      for (const task of tasks) task.cancel();
    };
  }, [pdfDocument, pages]);

  if (status === 'error') {
    return (
      <div className="workspace-files-error" role="alert">
        <p>{error ?? '无法解析 PDF 文件'}</p>
      </div>
    );
  }

  return (
    <div
      className="workspace-file-pdf"
      role="document"
      aria-label={`PDF 预览：${name}`}
      data-status={status}
    >
      {status !== 'ready' ? (
        <p className="workspace-files-hint" role="status">
          {status === 'loading' ? '正在解析 PDF…' : '正在渲染 PDF 页面…'}
        </p>
      ) : null}
      {totalPages > pages.length ? (
        <p className="workspace-files-hint">
          仅预览前 {pages.length} 页（共 {totalPages} 页）。
        </p>
      ) : null}
      {pages.map((layout) => (
        <canvas
          key={layout.pageNumber}
          ref={(node) => {
            canvasRefs.current[layout.pageNumber - 1] = node;
          }}
          className="workspace-file-pdf-page"
          aria-label={`PDF 第 ${layout.pageNumber} 页`}
          width={layout.width}
          height={layout.height}
        />
      ))}
    </div>
  );
}
