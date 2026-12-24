import type { ProviderTemplateId } from '../../shared/providers';
import {
  ModelHttpError,
  classifyModelHttpStatus,
  performModelRequest,
  validateModelCallConfig
} from './model-http';
import {
  extractAnthropicCompletionText,
  extractOpenAiCompletionText
} from './model-text-extract';
import { InspirationError } from './inspiration-errors';

export interface InspirationModelConfig {
  configId?: string;
  name: string;
  providerTemplateId: ProviderTemplateId;
  baseUrl: string;
  model: string;
  apiKey: string | null;
}

export interface InspirationModelRequest {
  readonly config: InspirationModelConfig;
  readonly systemPrompt: string;
  readonly userPrompt: string;
  readonly signal?: AbortSignal;
  readonly timeoutMs?: number;
}

export interface InspirationModelClient {
  generate(request: InspirationModelRequest): Promise<string>;
}

export interface ProviderInspirationModelClientOptions {
  readonly fetchImpl?: typeof fetch;
  readonly timeoutMs?: number;
}

export interface MockInspirationModelClientOptions {
  readonly generate?: (request: InspirationModelRequest) => Promise<string> | string;
}

const DEFAULT_TIMEOUT_MS = 60_000;
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
const ANTHROPIC_VERSION = '2023-06-01';

function resolveTimeoutMs(value: number | undefined, fallback: number): number {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    return Math.floor(value);
  }
  return fallback;
}

function validateConfig(config: InspirationModelConfig) {
  const validation = validateModelCallConfig(config);
  if (!validation.ok) {
    throw new InspirationError('invalid-config', validation.message);
  }
  return validation.config;
}

function statusFailure(status: number): InspirationError {
  switch (classifyModelHttpStatus(status)) {
    case 'redirect':
      return new InspirationError(
        'request-failed',
        '模型服务返回重定向，为保护 API Key 不会跟随重定向，请检查 Base URL'
      );
    case 'bad-request':
      return new InspirationError('bad-request', '模型请求被拒绝，请检查模型名称与配置后重试');
    case 'invalid-api-key':
    case 'forbidden':
      return new InspirationError('auth', 'API Key 无效或无权限，请在「个人 → 模型设置」中检查后重试');
    case 'not-found':
      return new InspirationError('model-not-found', '模型或接口不存在，请检查 Base URL 与模型名称');
    case 'timeout':
      return new InspirationError('timeout', '模型服务响应超时，请稍后重试');
    case 'payload-too-large':
      return new InspirationError('request-failed', '提交给模型的内容过大，请稍后重试');
    case 'rate-limited':
      return new InspirationError('rate-limited', '模型服务请求过于频繁或额度不足，请稍后重试');
    case 'server-error':
      return new InspirationError('server-error', '模型服务暂时不可用，请稍后重试');
    default:
      return new InspirationError('request-failed', '模型调用失败，请稍后重试');
  }
}

function mapHttpFailure(error: unknown, signal: AbortSignal | undefined): InspirationError {
  if (signal?.aborted) return new InspirationError('cancelled', '生成已取消，请重试');
  if (!(error instanceof ModelHttpError)) {
    return new InspirationError('request-failed', '模型调用失败，请稍后重试');
  }
  switch (error.kind) {
    case 'cancelled':
      return new InspirationError('cancelled', '生成已取消，请重试');
    case 'timeout':
      return new InspirationError('timeout', '模型调用超时，请稍后重试');
    case 'aborted':
      return new InspirationError('aborted', '模型调用被中断，请重试');
    case 'network':
      return new InspirationError('network', '无法连接模型服务，请检查网络或 Base URL');
    case 'redirect':
      return new InspirationError(
        'request-failed',
        '模型服务返回重定向，为保护 API Key 不会跟随重定向，请检查 Base URL'
      );
    case 'response-too-large':
      return new InspirationError('response-too-large', '模型服务返回内容过大，无法解析');
    case 'unexpected-response':
      return new InspirationError(
        'invalid-response',
        '模型服务返回了非预期响应，可能不是兼容的模型 API'
      );
    default:
      return new InspirationError('network', '无法连接模型服务，请检查网络或 Base URL');
  }
}

function parseResponseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    throw new InspirationError(
      'invalid-response',
      '模型服务返回了非预期响应，可能不是兼容的模型 API'
    );
  }
}

