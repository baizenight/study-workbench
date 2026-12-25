import { createAnthropic } from '@ai-sdk/anthropic';
import { createOpenAI } from '@ai-sdk/openai';
import {
  APICallError,
  LoadAPIKeyError,
  NoSuchModelError,
  ToolLoopAgent,
  jsonSchema,
  stepCountIs,
  tool,
  type LanguageModel,
  type ModelMessage,
  type ToolSet
} from 'ai';
import {
  findProviderTemplate,
  normalizeBaseUrl,
  type ProviderTemplate
} from '../../shared/providers';
import {
  AgentRuntimeError,
  isAbortError,
  messagesContainImageAttachment,
  visionCapabilityMissingMessage,
  type AgentRuntime,
  type AgentRuntimeMessage,
  type AgentRuntimeModelConfig,
  type AgentRuntimeRequest
} from './agent-runtime';
import {
  classifyModelHttpStatus,
  createNoRedirectFetch,
  ModelHttpError
} from './model-http';
import { CHAT_BASE_SYSTEM_PROMPT } from './system-prompt';

export interface CreateAiSdkAgentRuntimeOptions {
  /** 可注入的 fetch 实现（默认使用全局 fetch），便于测试与网络层治理。 */
  readonly fetchImpl?: typeof fetch;
  /** 可注入的模型工厂；提供时优先于内置的 OpenAI/Anthropic 服务商构造。 */
  readonly createModel?: (config: AgentRuntimeModelConfig) => LanguageModel;
}

const AGENT_ID = 'study-workbench-chat';

const REDIRECT_ERROR_MESSAGE =
  '服务端点返回重定向，请检查 Base URL 后重试（为保护 API Key 不会跟随重定向）';

const NETWORK_ERROR_CODES: ReadonlySet<string> = new Set([
  'ECONNREFUSED',
  'ECONNRESET',
  'ENOTFOUND',
  'EAI_AGAIN',
  'ETIMEDOUT',
  'EPIPE',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_HEADERS_TIMEOUT',
  'UND_ERR_BODY_TIMEOUT',
  'UND_ERR_SOCKET'
]);

interface ResolvedModelConfig {
  readonly template: ProviderTemplate;
  readonly baseUrl: string;
  readonly modelId: string;
  readonly apiKey: string;
}

