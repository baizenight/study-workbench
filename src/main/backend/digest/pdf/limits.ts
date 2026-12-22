import {
  DigestResourceLimitError,
  DigestTimeoutError,
  cancellationReason,
  normalizeAbortError,
  throwIfAborted
} from '../errors';

/** PDF 本地解析的统一资源上限（页数、文本、图片、流解压与输出大小）。 */
export const PDF_LIMITS = {
  maxInputBytes: 256 * 1024 * 1024,
  maxPages: 2000,
  maxTextItemsPerPage: 10_000,
  maxTextCharsPerPage: 500_000,
  maxTotalTextChars: 4_000_000,
  maxOutputChars: 2_000_000,
  maxOperatorsPerPage: 1_000_000,
  maxImagesPerPage: 10_000,
  maxDeclaredStreamBytes: 64 * 1024 * 1024,
  maxInflatedStreamBytes: 32 * 1024 * 1024,
  maxTotalInflatedStreamBytes: 64 * 1024 * 1024,
  maxScannedStreams: 20_000,
  maxImagePixels: 64 * 1024 * 1024,
  parseBudgetMs: 90_000
} as const;

/**
 * 单次 PDF 解析的时间预算与取消检查器。
 * 每个异步边界、页间和长循环都通过它检查 AbortSignal 与真实时钟，
 * 避免只在入口检查导致取消/超时失效。
 */
export class PdfBudget {
  private readonly startedAt = Date.now();
  readonly signal: AbortSignal | undefined;
  private readonly budgetMs: number;

  constructor(signal: AbortSignal | undefined, budgetMs: number = PDF_LIMITS.parseBudgetMs) {
    this.signal = signal;
    this.budgetMs = budgetMs;
  }

  check(): void {
    if (this.signal?.aborted) throw cancellationReason(this.signal);
    if (Date.now() - this.startedAt > this.budgetMs) {
      if (this.signal?.aborted) throw cancellationReason(this.signal);
      throw new DigestTimeoutError(
        this.budgetMs,
        `PDF 解析超时（超过 ${this.budgetMs} 毫秒）`
      );
    }
  }

  /** 让 pdfjs 的异步操作与取消信号竞速，取消/超时立即返回真实原因。 */
  await<T>(promise: Promise<T>): Promise<T> {
    this.check();
    const signal = this.signal;
    if (!signal) return promise;
    return new Promise<T>((resolve, reject) => {
      let settled = false;
      const finish = (action: () => void): void => {
        if (settled) return;
        settled = true;
        signal.removeEventListener('abort', onAbort);
        action();
      };
      const onAbort = (): void => finish(() => reject(cancellationReason(signal)));
      signal.addEventListener('abort', onAbort, { once: true });
      promise.then(
        (value) => finish(() => resolve(value)),
        (error: unknown) => finish(() => reject(normalizeAbortError(error, signal)))
      );
    });
  }

  /** 页间让出一次宏任务，使外部定时器触发的取消/超时能够及时生效。 */
  async yield(): Promise<void> {
    this.check();
    await new Promise<void>((resolve) => setImmediate(resolve));
    this.check();
  }

  assertOutputLength(length: number): void {
    if (length > PDF_LIMITS.maxOutputChars) {
      throw new DigestResourceLimitError(
        `PDF 输出 Markdown 超过上限（最多 ${PDF_LIMITS.maxOutputChars} 字符）`
      );
    }
  }
}
