import { createServer, type IncomingHttpHeaders, type IncomingMessage, type ServerResponse } from 'node:http';
import { createOpenAI } from '@ai-sdk/openai';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  AgentRuntimeError,
  isAbortError,
  type AgentRuntimeModelConfig,
  type AgentRuntimeRequest
} from '../../src/main/backend/agent-runtime';
import { createAiSdkAgentRuntime } from '../../src/main/backend/ai-sdk-agent-runtime';
import { CHAT_BASE_SYSTEM_PROMPT } from '../../src/main/backend/system-prompt';
import { chatErrorMessage, type ChatErrorCode } from '../../src/shared/chat';
import type { ProviderTemplateId } from '../../src/shared/providers';

interface CapturedRequest {
  method: string | undefined;
  url: string | undefined;
  headers: IncomingHttpHeaders;
  body: string;
}

type TestRequestHandler = (
  req: IncomingMessage,
  res: ServerResponse,
  body: string
) => void | Promise<void>;

interface TestServer {
  baseUrl: string;
  port: number;
  requests: CapturedRequest[];
  close: () => Promise<void>;
}

const openServers: TestServer[] = [];

afterEach(async () => {
  vi.restoreAllMocks();
  const servers = openServers.splice(0);
  await Promise.all(servers.map((server) => server.close()));
});

async function startServer(handler: TestRequestHandler): Promise<TestServer> {
  const requests: CapturedRequest[] = [];
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      const body = Buffer.concat(chunks).toString('utf8');
      requests.push({ method: req.method, url: req.url, headers: req.headers, body });
      Promise.resolve(handler(req, res, body)).catch(() => {
        res.destroy();
      });
    });
    req.on('error', () => {
      res.destroy();
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });

  const address = server.address();
  if (address === null || typeof address === 'string') {
    throw new Error('测试服务器未返回 TCP 端口');
  }

  let closed = false;
  const testServer: TestServer = {
    baseUrl: `http://127.0.0.1:${address.port}`,
    port: address.port,
    requests,
    close: () => {
      if (closed) return Promise.resolve();
      closed = true;
      return new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      });
    }
  };
  openServers.push(testServer);
  return testServer;
}

function createDeferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

async function resolvesWithin(promise: Promise<void>, timeoutMs: number): Promise<boolean> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(false), timeoutMs);
    promise.then(
      () => {
        clearTimeout(timer);
        resolve(true);
      },
      () => {
        clearTimeout(timer);
        resolve(false);
      }
    );
  });
}

function openAiEvent(delta: Record<string, unknown>, finishReason: string | null = null): string {
  return `data: ${JSON.stringify({
    id: 'chatcmpl-test',
    object: 'chat.completion.chunk',
    created: 1700000000,
    model: 'gpt-4o-mini',
    choices: [{ index: 0, delta, finish_reason: finishReason }]
  })}\n\n`;
}

function openAiStream(texts: readonly string[]): string {
  const first = texts[0] ?? '';
  const events = [openAiEvent({ role: 'assistant', content: first })];
  for (const text of texts.slice(1)) {
    events.push(openAiEvent({ content: text }));
  }
  events.push(openAiEvent({}, 'stop'));
  events.push('data: [DONE]\n\n');
  return events.join('');
}

function anthropicEvent(event: string, data: unknown): string {
  return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}

function anthropicStream(texts: readonly string[]): string {
  const events = [
    anthropicEvent('message_start', {
      type: 'message_start',
      message: {
        id: 'msg_test',
        type: 'message',
        role: 'assistant',
        model: 'claude-sonnet-4-5',
        content: [],
        stop_reason: null,
        stop_sequence: null,
        usage: { input_tokens: 1, output_tokens: 1 }
      }
    }),
    anthropicEvent('content_block_start', {
      type: 'content_block_start',
      index: 0,
      content_block: { type: 'text', text: '' }
    })
  ];
  for (const text of texts) {
    events.push(
      anthropicEvent('content_block_delta', {
        type: 'content_block_delta',
        index: 0,
        delta: { type: 'text_delta', text }
      })
    );
  }
  events.push(
    anthropicEvent('content_block_stop', { type: 'content_block_stop', index: 0 }),
    anthropicEvent('message_delta', {
      type: 'message_delta',
      delta: { stop_reason: 'end_turn', stop_sequence: null },
      usage: { output_tokens: 2 }
    }),
    anthropicEvent('message_stop', { type: 'message_stop' })
  );
  return events.join('');
}

