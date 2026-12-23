import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { createBuiltinTools } from '../../src/main/backend/builtin-tools';
import { createMockAgentRuntime } from '../../src/main/backend/mock-agent-runtime';
import {
  AgentRuntimeError,
  type AgentRuntimeRequest,
  type AgentRuntimeToolEvent
} from '../../src/main/backend/agent-runtime';
import type { ChatScope } from '../../src/shared/chat';

const SCOPE: ChatScope = { mode: 'exam', workspaceId: 'workspace-1' };
const FIXTURES_DIR = path.resolve(process.cwd(), 'tests/fixtures/drawings');

function baseRequest(overrides: Partial<AgentRuntimeRequest> = {}): AgentRuntimeRequest {
  return {
    threadId: 'thread-1',
    messages: [{ role: 'user', content: '画一个流程图' }],
    attempt: 1,
    signal: new AbortController().signal,
    scope: SCOPE,
    ...overrides
  };
}

describe('Mock AgentRuntime 工具调用与权限', () => {
  it('调用已授权绘图工具时发出 tool-result 事件并继续输出文本', async () => {
    const mermaid = await readFile(path.join(FIXTURES_DIR, 'mermaid.mmd'), 'utf8');
    const tools = createBuiltinTools({
      scope: SCOPE,
      permissions: { materialSearch: true, drawing: true, artifactWrite: true }
    });
    const runtime = createMockAgentRuntime({
      chunkDelayMs: 0,
      toolCalls: () => [{ name: 'draw_mermaid', input: { source: mermaid } }],
      chunks: () => ['图示完成。']
    });
    const events: AgentRuntimeToolEvent[] = [];
    const chunks: string[] = [];
    for await (const chunk of runtime.stream(
      baseRequest({
        tools,
        toolPermissions: { materialSearch: true, drawing: true, artifactWrite: true },
        onToolEvent: (event) => {
          events.push(event);
        }
      })
    )) {
      chunks.push(chunk);
    }

    expect(chunks).toEqual(['图示完成。']);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      type: 'tool-result',
      toolName: 'draw_mermaid',
      output: { ok: true, kind: 'mermaid' }
    });
    expect(events[0]?.displayMarkdown).toContain('```mermaid');
    expect(events[0]?.displayMarkdown).toContain('flowchart');
  });

  it('绘图权限关闭时工具列表为空且 Mock 调用明确报工具不可用', async () => {
    const tools = createBuiltinTools({
      scope: SCOPE,
      permissions: { materialSearch: true, drawing: false, artifactWrite: false }
    });
    expect(tools).toEqual([]);
    const runtime = createMockAgentRuntime({
      chunkDelayMs: 0,
      toolCalls: () => [{ name: 'draw_mermaid', input: { source: 'flowchart TD\nA-->B' } }]
    });

    await expect(
      (async () => {
        for await (const _chunk of runtime.stream(baseRequest({ tools }))) {
          // 不应产生任何输出
        }
      })()
    ).rejects.toThrow('工具不可用：draw_mermaid');

    try {
      for await (const _chunk of runtime.stream(baseRequest({ tools }))) {
        // 不可达
      }
    } catch (error) {
      expect(error).toBeInstanceOf(AgentRuntimeError);
      expect((error as AgentRuntimeError).code).toBe('unknown');
    }
  });
});
