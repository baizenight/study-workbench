import { parentPort, workerData } from 'node:worker_threads';
import { DigestTimeoutError, cancellationReason, throwIfAborted } from '../errors';
import { extractPdfOcrImages } from '../pdf/ocr-images';
import { digestPdf } from '../pdf-digest';
import { digestPptx } from '../pptx-digest';
import { digestTextDocument } from '../text-digest';
import type {
  DigestWorkerFailure,
  DigestWorkerRequest,
  DigestWorkerResponse
} from './protocol';

function failureMessage(error: unknown): string {
  if (error instanceof DigestTimeoutError) return error.message;
  if (error instanceof Error && error.message.trim()) return error.message;
  return String(error) || '本地消化失败';
}

function errorCodeOf(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null) return undefined;
  const code = (error as { code?: unknown }).code;
  return typeof code === 'string' && code.trim() ? code : undefined;
}

async function run(request: DigestWorkerRequest, signal: AbortSignal): Promise<string> {
  switch (request.kind) {
    case 'txt':
      return digestTextDocument(request.bytes, { title: request.title, type: 'txt', signal });
    case 'md':
      return digestTextDocument(request.bytes, { title: request.title, type: 'md', signal });
    case 'pdf':
      return await digestPdf(request.bytes, { title: request.title, signal });
    case 'pptx':
      return await digestPptx(request.bytes, { title: request.title, signal });
    case 'pdf-ocr-images':
      throw new Error('扫描 PDF 图片提取不应调用本地解析入口');
    default: {
      const unknownKind: never = request.kind;
      throw new Error(`不支持的本地消化类型：${String(unknownKind)}`);
    }
  }
}

function post(response: DigestWorkerResponse): void {
  parentPort?.postMessage(response);
}

function waitForAck(signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.reject(cancellationReason(signal));
  const port = parentPort;
  if (!port) return Promise.reject(new Error('消化 worker 缺少 parentPort'));
  return new Promise<void>((resolve, reject) => {
    const cleanup = (): void => {
      port.off('message', onMessage);
      signal.removeEventListener('abort', onAbort);
    };
    const onMessage = (message: unknown): void => {
      if (typeof message === 'object' && message !== null && (message as { type?: unknown }).type === 'ack') {
        cleanup();
        resolve();
      }
    };
    const onAbort = (): void => {
      cleanup();
      reject(cancellationReason(signal));
    };
    port.on('message', onMessage);
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

async function main(): Promise<void> {
  if (!parentPort) throw new Error('消化 worker 缺少 parentPort');
  const request = workerData as DigestWorkerRequest;
  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort(new DigestTimeoutError(request.timeoutMs));
  }, Math.max(1, request.timeoutMs));
  timer.unref?.();
  try {
    if (request.kind === 'pdf-ocr-images') {
      const result = await extractPdfOcrImages(request.bytes, {
        signal: controller.signal,
        onPage: async (page) => {
          throwIfAborted(controller.signal);
          post({ ok: true, type: 'page', pageNumber: page.pageNumber, images: page.images });
          await waitForAck(controller.signal);
        }
      });
      throwIfAborted(controller.signal);
      post({ ok: true, type: 'done', pageCount: result.pageCount });
    } else {
      const markdown = await run(request, controller.signal);
      throwIfAborted(controller.signal);
      post({ ok: true, markdown });
    }
  } catch (error) {
    const code = errorCodeOf(error);
    const failure: DigestWorkerFailure = {
      ok: false,
      message: failureMessage(error),
      ...(error instanceof Error ? { errorName: error.name } : {}),
      ...(code ? { errorCode: code } : {})
    };
    post(failure);
  } finally {
    clearTimeout(timer);
  }
}

void main().catch((error: unknown) => {
  const code = errorCodeOf(error);
  const failure: DigestWorkerFailure = {
    ok: false,
    message: failureMessage(error),
    ...(error instanceof Error ? { errorName: error.name } : {}),
    ...(code ? { errorCode: code } : {})
  };
  post(failure);
});
