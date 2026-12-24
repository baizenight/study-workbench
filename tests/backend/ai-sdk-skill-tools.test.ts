import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import type { AgentRuntimeModelConfig, AgentRuntimeRequest } from '../../src/main/backend/agent-runtime';
import { createAiSdkAgentRuntime } from '../../src/main/backend/ai-sdk-agent-runtime';
import { createSkillTools } from '../../src/main/backend/builtin-tools';
import { createDefaultBuiltinPresets } from '../../src/shared/presets';
import { createDefaultBuiltinSkills } from '../../src/shared/skills';

interface CapturedRequest {
  method: string;
  url: string;
  body: string;
}

interface TestServer {
  baseUrl: string;
  requests: CapturedRequest[];
  close: () => Promise<void>;
}

const openServers: TestServer[] = [];

afterEach(async () => {
  while (openServers.length > 0) {
    const server = openServers.pop();
    if (server) await server.close();
  }
});

async function startServer(
  handler: (request: CapturedRequest, index: number, response: ServerResponse) => void
): Promise<TestServer> {
  const requests: CapturedRequest[] = [];
  const server = createServer((incoming: IncomingMessage, response: ServerResponse) => {
    const chunks: Buffer[] = [];
    incoming.on('data', (chunk: Buffer) => chunks.push(chunk));
    incoming.on('end', () => {
      const captured: CapturedRequest = {
        method: incoming.method ?? 'GET',
        url: incoming.url ?? '/',
        body: Buffer.concat(chunks).toString('utf8')
      };
      requests.push(captured);
      handler(captured, requests.length - 1, response);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('无法启动本地测试服务器');
  const testServer: TestServer = {
    baseUrl: `http://127.0.0.1:${address.port}/v1`,
    requests,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      })
  };
  openServers.push(testServer);
  return testServer;
}

function writeSseEvent(response: ServerResponse, payload: unknown): void {
  response.write(`data: ${JSON.stringify(payload)}\n\n`);
}

function writeOpenAiStream(
  response: ServerResponse,
  deltas: Array<Record<string, unknown>>,
  finishReason: string | null
): void {
  const base = {
    id: 'chatcmpl-skill-test',
    object: 'chat.completion.chunk',
    created: 1,
    model: 'gpt-4o-mini'
  };
  for (const delta of deltas) {
    writeSseEvent(response, {
      ...base,
      choices: [{ index: 0, delta, finish_reason: null }]
    });
  }
  writeSseEvent(response, {
    ...base,
    choices: [{ index: 0, delta: {}, finish_reason: finishReason }]
  });
  response.write('data: [DONE]\n\n');
  response.end();
}

function createModelConfig(baseUrl: string): AgentRuntimeModelConfig {
  return {
    configId: 'model-skill-test',
    name: '技能测试模型',
    providerTemplateId: 'openai',
    baseUrl,
    model: 'gpt-4o-mini',
    apiKey: 'sk-test'
  };
}

function createRequest(
  overrides: Partial<AgentRuntimeRequest> & { model: AgentRuntimeModelConfig }
): AgentRuntimeRequest {
  return {
    threadId: 'thread-skill-test',
    messages: [{ role: 'user', content: '请讲解一下导数' }],
    attempt: 1,
    signal: new AbortController().signal,
    ...overrides
  };
}

async function collectChunks(stream: AsyncIterable<string>): Promise<string[]> {
  const chunks: string[] = [];
  for await (const chunk of stream) chunks.push(chunk);
  return chunks;
}

describe('createAiSdkAgentRuntime 技巧工具', () => {
  it('把自动触发技巧作为工具提供给模型，执行后把技巧指令与预设优先规则回填并继续生成', async () => {
    const builtinSkills = createDefaultBuiltinSkills('2026-01-01T00:00:00.000Z');
    const explain = builtinSkills.find((skill) => skill.id === 'builtin-explain');
    const compare = builtinSkills.find((skill) => skill.id === 'builtin-compare');
    const water = createDefaultBuiltinPresets('2026-01-01T00:00:00.000Z').find(
      (preset) => preset.id === 'builtin-water'
    );
    expect(explain).toBeDefined();
    expect(compare).toBeDefined();
    expect(water).toBeDefined();
    if (!explain || !compare || !water) return;

    const server = await startServer((_request, index, response) => {
      response.writeHead(200, {
        'content-type': 'text/event-stream; charset=utf-8',
        'cache-control': 'no-cache',
        connection: 'keep-alive'
      });
      if (index === 0) {
        writeOpenAiStream(
          response,
          [
            {
              role: 'assistant',
              content: null,
              tool_calls: [
                {
                  index: 0,
                  id: 'call_explain_1',
                  type: 'function',
                  function: { name: 'builtin-explain', arguments: '' }
                }
              ]
            },
            {
              tool_calls: [{ index: 0, function: { arguments: '{}' } }]
            }
          ],
          'tool_calls'
        );
        return;
      }
      writeOpenAiStream(response, [{ role: 'assistant', content: '已按技巧回答' }], 'stop');
    });

    const tools = createSkillTools({
      skills: [explain],
      preset: water,
      permissions: water.tools
    });
    const runtime = createAiSdkAgentRuntime();
    const chunks = await collectChunks(
      runtime.stream(
        createRequest({
          model: createModelConfig(server.baseUrl),
          tools,
          invokedSkill: compare,
          preset: water,
          systemPrompt: '系统提示词：按水课预设精简回答'
        })
      )
    );

    expect(chunks.join('')).toBe('已按技巧回答');
    expect(server.requests).toHaveLength(2);

    const firstBody = JSON.parse(server.requests[0]!.body) as {
      tools?: Array<{
        type?: string;
        function?: { name?: string; description?: string; parameters?: unknown };
      }>;
      messages?: Array<{ role?: string; content?: unknown }>;
    };
    const toolNames = (firstBody.tools ?? []).map((item) => item.function?.name);
    expect(toolNames).toEqual(['builtin-explain']);
    expect(toolNames).not.toContain('builtin-compare');
    const explainTool = firstBody.tools?.[0]?.function;
    expect(explainTool?.description).toContain('讲解与推导');
    expect(explainTool?.description).toContain(explain.description);
    expect(explainTool?.description).toContain('必须优先服从预设');
    expect(explainTool?.parameters).toMatchObject({ type: 'object' });

    const secondBody = JSON.parse(server.requests[1]!.body) as {
      messages?: Array<{ role?: string; tool_call_id?: string; content?: unknown }>;
    };
    const toolMessage = secondBody.messages?.find(
      (message) => message.role === 'tool' && message.tool_call_id === 'call_explain_1'
    );
    expect(toolMessage).toBeDefined();
    const toolContent =
      typeof toolMessage?.content === 'string'
        ? toolMessage.content
        : JSON.stringify(toolMessage?.content ?? '');
    expect(toolContent).toContain('【技巧指令：讲解与推导】');
    expect(toolContent).toContain(explain.instruction);
    expect(toolContent).toContain('当前预设「水课」优先');
    expect(toolContent).toContain('回答不超过 800 个字符');
    expect(toolContent).not.toContain('对比表');
  });

  it('没有自动触发技巧时不发送 tools，手动技巧不会作为工具暴露', async () => {
    const builtinSkills = createDefaultBuiltinSkills('2026-01-01T00:00:00.000Z');
    const compare = builtinSkills.find((skill) => skill.id === 'builtin-compare');
    expect(compare).toBeDefined();
    if (!compare) return;

    const server = await startServer((_request, _index, response) => {
      response.writeHead(200, {
        'content-type': 'text/event-stream; charset=utf-8',
        'cache-control': 'no-cache',
        connection: 'keep-alive'
      });
      writeOpenAiStream(response, [{ role: 'assistant', content: '普通回答' }], 'stop');
    });

    const runtime = createAiSdkAgentRuntime();
    const chunks = await collectChunks(
      runtime.stream(
        createRequest({
          model: createModelConfig(server.baseUrl),
          invokedSkill: compare,
          systemPrompt: '## 当前调用技巧：对比表\n\n手动指令'
        })
      )
    );

    expect(chunks.join('')).toBe('普通回答');
    const body = JSON.parse(server.requests[0]!.body) as {
      tools?: unknown[];
      messages?: Array<{ role?: string; content?: unknown }>;
    };
    expect(body.tools ?? []).toHaveLength(0);
    const system = body.messages?.find((message) => message.role === 'system');
    expect(String(system?.content ?? '')).toContain('当前调用技巧：对比表');
  });
});
