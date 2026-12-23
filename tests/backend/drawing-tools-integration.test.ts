import { afterEach, describe, expect, it } from 'vitest';
import { AgentRuntimeError } from '../../src/main/backend/agent-runtime';
import type { ArtifactToolStore } from '../../src/main/backend/builtin-tools';
import {
  ALL_TOOL_PERMISSIONS,
  toolPermissionsFromPreset,
  type ToolPermissions
} from '../../src/shared/tool-permissions';
import {
  createChatHarness,
  deltaEvents,
  EXAM_SCOPE,
  updatedEvents,
  type ChatHarness
} from '../helpers/chat-harness';

const activeHarnesses: ChatHarness[] = [];

afterEach(async () => {
  await Promise.all(activeHarnesses.splice(0).map((harness) => harness.dispose()));
});

async function createThreadAndSend(harness: ChatHarness, content: string) {
  const created = await harness.service.createThread({ ...EXAM_SCOPE, title: '绘图与产物' });
  const threadId = created.activeThreadId!;
  const callIndex = harness.runtime.calls.length;
  await harness.service.sendMessage({ ...EXAM_SCOPE, threadId, content });
  const call = await harness.runtime.waitForCall(callIndex);
  return { threadId, call };
}

function createFakeArtifactStore(): {
  store: ArtifactToolStore;
  calls: Array<{ scope: unknown; input: unknown }>;
} {
  const calls: Array<{ scope: unknown; input: unknown }> = [];
  return {
    calls,
    store: {
      async save(scope, input) {
        calls.push({ scope, input });
        return {
          artifact: {
            fileName: `${input.title}.md`,
            title: input.title,
            kind: input.kind,
            sizeBytes: Buffer.byteLength(input.content, 'utf8'),
            updatedAt: '2026-12-23T00:00:00.000Z'
          },
          snapshot: { artifacts: [] }
        };
      }
    }
  };
}

