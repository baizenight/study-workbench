import type { ConnectionTestResult } from '../../shared/domain';
import {
  findProviderTemplate,
  normalizeBaseUrl,
  type ProviderTemplate,
  type ProviderTemplateId
} from '../../shared/providers';
import { normalizeModelName } from '../../shared/validation';

export interface ProviderCallConfig {
  providerTemplateId: ProviderTemplateId;
  baseUrl: string;
  model: string;
  apiKey: string | null;
}

export interface ProviderAdapter {
  testConnection(config: ProviderCallConfig): Promise<ConnectionTestResult>;
}

export interface CreateProviderAdapterOptions {
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  now?: () => number;
}

const DEFAULT_TIMEOUT_MS = 8000;
const MAX_RESPONSE_BYTES = 64 * 1024;
const ANTHROPIC_VERSION = '2023-06-01';
const PING_PROMPT = 'ping';

const INVALID_KEY_MESSAGE = 'API Key 无效或无权限，请检查后重试';
const TIMEOUT_MESSAGE = '连接超时，请检查网络或 Base URL';
const NETWORK_MESSAGE = '无法连接到服务端点，请检查 Base URL 与网络';
const UNKNOWN_MESSAGE = '连接测试失败，请稍后重试';
const UNEXPECTED_RESPONSE_MESSAGE = '端点返回了非预期响应，可能不是模型 API';
const TIMEOUT_ERROR_NAMES: ReadonlySet<string> = new Set(['AbortError', 'TimeoutError']);
const NETWORK_CAUSE_NAMES: ReadonlySet<string> = new Set(['networkerror', 'fetcherror']);

interface ResolvedCallConfig {
  template: ProviderTemplate;
  baseUrl: string;
  model: string;
  apiKey: string;
}

type ConfigValidation =
  | { ok: true; config: ResolvedCallConfig }
  | { ok: false; result: ConnectionTestResult };

interface BuiltRequest {
  url: string;
  headers: Record<string, string>;
  body: string;
}

type ModelValidation = { ok: true; model: string } | { ok: false; message: string };

type BaseUrlValidation = { ok: true; value: string } | { ok: false; message: string };

function timeoutFailure(): ConnectionTestResult {
  return { ok: false, code: 'timeout', message: TIMEOUT_MESSAGE };
}

function networkFailure(): ConnectionTestResult {
  return { ok: false, code: 'network', message: NETWORK_MESSAGE };
}

function unknownFailure(): ConnectionTestResult {
  return { ok: false, code: 'unknown', message: UNKNOWN_MESSAGE };
}

function invalidConfigFailure(message: string): ConnectionTestResult {
  return { ok: false, code: 'invalid-config', message };
}

function resolveTimeoutMs(value: number | undefined): number {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    return value;
  }
  return DEFAULT_TIMEOUT_MS;
}

function validateModel(raw: unknown): ModelValidation {
  try {
    // 与工作台存储/表单共用同一套码点（code point）校验口径，避免 emoji 等字符保存成功却无法测试。
    return { ok: true, model: normalizeModelName(raw) };
  } catch (error) {
    return {
      ok: false,
      message: error instanceof Error ? error.message : '模型名称不能为空'
    };
  }
}

function unexpectedResponseFailure(): ConnectionTestResult {
  return { ok: false, code: 'invalid-config', message: UNEXPECTED_RESPONSE_MESSAGE };
}

function validateBaseUrl(raw: unknown): BaseUrlValidation {
  try {
    return { ok: true, value: normalizeBaseUrl(raw) };
  } catch (error) {
    // normalizeBaseUrl 只会抛出本仓库定义的中文校验消息，可安全透出给用户
    return { ok: false, message: error instanceof Error ? error.message : 'Base URL 格式无效' };
  }
}

/**
 * 防御性校验外部传入的配置；任何异常输入都转换为可读的 invalid-config 结果。
 */
