import type { ConnectionTestResult } from '../../shared/domain';
import type { ProviderTemplate, ProviderTemplateId } from '../../shared/providers';
import {
  ModelHttpError,
  classifyModelHttpStatus,
  performModelRequest,
  validateModelCallConfig,
  type ResolvedModelCallConfig
} from './model-http';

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

interface BuiltRequest {
  url: string;
  headers: Record<string, string>;
  body: string;
}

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

function unexpectedResponseFailure(): ConnectionTestResult {
  return { ok: false, code: 'invalid-config', message: UNEXPECTED_RESPONSE_MESSAGE };
}

function resolveTimeoutMs(value: number | undefined): number {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    return value;
  }
  return DEFAULT_TIMEOUT_MS;
}

function buildRequest(config: ResolvedModelCallConfig): BuiltRequest {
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
 * 仅依据 HTTP 状态码分类映射失败结果，绝不读取或拼入响应体/响应头，避免服务商回显 API Key 造成泄漏。
 */
function mapFailureStatus(status: number): ConnectionTestResult {
  switch (classifyModelHttpStatus(status)) {
    case 'redirect':
      return {
        ok: false,
        code: 'invalid-config',
        message: '服务端点返回重定向，请检查 Base URL（为保护 API Key 不会跟随重定向）'
      };
    case 'bad-request':
      return { ok: false, code: 'invalid-config', message: '请求配置无效，请检查 Base URL 与模型名' };
    case 'invalid-api-key':
      return { ok: false, code: 'invalid-api-key', message: INVALID_KEY_MESSAGE };
    case 'forbidden':
      return { ok: false, code: 'forbidden', message: INVALID_KEY_MESSAGE };
    case 'not-found':
      return { ok: false, code: 'not-found', message: '端点或模型不存在，请检查 Base URL 与模型名' };
    case 'timeout':
      return timeoutFailure();
    case 'rate-limited':
      return { ok: false, code: 'rate-limited', message: '请求过于频繁或额度不足，请稍后重试' };
    case 'server-error':
      return { ok: false, code: 'server-error', message: '服务端错误，请稍后重试' };
    default:
      return { ok: false, code: 'unknown', message: `连接测试失败（HTTP ${status}），请检查配置后重试` };
  }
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

function mapHttpFailure(error: unknown): ConnectionTestResult {
  if (!(error instanceof ModelHttpError)) return unknownFailure();
  switch (error.kind) {
    case 'timeout':
    case 'aborted':
      return timeoutFailure();
    case 'network':
      return networkFailure();
    case 'response-too-large':
    case 'unexpected-response':
      return unexpectedResponseFailure();
    default:
      return unknownFailure();
  }
}

export function createProviderAdapter(options: CreateProviderAdapterOptions = {}): ProviderAdapter {
  const opts = options ?? {};
  const timeoutMs = resolveTimeoutMs(opts.timeoutMs);
  const now = opts.now ?? Date.now;

  return {
    async testConnection(config: ProviderCallConfig): Promise<ConnectionTestResult> {
      try {
        const validation = validateModelCallConfig(config);
        if (!validation.ok) return invalidConfigFailure(validation.message);

        const request = buildRequest(validation.config);
        const fetchImpl = opts.fetchImpl ?? globalThis.fetch;
        if (typeof fetchImpl !== 'function') return unknownFailure();

        const startedAt = now();
        try {
          const response = await performModelRequest({
            fetchImpl,
            url: request.url,
            init: { method: 'POST', headers: request.headers, body: request.body },
            timeoutMs,
            maxResponseBytes: MAX_RESPONSE_BYTES
          });
          if (response.status < 200 || response.status >= 300) {
            return mapFailureStatus(response.status);
          }
          if (!isValidProviderResponse(validation.config.template, response.text)) {
            return unexpectedResponseFailure();
          }
          const latencyMs = Math.max(0, Math.round(now() - startedAt));
          return { ok: true, message: '连接成功', latencyMs };
        } catch (error) {
          return mapHttpFailure(error);
        }
      } catch {
        return unknownFailure();
      }
    }
  };
}
