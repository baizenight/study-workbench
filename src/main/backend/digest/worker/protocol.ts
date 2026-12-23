import type { PdfOcrImage } from '../pdf/ocr-images';

/** worker_threads 消化协议（主线程 ↔ 解析 worker）。 */

export type DigestWorkerKind = 'txt' | 'md' | 'pdf' | 'pptx' | 'pdf-ocr-images';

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

export interface DigestWorkerPageMessage {
  readonly ok: true;
  readonly type: 'page';
  readonly pageNumber: number;
  readonly images: readonly PdfOcrImage[];
}

export interface DigestWorkerDoneMessage {
  readonly ok: true;
  readonly type: 'done';
  readonly pageCount: number;
}

export interface DigestWorkerFailure {
  readonly ok: false;
  readonly message: string;
  readonly errorName?: string;
  readonly errorCode?: string;
}

export type DigestWorkerResponse =
  | DigestWorkerSuccess
  | DigestWorkerPageMessage
  | DigestWorkerDoneMessage
  | DigestWorkerFailure;

/** 主线程处理完当前页后发送 ack，worker 才继续提取下一页。 */
export interface DigestWorkerAckCommand {
  readonly type: 'ack';
}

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