function createAbortError(): Error {
  const error = new Error('已取消生成');
  error.name = 'AbortError';
  return error;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function resolveModelConfig(model: AgentRuntimeModelConfig): ResolvedModelConfig {
  const template = findProviderTemplate(model.providerTemplateId);
  if (!template) {
    throw new AgentRuntimeError('model-config');
  }

  const apiKey = typeof model.apiKey === 'string' ? model.apiKey.trim() : '';
  if (template.requiresApiKey && apiKey.length === 0) {
    const name =
      typeof model.name === 'string' && model.name.trim().length > 0
        ? model.name.trim()
        : '当前模型';
    throw new AgentRuntimeError(
      'model-config',
      `模型「${name}」缺少 API Key，请在「个人 → 模型设置」中补充后重试`
    );
  }

  let baseUrl: string;
  try {
    baseUrl = normalizeBaseUrl(model.baseUrl);
  } catch {
    throw new AgentRuntimeError('model-config');
  }

  const modelId = typeof model.model === 'string' ? model.model.trim() : '';
  if (modelId.length === 0) {
    throw new AgentRuntimeError('model-config');
  }

  return { template, baseUrl, modelId, apiKey };
}

/** 无 API Key 的自定义/Ollama 端点不发送空的 Authorization 头。 */
function stripAuthorizationHeader(fetchImpl: typeof fetch): typeof fetch {
  return (input, init) => {
    if (!init?.headers) return fetchImpl(input, init);
    const headers = new Headers(init.headers);
    if (!headers.has('authorization')) return fetchImpl(input, init);
    headers.delete('authorization');
    return fetchImpl(input, { ...init, headers });
  };
}

function createLanguageModel(
  config: AgentRuntimeModelConfig,
  resolved: ResolvedModelConfig,
  options: CreateAiSdkAgentRuntimeOptions
): LanguageModel {
  if (options.createModel) {
    return options.createModel(config);
  }
  const baseFetch = options.fetchImpl ?? globalThis.fetch;
  if (typeof baseFetch !== 'function') {
    throw new AgentRuntimeError('unknown');
  }
  const fetchImpl = createNoRedirectFetch(baseFetch);

  if (resolved.template.protocol === 'anthropic-messages') {
    const baseURL = resolved.baseUrl.endsWith('/v1')
      ? resolved.baseUrl
      : `${resolved.baseUrl}/v1`;
    const anthropic = createAnthropic({ baseURL, apiKey: resolved.apiKey, fetch: fetchImpl });
    return anthropic.messages(resolved.modelId);
  }

  const providerFetch =
    resolved.apiKey.length === 0 ? stripAuthorizationHeader(fetchImpl) : fetchImpl;
  const openai = createOpenAI({
    baseURL: resolved.baseUrl,
    apiKey: resolved.apiKey,
    fetch: providerFetch
  });
  return openai.chat(resolved.modelId);
}
function collectErrorNodes(error: unknown): unknown[] {
  const nodes: unknown[] = [];
  const seen = new Set<object>();
  const visit = (value: unknown): void => {
    if (value === null || value === undefined) return;
    if (typeof value === 'object') {
      if (seen.has(value)) return;
      seen.add(value);
    } else if (nodes.includes(value)) {
      return;
    }
    nodes.push(value);
    if (typeof value !== 'object') return;
    const record = value as Record<string, unknown>;
    if (Array.isArray(record.errors)) {
      for (let index = record.errors.length - 1; index >= 0; index -= 1) {
        visit(record.errors[index]);
      }
    }
    if (record.lastError !== undefined) visit(record.lastError);
    if (record.cause !== undefined) visit(record.cause);
  };
  visit(error);
  return nodes;
}

function readStatus(node: unknown): number | undefined {
  if (!isRecord(node)) return undefined;
  for (const key of ['statusCode', 'status'] as const) {
    const value = node[key];
    if (typeof value === 'number' && Number.isFinite(value)) return value;
  }
  return undefined;
}

function hasErrorName(node: unknown, name: string): boolean {
  return isRecord(node) && node.name === name;
}

function isNetworkFailure(node: unknown): boolean {
  if (node instanceof TypeError) return true;
  if (!isRecord(node)) return false;
  if (node.name === 'TypeError' || node.name === 'FetchError') return true;
  const code = node.code;
  return typeof code === 'string' && NETWORK_ERROR_CODES.has(code);
}

function createRedirectError(): AgentRuntimeError {
  return new AgentRuntimeError('network', REDIRECT_ERROR_MESSAGE);
}

function isRedirectFailure(node: unknown): boolean {
  if (node instanceof ModelHttpError && node.kind === 'redirect') return true;
  const status = readStatus(node);
  return status !== undefined && classifyModelHttpStatus(status) === 'redirect';
}

function classifyNode(node: unknown): AgentRuntimeError | undefined {
  if (LoadAPIKeyError.isInstance(node) || hasErrorName(node, 'AI_LoadAPIKeyError')) {
    return new AgentRuntimeError('model-config');
  }
  if (NoSuchModelError.isInstance(node) || hasErrorName(node, 'AI_NoSuchModelError')) {
    return new AgentRuntimeError('model-not-found');
  }

  const status = readStatus(node);
  if (status !== undefined) {
    switch (classifyModelHttpStatus(status)) {
      case 'redirect':
        return createRedirectError();
      case 'invalid-api-key':
      case 'forbidden':
        return new AgentRuntimeError('auth');
      case 'not-found':
        return new AgentRuntimeError('model-not-found');
      case 'timeout':
      case 'rate-limited':
      case 'server-error':
        return new AgentRuntimeError('network');
      case 'bad-request':
      case 'payload-too-large':
      case 'unknown':
        return new AgentRuntimeError('unknown');
    }
  }

  if (APICallError.isInstance(node) || hasErrorName(node, 'AI_APICallError')) {
    return new AgentRuntimeError('network');
  }
  if (isNetworkFailure(node)) {
    return new AgentRuntimeError('network');
  }
  return undefined;
}

/** 始终返回固定中文文案的 AgentRuntimeError 或 AbortError，绝不携带原始错误详情。 */
function normalizeFailure(error: unknown): Error {
  if (isAbortError(error)) return createAbortError();
  const nodes = collectErrorNodes(error);
  for (const node of nodes) {
    if (isAbortError(node)) return createAbortError();
  }
  for (const node of nodes) {
    if (isRedirectFailure(node)) return createRedirectError();
  }
  for (const node of nodes) {
    const classified = classifyNode(node);
    if (classified) return classified;
  }
  return new AgentRuntimeError('unknown');
}

/**
 * 把主进程运行时消息转为 AI SDK 消息：
 * - 无附件的消息保持纯字符串 content，既有请求体不变；
 * - 带图片附件的用户消息使用多模态 content parts（image 为二进制，由服务商编码为 base64）；
 * - 文本附件正文只通过本轮显式触发的 library_search 工具提供，不内联到消息。
 */
function toModelMessages(messages: readonly AgentRuntimeMessage[]): ModelMessage[] {
  return messages.map((message) => {
    if (message.role === 'assistant') {
      return { role: 'assistant', content: message.content };
    }
    const attachments = message.attachments ?? [];
    if (attachments.length === 0) {
      return { role: 'user', content: message.content };
    }
    const parts: Array<
      | { type: 'text'; text: string }
      | { type: 'image'; image: Uint8Array; mediaType: string }
    > = [];
    if (message.content.trim().length > 0) {
      parts.push({ type: 'text', text: message.content });
    }
    for (const attachment of attachments) {
      if (attachment.kind === 'image') {
        parts.push({
          type: 'image',
          image: attachment.bytes,
          mediaType: attachment.mimeType
        });
      }
    }
    if (parts.length === 0) return { role: 'user', content: message.content };
    return { role: 'user', content: parts };
  });
}

/** 仅当本次请求提供了应用内工具时才注入 AI SDK tools，保持无工具请求体不变。 */
function createAiSdkTools(request: AgentRuntimeRequest): ToolSet | undefined {
  const definitions = request.tools ?? [];
  if (definitions.length === 0) return undefined;
  const tools: ToolSet = {};
  for (const definition of definitions) {
    tools[definition.name] = tool({
      description: definition.description,
      inputSchema: jsonSchema(definition.inputSchema as Parameters<typeof jsonSchema>[0]),
      execute: async (input, options) => {
        const result = await definition.execute(input);
        if (request.onToolEvent) {
          await request.onToolEvent({
            type: 'tool-result',
            toolName: definition.name,
            toolCallId: options.toolCallId,
            output: result.output,
            ...(result.displayMarkdown !== undefined
              ? { displayMarkdown: result.displayMarkdown }
              : {})
          });
        }
        return result.output;
      }
    });
  }
  return tools;
}

export function createAiSdkAgentRuntime(
  options: CreateAiSdkAgentRuntimeOptions = {}
): AgentRuntime {
  return {
    async *stream(request: AgentRuntimeRequest): AsyncGenerator<string, void, undefined> {
      if (request.signal.aborted) {
        throw createAbortError();
      }

      const modelConfig = request.model;
      if (!modelConfig) {
        throw new AgentRuntimeError('model-config');
      }
      const resolved = resolveModelConfig(modelConfig);
      if (
        messagesContainImageAttachment(request.messages) &&
        !(modelConfig.capabilities ?? []).includes('vision')
      ) {
        throw new AgentRuntimeError(
          'model-config',
          visionCapabilityMissingMessage(modelConfig.name)
        );
      }
      const controller = new AbortController();
      const onAbort = (): void => controller.abort();
      request.signal.addEventListener('abort', onAbort, { once: true });

      try {
        if (request.signal.aborted || controller.signal.aborted) {
          throw createAbortError();
        }

        const model = createLanguageModel(modelConfig, resolved, options);
        let streamError: unknown;
        let hasStreamError = false;
        const tools = createAiSdkTools(request);
        const agent = new ToolLoopAgent({
          id: AGENT_ID,
          model,
          instructions: request.systemPrompt ?? CHAT_BASE_SYSTEM_PROMPT,
          maxRetries: 0,
          ...(tools ? { tools, stopWhen: stepCountIs(8) } : {}),
          ...(request.tools?.some((tool) => tool.name === 'library_search')
            ? {
                prepareStep: ({ stepNumber }: { stepNumber: number }) =>
                  stepNumber === 0
                    ? { toolChoice: { type: 'tool' as const, toolName: 'library_search' } }
                    : { toolChoice: 'auto' as const }
              }
            : {}),
          onError: (event) => {
            if (!hasStreamError) {
              hasStreamError = true;
              streamError = event.error;
            }
          }
        });

        const messages: ModelMessage[] = toModelMessages(request.messages);

        const result = await agent.stream({
          messages,
          abortSignal: controller.signal
        });

        for await (const delta of result.textStream) {
          if (request.signal.aborted || controller.signal.aborted) {
            throw createAbortError();
          }
          if (typeof delta === 'string' && delta.length > 0) {
            yield delta;
          }
        }

        if (request.signal.aborted || controller.signal.aborted) {
          throw createAbortError();
        }
        if (hasStreamError) {
          throw normalizeFailure(streamError);
        }
      } catch (error) {
        if (request.signal.aborted || controller.signal.aborted) {
          throw createAbortError();
        }
        if (isAbortError(error)) {
          throw createAbortError();
        }
        if (error instanceof AgentRuntimeError) {
          throw error;
        }
        throw normalizeFailure(error);
      } finally {
        request.signal.removeEventListener('abort', onAbort);
        if (!controller.signal.aborted) {
          controller.abort();
        }
      }
    }
  };
}
