import {
  DEFAULT_DIGEST_MAX_CONCURRENT,
  DEFAULT_DIGEST_TIMEOUT_MS,
  MAX_DIGEST_MAX_CONCURRENT,
  MAX_DIGEST_TIMEOUT_MS,
  MIN_DIGEST_TIMEOUT_MS,
  type DigestPipelineOptions,
  type DigestResult
} from './digest';
import { DigestCancelledError, DigestTimeoutError } from './digest/errors';
import { describeError } from './library-manifest';

/** 超时/取消后，等待忽略 signal 的处理器收尾的最长宽限时间。 */
export const DIGEST_CANCEL_PENDING_GRACE_MS = 500;

export interface DigestSchedulerOptions extends DigestPipelineOptions {
  cancelGraceMs?: number;
  onError?: (message: string, error?: unknown) => void;
}

export interface DigestTask {
  entryId: string;
  generation: number;
  /** 实际调用消化器的函数；signal 中止后应立即 reject 或尽快收尾。 */
  execute: (signal: AbortSignal, timeoutMs: number) => Promise<DigestResult>;
  /** 非取消状态下的执行结果（成功或失败）；取消/关闭时不会调用。 */
  onSettled: (outcome: DigestTaskOutcome) => void | Promise<void>;
}

export type DigestTaskOutcome =
  | { status: 'success'; result: DigestResult }
  | { status: 'failure'; error: string };

interface QueuedJob {
  task: DigestTask;
  controller: AbortController;
  cancelled: boolean;
  done?: Promise<void>;
}

export interface ResolvedDigestSchedulerOptions {
  maxConcurrent: number;
  timeoutMs: number;
  cancelGraceMs: number;
}

export function resolveDigestSchedulerOptions(
  options: DigestSchedulerOptions | undefined
): ResolvedDigestSchedulerOptions {
  const maxConcurrent = options?.maxConcurrent ?? DEFAULT_DIGEST_MAX_CONCURRENT;
  if (
    !Number.isInteger(maxConcurrent) ||
    maxConcurrent < 1 ||
    maxConcurrent > MAX_DIGEST_MAX_CONCURRENT
  ) {
    throw new Error(`消化并发上限无效（允许 1-${MAX_DIGEST_MAX_CONCURRENT}）`);
  }
  const timeoutMs = options?.timeoutMs ?? DEFAULT_DIGEST_TIMEOUT_MS;
  if (!Number.isInteger(timeoutMs) || timeoutMs < MIN_DIGEST_TIMEOUT_MS || timeoutMs > MAX_DIGEST_TIMEOUT_MS) {
    throw new Error(`消化超时配置无效（允许 ${MIN_DIGEST_TIMEOUT_MS}-${MAX_DIGEST_TIMEOUT_MS} 毫秒）`);
  }
  const grace = options?.cancelGraceMs ?? DIGEST_CANCEL_PENDING_GRACE_MS;
  const cancelGraceMs = Number.isFinite(grace) && grace >= 0 ? grace : DIGEST_CANCEL_PENDING_GRACE_MS;
  return { maxConcurrent, timeoutMs, cancelGraceMs };
}

/**
 * 消化任务调度器：
 * - 限制同时运行的处理器数量；
 * - 每个任务有独立超时，取消通过 AbortSignal 通知处理器；
 * - 超时/取消后等待处理器收尾（最多 cancelGraceMs 宽限）再释放并发槽位；正常响应 signal 的
 *   处理器因此不会超额，但超过宽限仍不返回的失控处理器会被放弃等待并释放槽位，
 *   此后若其仍在运行，实际并发可能短暂超过 maxConcurrent。
 */
export class DigestScheduler {
  private readonly maxConcurrent: number;
  private readonly timeoutMs: number;
  private readonly cancelGraceMs: number;
  private readonly onError: (message: string, error?: unknown) => void;
  private readonly queue: QueuedJob[] = [];
  private readonly active = new Set<QueuedJob>();
  private activeCount = 0;
  private shuttingDown = false;

