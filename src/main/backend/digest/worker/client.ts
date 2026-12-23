import { existsSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { Worker } from 'node:worker_threads';
import {
  DigestCancelledError,
  DigestResourceLimitError,
  DigestTimeoutError,
  cancellationReason,
  throwIfAborted
} from '../errors';
import { normalizeOwnedBytes } from '../bytes';
import { PdfDigestError, type PdfDigestErrorCode } from '../pdf/errors';
import type { PdfOcrPage } from '../pdf/ocr-images';
import {
  DEFAULT_WORKER_RESOURCE_LIMITS,
  type DigestWorkerAckCommand,
  type DigestWorkerKind,
  type DigestWorkerRequest,
  type DigestWorkerResponse,
  type WorkerResourceLimits
} from './protocol';

const WORKER_FILE_NAME = 'digest-worker.mjs';
const DIST_WORKER_RELATIVE_PATH = path.join('dist-electron', 'main', WORKER_FILE_NAME);
const DEFAULT_TIMEOUT_MS = 120_000;

/** vitest.config.ts 的 define 仅测试构建注入；主进程产物构建不定义该常量。 */
declare const __TEST_DIGEST_WORKER_PATH__: string | undefined;
const PDF_ERROR_CODES: ReadonlySet<string> = new Set([
  'PDF_INVALID',
  'PDF_ENCRYPTED',
  'PDF_NO_TEXT_LAYER',
  'PDF_PARSE_FAILED'
]);

export interface ResolveWorkerOptions {
  readonly workerPath?: string;
}

export interface DigestWorkerPathContext {
  /** 测试构建注入的 globalSetup 缓存 worker；生产为 undefined。 */
  readonly testWorkerPath?: string;
  readonly cwd: string;
  readonly mainDir?: string;
  readonly fileExists: (candidate: string) => boolean;
}

/**
 * 解析 worker 路径（显式 workerPath 始终最高优先）：
 * - 测试运行（存在 testWorkerPath）：只回退到 globalSetup 新构建的缓存 worker，忽略 dist-electron；
 * - 生产运行：只回退到主进程产物同目录或工作区 dist-electron/main，绝不使用测试缓存。
 */
export function resolveDigestWorkerPathWithContext(
  options: ResolveWorkerOptions,
  context: DigestWorkerPathContext
): string {
  const explicit = options.workerPath
    ? path.resolve(context.cwd, options.workerPath)
    : undefined;
  if (explicit && context.fileExists(explicit)) return explicit;

  const fallback = context.testWorkerPath
    ? [path.resolve(context.cwd, context.testWorkerPath)]
    : [
        ...(context.mainDir ? [path.join(context.mainDir, WORKER_FILE_NAME)] : []),
        path.resolve(context.cwd, DIST_WORKER_RELATIVE_PATH)
      ];
  for (const candidate of fallback) {
    if (context.fileExists(candidate)) return candidate;
  }
  const expected = explicit ?? fallback[0];
  throw new Error(`本地消化工作线程未构建（缺少 ${expected}），请先执行构建`);
}

function currentDigestWorkerContext(): DigestWorkerPathContext {
  return {
    testWorkerPath:
      typeof __TEST_DIGEST_WORKER_PATH__ === 'string' ? __TEST_DIGEST_WORKER_PATH__ : undefined,
    cwd: process.cwd(),
    mainDir: typeof __dirname === 'string' ? __dirname : undefined,
    fileExists: existsSync
  };
}

export function resolveDigestWorkerPath(options: ResolveWorkerOptions = {}): string {
  return resolveDigestWorkerPathWithContext(options, currentDigestWorkerContext());
}

export interface RunDigestWorkerOptions {
  readonly kind: DigestWorkerKind;
  readonly title: string;
  readonly fileName: string;
  readonly bytes: Uint8Array;
  readonly signal?: AbortSignal;
  readonly timeoutMs?: number;
  readonly workerPath?: string;
  readonly resourceLimits?: WorkerResourceLimits;
}

function toError(value: unknown, fallback: string): Error {
  if (value instanceof Error) return value;
  return new Error(typeof value === 'string' && value ? value : fallback);
}

function mapWorkerCrash(error: Error): Error {
  if (/memory|heap|allocation failed/i.test(error.message)) {
    return new DigestResourceLimitError('消化资源超限：解析器内存不足');
  }
  return toError(error, '本地消化工作线程异常退出');
}

function mapWorkerFailure(response: Extract<DigestWorkerResponse, { ok: false }>, timeoutMs: number): Error {
  if (response.errorName === 'DigestCancelledError') return new DigestCancelledError(response.message);
  if (response.errorName === 'DigestTimeoutError') return new DigestTimeoutError(timeoutMs, response.message);
  if (response.errorName === 'DigestResourceLimitError') {
    return new DigestResourceLimitError(response.message);
  }
  if (response.errorName === 'PdfDigestError') {
    const code: PdfDigestErrorCode =
      response.errorCode && PDF_ERROR_CODES.has(response.errorCode)
        ? (response.errorCode as PdfDigestErrorCode)
        : 'PDF_PARSE_FAILED';
    return new PdfDigestError(response.message, code);
  }
  return new Error(response.message || '本地消化失败');
}

function resolveResourceLimits(resourceLimits: WorkerResourceLimits | undefined) {
  return {
    maxOldGenerationSizeMb:
      resourceLimits?.maxOldGenerationSizeMb ??
      DEFAULT_WORKER_RESOURCE_LIMITS.maxOldGenerationSizeMb,
    maxYoungGenerationSizeMb:
      resourceLimits?.maxYoungGenerationSizeMb ??
      DEFAULT_WORKER_RESOURCE_LIMITS.maxYoungGenerationSizeMb,
    stackSizeMb: resourceLimits?.stackSizeMb ?? DEFAULT_WORKER_RESOURCE_LIMITS.stackSizeMb
  };
}

interface WorkerSession<T> {
  readonly postMessage: (message: unknown) => void;
  readonly fail: (error: Error) => void;
  readonly succeed: (value: T) => void;
  readonly isSettled: () => boolean;
  readonly timeoutMs: number;
}

function launchWorkerSession<T>(
  options: RunDigestWorkerOptions,
  handleMessage: (message: DigestWorkerResponse, session: WorkerSession<T>) => void | Promise<void>
): Promise<T> {
  const timeoutMs = Math.max(1, Math.floor(options.timeoutMs ?? DEFAULT_TIMEOUT_MS));
  throwIfAborted(options.signal);
  const workerPath = resolveDigestWorkerPath({ workerPath: options.workerPath });
  const bytes = normalizeOwnedBytes(options.bytes);
  const request: DigestWorkerRequest = {
    kind: options.kind,
    title: options.title,
    fileName: options.fileName,
    bytes,
    timeoutMs
  };

  return new Promise<T>((resolve, reject) => {
    let settled = false;
    let timer: NodeJS.Timeout | undefined;
    const worker = new Worker(pathToFileURL(workerPath), {
      workerData: request,
      transferList: [bytes.buffer],
      resourceLimits: resolveResourceLimits(options.resourceLimits)
    });

    const clear = (): void => {
      if (timer) clearTimeout(timer);
      options.signal?.removeEventListener('abort', onAbort);
    };

    const terminate = (): void => {
      void worker.terminate().catch(() => undefined);
    };

    const fail = (error: Error): void => {
      if (settled) return;
      settled = true;
      clear();
      terminate();
      reject(error);
    };

    const succeed = (value: T): void => {
      if (settled) return;
      settled = true;
      clear();
      terminate();
      resolve(value);
    };

    const session: WorkerSession<T> = {
      postMessage: (message) => worker.postMessage(message),
      fail,
      succeed,
      isSettled: () => settled,
      timeoutMs
    };

    const onAbort = (): void => {
      const reason = options.signal ? cancellationReason(options.signal) : new DigestCancelledError();
      fail(reason);
    };

    worker.on('message', (raw: DigestWorkerResponse) => {
      if (settled) return;
      if (!raw || typeof raw !== 'object') {
        fail(new Error('本地消化工作线程返回了无效结果'));
        return;
      }
      try {
        const pending = handleMessage(raw, session);
        if (pending) {
          pending.catch((error: unknown) => fail(toError(error, '本地消化工作线程返回了无效消化产物')));
        }
      } catch (error) {
        fail(toError(error, '本地消化工作线程返回了无效消化产物'));
      }
    });

    worker.once('error', (error) => {
      fail(mapWorkerCrash(toError(error, '本地消化工作线程异常退出')));
    });

    worker.once('exit', (code) => {
      if (settled) return;
      fail(
        new DigestResourceLimitError(
          code === 0
            ? '本地消化工作线程未返回结果'
            : `本地消化工作线程异常退出（退出码 ${code}）`
        )
      );
    });

    timer = setTimeout(() => {
      fail(new DigestTimeoutError(timeoutMs));
    }, timeoutMs);
    timer.unref?.();

    if (options.signal) {
      if (options.signal.aborted) onAbort();
      else options.signal.addEventListener('abort', onAbort, { once: true });
    }
  });
}

/**
 * 在独立 worker_threads 中执行本地解析：
 * - 解析期间主进程事件循环保持可用，可继续响应 IPC；
 * - 外部取消、超时或 dispose 时立即 terminate worker，不等待同步解析自然结束；
 * - 传递字节时转移所有权，避免额外拷贝；worker 不持有任何文件系统入口。
 */
export async function runDigestWorker(options: RunDigestWorkerOptions): Promise<string> {
  return launchWorkerSession(options, (message, session) => {
    if (!message.ok) {
      session.fail(mapWorkerFailure(message, session.timeoutMs));
      return;
    }
    if (!('markdown' in message) || typeof message.markdown !== 'string') {
      throw new Error('本地消化工作线程返回了无效消化产物');
    }
    session.succeed(message.markdown);
  });
}

export type RunPdfOcrPagesWorkerOptions = Omit<RunDigestWorkerOptions, 'kind'> & {
  readonly onPage: (page: PdfOcrPage) => void | Promise<void>;
};

/** 在 worker 中按页流式提取扫描 PDF 页面图片（PNG base64）；主线程逐页处理后 ack。 */
export async function runPdfOcrPagesWorker(
  options: RunPdfOcrPagesWorkerOptions
): Promise<{ pageCount: number }> {
  const { onPage, ...workerOptions } = options;
  return launchWorkerSession({ ...workerOptions, kind: 'pdf-ocr-images' }, async (message, session) => {
    if (!message.ok) {
      session.fail(mapWorkerFailure(message, session.timeoutMs));
      return;
    }
    if ('type' in message && message.type === 'page') {
      await onPage({ pageNumber: message.pageNumber, images: message.images });
      if (!session.isSettled()) {
        const ack: DigestWorkerAckCommand = { type: 'ack' };
        session.postMessage(ack);
      }
      return;
    }
    if ('type' in message && message.type === 'done') {
      session.succeed({ pageCount: message.pageCount });
      return;
    }
    if (!session.isSettled()) session.fail(new Error('扫描 PDF 图片提取返回了无效结果'));
  });
}
