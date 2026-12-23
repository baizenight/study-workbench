import { parentPort, workerData } from 'node:worker_threads';
import { DigestTimeoutError, throwIfAborted } from '../errors';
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
    default: {
      const unknownKind: never = request.kind;
      throw new Error(`不支持的本地消化类型：${String(unknownKind)}`);
    }
  }
}

function post(response: DigestWorkerResponse): void {
  parentPort?.postMessage(response);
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
    const markdown = await run(request, controller.signal);
    throwIfAborted(controller.signal);
    post({ ok: true, markdown });
  } catch (error) {
    const failure: DigestWorkerFailure = {
      ok: false,
      message: failureMessage(error),
      ...(error instanceof Error ? { errorName: error.name } : {})
    };
    post(failure);
  } finally {
    clearTimeout(timer);
  }
}

void main().catch((error: unknown) => {
  const failure: DigestWorkerFailure = {
    ok: false,
    message: failureMessage(error),
    ...(error instanceof Error ? { errorName: error.name } : {})
  };
  post(failure);
});