function jsonBody(request: CapturedRequest): Record<string, unknown> {
  return JSON.parse(request.body) as Record<string, unknown>;
}

function createOpenAiConfig(
  baseUrl: string,
  overrides: Partial<AgentRuntimeModelConfig> = {}
): AgentRuntimeModelConfig {
  return {
    configId: 'cfg-openai',
    name: 'OpenAI 测试模型',
    providerTemplateId: 'openai',
    baseUrl: `${baseUrl}/v1`,
    model: 'gpt-4o-mini',
    apiKey: 'sk-test-SECRET-openai-1234',
    ...overrides
  };
}

function createAnthropicConfig(
  baseUrl: string,
  overrides: Partial<AgentRuntimeModelConfig> = {}
): AgentRuntimeModelConfig {
  return {
    configId: 'cfg-anthropic',
    name: 'Anthropic 测试模型',
    providerTemplateId: 'anthropic',
    baseUrl,
    model: 'claude-sonnet-4-5',
    apiKey: 'sk-test-SECRET-anthropic-5678',
    ...overrides
  };
}

function createRequest(overrides: Partial<AgentRuntimeRequest> = {}): AgentRuntimeRequest {
  return {
    threadId: 'thread-1',
    messages: [{ role: 'user', content: '请解释动量守恒' }],
    attempt: 1,
    signal: new AbortController().signal,
    ...overrides
  };
}

async function collectChunks(stream: AsyncIterable<string>): Promise<string[]> {
  const chunks: string[] = [];
  for await (const chunk of stream) {
    expect(typeof chunk).toBe('string');
    expect(chunk.length).toBeGreaterThan(0);
    chunks.push(chunk);
  }
  return chunks;
}

async function captureRejection(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('预期 Promise 被拒绝，但它成功了');
}

async function expectRuntimeError(stream: AsyncIterable<string>): Promise<AgentRuntimeError> {
  const error = await captureRejection(collectChunks(stream));
  expect(error).toBeInstanceOf(AgentRuntimeError);
  const runtimeError = error as AgentRuntimeError;
  expect(runtimeError.name).toBe('AgentRuntimeError');
  expect(isAbortError(runtimeError)).toBe(false);
  return runtimeError;
}

