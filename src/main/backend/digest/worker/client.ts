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
import type { PdfOcrPage } from '../pdf/ocr-images';
import {
  DEFAULT_WORKER_RESOURCE_LIMITS,
  type DigestWorkerKind,
  type DigestWorkerRequest,
  type DigestWorkerResponse,
  type WorkerResourceLimits
} from './protocol';

const WORKER_FILE_NAME = 'digest-worker.mjs';
const CACHE_WORKER_PATH = path.join('node_modules', '.cache', 'study-workbench', WORKER_FILE_NAME);
const DEFAULT_TIMEOUT_MS = 120_000;

export interface ResolveWorkerOptions {
  readonly workerPath?: string;
}

/** 按优先级定位解析 worker：显式注入 → 环境变量 → 主进程产物同目录 → dist → vitest 缓存目录。 */
export function resolveDigestWorkerPath(options: ResolveWorkerOptions = {}): string {
  const candidates: string[] = [];
  if (options.workerPath) candidates.push(path.resolve(options.workerPath));
  const envPath = process.env.STUDY_DIGEST_WORKER_PATH;
  if (envPath && envPath.trim()) candidates.push(path.resolve(envPath.trim()));
  if (typeof __dirname === 'string') {
    candidates.push(path.join(__dirname, WORKER_FILE_NAME));
  }
  candidates.push(path.resolve(process.cwd(), 'dist-electron', 'main', WORKER_FILE_NAME));
  candidates.push(path.resolve(process.cwd(), CACHE_WORKER_PATH));
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  const expected = options.workerPath ?? CACHE_WORKER_PATH;
  throw new Error(`本地消化工作线程未构建（缺少 ${expected}），请先执行构建`);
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

function ownedBytes(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  if (bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength && bytes.buffer instanceof ArrayBuffer) {
    return bytes as Uint8Array<ArrayBuffer>;
  }
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy;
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
  return new Error(response.message || '本地消化失败');
}

function runWorkerTask<T>(
  options: RunDigestWorkerOptions,
  parseSuccess: (message: Extract<DigestWorkerResponse, { ok: true }>) => T
): Promise<T> {
  const timeoutMs = Math.max(1, Math.floor(options.timeoutMs ?? DEFAULT_TIMEOUT_MS));
  throwIfAborted(options.signal);
  const workerPath = resolveDigestWorkerPath({ workerPath: options.workerPath });
  const bytes = ownedBytes(options.bytes);
  const request: DigestWorkerRequest = {
    kind: options.kind,
    title: options.title,
    fileName: options.fileName,
    bytes,
    timeoutMs
  };
  const resourceLimits = {
    maxOldGenerationSizeMb:
      options.resourceLimits?.maxOldGenerationSizeMb ??
      DEFAULT_WORKER_RESOURCE_LIMITS.maxOldGenerationSizeMb,
    maxYoungGenerationSizeMb:
      options.resourceLimits?.maxYoungGenerationSizeMb ??
      DEFAULT_WORKER_RESOURCE_LIMITS.maxYoungGenerationSizeMb,
    stackSizeMb: options.resourceLimits?.stackSizeMb ?? DEFAULT_WORKER_RESOURCE_LIMITS.stackSizeMb
  };

  return new Promise<T>((resolve, reject) => {
    let settled = false;
    let timer: NodeJS.Timeout | undefined;
    const worker = new Worker(pathToFileURL(workerPath), {
      workerData: request,
      transferList: [bytes.buffer],
      resourceLimits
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

    const onAbort = (): void => {
      const reason = options.signal ? cancellationReason(options.signal) : new DigestCancelledError();
      fail(reason);
    };

    worker.once('message', (message: DigestWorkerResponse) => {
      if (!message || typeof message !== 'object') {
        fail(new Error('本地消化工作线程返回了无效结果'));
        return;
      }
      if (message.ok) {
        try {
          succeed(parseSuccess(message));
        } catch (error) {
          fail(toError(error, '本地消化工作线程返回了无效消化产物'));
        }
        return;
      }
      fail(mapWorkerFailure(message, timeoutMs));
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
  return runWorkerTask(options, (message) => {
    if (!('markdown' in message) || typeof message.markdown !== 'string') {
      throw new Error('本地消化工作线程返回了无效消化产物');
    }
    return message.markdown;
  });
}

export type RunPdfOcrImagesWorkerOptions = Omit<RunDigestWorkerOptions, 'kind'>;

/** 在 worker 中提取扫描 PDF 页面图片（PNG base64），供模型 OCR。 */
export async function runPdfOcrImagesWorker(
  options: RunPdfOcrImagesWorkerOptions
): Promise<readonly PdfOcrPage[]> {
  return runWorkerTask({ ...options, kind: 'pdf-ocr-images' }, (message) => {
    if (!('pages' in message) || !Array.isArray(message.pages)) {
      throw new Error('扫描 PDF 图片提取返回了无效结果');
    }
    return message.pages;
  });
}