describe('ChatService 应用内工具接入与权限门控', () => {
  it('显式授予全部预设工具权限时向 AgentRuntime 注入绘图工具与作用域，工具结果显示在助手消息中', async () => {
    const harness = createChatHarness({
      resolveToolPermissions: () => ALL_TOOL_PERMISSIONS
    });
    activeHarnesses.push(harness);
    const { threadId, call } = await createThreadAndSend(harness, '帮我画一个学习流程图');

    expect(call.request.scope).toEqual(EXAM_SCOPE);
    expect(call.request.toolPermissions).toEqual(ALL_TOOL_PERMISSIONS);
    expect(call.request.tools?.map((tool) => tool.name)).toEqual([
      'draw_mermaid',
      'draw_svg',
      'draw_function',
      'draw_geometry'
    ]);

    const drawMermaid = call.request.tools!.find((tool) => tool.name === 'draw_mermaid')!;
    const result = await drawMermaid.execute({
      source: 'flowchart LR\n  A[审题] --> B[列式]\n  B --> C[检查]'
    });
    expect(result.displayMarkdown).toContain('```mermaid');
    expect(result.displayMarkdown).toContain('A[审题] --> B[列式]');
    expect(result.output).toMatchObject({ ok: true, kind: 'mermaid' });

    await call.request.onToolEvent!({
      type: 'tool-result',
      toolName: 'draw_mermaid',
      toolCallId: 'call-1',
      output: result.output,
      ...(result.displayMarkdown ? { displayMarkdown: result.displayMarkdown } : {})
    });
    call.push('图示已生成，请先审题再列式。');
    call.finish();

    await harness.events.waitFor(
      (event) => event.type === 'message-updated' && event.message.status === 'complete'
    );
    const snapshot = await harness.getSnapshot();
    const assistant = snapshot.threads.find((thread) => thread.id === threadId)!.messages.at(-1)!;
    expect(assistant.status).toBe('complete');
    expect(assistant.content).toBe(`${result.displayMarkdown}图示已生成，请先审题再列式。`);
    expect(deltaEvents(harness.events.events).some((event) => event.delta === result.displayMarkdown)).toBe(
      true
    );
  });

  it('未配置预设权限解析器时默认拒绝全部工具（fail-closed）', async () => {
    const harness = createChatHarness();
    activeHarnesses.push(harness);
    const { call } = await createThreadAndSend(harness, '不要使用工具');

    expect(call.request.toolPermissions).toEqual([]);
    expect(call.request.tools).toEqual([]);

    call.push('仅文本回答。');
    call.finish();
    await harness.events.waitFor(
      (event) => event.type === 'message-updated' && event.message.status === 'complete'
    );
  });

  it('resolveToolPermissions 按预设 tools 列表关闭绘图与产物写入后，运行时请求不包含对应工具', async () => {
    const { store } = createFakeArtifactStore();
    const harness = createChatHarness({
      artifactStore: store,
      resolveToolPermissions: () =>
        toolPermissionsFromPreset({ tools: ['library-search'] })
    });
    activeHarnesses.push(harness);
    const { call } = await createThreadAndSend(harness, '不要调用绘图工具');

    expect(call.request.toolPermissions).toEqual(['library-search']);
    expect(call.request.tools).toEqual([]);

    call.push('已按纯文本回答。');
    call.finish();
    await harness.events.waitFor(
      (event) => event.type === 'message-updated' && event.message.status === 'complete'
    );
    const snapshot = await harness.getSnapshot();
    expect(snapshot.threads[0]!.messages.at(-1)!.content).toBe('已按纯文本回答。');
  });

  it('仅关闭绘图时保留产物保存工具，保存结果与权限探针真实写入', async () => {
    const { store, calls } = createFakeArtifactStore();
    const harness = createChatHarness({
      artifactStore: store,
      resolveToolPermissions: () => toolPermissionsFromPreset({ tools: ['artifact-write'] })
    });
    activeHarnesses.push(harness);
    const { call } = await createThreadAndSend(harness, '保存我的笔记');

    expect(call.request.toolPermissions).toEqual(['artifact-write']);
    expect(call.request.tools?.map((tool) => tool.name)).toEqual(['save_artifact']);
    const saveTool = call.request.tools![0]!;
    const result = await saveTool.execute({
      title: '导数笔记',
      kind: 'markdown',
      content: '# 导数\n\n导数表示瞬时变化率。'
    });
    expect(calls).toEqual([
      {
        scope: EXAM_SCOPE,
        input: { title: '导数笔记', kind: 'markdown', content: '# 导数\n\n导数表示瞬时变化率。' }
      }
    ]);
    expect(result.output).toMatchObject({ ok: true, fileName: '导数笔记.md', title: '导数笔记' });
    expect(result.displayMarkdown).toContain('导数笔记.md');

    await call.request.onToolEvent!({
      type: 'tool-result',
      toolName: 'save_artifact',
      toolCallId: 'call-save',
      output: result.output,
      ...(result.displayMarkdown ? { displayMarkdown: result.displayMarkdown } : {})
    });
    call.push('已保存。');
    call.finish();
    await harness.events.waitFor(
      (event) => event.type === 'message-updated' && event.message.status === 'complete'
    );
    const assistant = (await harness.getSnapshot()).threads[0]!.messages.at(-1)!;
    expect(assistant.content).toContain('已保存为产物文件：`导数笔记.md`');
    expect(assistant.content.endsWith('已保存。')).toBe(true);
  });

  it('重试时重新解析权限，关闭后的工具不再出现在新请求中', async () => {
    const { store } = createFakeArtifactStore();
    let permissions: ToolPermissions = ALL_TOOL_PERMISSIONS;
    const harness = createChatHarness({
      artifactStore: store,
      resolveToolPermissions: () => permissions
    });
    activeHarnesses.push(harness);
    const { threadId, call } = await createThreadAndSend(harness, '会失败的请求');
    expect(call.request.tools?.map((tool) => tool.name)).toEqual([
      'draw_mermaid',
      'draw_svg',
      'draw_function',
      'draw_geometry',
      'save_artifact'
    ]);

    call.fail(new AgentRuntimeError('network'));
    const failed = await harness.events.waitFor(
      (event) => event.type === 'message-updated' && event.message.status === 'error'
    );
    const failedMessageId = failed.type === 'message-updated' ? failed.message.id : '';
    expect(updatedEvents(harness.events.events).map((event) => event.message.status)).toEqual(['error']);

    permissions = toolPermissionsFromPreset({ tools: ['library-search'] });
    await harness.service.retryMessage({ ...EXAM_SCOPE, threadId, messageId: failedMessageId });
    const retryCall = await harness.runtime.waitForCall(1);
    expect(retryCall.request.attempt).toBe(2);
    expect(retryCall.request.toolPermissions).toEqual(['library-search']);
    expect(retryCall.request.tools).toEqual([]);
    retryCall.push('重试完成');
    retryCall.finish();
    await harness.events.waitFor(
      (event) => event.type === 'message-updated' && event.message.status === 'complete'
    );
  });
});