function validateConfig(raw: unknown): ConfigValidation {
  if (typeof raw !== 'object' || raw === null) {
    return { ok: false, result: invalidConfigFailure('请求配置无效') };
  }
  const input = raw as Partial<ProviderCallConfig>;
  const template = findProviderTemplate(input.providerTemplateId);
  if (!template) {
    return { ok: false, result: invalidConfigFailure('未知的服务商模板') };
  }

  const modelValidation = validateModel(input.model);
  if (!modelValidation.ok) {
    return { ok: false, result: invalidConfigFailure(modelValidation.message) };
  }

  const baseUrlValidation = validateBaseUrl(input.baseUrl);
  if (!baseUrlValidation.ok) {
    return { ok: false, result: invalidConfigFailure(baseUrlValidation.message) };
  }

  const apiKey = typeof input.apiKey === 'string' ? input.apiKey.trim() : '';
  if (template.requiresApiKey && apiKey.length === 0) {
    return { ok: false, result: invalidConfigFailure('请先填写 API Key') };
  }

  return {
    ok: true,
    config: {
      template,
      baseUrl: baseUrlValidation.value,
      model: modelValidation.model,
      apiKey
    }
  };
}

function buildRequest(config: ResolvedCallConfig): BuiltRequest {
  const { template, baseUrl, model, apiKey } = config;

  if (template.protocol === 'anthropic-messages') {
    // Anthropic 的 Base URL 可能已包含 /v1（例如自定义代理），避免拼出 /v1/v1/messages
    const url = baseUrl.endsWith('/v1') ? `${baseUrl}/messages` : `${baseUrl}/v1/messages`;
    return {
      url,
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': apiKey,
        'anthropic-version': ANTHROPIC_VERSION
      },
      body: JSON.stringify({
        model,
        max_tokens: 1,
        messages: [{ role: 'user', content: PING_PROMPT }]
      })
    };
  }

  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (apiKey.length > 0) {
    headers.Authorization = `Bearer ${apiKey}`;
  }
  return {
    url: `${baseUrl}/chat/completions`,
    headers,
    body: JSON.stringify({
      model,
      messages: [{ role: 'user', content: PING_PROMPT }],
      max_tokens: 1,
      stream: false
    })
  };
}

/**
 * 仅依据 HTTP 状态码映射失败结果，绝不读取或拼入响应体/响应头，避免服务商回显 API Key 造成泄漏。
 */
function mapFailureStatus(status: number): ConnectionTestResult {
  if (status >= 300 && status < 400) {
    return {
      ok: false,
      code: 'invalid-config',
      message: '服务端点返回重定向，请检查 Base URL（为保护 API Key 不会跟随重定向）'
    };
  }
  switch (status) {
    case 400:
      return { ok: false, code: 'invalid-config', message: '请求配置无效，请检查 Base URL 与模型名' };
    case 401:
      return { ok: false, code: 'invalid-api-key', message: INVALID_KEY_MESSAGE };
    case 403:
      return { ok: false, code: 'forbidden', message: INVALID_KEY_MESSAGE };
    case 404:
      return { ok: false, code: 'not-found', message: '端点或模型不存在，请检查 Base URL 与模型名' };
    case 408:
      return timeoutFailure();
    case 429:
      return { ok: false, code: 'rate-limited', message: '请求过于频繁或额度不足，请稍后重试' };
    default:
      if (status >= 500) {
        return { ok: false, code: 'server-error', message: '服务端错误，请稍后重试' };
      }
      return { ok: false, code: 'unknown', message: `连接测试失败（HTTP ${status}），请检查配置后重试` };
  }
}

function readErrorName(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null) {
    return undefined;
  }
  const name = (error as { name?: unknown }).name;
  return typeof name === 'string' ? name : undefined;
}

function readErrorCause(error: unknown): unknown {
  if (typeof error !== 'object' || error === null || !('cause' in error)) {
    return undefined;
  }
  return (error as { cause?: unknown }).cause;
}

function isTimeoutError(error: unknown, timedOut: boolean, signalAborted: boolean): boolean {
  if (timedOut || signalAborted) {
    return true;
  }
  const name = readErrorName(error);
  if (name !== undefined && TIMEOUT_ERROR_NAMES.has(name)) {
    return true;
  }
  const causeName = readErrorName(readErrorCause(error));
  return causeName !== undefined && TIMEOUT_ERROR_NAMES.has(causeName);
}

/**
 * 识别 fetch 网络层失败：TypeError 或 cause 指向网络错误（如 ECONNREFUSED）。
 * 不读取、不输出 error.message，避免把可能携带密钥的 URL 拼进结果。
 */
