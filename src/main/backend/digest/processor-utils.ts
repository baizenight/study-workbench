import type { DigestInput, DigestResult, DigestRunOptions } from '../digest';
import { DEFAULT_DIGEST_TIMEOUT_MS } from '../digest';
import { describeError } from '../library-manifest';
import {
  DigestCancelledError,
  DigestResourceLimitError,
  DigestTimeoutError,
  normalizeAbortError,
  throwIfAborted
} from './errors';
import { PdfDigestError } from './pdf/errors';
import { buildDigestMetadata } from './metadata';

export const MAX_DIGEST_MARKDOWN_CHARS = 1_000_000;

export type DigestControlError =
  | DigestCancelledError
  | DigestTimeoutError
  | DigestResourceLimitError;

export function isDigestControlError(error: unknown): error is DigestControlError {
  return (
    error instanceof DigestCancelledError ||
    error instanceof DigestTimeoutError ||
    error instanceof DigestResourceLimitError
  );
}

export function normalizeDigestError(
  error: unknown,
  signal: AbortSignal | undefined
): Error {
  const normalized = normalizeAbortError(error, signal);
  if (isDigestControlError(normalized)) return normalized;
  return normalized instanceof Error ? normalized : new Error(String(normalized));
}

/** 读取资料库安全读取入口；保留取消/超时语义。 */
export async function readDigestSourceBytes(
  input: DigestInput,
  signal: AbortSignal | undefined,
  options: { rejectEmpty?: boolean } = {}
): Promise<Uint8Array> {
  throwIfAborted(signal);
  if (!input.readSource) {
    throw new Error('缺少资料库安全读取入口，无法读取源文件');
  }
  try {
    const bytes = await input.readSource({ signal });
    throwIfAborted(signal);
    if (options.rejectEmpty && (!(bytes instanceof Uint8Array) || bytes.byteLength === 0)) {
      throw new Error('源文件为空，无法消化');
    }
    return bytes;
  } catch (error) {
    throw normalizeAbortError(error, signal);
  }
}

/**
 * 将任意处理器错误转换为面向用户的失败错误：
 * 控制错误保持原类型；PdfDigestError 保留类型与 code（供 OCR 回退按 code 判定）；其它错误安全描述。
 */
export function toDigestFailure(
  error: unknown,
  signal: AbortSignal | undefined,
  fileName: string,
  fallback: string
): Error {
  const normalized = normalizeDigestError(error, signal);
  if (isDigestControlError(normalized)) return normalized;
  if (normalized instanceof PdfDigestError) return normalized;
  const message = describeError(normalized, fallback);
  return new Error(message === fallback ? `${fileName}：${fallback}` : message);
}

export function readDigestTimeoutMs(runOptions?: DigestRunOptions): number {
  return Math.max(1, Math.floor(runOptions?.timeoutMs ?? DEFAULT_DIGEST_TIMEOUT_MS));
}

export function ensureTrailingNewline(value: string): string {
  const trimmed = value.replace(/\r\n?/g, '\n').trim();
  return `${trimmed}\n`;
}

export function assertMarkdownLength(markdown: string): void {
  if (markdown.length > MAX_DIGEST_MARKDOWN_CHARS) {
    throw new DigestResourceLimitError(
      `消化产物超过长度上限（最多 ${MAX_DIGEST_MARKDOWN_CHARS} 字符），请拆分资料或缩小范围后重试`
    );
  }
}

export function finalizeDigestResult(markdown: string, title: string): DigestResult {
  const cleaned = ensureTrailingNewline(markdown);
  assertMarkdownLength(cleaned);
  const metadata = buildDigestMetadata(cleaned, title);
  return { markdown: cleaned, summary: metadata.summary, keywords: metadata.keywords };
}

/** 模型驱动处理器共享执行包装：统一控制错误、长度上限、元数据与失败文案。 */
export async function runModelDigestProcessor(
  input: DigestInput,
  runOptions: DigestRunOptions | undefined,
  fallback: string,
  work: (signal: AbortSignal | undefined, timeoutMs: number) => Promise<string>
): Promise<DigestResult> {
  const signal = runOptions?.signal;
  const timeoutMs = readDigestTimeoutMs(runOptions);
  try {
    throwIfAborted(signal);
    const markdown = await work(signal, timeoutMs);
    throwIfAborted(signal);
    return finalizeDigestResult(markdown, input.title);
  } catch (error) {
    throw toDigestFailure(error, signal, input.fileName, fallback);
  }
}
