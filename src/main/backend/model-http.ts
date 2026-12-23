import {
  findProviderTemplate,
  normalizeBaseUrl,
  type ProviderTemplate
} from '../../shared/providers';
import { normalizeModelName } from '../../shared/validation';

export interface ResolvedModelCallConfig {
  readonly template: ProviderTemplate;
  readonly baseUrl: string;
  readonly model: string;
  readonly apiKey: string;
}

export type ModelCallConfigValidation =
  | { readonly ok: true; readonly config: ResolvedModelCallConfig }
  | { readonly ok: false; readonly message: string };

/** 连接测试与模型消化共用的配置防御性校验（错误文案仅用于展示）。 */
export function validateModelCallConfig(raw: unknown): ModelCallConfigValidation {
  if (typeof raw !== 'object' || raw === null) {
    return { ok: false, message: '请求配置无效' };
  }
  const input = raw as Record<string, unknown>;
  const template = findProviderTemplate(input.providerTemplateId);
  if (!template) return { ok: false, message: '未知的服务商模板' };

  let model: string;
  try {
    model = normalizeModelName(input.model);
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : '模型名称不能为空' };
  }

  let baseUrl: string;
  try {
    baseUrl = normalizeBaseUrl(input.baseUrl);
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : 'Base URL 格式无效' };
  }

  const apiKey = typeof input.apiKey === 'string' ? input.apiKey.trim() : '';
  if (template.requiresApiKey && apiKey.length === 0) {
    return { ok: false, message: '请先填写 API Key' };
  }
  return { ok: true, config: { template, baseUrl, model, apiKey } };
}

export type ModelHttpStatusCategory =
  | 'redirect'
  | 'bad-request'
  | 'invalid-api-key'
  | 'forbidden'
  | 'not-found'
  | 'timeout'
  | 'payload-too-large'
  | 'rate-limited'
  | 'server-error'
  | 'unknown';

/** 仅按 HTTP 状态分类，绝不读取错误响应体（避免服务商回显 API Key）。 */
export function classifyModelHttpStatus(status: number): ModelHttpStatusCategory {
  if (status >= 300 && status < 400) return 'redirect';
  if (status === 400) return 'bad-request';
  if (status === 401) return 'invalid-api-key';
  if (status === 403) return 'forbidden';
  if (status === 404) return 'not-found';
  if (status === 408) return 'timeout';
  if (status === 413) return 'payload-too-large';
  if (status === 429) return 'rate-limited';
  if (status >= 500) return 'server-error';
  return 'unknown';
}

export type ModelHttpErrorKind =
  | 'cancelled'
  | 'timeout'
  | 'aborted'
  | 'network'
  | 'redirect'
  | 'response-too-large'
  | 'unexpected-response'
  | 'unknown';

/** 共享模型 HTTP 请求的语义错误：调用方按 kind 分支，不匹配错误文案。 */
export class ModelHttpError extends Error {
  readonly kind: ModelHttpErrorKind;
  readonly status?: number;

  constructor(kind: ModelHttpErrorKind, message?: string, status?: number) {
    super(message ?? kind);
    this.name = 'ModelHttpError';
    this.kind = kind;
    if (status !== undefined) this.status = status;
  }
}

export interface ModelHttpRequestOptions {
  readonly fetchImpl: typeof fetch;
  readonly url: string;
  readonly init: RequestInit;
  readonly signal?: AbortSignal;
  readonly timeoutMs: number;
  readonly maxResponseBytes: number;
}

export interface ModelHttpResponse {
  readonly status: number;
  /** 仅 2xx 响应会读取受限文本；非 2xx 返回空字符串。 */
  readonly text: string;
}

const TIMEOUT_ERROR_NAMES: ReadonlySet<string> = new Set(['TimeoutError']);
const ABORT_ERROR_NAMES: ReadonlySet<string> = new Set(['AbortError']);
const NETWORK_CAUSE_NAMES: ReadonlySet<string> = new Set(['networkerror', 'fetcherror']);

function readErrorName(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null) return undefined;
  const name = (error as { name?: unknown }).name;
  return typeof name === 'string' ? name : undefined;
}

function readErrorCause(error: unknown): unknown {
  if (typeof error !== 'object' || error === null || !('cause' in error)) return undefined;
  return (error as { cause?: unknown }).cause;
}

function isTimeoutError(error: unknown): boolean {
  const name = readErrorName(error);
  if (name !== undefined && TIMEOUT_ERROR_NAMES.has(name)) return true;
  const causeName = readErrorName(readErrorCause(error));
  return causeName !== undefined && TIMEOUT_ERROR_NAMES.has(causeName);
}