function isNetworkError(error: unknown): boolean {
  if (error instanceof TypeError || readErrorName(error) === 'TypeError') {
    return true;
  }
  const cause = readErrorCause(error);
  if (cause === undefined || cause === null) {
    return false;
  }
  if (cause instanceof TypeError || readErrorName(cause) === 'TypeError') {
    return true;
  }
  if (cause instanceof Error) {
    return true;
  }
  if (typeof cause === 'object') {
    const causeName = readErrorName(cause);
    if (causeName !== undefined && NETWORK_CAUSE_NAMES.has(causeName.toLowerCase())) {
      return true;
    }
    const code = (cause as { code?: unknown }).code;
    if (typeof code === 'string' && code.length > 0) {
      return true;
    }
  }
  return false;
}

function discardResponseBody(response: Response): void {
  try {
    void response.body?.cancel().catch(() => undefined);
  } catch {
    // 仅用于释放连接，取消失败不影响连接测试结果
  }
}

type LimitedBodyResult = { ok: true; text: string } | { ok: false; reason: 'too-large' | 'empty' };

async function readLimitedResponseBody(
  response: Response,
  maxBytes: number
): Promise<LimitedBodyResult> {
  const body = response.body;
  if (!body) {
    return { ok: false, reason: 'empty' };
  }
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        try {
          await reader.cancel();
        } catch {
          // 取消失败不影响结果映射
        }
        return { ok: false, reason: 'too-large' };
      }
      chunks.push(value);
    }
  } catch (error) {
    try {
      await reader.cancel();
    } catch {
      // 忽略取消失败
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
  return { ok: true, text: new TextDecoder().decode(merged) };
}

function isJsonRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * 校验最小成功响应结构：OpenAI 兼容需要非空 choices（且包含 message/delta/text 之一），
 * Anthropic Messages 需要 type === 'message' 且包含 content 数组。
 * 只返回布尔值，绝不把响应体内容拼进错误信息。
 */
function isValidProviderResponse(template: ProviderTemplate, text: string): boolean {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text) as unknown;
  } catch {
    return false;
  }
  if (!isJsonRecord(parsed)) return false;
  if (template.protocol === 'anthropic-messages') {
    return parsed.type === 'message' && Array.isArray(parsed.content);
  }
  if (!Array.isArray(parsed.choices) || parsed.choices.length === 0) return false;
  return parsed.choices.some(
    (choice) =>
      isJsonRecord(choice) &&
      (isJsonRecord(choice.message) ||
        isJsonRecord(choice.delta) ||
        typeof choice.text === 'string')
  );
}

export function createProviderAdapter(options: CreateProviderAdapterOptions = {}): ProviderAdapter {
  const opts = options ?? {};
  const timeoutMs = resolveTimeoutMs(opts.timeoutMs);
  const now = opts.now ?? Date.now;

  return {
    async testConnection(config: ProviderCallConfig): Promise<ConnectionTestResult> {
      try {
        const validation = validateConfig(config);
        if (!validation.ok) {
          return validation.result;
        }

        const request = buildRequest(validation.config);
        const fetchImpl = opts.fetchImpl ?? globalThis.fetch;
        if (typeof fetchImpl !== 'function') {
          return unknownFailure();
        }

        const controller = new AbortController();
        let timedOut = false;
        const timer = setTimeout(() => {
          timedOut = true;
          controller.abort();
        }, timeoutMs);
        const startedAt = now();

        try {
          const response = await fetchImpl(request.url, {
            method: 'POST',
            headers: request.headers,
            body: request.body,
            redirect: 'manual',
            signal: controller.signal
          });
          if (response.status >= 200 && response.status < 300) {
            let body: LimitedBodyResult;
            try {
              body = await readLimitedResponseBody(response, MAX_RESPONSE_BYTES);
            } catch (error) {
              if (isTimeoutError(error, timedOut, controller.signal.aborted)) {
                return timeoutFailure();
              }
              if (isNetworkError(error)) {
                return networkFailure();
              }
              return unexpectedResponseFailure();
            }
            if (!body.ok || !isValidProviderResponse(validation.config.template, body.text)) {
              return unexpectedResponseFailure();
            }
            const latencyMs = Math.max(0, Math.round(now() - startedAt));
            return { ok: true, message: '连接成功', latencyMs };
          }
          discardResponseBody(response);
          return mapFailureStatus(response.status);
        } catch (error) {
          if (isTimeoutError(error, timedOut, controller.signal.aborted)) {
            return timeoutFailure();
          }
          if (isNetworkError(error)) {
            return networkFailure();
          }
          return unknownFailure();
        } finally {
          clearTimeout(timer);
        }
      } catch {
        return unknownFailure();
      }
    }
  };
}
