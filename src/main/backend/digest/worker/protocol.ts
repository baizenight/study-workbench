/** worker_threads 消化协议（主线程 ↔ 解析 worker）。 */

export type DigestWorkerKind = 'txt' | 'md' | 'pdf' | 'pptx';

export interface DigestWorkerRequest {
  readonly kind: DigestWorkerKind;
  readonly title: string;
  readonly fileName: string;
  readonly bytes: Uint8Array;
  readonly timeoutMs: number;
}

export interface DigestWorkerSuccess {
  readonly ok: true;
  readonly markdown: string;
}

export interface DigestWorkerFailure {
  readonly ok: false;
  readonly message: string;
  readonly errorName?: string;
}

export type DigestWorkerResponse = DigestWorkerSuccess | DigestWorkerFailure;

/** 单个解析 worker 的默认资源上限（避免异常输入拖垮主进程）。 */
export const DEFAULT_WORKER_RESOURCE_LIMITS = {
  maxOldGenerationSizeMb: 256,
  maxYoungGenerationSizeMb: 64,
  stackSizeMb: 8
} as const;

export type WorkerResourceLimits = {
  readonly maxOldGenerationSizeMb?: number;
  readonly maxYoungGenerationSizeMb?: number;
  readonly stackSizeMb?: number;
};