/**
 * 每日灵感的真实模型客户端：复用共享的模型 HTTP 安全边界（不跟随重定向、超时/取消、
 * 响应体大小限制、非 2xx 不读响应体），按服务商协议构造非流式对话请求并提取助手文本。
 */
export function createProviderInspirationModelClient(
  options: ProviderInspirationModelClientOptions = {}
): InspirationModelClient {
  const fetchImpl = options.fetchImpl ?? fetch;
  const defaultTimeoutMs = resolveTimeoutMs(options.timeoutMs, DEFAULT_TIMEOUT_MS);

  return {
    async generate(request) {
      if (request.signal?.aborted) {
        throw new InspirationError('cancelled', '生成已取消，请重试');
      }
      const { template, baseUrl, model, apiKey } = validateConfig(request.config);
      let url: string;
      let headers: Record<string, string>;
      let body: unknown;
      if (template.protocol === 'anthropic-messages') {
        url = baseUrl.endsWith('/v1') ? `${baseUrl}/messages` : `${baseUrl}/v1/messages`;
        headers = {
          'Content-Type': 'application/json',
          'x-api-key': apiKey,
          'anthropic-version': ANTHROPIC_VERSION
        };
        body = {
          model,
          max_tokens: 1024,
          system: request.systemPrompt,
          messages: [{ role: 'user', content: request.userPrompt }]
        };
      } else {
        url = `${baseUrl}/chat/completions`;
        headers = { 'Content-Type': 'application/json' };
        if (apiKey.length > 0) headers.Authorization = `Bearer ${apiKey}`;
        body = {
          model,
          max_tokens: 1024,
          temperature: 0.7,
          stream: false,
          messages: [
            { role: 'system', content: request.systemPrompt },
            { role: 'user', content: request.userPrompt }
          ]
        };
      }

      let responseText: string;
      try {
        const response = await performModelRequest({
          fetchImpl,
          url,
          init: { method: 'POST', headers, body: JSON.stringify(body) },
          ...(request.signal ? { signal: request.signal } : {}),
          timeoutMs: resolveTimeoutMs(request.timeoutMs, defaultTimeoutMs),
          maxResponseBytes: MAX_RESPONSE_BYTES
        });
        if (response.status < 200 || response.status >= 300) {
          throw statusFailure(response.status);
        }
        responseText = response.text;
      } catch (error) {
        if (error instanceof InspirationError) throw error;
        throw mapHttpFailure(error, request.signal);
      }

      const payload = parseResponseJson(responseText);
      const text =
        template.protocol === 'anthropic-messages'
          ? extractAnthropicCompletionText(payload)
          : extractOpenAiCompletionText(payload);
      if (text === null) {
        throw new InspirationError(
          'invalid-response',
          '模型服务返回了非预期响应，可能不是兼容的模型 API'
        );
      }
      const cleaned = text.trim();
      if (!cleaned) {
        throw new InspirationError('empty', '模型没有返回灵感内容，请重试');
      }
      return cleaned;
    }
  };
}

const DEFAULT_MOCK_ITEMS = [
  { term: '边际效用递减', explanation: '每多消费一单位商品，带来的新增满足感通常会逐渐减少。' },
  { term: '机会成本', explanation: '选择一种用途时所放弃的其他用途中价值最高的那一项。' },
  { term: '间隔重复', explanation: '把复习分散到逐渐拉长的时间间隔里，更容易形成长期记忆。' },
  { term: '元认知', explanation: '对自己思考过程的觉察与调节，例如检查自己是否真正理解。' }
];

/** 离线确定性 mock：自动化测试与真机验证脚本使用，不发起任何网络请求。 */
export function createMockInspirationModelClient(
  options: MockInspirationModelClientOptions = {}
): InspirationModelClient {
  return {
    async generate(request) {
      if (options.generate) {
        const result = await options.generate(request);
        if (typeof result !== 'string' || !result.trim()) {
          throw new InspirationError('empty', '模型没有返回灵感内容，请重试');
        }
        return result;
      }
      if (request.signal?.aborted) {
        throw new InspirationError('cancelled', '生成已取消，请重试');
      }
      return JSON.stringify(DEFAULT_MOCK_ITEMS);
    }
  };
}