  constructor(options: DigestSchedulerOptions = {}) {
    const resolved = resolveDigestSchedulerOptions(options);
    this.maxConcurrent = resolved.maxConcurrent;
    this.timeoutMs = resolved.timeoutMs;
    this.cancelGraceMs = resolved.cancelGraceMs;
    this.onError =
      options.onError ??
      ((message, error) => {
        console.error(`[资料库] ${message}`, error ?? '');
      });
  }

  schedule(task: DigestTask): void {
    if (this.shuttingDown) return;
    this.queue.push({
      task,
      controller: new AbortController(),
      cancelled: false
    });
    this.pump();
  }

  /** 取消某个条目的排队中/进行中任务，并等待进行中任务收尾。 */
  async cancel(entryId: string): Promise<void> {
    for (let index = this.queue.length - 1; index >= 0; index -= 1) {
      if (this.queue[index]!.task.entryId === entryId) {
        this.queue[index]!.cancelled = true;
        this.queue.splice(index, 1);
      }
    }
    const matches = [...this.active].filter((job) => job.task.entryId === entryId);
    for (const job of matches) {
      job.cancelled = true;
      job.controller.abort(new DigestCancelledError());
    }
    await Promise.allSettled(matches.map((job) => job.done ?? Promise.resolve()));
  }

  /** 停止接受新任务，取消全部排队/在途任务并等待在途任务收尾（最多宽限）。 */
  async shutdown(): Promise<void> {
    if (this.shuttingDown) {
      await Promise.allSettled([...this.active].map((job) => job.done ?? Promise.resolve()));
      return;
    }
    this.shuttingDown = true;
    for (const job of this.queue) job.cancelled = true;
    this.queue.length = 0;
    const activeJobs = [...this.active];
    for (const job of activeJobs) {
      job.cancelled = true;
      job.controller.abort(new DigestCancelledError());
    }
    await Promise.allSettled(activeJobs.map((job) => job.done ?? Promise.resolve()));
  }

  private pump(): void {
    if (this.shuttingDown) return;
    while (this.activeCount < this.maxConcurrent && this.queue.length > 0) {
      const job = this.queue.shift()!;
      if (job.cancelled) continue;
      this.active.add(job);
      this.activeCount += 1;
      job.done = this.runActive(job).finally(() => {
        this.active.delete(job);
        this.activeCount -= 1;
        this.pump();
      });
    }
  }

  private async runActive(job: QueuedJob): Promise<void> {
    const { controller } = job;
    const timeoutMessage = `消化超时（超过 ${this.timeoutMs} 毫秒）`;
    const timer = setTimeout(() => {
      controller.abort(new DigestTimeoutError(this.timeoutMs, timeoutMessage));
    }, this.timeoutMs);

    let rawPromise: Promise<DigestResult>;
    try {
      rawPromise = Promise.resolve(job.task.execute(controller.signal, this.timeoutMs));
    } catch (error) {
      rawPromise = Promise.reject(error);
    }
    const tracked: Promise<void> = rawPromise.then(
      () => undefined,
      () => undefined
    );

    const abortPromise = new Promise<never>((_, reject) => {
      const onAbort = (): void => {
        const reason = controller.signal.reason as unknown;
        reject(
          reason instanceof Error
            ? reason
            : job.cancelled
              ? new DigestCancelledError()
              : new DigestTimeoutError(this.timeoutMs)
        );
      };
      if (controller.signal.aborted) onAbort();
      else controller.signal.addEventListener('abort', onAbort, { once: true });
    });

    let outcome: DigestTaskOutcome | undefined;
    try {
      const result = await Promise.race([rawPromise, abortPromise]);
      outcome = { status: 'success', result };
    } catch (error) {
      if (!job.cancelled) {
        outcome = { status: 'failure', error: describeError(error, '消化失败') };
      }
    } finally {
      clearTimeout(timer);
    }

    if (!job.cancelled && outcome) {
      try {
        await job.task.onSettled(outcome);
      } catch (error) {
        this.onError(`记录消化结果失败：${describeError(error, '未知错误')}`, error);
      }
    }

    if (controller.signal.aborted || job.cancelled) {
      await this.waitPending(tracked);
    }
  }

  private async waitPending(tracked: Promise<void>): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        tracked,
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, this.cancelGraceMs);
        })
      ]);
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  }
}
