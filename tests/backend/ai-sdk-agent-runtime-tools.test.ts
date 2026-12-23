import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  type AgentRuntimeModelConfig,
  type AgentRuntimeRequest,
  type AgentRuntimeTool
} from '../../src/main/backend/agent-runtime';
import { createAiSdkAgentRuntime } from '../../src/main/backend/ai-sdk-agent-runtime';

interface TestServer {
  baseUrl: string;
  bodies: Record<string, unknown>[];
  close: () => Promise<void>;
}

const openServers: TestServer[] = [];

afterEach(async () => {
  vi.restoreAllMocks();
  const servers = openServers.splice(0);
  await Promise.all(servers.map((server) => server.close()));
});

function chunk(delta: Record<string, unknown>, finishReason: string | null = null): string {
  return `data: ${JSON.stringify({
    id: 'chatcmpl-tools',
    object: 'chat.completion.chunk',
    created: 1700000000,
    model: 'gpt-4o-mini',
    choices: [{ index: 0, delta, finish_reason: finishReason }]
  })}\n\n`;
}

function textOnlySse(text: string): string {
  return `${chunk({ role: 'assistant', content: text })}${chunk({}, 'stop')}data: [DONE]\n\n`;
}

function toolCallSse(input: unknown): string {
  return [
    chunk({
      role: 'assistant',
      tool_calls: [
        {
          index: 0,
          id: 'call_1',
          type: 'function',
          function: { name: 'draw_mermaid', arguments: '' }
        }
      ]
    }),
    chunk({
      tool_calls: [
        {
          index: 0,
          function: { arguments: JSON.stringify(input) }
        }
      ]
    }),
    chunk({}, 'tool_calls'),
    'data: [DONE]\n\n'
  ].join('');
}

async function startServer(
  handler: (req: IncomingMessage, res: ServerResponse, body: string) => void
): Promise<TestServer> {
  const bodies: Record<string, unknown>[] = [];
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (part: Buffer) => chunks.push(part));
    req.on('end', () => {
      const body = Buffer.concat(chunks).toString('utf8');
      bodies.push(JSON.parse(body) as Record<string, unknown>);
      handler(req, res, body);
    });
    req.on('error', () => res.destroy());
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const address = server.address();
  if (address === null || typeof address === 'string') {
    throw new Error('测试服务器未返回端口');
  }
  let closed = false;
  const testServer: TestServer = {
    baseUrl: `http://127.0.0.1:${address.port}`,
    bodies,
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

function openAiConfig(baseUrl: string): AgentRuntimeModelConfig {
  return {
    configId: 'cfg-tools',
    name: '工具测试模型',
    providerTemplateId: 'openai',
    baseUrl: `${baseUrl}/v1`,
    model: 'gpt-4o-mini',
    apiKey: 'sk-test'
  };
}

function baseRequest(
  baseUrl: string,
  overrides: Partial<AgentRuntimeRequest> = {}
): AgentRuntimeRequest {
  return {
    threadId: 'thread-tools',
    messages: [{ role: 'user', content: '画一个流程图' }],
    attempt: 1,
    signal: new AbortController().signal,
    model: openAiConfig(baseUrl),
    ...overrides
  };
}

describe('AI SDK runtime 应用内工具适配', () => {
  it('无工具请求不发送 tools 字段', async () => {
    const server = await startServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.end(textOnlySse('直接回答'));
    });
    const chunks: string[] = [];
    for await (const delta of createAiSdkAgentRuntime().stream(baseRequest(server.baseUrl))) {
      chunks.push(delta);
    }
    expect(chunks.join('')).toBe('直接回答');
    expect(server.bodies).toHaveLength(1);
    expect(server.bodies[0]).not.toHaveProperty('tools');
  });

  it('有工具时注入、执行工具并报告显示用 Markdown', async () => {
    const server = await startServer((_req, res, body) => {
      const parsed = JSON.parse(body) as { messages: Array<{ role: string }> };
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      if (!parsed.messages.some((message) => message.role === 'tool')) {
        res.end(toolCallSse({ source: 'flowchart TB\nA-->B' }));
        return;
      }
      res.end(textOnlySse('图已生成'));
    });
    const execute = vi.fn(async (input: unknown) => {
      const { source } = input as { source: string };
      return {
        output: { ok: true, kind: 'mermaid', source },
        displayMarkdown: `\n\n\`\`\`mermaid\n${source}\n\`\`\`\n\n`
      };
    });
    const toolDefinition: AgentRuntimeTool = {
      name: 'draw_mermaid',
      description: '把 Mermaid 源码渲染为图',
      inputSchema: {
        type: 'object',
        properties: { source: { type: 'string' } },
        required: ['source'],
        additionalProperties: false
      },
      execute
    };
    const events: unknown[] = [];
    const chunks: string[] = [];
    for await (const delta of createAiSdkAgentRuntime().stream(
      baseRequest(server.baseUrl, {
        tools: [toolDefinition],
        onToolEvent: (event) => {
          events.push(event);
        }
      })
    )) {
      chunks.push(delta);
    }

    expect(chunks.join('')).toBe('图已生成');
    expect(execute).toHaveBeenCalledTimes(1);
    expect(execute).toHaveBeenCalledWith({ source: 'flowchart TB\nA-->B' });
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      type: 'tool-result',
      toolName: 'draw_mermaid',
      toolCallId: 'call_1',
      output: { ok: true, kind: 'mermaid' },
      displayMarkdown: '\n\n```mermaid\nflowchart TB\nA-->B\n```\n\n'
    });
    const firstBody = server.bodies[0] as {
      tools?: Array<{ type: string; function: { name: string; parameters: unknown } }>;
    };
    expect(firstBody.tools?.[0]).toMatchObject({
      type: 'function',
      function: {
        name: 'draw_mermaid',
        parameters: {
          type: 'object',
          required: ['source'],
          additionalProperties: false
        }
      }
    });
    expect(server.bodies).toHaveLength(2);
  });
});