describe('createAiSdkAgentRuntime', () => {
  describe('OpenAI 兼容协议', () => {
    it('按 OpenAI 兼容请求形状流式产出增量，并保留系统提示词与完整历史', async () => {
      const secondChunkGate = createDeferred();
      const server = await startServer(async (_req, res) => {
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        res.write(openAiEvent({ role: 'assistant', content: '第一段' }));
        await secondChunkGate.promise;
        res.write(openAiEvent({ content: '第二段' }));
        res.write(openAiEvent({}, 'stop'));
        res.write('data: [DONE]\n\n');
        res.end();
      });
      const model = createOpenAiConfig(server.baseUrl);
      const runtime = createAiSdkAgentRuntime();
      const request = createRequest({
        systemPrompt: '你是测试助手。',
        messages: [
          { role: 'user', content: '第一问' },
          { role: 'assistant', content: '第一答' },
          { role: 'user', content: '第二问' }
        ],
        model
      });

      const iterator = runtime.stream(request)[Symbol.asyncIterator]();
      try {
        const first = await iterator.next();
        expect(first.done).toBe(false);
        expect(first.value).toBe('第一段');
        expect(server.requests).toHaveLength(1);

        secondChunkGate.resolve();
        const second = await iterator.next();
        expect(second.done).toBe(false);
        expect(second.value).toBe('第二段');

        expect((await iterator.next()).done).toBe(true);
      } finally {
        secondChunkGate.resolve();
      }

      const request0 = server.requests[0]!;
      expect(request0.method).toBe('POST');
      expect(request0.url).toBe('/v1/chat/completions');
      expect(request0.headers.authorization).toBe(`Bearer ${model.apiKey}`);
      const body = jsonBody(request0);
      expect(body.model).toBe('gpt-4o-mini');
      expect(body.stream).toBe(true);
      expect(body.messages).toEqual([
        { role: 'system', content: '你是测试助手。' },
        { role: 'user', content: '第一问' },
        { role: 'assistant', content: '第一答' },
        { role: 'user', content: '第二问' }
      ]);
    });

    it('未提供 systemPrompt 时使用内置基础提示词；无 Key 的自定义端点不发送 Authorization', async () => {
      const server = await startServer((_req, res) => {
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        res.end(openAiStream(['默认', '提示词']));
      });
      const fetchedUrls: string[] = [];
      const fetchImpl: typeof fetch = (input, init) => {
        fetchedUrls.push(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
        return globalThis.fetch(input, init);
      };
      const runtime = createAiSdkAgentRuntime({ fetchImpl });
      const model = createOpenAiConfig(server.baseUrl, {
        providerTemplateId: 'custom',
        baseUrl: server.baseUrl,
        model: 'local-model',
        apiKey: null
      });

      const chunks = await collectChunks(runtime.stream(createRequest({ model })));

      expect(chunks).toEqual(['默认', '提示词']);
      expect(fetchedUrls).toEqual([`${server.baseUrl}/chat/completions`]);
      const request = server.requests[0]!;
      expect(request.url).toBe('/chat/completions');
      expect(request.headers.authorization).toBeUndefined();
      const body = jsonBody(request);
      expect(body.model).toBe('local-model');
      expect(body.messages).toEqual([
        { role: 'system', content: CHAT_BASE_SYSTEM_PROMPT },
        { role: 'user', content: '请解释动量守恒' }
      ]);
    });
  });

  describe('Anthropic Messages 协议', () => {
    it('补全 /v1 且不重复拼接，携带专用请求头并流式产出回答', async () => {
      const server = await startServer((_req, res) => {
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        res.end(anthropicStream(['你好', '，Claude']));
      });
      const runtime = createAiSdkAgentRuntime();
      const systemPrompt = '你是 Claude 测试助手。';
      const messages: AgentRuntimeRequest['messages'] = [
        { role: 'user', content: '第一问' },
        { role: 'assistant', content: '第一答' },
        { role: 'user', content: '第二问' }
      ];

      const firstConfig = createAnthropicConfig(server.baseUrl);
      const firstChunks = await collectChunks(
        runtime.stream(createRequest({ model: firstConfig, systemPrompt, messages }))
      );
      const secondConfig = createAnthropicConfig(`${server.baseUrl}/v1`);
      const secondChunks = await collectChunks(
        runtime.stream(createRequest({ model: secondConfig, systemPrompt, messages }))
      );

      expect(firstChunks.join('')).toBe('你好，Claude');
      expect(secondChunks.join('')).toBe('你好，Claude');
      expect(server.requests.map((request) => request.url)).toEqual([
        '/v1/messages',
        '/v1/messages'
      ]);

      for (const [index, request] of server.requests.entries()) {
        const apiKey = index === 0 ? firstConfig.apiKey : secondConfig.apiKey;
        expect(request.method).toBe('POST');
        expect(request.headers['x-api-key']).toBe(apiKey);
        expect(request.headers['anthropic-version']).toBe('2023-06-01');
        expect(request.headers.authorization).toBeUndefined();
        const body = jsonBody(request);
        expect(body.model).toBe('claude-sonnet-4-5');
        expect(body.stream).toBe(true);
        expect(body.system).toEqual([{ type: 'text', text: systemPrompt }]);
        expect(body.messages).toEqual([
          { role: 'user', content: [{ type: 'text', text: '第一问' }] },
          { role: 'assistant', content: [{ type: 'text', text: '第一答' }] },
          { role: 'user', content: [{ type: 'text', text: '第二问' }] }
        ]);
      }
    });
  });

  describe('取消与清理', () => {
    it('开始前已中止时抛出 AbortError 且不发起请求', async () => {
      const server = await startServer((_req, res) => {
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        res.end(openAiStream(['不应出现']));
      });
      const controller = new AbortController();
      controller.abort();
      const runtime = createAiSdkAgentRuntime();

      const error = await captureRejection(
        collectChunks(
          runtime.stream(
            createRequest({
              model: createOpenAiConfig(server.baseUrl),
              signal: controller.signal
            })
          )
        )
      );

      expect(error).not.toBeInstanceOf(AgentRuntimeError);
      expect(isAbortError(error)).toBe(true);
      expect((error as Error).name).toBe('AbortError');
      expect(server.requests).toHaveLength(0);
    });

    it('流式过程中中止会抛出 AbortError 并关闭底层连接', async () => {
      const connectionClosed = createDeferred();
      const server = await startServer((_req, res) => {
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        res.write(openAiEvent({ role: 'assistant', content: '第一段' }));
        res.on('close', () => connectionClosed.resolve());
      });
      const controller = new AbortController();
      const model = createOpenAiConfig(server.baseUrl);
      const runtime = createAiSdkAgentRuntime();
      const iterator = runtime
        .stream(createRequest({ model, signal: controller.signal }))
        [Symbol.asyncIterator]();

      const first = await iterator.next();
      expect(first.done).toBe(false);
      expect(first.value).toBe('第一段');

      controller.abort();
      const error = await captureRejection(iterator.next());
      expect(error).not.toBeInstanceOf(AgentRuntimeError);
      expect(isAbortError(error)).toBe(true);
      expect((error as Error).name).toBe('AbortError');
      expect((error as Error).message).not.toContain(model.apiKey ?? '');

      const after = await iterator.next();
      expect(after.done).toBe(true);
      expect(await resolvesWithin(connectionClosed.promise, 2000)).toBe(true);
    });

    it('中止监听器在正常完成后被移除', async () => {
      const server = await startServer((_req, res) => {
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        res.end(openAiStream(['完成']));
      });
      const controller = new AbortController();
      const addSpy = vi.spyOn(controller.signal, 'addEventListener');
      const removeSpy = vi.spyOn(controller.signal, 'removeEventListener');
      const runtime = createAiSdkAgentRuntime();

      const chunks = await collectChunks(
        runtime.stream(
          createRequest({ model: createOpenAiConfig(server.baseUrl), signal: controller.signal })
        )
      );

      expect(chunks.join('')).toBe('完成');
      expect(addSpy.mock.calls.some(([type]) => type === 'abort')).toBe(true);
      expect(removeSpy.mock.calls.some(([type]) => type === 'abort')).toBe(true);
    });
  });

  describe('错误分类与防泄漏', () => {
    it('按状态码映射 auth / model-not-found / network / unknown，且不回显密钥与响应体', async () => {
      const secretKey = 'sk-test-SECRET-classify-9999';
      const bodyMarker = 'upstream-secret-body-marker';
      const statusCases: ReadonlyArray<{ status: number; code: ChatErrorCode }> = [
        { status: 401, code: 'auth' },
        { status: 403, code: 'auth' },
        { status: 404, code: 'model-not-found' },
        { status: 429, code: 'network' },
        { status: 500, code: 'network' },
        { status: 503, code: 'network' },
        { status: 400, code: 'unknown' }
      ];
      let callIndex = 0;
      const server = await startServer((_req, res) => {
        const item = statusCases[Math.min(callIndex, statusCases.length - 1)]!;
        callIndex += 1;
        res.writeHead(item.status, {
          'content-type': 'application/json',
          'x-upstream-echo': secretKey
        });
        res.end(
          JSON.stringify({
            error: { message: `secret body ${bodyMarker} key ${secretKey}` }
          })
        );
      });
      const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
      const runtime = createAiSdkAgentRuntime();
      const model = createOpenAiConfig(server.baseUrl, { apiKey: secretKey });

      for (const item of statusCases) {
        const error = await expectRuntimeError(
          runtime.stream(createRequest({ model, attempt: item.status }))
        );
        expect(error.code).toBe(item.code);
        expect(error.message).toBe(chatErrorMessage(item.code));
        expect(error.message).not.toContain(secretKey);
        expect(error.message).not.toContain(bodyMarker);
      }

      expect(server.requests).toHaveLength(statusCases.length);
      expect(consoleError).not.toHaveBeenCalled();
    });

    it('连接被拒绝时映射为 network 且不泄漏密钥', async () => {
      const server = await startServer((_req, res) => {
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        res.end(openAiStream(['不会到达']));
      });
      const closedBaseUrl = server.baseUrl;
      await server.close();
      const secretKey = 'sk-test-SECRET-refused-1234';
      const runtime = createAiSdkAgentRuntime();
      const model = createOpenAiConfig(closedBaseUrl, { apiKey: secretKey });

      const error = await expectRuntimeError(runtime.stream(createRequest({ model })));

      expect(error.code).toBe('network');
      expect(error.message).toBe(chatErrorMessage('network'));
      expect(error.message).not.toContain(secretKey);
      expect(error.message).not.toContain(closedBaseUrl);
    });

    it('2xx 返回畸形流时映射为安全的 unknown，不回显响应体中的敏感标记', async () => {
      const secretKey = 'sk-test-SECRET-malformed-5678';
      const bodyMarker = 'malformed-body-marker-secret';
      const server = await startServer((_req, res) => {
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        res.end(`data: {broken-json ${bodyMarker} ${secretKey}}\n\n`);
      });
      const runtime = createAiSdkAgentRuntime();

      const error = await expectRuntimeError(
        runtime.stream(
          createRequest({ model: createOpenAiConfig(server.baseUrl, { apiKey: secretKey }) })
        )
      );

      expect(error.code).toBe('unknown');
      expect(error.message).toBe(chatErrorMessage('unknown'));
      expect(error.message).not.toContain(secretKey);
      expect(error.message).not.toContain(bodyMarker);
    });

    it('缺少模型、未知服务商模板或缺少 API Key 时抛出 model-config 且不发起请求', async () => {
      let fetchCalls = 0;
      const fetchImpl: typeof fetch = async () => {
        fetchCalls += 1;
        throw new Error('不应发起网络请求');
      };
      const runtime = createAiSdkAgentRuntime({ fetchImpl });

      const missingModelError = await expectRuntimeError(
        runtime.stream(createRequest({ model: undefined }))
      );
      expect(missingModelError.code).toBe('model-config');
      expect(missingModelError.message).toBe(chatErrorMessage('model-config'));

      const secretKey = 'sk-test-SECRET-invalid-template';
      const invalidTemplateError = await expectRuntimeError(
        runtime.stream(
          createRequest({
            model: createOpenAiConfig('https://example.invalid', {
              providerTemplateId: 'not-a-template' as ProviderTemplateId,
              apiKey: secretKey
            })
          })
        )
      );
      expect(invalidTemplateError.code).toBe('model-config');
      expect(invalidTemplateError.message).toBe(chatErrorMessage('model-config'));
      expect(invalidTemplateError.message).not.toContain(secretKey);

      for (const providerTemplateId of ['openai', 'anthropic'] as const) {
        for (const apiKey of [null, '', '   ']) {
          const error = await expectRuntimeError(
            runtime.stream(
              createRequest({
                model: createOpenAiConfig('https://example.invalid', {
                  name: '我的模型',
                  providerTemplateId,
                  apiKey
                })
              })
            )
          );
          expect(error.code).toBe('model-config');
          expect(error.message).toBe(
            '模型「我的模型」缺少 API Key，请在「个人 → 模型设置」中补充后重试'
          );
        }
      }

      expect(fetchCalls).toBe(0);
    });
  });

  describe('复用与模型注入', () => {
    it('失败后再次调用同一运行时与请求可成功，且每次都发送新请求', async () => {
      const secretKey = 'sk-test-SECRET-retry-2468';
      let callCount = 0;
      const server = await startServer((_req, res) => {
        callCount += 1;
        if (callCount === 1) {
          res.writeHead(401, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ error: { message: `bad key ${secretKey}` } }));
          return;
        }
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        res.end(openAiStream(['重试', '成功']));
      });
      const runtime = createAiSdkAgentRuntime();
      const model = createOpenAiConfig(server.baseUrl, { apiKey: secretKey });
      const request = createRequest({ model });

      const firstError = await expectRuntimeError(runtime.stream(request));
      expect(firstError.code).toBe('auth');
      expect(firstError.message).not.toContain(secretKey);

      const chunks = await collectChunks(runtime.stream(request));

      expect(chunks.join('')).toBe('重试成功');
      expect(server.requests).toHaveLength(2);
      for (const captured of server.requests) {
        expect(captured.url).toBe('/v1/chat/completions');
        expect(jsonBody(captured).model).toBe('gpt-4o-mini');
      }
    });

    it('支持通过 createModel 注入模型工厂，并优先于 fetchImpl', async () => {
      const server = await startServer((_req, res) => {
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        res.end(openAiStream(['注入', '成功']));
      });
      const model = createOpenAiConfig(server.baseUrl);
      const createModel = vi.fn((config: AgentRuntimeModelConfig) =>
        createOpenAI({
          baseURL: config.baseUrl,
          apiKey: config.apiKey ?? undefined
        }).chat(config.model)
      );
      let fallbackFetchCalls = 0;
      const runtime = createAiSdkAgentRuntime({
        createModel,
        fetchImpl: async () => {
          fallbackFetchCalls += 1;
          throw new Error('不应使用 fetchImpl');
        }
      });

      const chunks = await collectChunks(runtime.stream(createRequest({ model })));

      expect(chunks.join('')).toBe('注入成功');
      expect(createModel).toHaveBeenCalledTimes(1);
      expect(createModel).toHaveBeenCalledWith(model);
      expect(fallbackFetchCalls).toBe(0);
      expect(server.requests).toHaveLength(1);
    });
  });
});
