import { describeError } from './error-utils';

export type ReferenceRetrievalErrorCode =
  | 'reference-not-found'
  | 'library-list-failed'
  | 'reference-trigger-failed'
  | 'library-read-failed'
  | 'attachment-not-found';

export class ReferenceRetrievalError extends Error {
  readonly code: ReferenceRetrievalErrorCode;

  constructor(code: ReferenceRetrievalErrorCode, message: string) {
    super(message);
    this.name = 'ReferenceRetrievalError';
    this.code = code;
  }
}

export function referenceNotFoundError(): ReferenceRetrievalError {
  return new ReferenceRetrievalError('reference-not-found', '引用的资料不存在');
}

export function attachmentReferenceNotFoundError(): ReferenceRetrievalError {
  return new ReferenceRetrievalError('attachment-not-found', '引用的附件不存在');
}

export function libraryListFailedError(error: unknown): ReferenceRetrievalError {
  return new ReferenceRetrievalError(
    'library-list-failed',
    `读取资料库失败：${describeError(error)}`
  );
}

export function libraryReadFailedError(
  entryTitle: string,
  error: unknown
): ReferenceRetrievalError {
  return new ReferenceRetrievalError(
    'library-read-failed',
    `读取资料「${entryTitle}」的消化产物失败：${describeError(error)}`
  );
}
