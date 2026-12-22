import { createServer, type IncomingHttpHeaders, type IncomingMessage, type ServerResponse } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import { createMockProviderAdapter } from '../../src/main/backend/mock-provider';
import {
  createProviderAdapter,
  type ProviderCallConfig
} from '../../src/main/backend/provider-adapter';
import type { ConnectionTestResult } from '../../src/shared/domain';
import { MAX_MODEL_NAME_LENGTH, type ProviderTemplateId } from '../../src/shared/providers';

interface CapturedRequest {
  method: string | undefined;
  url: string | undefined;
  headers: IncomingHttpHeaders;
  body: string;
}

type TestRequestHandler = (req: IncomingMessage, res: ServerResponse, body: string) => void;

interface TestServer {
  baseUrl: string;
  port: number;
  requests: CapturedRequest[];
  close: () => Promise<void>;
}

const openServers: TestServer[] = [];

afterEach(async () => {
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
      handler(req, res, body);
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
      if (closed) {
        return Promise.resolve();
      }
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

function openAiSuccessPayload(): Record<string, unknown> {
  return {
    id: 'chatcmpl-test',
    object: 'chat.completion',
    choices: [
      {
        index: 0,
        message: { role: 'assistant', content: 'pong' },
        finish_reason: 'stop'
      }
    ]
  };
}

function anthropicSuccessPayload(): Record<string, unknown> {
  return {
    id: 'msg_test',
    type: 'message',
    role: 'assistant',
    content: [{ type: 'text', text: 'pong' }]
  };
}

function sendJson(res: ServerResponse, status: number, payload: unknown = openAiSuccessPayload()): void {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(payload));
}

function sendRaw(res: ServerResponse, status: number, contentType: string, body: string): void {
  res.writeHead(status, { 'content-type': contentType });
  res.end(body);
}

function requestAt(server: TestServer, index = 0): CapturedRequest {
  const request = server.requests[index];
  if (!request) {
    throw new Error(`未捕获到第 ${index} 个请求`);
  }
  return request;
}

function jsonBody(request: CapturedRequest): Record<string, unknown> {
  return JSON.parse(request.body) as Record<string, unknown>;
}

function openAiConfig(baseUrl: string, overrides: Partial<ProviderCallConfig> = {}): ProviderCallConfig {
  return {
    providerTemplateId: 'openai',
    baseUrl,
    model: 'gpt-4o-mini',
    apiKey: 'sk-test-key',
    ...overrides
  };
}

function neverCalledFetch(onCall: () => void): typeof fetch {
  return async () => {
    onCall();
    return new Response(JSON.stringify(openAiSuccessPayload()), {
      status: 200,
      headers: { 'content-type': 'application/json' }
    });
  };
}

describe('createProviderAdapter', () => {
  describe('请求构造与成功响应', () => {
    it('OpenAI 兼容端点：POST /chat/completions，带 Bearer 与完整请求体', async () => {
      const server = await startServer((_req, res) => sendJson(res, 200, openAiSuccessPayload()));
      const adapter = createProviderAdapter();

      const result = await adapter.testConnection(
        openAiConfig(`${server.baseUrl}/v1/`, { apiKey: 'sk-test-123' })
      );

      expect(result.ok).toBe(true);
      expect(result.message).toContain('连接成功');
      expect(typeof result.latencyMs).toBe('number');
      expect(result.latencyMs).toBeGreaterThanOrEqual(0);
      expect(result.code).toBeUndefined();

      expect(server.requests).toHaveLength(1);
      const request = requestAt(server);
      expect(request.method).toBe('POST');
      expect(request.url).toBe('/v1/chat/completions');
      expect(request.headers.authorization).toBe('Bearer sk-test-123');
      expect(request.headers['content-type']).toContain('application/json');
      expect(jsonBody(request)).toEqual({
        model: 'gpt-4o-mini',
        messages: [{ role: 'user', content: 'ping' }],
        max_tokens: 1,
        stream: false
      });
    });

    it('OpenAI 兼容端点：Base URL 不带版本段时直接拼接 /chat/completions', async () => {
      const server = await startServer((_req, res) => sendJson(res, 200));
      const result = await createProviderAdapter().testConnection(
        openAiConfig(server.baseUrl, { providerTemplateId: 'custom', apiKey: null })
      );

      expect(result.ok).toBe(true);
      const request = requestAt(server);
      expect(request.url).toBe('/chat/completions');
      expect(request.headers.authorization).toBeUndefined();
    });

    it('Anthropic Messages：无 /v1 的 Base URL 补全 /v1/messages 并携带专用请求头', async () => {
      const server = await startServer((_req, res) => sendJson(res, 200, anthropicSuccessPayload()));
      const result = await createProviderAdapter().testConnection({
        providerTemplateId: 'anthropic',
        baseUrl: server.baseUrl,
        model: 'claude-sonnet-4-5',
        apiKey: 'sk-ant-test'
      });

      expect(result.ok).toBe(true);
      expect(result.message).toContain('连接成功');
      const request = requestAt(server);
      expect(request.method).toBe('POST');
      expect(request.url).toBe('/v1/messages');
      expect(request.headers['x-api-key']).toBe('sk-ant-test');
      expect(request.headers['anthropic-version']).toBe('2023-06-01');
      expect(request.headers['content-type']).toContain('application/json');
      expect(request.headers.authorization).toBeUndefined();
      expect(jsonBody(request)).toEqual({
        model: 'claude-sonnet-4-5',
        max_tokens: 1,
        messages: [{ role: 'user', content: 'ping' }]
      });
    });

    it('Anthropic Messages：Base URL 已以 /v1 结尾时不重复拼接 /v1/v1/messages', async () => {
      const server = await startServer((_req, res) => sendJson(res, 200, anthropicSuccessPayload()));
      const adapter = createProviderAdapter();

      for (const suffix of ['/v1', '/v1/']) {
        const result = await adapter.testConnection({
          providerTemplateId: 'anthropic',
          baseUrl: `${server.baseUrl}${suffix}`,
          model: 'claude-sonnet-4-5',
          apiKey: 'sk-ant-test'
        });
        expect(result.ok).toBe(true);
      }

      expect(server.requests.map((request) => request.url)).toEqual(['/v1/messages', '/v1/messages']);
    });

    it('Ollama 与自定义模板不要求 API Key，请求不带 Authorization', async () => {
      const server = await startServer((_req, res) => sendJson(res, 200));
      const adapter = createProviderAdapter();

      const ollama = await adapter.testConnection({
        providerTemplateId: 'ollama',
        baseUrl: `${server.baseUrl}/v1`,
        model: 'qwen2.5:7b',
        apiKey: null
      });
      const custom = await adapter.testConnection({
        providerTemplateId: 'custom',
        baseUrl: server.baseUrl,
        model: 'my-local-model',
        apiKey: '   '
      });

      expect(ollama.ok).toBe(true);
      expect(custom.ok).toBe(true);
      expect(server.requests).toHaveLength(2);
      for (const request of server.requests) {
        expect(request.headers.authorization).toBeUndefined();
        expect(request.headers['x-api-key']).toBeUndefined();
      }
      expect(jsonBody(requestAt(server, 0))).toMatchObject({ model: 'qwen2.5:7b', stream: false });
      expect(requestAt(server, 1).url).toBe('/chat/completions');
    });

    it('2xx 响应体即使回显密钥也不会泄漏到结果中', async () => {
      const secretKey = 'sk-success-secret-123';
      const server = await startServer((_req, res) => {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ ...openAiSuccessPayload(), echo: secretKey }));
      });

      const result = await createProviderAdapter().testConnection(
        openAiConfig(`${server.baseUrl}/v1`, { apiKey: secretKey })
      );

      expect(result.ok).toBe(true);
      expect(JSON.stringify(result)).not.toContain(secretKey);
    });

    it('使用注入的 now 计算 latencyMs，并对负耗时归零', async () => {
      const server = await startServer((_req, res) => sendJson(res, 200));

      const makeNow = (times: readonly number[]): (() => number) => {
        let index = 0;
        return () => {
          const value = times[Math.min(index, times.length - 1)] ?? 0;
          index += 1;
          return value;
        };
      };

      const forward = await createProviderAdapter({ now: makeNow([1000, 1042.6]) }).testConnection(
        openAiConfig(server.baseUrl)
      );
      expect(forward.ok).toBe(true);
      expect(forward.latencyMs).toBe(43);

      const backward = await createProviderAdapter({ now: makeNow([2000, 1500]) }).testConnection(
        openAiConfig(server.baseUrl)
      );
      expect(backward.ok).toBe(true);
      expect(backward.latencyMs).toBe(0);
    });
  });

  describe('配置校验', () => {
    it('需要 API Key 的模板在 key 为空时直接失败且不发起请求', async () => {
      let fetchCalls = 0;
      const adapter = createProviderAdapter({ fetchImpl: neverCalledFetch(() => { fetchCalls += 1; }) });

      for (const providerTemplateId of ['openai', 'deepseek', 'anthropic'] as const) {
        for (const apiKey of [null, '', '   ']) {
          const result = await adapter.testConnection({
            providerTemplateId,
            baseUrl: 'https://example.com/v1',
            model: 'some-model',
            apiKey
          });
          expect(result).toEqual({ ok: false, code: 'invalid-config', message: '请先填写 API Key' });
        }
      }

      expect(fetchCalls).toBe(0);
    });

    it('未知服务商模板返回 invalid-config 且不发起请求', async () => {
      let fetchCalls = 0;
      const adapter = createProviderAdapter({ fetchImpl: neverCalledFetch(() => { fetchCalls += 1; }) });
      const result = await adapter.testConnection({
        providerTemplateId: 'not-a-provider' as ProviderTemplateId,
        baseUrl: 'https://example.com/v1',
        model: 'gpt-4o-mini',
        apiKey: 'sk-test'
      });

      expect(result).toEqual({ ok: false, code: 'invalid-config', message: '未知的服务商模板' });
      expect(fetchCalls).toBe(0);
    });

    it('模型名为空、非字符串、超长或包含控制字符时返回对应中文提示', async () => {
      let fetchCalls = 0;
      const adapter = createProviderAdapter({ fetchImpl: neverCalledFetch(() => { fetchCalls += 1; }) });
      const base = openAiConfig('https://example.com/v1');
      const cases: ReadonlyArray<{ model: unknown; message: string }> = [
        { model: '', message: '模型名称不能为空' },
        { model: '   ', message: '模型名称不能为空' },
        { model: 123, message: '模型名称必须是文本' },
        { model: null, message: '模型名称必须是文本' },
        { model: undefined, message: '模型名称必须是文本' },
        {
          model: 'a'.repeat(MAX_MODEL_NAME_LENGTH + 1),
          message: `模型名称不能超过 ${MAX_MODEL_NAME_LENGTH} 个字符`
        },
        { model: 'gpt\n4o', message: '模型名称不能包含控制字符' },
        { model: 'gpt\u00004o', message: '模型名称不能包含控制字符' }
      ];

      for (const item of cases) {
        const result = await adapter.testConnection({ ...base, model: item.model as string });
        expect(result).toEqual({ ok: false, code: 'invalid-config', message: item.message });
      }

      expect(fetchCalls).toBe(0);
    });

    it('模型名长度恰为上限时允许通过并去掉首尾空白', async () => {
      const server = await startServer((_req, res) => sendJson(res, 200));
      const model = 'm'.repeat(MAX_MODEL_NAME_LENGTH);
      const result = await createProviderAdapter().testConnection(
        openAiConfig(server.baseUrl, { model: `  ${model}  ` })
      );

      expect(result.ok).toBe(true);
      expect(jsonBody(requestAt(server)).model).toBe(model);
    });

    it('非法 Base URL 返回 invalid-config 与可读错误且不发起请求', async () => {
      let fetchCalls = 0;
      const adapter = createProviderAdapter({ fetchImpl: neverCalledFetch(() => { fetchCalls += 1; }) });
      const cases: ReadonlyArray<{ baseUrl: unknown; messagePart: string }> = [
        { baseUrl: '', messagePart: 'Base URL' },
        { baseUrl: 'not a url', messagePart: 'Base URL' },
        { baseUrl: 'ftp://example.com/v1', messagePart: 'http 或 https' },
        { baseUrl: 'https://example.com/v1?key=1', messagePart: '查询参数' },
        { baseUrl: 'https://user:pass@example.com/v1', messagePart: '用户名或密码' },
        { baseUrl: null, messagePart: 'Base URL' }
      ];

      for (const item of cases) {
        const result = await adapter.testConnection({
          ...openAiConfig('https://example.com/v1'),
          baseUrl: item.baseUrl as string
        });
        expect(result.ok).toBe(false);
        expect(result.code).toBe('invalid-config');
        expect(result.message).toContain(item.messagePart);
      }

      expect(fetchCalls).toBe(0);
    });

    it('配置对象为 null 或非对象时返回 invalid-config 而不是抛异常', async () => {
      const adapter = createProviderAdapter();
      const nullResult = await adapter.testConnection(null as unknown as ProviderCallConfig);
      expect(nullResult).toEqual({ ok: false, code: 'invalid-config', message: '请求配置无效' });

      const stringResult = await adapter.testConnection('bad' as unknown as ProviderCallConfig);
      expect(stringResult).toEqual({ ok: false, code: 'invalid-config', message: '请求配置无效' });
    });
  });

  describe('HTTP 状态码映射与防泄漏', () => {
    const statusCases: ReadonlyArray<{
      status: number;
      code: NonNullable<ConnectionTestResult['code']>;
      messagePart: string;
    }> = [
      { status: 400, code: 'invalid-config', messagePart: '请求配置无效' },
      { status: 401, code: 'invalid-api-key', messagePart: 'API Key 无效或无权限' },
      { status: 403, code: 'forbidden', messagePart: 'API Key 无效或无权限' },
      { status: 404, code: 'not-found', messagePart: '端点或模型不存在' },
      { status: 408, code: 'timeout', messagePart: '连接超时' },
      { status: 429, code: 'rate-limited', messagePart: '请求过于频繁或额度不足' },
      { status: 500, code: 'server-error', messagePart: '服务端错误' },
      { status: 503, code: 'server-error', messagePart: '服务端错误' },
      { status: 418, code: 'unknown', messagePart: '连接测试失败（HTTP 418）' }
    ];

    for (const { status, code, messagePart } of statusCases) {
      it(`HTTP ${status} 映射为 ${code}，且不回显响应体与 API Key`, async () => {
        const secretKey = 'sk-super-secret-key-9911';
        const bodyMarker = 'upstream-echo-body-marker';
        const server = await startServer((_req, res) => {
          res.writeHead(status, {
            'content-type': 'application/json',
            'x-upstream-echo': secretKey
          });
          res.end(JSON.stringify({ error: `Invalid API key: ${secretKey}`, marker: bodyMarker }));
        });

        const result = await createProviderAdapter().testConnection(
          openAiConfig(`${server.baseUrl}/v1`, { apiKey: secretKey })
        );

        expect(result.ok).toBe(false);
        expect(result.code).toBe(code);
        expect(result.message).toContain(messagePart);
        expect(result.latencyMs).toBeUndefined();
        const serialized = JSON.stringify(result);
        expect(serialized).not.toContain(secretKey);
        expect(serialized).not.toContain(bodyMarker);
      });
    }
  });

  describe('重定向防护', () => {
    it('不跟随重定向：返回可读失败，且不会把 Anthropic API Key 转发到重定向目标', async () => {
      const target = await startServer((_req, res) => sendJson(res, 200));
      const redirector = await startServer((_req, res) => {
        res.writeHead(307, { location: `${target.baseUrl}/v1/messages` });
        res.end();
      });
      const secretKey = 'sk-ant-redirect-secret';

      const result = await createProviderAdapter().testConnection({
        providerTemplateId: 'anthropic',
        baseUrl: redirector.baseUrl,
        model: 'claude-sonnet-4-5',
        apiKey: secretKey
      });

      expect(result.ok).toBe(false);
      expect(result.code).toBe('invalid-config');
      expect(result.message).toContain('重定向');
      expect(JSON.stringify(result)).not.toContain(secretKey);
      expect(redirector.requests).toHaveLength(1);
      expect(redirector.requests[0]!.headers['x-api-key']).toBe(secretKey);
      expect(target.requests).toHaveLength(0);
    });

    it('显式传入 redirect: manual，302 同样不会泄漏 Authorization 或 x-api-key', async () => {
      const target = await startServer((_req, res) => sendJson(res, 200));
      const redirector = await startServer((_req, res) => {
        res.writeHead(302, { location: `${target.baseUrl}/chat/completions` });
        res.end();
      });
      let seenRedirect: RequestRedirect | undefined;
      const baseFetch = globalThis.fetch;
      const adapter = createProviderAdapter({
        fetchImpl: (input, init) => {
          seenRedirect = init?.redirect;
          return baseFetch(input, init);
        }
      });

      const result = await adapter.testConnection(openAiConfig(`${redirector.baseUrl}/v1`, {
        apiKey: 'sk-openai-redirect-secret'
      }));

      expect(seenRedirect).toBe('manual');
      expect(result.ok).toBe(false);
      expect(result.code).toBe('invalid-config');
      expect(result.message).toContain('重定向');
      expect(result.message).not.toContain('sk-openai-redirect-secret');
      expect(target.requests).toHaveLength(0);
    });
  });

  describe('网络异常与超时', () => {
    it('连接被拒绝时映射为 network 失败', async () => {
      const server = await startServer((_req, res) => sendJson(res, 200));
      await server.close();

      const result = await createProviderAdapter().testConnection(openAiConfig(`${server.baseUrl}/v1`));

      expect(result.ok).toBe(false);
      expect(result.code).toBe('network');
      expect(result.message).toBe('无法连接到服务端点，请检查 Base URL 与网络');
    });

    it('fetchImpl 抛出 TypeError 或带网络 cause 的错误时映射为 network，且不泄漏原始错误信息', async () => {
      const typeErrorAdapter = createProviderAdapter({
        fetchImpl: async () => {
          throw new TypeError('fetch failed: https://example.invalid?key=sk-secret-type-error');
        }
      });
      const typeErrorResult = await typeErrorAdapter.testConnection(openAiConfig('https://example.invalid/v1'));
      expect(typeErrorResult).toEqual({
        ok: false,
        code: 'network',
        message: '无法连接到服务端点，请检查 Base URL 与网络'
      });

      const causeAdapter = createProviderAdapter({
        fetchImpl: async () => {
          const cause = Object.assign(new Error('connect ECONNREFUSED sk-secret-cause'), {
            code: 'ECONNREFUSED'
          });
          throw new Error('fetch failed', { cause });
        }
      });
      const causeResult = await causeAdapter.testConnection(openAiConfig('https://example.invalid/v1'));
      expect(causeResult).toEqual({
        ok: false,
        code: 'network',
        message: '无法连接到服务端点，请检查 Base URL 与网络'
      });

      const serialized = JSON.stringify([typeErrorResult, causeResult]);
      expect(serialized).not.toContain('sk-secret');
    });

    it('未知异常映射为安全的 unknown 失败，不泄漏原始错误信息', async () => {
      const adapter = createProviderAdapter({
        fetchImpl: async () => {
          throw new Error('unexpected failure with sk-secret-detail');
        }
      });

      const result = await adapter.testConnection(openAiConfig('https://example.invalid/v1'));

      expect(result).toEqual({ ok: false, code: 'unknown', message: '连接测试失败，请稍后重试' });
      expect(JSON.stringify(result)).not.toContain('sk-secret-detail');
    });

    it('响应超过 timeoutMs 时中止请求并返回 timeout', async () => {
      const server = await startServer((_req, res) => {
        const timer = setTimeout(() => {
          if (!res.destroyed && !res.writableEnded) {
            sendJson(res, 200);
          }
        }, 300);
        timer.unref();
      });
      const adapter = createProviderAdapter({ timeoutMs: 50 });

      const startedAt = Date.now();
      const result = await adapter.testConnection(openAiConfig(`${server.baseUrl}/v1`));
      const elapsed = Date.now() - startedAt;

      expect(result).toEqual({ ok: false, code: 'timeout', message: '连接超时，请检查网络或 Base URL' });
      expect(elapsed).toBeLessThan(1000);
    });

    it('timeoutMs 触发 AbortController，并将 signal 传给 fetch', async () => {
      let seenSignal: AbortSignal | undefined;
      const fetchImpl: typeof fetch = (_input, init) =>
        new Promise<Response>((_resolve, reject) => {
          const signal = init?.signal;
          seenSignal = signal ?? undefined;
          if (!signal) {
            reject(new Error('缺少 AbortSignal'));
            return;
          }
          if (signal.aborted) {
            reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
            return;
          }
          signal.addEventListener(
            'abort',
            () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })),
            { once: true }
          );
        });

      const adapter = createProviderAdapter({ fetchImpl, timeoutMs: 40 });
      const result = await adapter.testConnection(openAiConfig('https://example.invalid/v1'));

      expect(result).toEqual({ ok: false, code: 'timeout', message: '连接超时，请检查网络或 Base URL' });
      expect(seenSignal).toBeDefined();
      expect(seenSignal?.aborted).toBe(true);
    });

    it('fetchImpl 以 AbortError 或 TimeoutError 拒绝时映射为 timeout', async () => {
      for (const name of ['AbortError', 'TimeoutError'] as const) {
        const fetchImpl: typeof fetch = async () => {
          throw Object.assign(new Error('aborted sk-secret-abort'), { name });
        };
        const adapter = createProviderAdapter({ fetchImpl });
        const result = await adapter.testConnection(openAiConfig('https://example.invalid/v1'));

        expect(result).toEqual({ ok: false, code: 'timeout', message: '连接超时，请检查网络或 Base URL' });
        expect(JSON.stringify(result)).not.toContain('sk-secret-abort');
      }
    });
  });

  describe('2xx 响应体校验与防泄漏', () => {
    it('2xx 返回 HTML、纯文本、损坏 JSON、数组或缺少有效结构时按 invalid-config 拒绝且不回显响应体', async () => {
      const secretKey = 'sk-unexpected-secret-321';
      const bodyMarker = 'unexpected-body-marker';
      const cases: ReadonlyArray<{ contentType: string; body: string }> = [
        {
          contentType: 'text/html; charset=utf-8',
          body: `<!doctype html><html><body>${bodyMarker} ${secretKey}</body></html>`
        },
        {
          contentType: 'text/plain; charset=utf-8',
          body: `plain text ${bodyMarker} ${secretKey}`
        },
        {
          contentType: 'application/json',
          body: `{"id":"${bodyMarker}","choices":[`
        },
        { contentType: 'application/json', body: JSON.stringify([bodyMarker]) },
        { contentType: 'application/json', body: '{}' },
        { contentType: 'application/json', body: JSON.stringify({ message: bodyMarker }) },
        { contentType: 'application/json', body: JSON.stringify({ choices: [] }) },
        { contentType: 'application/json', body: JSON.stringify({ choices: [{}] }) },
        {
          contentType: 'application/json',
          body: JSON.stringify({ choices: [null, { message: null }, { message: 'not-object' }] })
        },
        { contentType: 'application/json', body: '' }
      ];
      let callIndex = 0;
      const server = await startServer((_req, res) => {
        const item = cases[callIndex] ?? cases[cases.length - 1]!;
        callIndex += 1;
        sendRaw(res, 200, item.contentType, item.body);
      });

      for (let index = 0; index < cases.length; index += 1) {
        const result = await createProviderAdapter().testConnection(
          openAiConfig(`${server.baseUrl}/v1`, { apiKey: secretKey })
        );
        expect(result).toEqual({
          ok: false,
          code: 'invalid-config',
          message: '端点返回了非预期响应，可能不是模型 API'
        });
        const serialized = JSON.stringify(result);
        expect(serialized).not.toContain(secretKey);
        expect(serialized).not.toContain(bodyMarker);
      }
    });

    it('2xx 响应体超过 64 KiB 时拒绝并确保请求及时结束', async () => {
      const bodyMarker = 'oversized-body-marker-9911';
      const payload = JSON.stringify({
        ...openAiSuccessPayload(),
        marker: bodyMarker,
        padding: 'x'.repeat(70 * 1024)
      });
      expect(Buffer.byteLength(payload, 'utf8')).toBeGreaterThan(64 * 1024);
      const server = await startServer((_req, res) => {
        res.writeHead(200, { 'content-type': 'application/json' });
        const chunkSize = 8 * 1024;
        for (let offset = 0; offset < payload.length; offset += chunkSize) {
          res.write(payload.slice(offset, offset + chunkSize));
        }
        res.end();
      });

      const startedAt = Date.now();
      const result = await createProviderAdapter({ timeoutMs: 2000 }).testConnection(
        openAiConfig(`${server.baseUrl}/v1`)
      );
      const elapsed = Date.now() - startedAt;

      expect(result).toEqual({
        ok: false,
        code: 'invalid-config',
        message: '端点返回了非预期响应，可能不是模型 API'
      });
      expect(JSON.stringify(result)).not.toContain(bodyMarker);
      expect(elapsed).toBeLessThan(1000);
    });

    it('最小成功结构按协议校验：Anthropic 与 OpenAI 形状不互通', async () => {
      let payload: Record<string, unknown> = openAiSuccessPayload();
      const server = await startServer((_req, res) => sendJson(res, 200, payload));
      const adapter = createProviderAdapter();
      const anthropicConfig: ProviderCallConfig = {
        providerTemplateId: 'anthropic',
        baseUrl: server.baseUrl,
        model: 'claude-sonnet-4-5',
        apiKey: 'sk-ant-test'
      };
      const openAiCallConfig = openAiConfig(`${server.baseUrl}/v1`);

      const openAiAccepted = await adapter.testConnection(openAiCallConfig);
      expect(openAiAccepted.ok).toBe(true);

      payload = anthropicSuccessPayload();
      const anthropicAccepted = await adapter.testConnection(anthropicConfig);
      expect(anthropicAccepted.ok).toBe(true);

      const anthropicShapeRejectedByOpenAi = await adapter.testConnection(openAiCallConfig);
      expect(anthropicShapeRejectedByOpenAi).toEqual({
        ok: false,
        code: 'invalid-config',
        message: '端点返回了非预期响应，可能不是模型 API'
      });

      payload = openAiSuccessPayload();
      const openAiShapeRejectedByAnthropic = await adapter.testConnection(anthropicConfig);
      expect(openAiShapeRejectedByAnthropic).toEqual({
        ok: false,
        code: 'invalid-config',
        message: '端点返回了非预期响应，可能不是模型 API'
      });
    });

    it('最小成功结构接受 OpenAI delta/text 与 Anthropic 空 content 数组', async () => {
      let payload: Record<string, unknown> = { choices: [{ delta: {} }] };
      const server = await startServer((_req, res) => sendJson(res, 200, payload));
      const adapter = createProviderAdapter();

      const deltaResult = await adapter.testConnection(openAiConfig(`${server.baseUrl}/v1`));
      expect(deltaResult.ok).toBe(true);

      payload = { choices: [{ text: '' }] };
      const textResult = await adapter.testConnection(openAiConfig(`${server.baseUrl}/v1`));
      expect(textResult.ok).toBe(true);

      payload = { type: 'message', content: [] };
      const anthropicResult = await adapter.testConnection({
        providerTemplateId: 'anthropic',
        baseUrl: server.baseUrl,
        model: 'claude-sonnet-4-5',
        apiKey: 'sk-ant-test'
      });
      expect(anthropicResult.ok).toBe(true);
    });
  });

  describe('Base URL 协议与主机限制', () => {
    it('远程 http Base URL 被拒绝，本机回环与局域网私有地址允许通过校验', async () => {
      const requestedUrls: string[] = [];
      const fetchImpl: typeof fetch = async (input) => {
        const url =
          typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
        requestedUrls.push(url);
        return new Response(JSON.stringify(openAiSuccessPayload()), {
          status: 200,
          headers: { 'content-type': 'application/json' }
        });
      };
      const adapter = createProviderAdapter({ fetchImpl });

      const remoteHttp = await adapter.testConnection(openAiConfig('http://api.example.com/v1'));
      expect(remoteHttp.ok).toBe(false);
      expect(remoteHttp.code).toBe('invalid-config');
      expect(remoteHttp.message).toContain('远程 Base URL 必须使用 https 协议');
      expect(requestedUrls).toHaveLength(0);

      const allowed = [
        {
          baseUrl: 'http://localhost:11434/v1',
          expectedUrl: 'http://localhost:11434/v1/chat/completions'
        },
        {
          baseUrl: 'http://127.0.0.1:1/v1',
          expectedUrl: 'http://127.0.0.1:1/v1/chat/completions'
        },
        {
          baseUrl: 'http://192.168.1.20:11434/v1',
          expectedUrl: 'http://192.168.1.20:11434/v1/chat/completions'
        }
      ];
      for (const item of allowed) {
        const result = await adapter.testConnection(openAiConfig(item.baseUrl));
        expect(result.ok).toBe(true);
      }
      expect(requestedUrls).toEqual(allowed.map((item) => item.expectedUrl));
    });

    it('链路本地与云元数据地址被拒绝且不发起请求', async () => {
      let fetchCalls = 0;
      const adapter = createProviderAdapter({
        fetchImpl: neverCalledFetch(() => {
          fetchCalls += 1;
        })
      });
      const blocked = [
        'http://169.254.169.254/latest',
        'https://169.254.169.254/latest',
        'http://metadata.google.internal/computeMetadata/v1'
      ];
      for (const baseUrl of blocked) {
        const result = await adapter.testConnection(openAiConfig(baseUrl));
        expect(result).toEqual({
          ok: false,
          code: 'invalid-config',
          message: 'Base URL 不允许访问链路本地或云元数据地址'
        });
      }
      expect(fetchCalls).toBe(0);
    });
  });

  describe('模型名 Unicode 码点长度', () => {
    it('61 个与 120 个 emoji 码点通过校验，121 个码点被拒绝', async () => {
      const server = await startServer((_req, res) => sendJson(res, 200));
      const adapter = createProviderAdapter();

      const emoji61 = '😀'.repeat(61);
      const first = await adapter.testConnection(openAiConfig(server.baseUrl, { model: emoji61 }));
      expect(first.ok).toBe(true);
      expect(jsonBody(requestAt(server, 0)).model).toBe(emoji61);

      const emoji120 = '😀'.repeat(120);
      const second = await adapter.testConnection(openAiConfig(server.baseUrl, { model: emoji120 }));
      expect(second.ok).toBe(true);
      expect(jsonBody(requestAt(server, 1)).model).toBe(emoji120);

      let fetchCalls = 0;
      const rejectingAdapter = createProviderAdapter({
        fetchImpl: neverCalledFetch(() => {
          fetchCalls += 1;
        })
      });
      const rejected = await rejectingAdapter.testConnection(
        openAiConfig(server.baseUrl, { model: '😀'.repeat(121) })
      );
      expect(rejected).toEqual({
        ok: false,
        code: 'invalid-config',
        message: `模型名称不能超过 ${MAX_MODEL_NAME_LENGTH} 个字符`
      });
      expect(fetchCalls).toBe(0);
    });
  });
});

