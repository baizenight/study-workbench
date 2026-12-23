import { createServer, type IncomingHttpHeaders, type IncomingMessage, type ServerResponse } from 'node:http';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  AgentRuntimeError,
  type AgentRuntimeModelConfig,
  type AgentRuntimeRequest
} from '../../src/main/backend/agent-runtime';
import { createAiSdkAgentRuntime } from '../../src/main/backend/ai-sdk-agent-runtime';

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

function openAiStream(text: string): string {
  const event = (delta: Record<string, unknown>, finishReason: string | null): string =>
    `data: ${JSON.stringify({
      id: 'chatcmpl-redirect-test',
      object: 'chat.completion.chunk',
      created: 1700000000,
      model: 'gpt-4o-mini',
      choices: [{ index: 0, delta, finish_reason: finishReason }]
    })}\n\n`;
  return [
    event({ role: 'assistant', content: text }, null),
    event({}, 'stop'),
    'data: [DONE]\n\n'
  ].join('');
}

function anthropicStream(text: string): string {
  const event = (name: string, data: unknown): string =>
    `event: ${name}\ndata: ${JSON.stringify(data)}\n\n`;
  return [
    event('message_start', {
      type: 'message_start',
      message: {
        id: 'msg_redirect_test',
        type: 'message',
        role: 'assistant',
        model: 'claude-sonnet-4-5',
        content: [],
        stop_reason: null,
        stop_sequence: null,
        usage: { input_tokens: 1, output_tokens: 1 }
      }
    }),
    event('content_block_start', {
      type: 'content_block_start',
      index: 0,
      content_block: { type: 'text', text: '' }
    }),
    event('content_block_delta', {
      type: 'content_block_delta',
      index: 0,
      delta: { type: 'text_delta', text }
    }),
    event('content_block_stop', { type: 'content_block_stop', index: 0 }),
    event('message_delta', {
      type: 'message_delta',
      delta: { stop_reason: 'end_turn', stop_sequence: null },
      usage: { output_tokens: 2 }
    }),
    event('message_stop', { type: 'message_stop' })
  ].join('');
}

function createConfig(
  protocol: 'openai' | 'anthropic',
  baseUrl: string,
  apiKey: string
): AgentRuntimeModelConfig {
  if (protocol === 'anthropic') {
    return {
      configId: 'cfg-anthropic-redirect',
      name: 'Anthropic 测试模型',
      providerTemplateId: 'anthropic',
      baseUrl,
      model: 'claude-sonnet-4-5',
      apiKey
    };
  }
  return {
    configId: 'cfg-openai-redirect',
    name: 'OpenAI 测试模型',
    providerTemplateId: 'openai',
    baseUrl: `${baseUrl}/v1`,
    model: 'gpt-4o-mini',
    apiKey
  };
}

function createRequest(model: AgentRuntimeModelConfig): AgentRuntimeRequest {
  return {
    threadId: 'thread-redirect',
    messages: [{ role: 'user', content: '请解释动量守恒' }],
    attempt: 1,
    signal: new AbortController().signal,
    model
  };
}

async function captureRejection(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('预期 Promise 被拒绝，但它成功了');
}

async function collectChunks(stream: AsyncIterable<string>): Promise<string[]> {
  const chunks: string[] = [];
  for await (const chunk of stream) {
    chunks.push(chunk);
  }
  return chunks;
}

const PROTOCOL_CASES = [
  {
    protocol: 'openai',
    label: 'OpenAI 兼容协议',
    headerName: 'authorization',
    secretKey: 'sk-test-SECRET-openai-redirect-1234'
  },
  {
    protocol: 'anthropic',
    label: 'Anthropic Messages 协议',
    headerName: 'x-api-key',
    secretKey: 'sk-test-SECRET-anthropic-redirect-5678'
  }
] as const;

const REDIRECT_STATUSES = [301, 302, 303, 307, 308] as const;

describe.each(PROTOCOL_CASES)('$label 重定向防护', ({ protocol, headerName, secretKey }) => {
  it.each(REDIRECT_STATUSES)(
    '遇到 %i 时不跟随重定向、不泄漏密钥与响应体，并返回可读且可重试的中文错误',
    async (status) => {
      const bodyMarker = `redirect-body-marker-${protocol}-${status}`;
      const target = await startServer((_req, res) => {
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        res.end(protocol === 'anthropic' ? anthropicStream('不应到达') : openAiStream('不应到达'));
      });
      const redirector = await startServer((_req, res) => {
        res.writeHead(status, {
          location: `${target.baseUrl}/redirected/${protocol}`,
          'content-type': 'application/json',
          'x-upstream-echo': secretKey
        });
        res.end(
          JSON.stringify({
            error: {
              message: `redirect body ${bodyMarker} key ${secretKey}`,
              target: target.baseUrl
            }
          })
        );
      });

      const baseFetch = globalThis.fetch;
      let seenRedirect: RequestRedirect | undefined;
      const fetchImpl: typeof fetch = (input, init) => {
        seenRedirect = init?.redirect;
        return baseFetch(input, init);
      };
      const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
      const runtime = createAiSdkAgentRuntime({ fetchImpl });
      const model = createConfig(protocol, redirector.baseUrl, secretKey);

      const error = await captureRejection(
        collectChunks(runtime.stream(createRequest(model)))
      );

      expect(seenRedirect).toBe('manual');
      expect(error).toBeInstanceOf(AgentRuntimeError);
      const runtimeError = error as AgentRuntimeError;
      expect(runtimeError.code).toBe('network');
      expect(runtimeError.message).toContain('重定向');
      expect(runtimeError.message).toContain('Base URL');
      expect(runtimeError.message).toContain('重试');
      expect(runtimeError.message).not.toContain(secretKey);
      expect(runtimeError.message).not.toContain(bodyMarker);
      expect(runtimeError.message).not.toContain(target.baseUrl);
      expect(
        JSON.stringify({
          name: runtimeError.name,
          message: runtimeError.message,
          stack: runtimeError.stack
        })
      ).not.toContain(secretKey);
      expect(consoleError).not.toHaveBeenCalled();

      expect(redirector.requests).toHaveLength(1);
      expect(String(redirector.requests[0]!.headers[headerName])).toContain(secretKey);
      expect(target.requests).toHaveLength(0);
      expect(JSON.stringify(target.requests)).not.toContain(secretKey);
    }
  );
});
