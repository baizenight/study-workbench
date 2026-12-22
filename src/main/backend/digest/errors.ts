/**
 * 消化取消 / 超时语义的共享错误类型，避免各处用 message 子串判断取消。
 * DigestScheduler 取消时以 DigestCancelledError 作为 abort reason，超时时以 DigestTimeoutError 作为 abort reason。
 */
export const DIGEST_CANCELLED_MESSAGE = '消化已取消';

export class DigestCancelledError extends Error {
  readonly code = 'DIGEST_CANCELLED';

  constructor(message = DIGEST_CANCELLED_MESSAGE) {
    super(message);
    this.name = 'DigestCancelledError';
  }
}

export class DigestTimeoutError extends Error {
  readonly code = 'DIGEST_TIMEOUT';
  readonly timeoutMs: number;

  constructor(timeoutMs: number, message = `消化超时（超过 ${timeoutMs} 毫秒）`) {
    super(message);
    this.name = 'DigestTimeoutError';
    this.timeoutMs = timeoutMs;
  }
}

export class DigestResourceLimitError extends Error {
  readonly code = 'DIGEST_RESOURCE_LIMIT';

  constructor(message: string) {
    super(message);
    this.name = 'DigestResourceLimitError';
  }
}

export function cancellationReason(signal: AbortSignal): Error {
  const reason: unknown = signal.reason;
  if (reason instanceof Error) {
    if (reason.name === 'AbortError') return new DigestCancelledError();
    return reason;
  }
  return new DigestCancelledError();
}

/** signal 已取消/超时时抛出包含真实原因的 Error（取消为 DigestCancelledError，超时为 DigestTimeoutError）。 */
export function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted) throw cancellationReason(signal);
}

/** 把底层 AbortError 归一为取消/超时原因，其它错误原样返回。 */
export function normalizeAbortError(error: unknown, signal: AbortSignal | undefined): unknown {
  if (signal?.aborted) return cancellationReason(signal);
  if (error instanceof Error && error.name === 'AbortError') return new DigestCancelledError();
  return error;
}

export function isDigestCancellationError(error: unknown): boolean {
  return error instanceof DigestCancelledError;
}

export function isDigestResourceLimitError(error: unknown): boolean {
  return error instanceof DigestResourceLimitError;
}