describe('createMockProviderAdapter', () => {
  const normalConfig: ProviderCallConfig = {
    providerTemplateId: 'openai',
    baseUrl: 'https://api.openai.com/v1',
    model: 'gpt-4o-mini',
    apiKey: 'sk-normal-key'
  };

  it('默认返回确定性的成功结果，不访问网络', async () => {
    const adapter = createMockProviderAdapter();
    const result = await adapter.testConnection({
      ...normalConfig,
      providerTemplateId: 'custom',
      baseUrl: 'https://does-not-resolve.invalid/v1'
    });

    expect(result).toEqual({ ok: true, message: '连接成功', latencyMs: 8 });
  });

  it('invalid-key 或 -invalid 结尾的 API Key 返回 invalid-api-key', async () => {
    const adapter = createMockProviderAdapter();
    for (const apiKey of ['invalid-key', 'sk-demo-invalid']) {
      const result = await adapter.testConnection({ ...normalConfig, apiKey });
      expect(result).toEqual({ ok: false, code: 'invalid-api-key', message: 'API Key 无效或已过期' });
    }
  });

  it('unreachable 或 127.0.0.1:1 的 Base URL 返回 network', async () => {
    const adapter = createMockProviderAdapter();
    for (const baseUrl of ['https://unreachable.example/v1', 'http://127.0.0.1:1/v1', 'http://127.0.0.1:1']) {
      const result = await adapter.testConnection({ ...normalConfig, baseUrl });
      expect(result).toEqual({
        ok: false,
        code: 'network',
        message: '无法连接到服务端点，请检查 Base URL 与网络'
      });
    }
  });

  it('127.0.0.1 的其他端口（如 Ollama 11434）不会被误判为不可达', async () => {
    const adapter = createMockProviderAdapter();
    const result = await adapter.testConnection({
      providerTemplateId: 'ollama',
      baseUrl: 'http://127.0.0.1:11434/v1',
      model: 'qwen2.5:7b',
      apiKey: null
    });

    expect(result).toEqual({ ok: true, message: '连接成功', latencyMs: 8 });
  });

  it('timeout 与 server-error 的 Base URL 返回对应失败', async () => {
    const adapter = createMockProviderAdapter();

    const timeoutResult = await adapter.testConnection({
      ...normalConfig,
      baseUrl: 'https://timeout.example/v1'
    });
    expect(timeoutResult).toEqual({
      ok: false,
      code: 'timeout',
      message: '连接超时，请检查网络或 Base URL'
    });

    const serverErrorResult = await adapter.testConnection({
      ...normalConfig,
      baseUrl: 'https://server-error.example/v1'
    });
    expect(serverErrorResult).toEqual({
      ok: false,
      code: 'server-error',
      message: '服务端错误，请稍后重试'
    });
  });

  it('规则优先级：无效 API Key 优先于不可达 Base URL', async () => {
    const adapter = createMockProviderAdapter();
    const result = await adapter.testConnection({
      ...normalConfig,
      apiKey: 'invalid-key',
      baseUrl: 'https://unreachable.example/v1'
    });

    expect(result.code).toBe('invalid-api-key');
  });

  it('自定义 handler 接管结果并接收调用配置', async () => {
    const seen: ProviderCallConfig[] = [];
    const adapter = createMockProviderAdapter({
      handler: async (config) => {
        seen.push(config);
        return { ok: false, code: 'forbidden', message: '无权限访问该端点' };
      }
    });

    const result = await adapter.testConnection(normalConfig);

    expect(result).toEqual({ ok: false, code: 'forbidden', message: '无权限访问该端点' });
    expect(seen).toEqual([normalConfig]);
  });

  it('自定义 handler 同步返回结果时同样生效', async () => {
    const adapter = createMockProviderAdapter({
      handler: () => ({ ok: true, message: '连接成功', latencyMs: 12 })
    });

    const result = await adapter.testConnection(normalConfig);

    expect(result).toEqual({ ok: true, message: '连接成功', latencyMs: 12 });
  });

  it('自定义 handler 抛出的异常原样抛出', async () => {
    const adapter = createMockProviderAdapter({
      handler: () => {
        throw new Error('handler boom');
      }
    });

    await expect(adapter.testConnection(normalConfig)).rejects.toThrow('handler boom');
  });

  it('delayMs 会引入真实延时后再返回结果', async () => {
    const adapter = createMockProviderAdapter({ delayMs: 30 });
    const startedAt = Date.now();

    const result = await adapter.testConnection(normalConfig);

    expect(Date.now() - startedAt).toBeGreaterThanOrEqual(20);
    expect(result).toEqual({ ok: true, message: '连接成功', latencyMs: 8 });
  });
});