function isAbortError(error: unknown): boolean {
  const name = readErrorName(error);
  if (name !== undefined && ABORT_ERROR_NAMES.has(name)) return true;
  const causeName = readErrorName(readErrorCause(error));
  return causeName !== undefined && ABORT_ERROR_NAMES.has(causeName);
}

/**
 * 识别 fetch 网络层失败：TypeError 或 cause 指向网络错误（如 ECONNREFUSED）。
 * 不读取、不输出 error.message，避免把可能携带密钥的 URL 拼进错误信息。
 */
function isNetworkError(error: unknown): boolean {
  if (error instanceof TypeError || readErrorName(error) === 'TypeError') return true;
  const cause = readErrorCause(error);
  if (cause === undefined || cause === null) return false;
  if (cause instanceof TypeError || readErrorName(cause) === 'TypeError') return true;
  if (cause instanceof Error) return true;
  if (typeof cause === 'object') {
    const causeName = readErrorName(cause);
    if (causeName !== undefined && NETWORK_CAUSE_NAMES.has(causeName.toLowerCase())) return true;
    const code = (cause as { code?: unknown }).code;
    if (typeof code === 'string' && code.length > 0) return true;
  }
  return false;
}

function discardResponseBody(response: Response): void {
  try {
    void response.body?.cancel().catch(() => undefined);
  } catch {
    // 释放连接失败不影响结果
  }
}

/**
 * 禁止跟随重定向的模型请求 fetch 包装：强制 redirect: 'manual'，任何 3xx 都立即
 * 取消/丢弃响应体并抛出类型化 ModelHttpError('redirect')，绝不读取响应体，也不把
 * 响应体或凭据拼进错误；2xx 响应原样返回，保留流式读取能力。
 */
export function createNoRedirectFetch(fetchImpl: typeof fetch): typeof fetch {
  return async (input, init) => {
    const response = await fetchImpl(input, { ...init, redirect: 'manual' });
    if (classifyModelHttpStatus(response.status) === 'redirect') {
      discardResponseBody(response);
      throw new ModelHttpError('redirect', undefined, response.status);
    }
    return response;
  };
}

async function readLimitedText(response: Response, maxBytes: number): Promise<string> {
  const body = response.body;
  if (!body) return '';
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        try {
          await reader.cancel();
        } catch {
          // ignore cancel errors
        }
        throw new ModelHttpError('response-too-large', '模型服务返回内容过大，无法解析');
      }
      chunks.push(value);
    }
  } catch (error) {
    if (!(error instanceof ModelHttpError)) {
      try {
        await reader.cancel();
      } catch {
        // 读取失败时尽力取消，避免占用连接
      }
    }
    throw error;
  } finally {
    try {
      reader.releaseLock();
    } catch {
      // 已释放时忽略
    }
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(merged);
}

/**
 * 共享的模型 HTTP 请求：禁止自动重定向、超时/外部取消统一中止、
 * 2xx 响应体受限读取（超限/失败时取消 reader 并释放锁）、非 2xx 不读取响应体。
 * 所有错误均转换为类型化 ModelHttpError，消息不包含响应体或凭据。
 */
export async function performModelRequest(
  options: ModelHttpRequestOptions
): Promise<ModelHttpResponse> {
  if (options.signal?.aborted) {
    throw new ModelHttpError('cancelled');
  }
  const controller = new AbortController();
  let timedOut = false;
  let stage: 'fetch' | 'read' = 'fetch';
  const timeoutMs = Number.isFinite(options.timeoutMs) && options.timeoutMs > 0 ? options.timeoutMs : 1;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  timer.unref?.();
  const onAbort = (): void => controller.abort();
  options.signal?.addEventListener('abort', onAbort, { once: true });

  try {
    const response = await options.fetchImpl(options.url, {
      ...options.init,
      redirect: 'manual',
      signal: controller.signal
    });
    if (response.status < 200 || response.status >= 300) {
      discardResponseBody(response);
      return { status: response.status, text: '' };
    }
    stage = 'read';
    const text = await readLimitedText(response, options.maxResponseBytes);
    return { status: response.status, text };
  } catch (error) {
    if (options.signal?.aborted) {
      throw new ModelHttpError('cancelled');
    }
    if (error instanceof ModelHttpError) {
      throw error;
    }
    if (timedOut || isTimeoutError(error)) {
      throw new ModelHttpError('timeout');
    }
    if (isAbortError(error)) {
      throw new ModelHttpError('aborted');
    }
    if (isNetworkError(error)) {
      throw new ModelHttpError('network');
    }
    if (stage === 'read') {
      throw new ModelHttpError('unexpected-response');
    }
    throw new ModelHttpError('unknown');
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener('abort', onAbort);
  }
}
