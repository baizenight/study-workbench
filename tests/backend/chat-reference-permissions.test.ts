import { afterEach, describe, expect, it } from 'vitest';
import type { LibraryEntry } from '../../src/shared/library';
import { createDefaultBuiltinPresets, type Preset } from '../../src/shared/presets';
import {
  AgentRuntimeError,
  type AgentRuntimeTool
} from '../../src/main/backend/agent-runtime';
import { ChatRunManager } from '../../src/main/backend/chat-run-manager';
import { ChatStateStore } from '../../src/main/backend/chat-state-store';
import { LIBRARY_SEARCH_TOOL_NAME, type ChatLibraryResolver } from '../../src/main/backend/reference-retrieval';
import { ReferenceRetrievalError } from '../../src/main/backend/reference-errors';
import {
  EXAM_SCOPE,
  MemoryThreadRepository,
  createChatHarness,
  createControllableRuntime,
  disposeActiveChatHarnesses,
  type ChatHarness
} from '../helpers/chat-harness';
import type { ChatScope } from '../../src/shared/chat';

afterEach(disposeActiveChatHarnesses);

const NOW = '2026-12-24T00:00:00.000Z';

function libraryEntry(id: string, title: string): LibraryEntry {
  return {
    id,
    title,
    fileName: `${title}.md`,
    extension: '.md',
    type: 'md',
    size: 64,
    importedAt: NOW,
    updatedAt: NOW,
    digest: { status: 'done', updatedAt: NOW, summary: title }
  };
}

function libraryStub(entries: LibraryEntry[]): ChatLibraryResolver & {
  listCalls: number;
  readCalls: string[];
} {
  const stub = {
    listCalls: 0,
    readCalls: [] as string[],
    async listEntries() {
      stub.listCalls += 1;
      return entries;
    },
    async readDigest(_scope: ChatScope, entryId: string) {
      stub.readCalls.push(entryId);
      return '# 物理讲义\n\n> 第 1 页\n\n动量守恒定律。';
    }
  };
  return stub;
}

function presetMap(): Map<string, Preset> {
  const map = new Map<string, Preset>();
  for (const preset of createDefaultBuiltinPresets(NOW)) map.set(preset.id, preset);
  map.set('preset-drawing-only', {
    id: 'preset-drawing-only',
    name: '仅绘图',
    description: '保留绘图/产物写权限，关闭资料检索',
    icon: '图',
    prompt: '请按步骤回答。',
    tools: ['drawing', 'artifact-write'],
    outputConstraints: {
      maxCharacters: null,
      contentLimits: '',
      style: '',
      mustInclude: [],
      mustAvoid: []
    },
    defaultModelConfigId: null,
    builtin: false,
    createdAt: NOW,
    updatedAt: NOW
  });
  return map;
}

function createHarness(library: ChatLibraryResolver, presets = presetMap()): ChatHarness {
  return createChatHarness({
    resolveLibrary: library,
    resolvePreset: async (presetId) => presets.get(presetId) ?? null
  });
}

async function finishCall(h: ChatHarness, index: number, text = '完成'): Promise<void> {
  const call = await h.runtime.waitForCall(index);
  call.push(text);
  call.finish();
  const assistantId = (await h.getSnapshot()).threads[0]!.messages.at(-1)!.id;
  await h.events.waitFor(
    (event) =>
      event.type === 'message-updated' &&
      event.message.id === assistantId &&
      event.message.status === 'complete'
  );
}

describe('资料检索权限门控、共享装配与错误处理', () => {
  it('预设关闭 library-search 但保留绘图/产物权限时不注册检索工具、不读资料库、不追加引用规则', async () => {
    const library = libraryStub([libraryEntry('lib-physics', '物理讲义')]);
    const h = createHarness(library);
    const created = await h.service.createThread({ ...EXAM_SCOPE, title: '关闭检索' });
    const threadId = created.activeThreadId!;
    await h.service.selectPreset({ ...EXAM_SCOPE, threadId, presetId: 'preset-drawing-only' });

    await h.service.sendMessage({
      ...EXAM_SCOPE,
      threadId,
      content: '请根据《物理讲义》里动量守恒的内容回答'
    });
    const call = await h.runtime.waitForCall(0);
    expect(call.request.toolPermissions).toEqual(['drawing', 'artifact-write']);
    expect(call.request.tools?.some((tool) => tool.name === LIBRARY_SEARCH_TOOL_NAME)).toBe(false);
    expect(call.request.tools?.some((tool) => tool.name === 'draw_mermaid')).toBe(true);
    expect(call.request.systemPrompt).not.toContain('资料引用规则');
    expect(library.listCalls).toBe(0);
    expect(library.readCalls).toEqual([]);
    await finishCall(h, 0, '未使用资料的普通回答。');
    const stored = await h.getSnapshot();
    expect(stored.threads[0]!.messages.at(-1)!.content).not.toContain('出处：');
  });

  it('ChatRunManager 按权限过滤 extraTools：library-search 关闭时无法绕过注入', async () => {
    const scope: ChatScope = { mode: 'exam', workspaceId: 'ws-run-manager' };
    const now = () => NOW;
    const createManager = async () => {
      const store = new ChatStateStore({ repository: new MemoryThreadRepository() });
      await store.mutate(scope, () => ({
        threads: [
          {
            id: 'thread-1',
            title: '权限测试',
            createdAt: NOW,
            updatedAt: NOW,
            messages: [
              { id: 'u1', role: 'user', content: '你好', status: 'complete', createdAt: NOW },
              {
                id: 'a1',
                role: 'assistant',
                content: '',
                status: 'streaming',
                createdAt: NOW,
                attempt: 1,
                replyToMessageId: 'u1'
              }
            ]
          }
        ],
        activeThreadId: 'thread-1'
      }));
      return new ChatRunManager({ store, now });
    };

    const libraryTool: AgentRuntimeTool = {
      name: LIBRARY_SEARCH_TOOL_NAME,
      description: '检索资料',
      inputSchema: { type: 'object', properties: {} },
      execute: async () => ({ output: '{}' })
    };

    const withoutPermissionRuntime = createControllableRuntime();
    const withoutPermission = await createManager();
    withoutPermission.startRun({
      scope,
      threadId: 'thread-1',
      messageId: 'a1',
      attempt: 1,
      messages: [{ role: 'user', content: '你好' }],
      executor: withoutPermissionRuntime,
      toolPermissions: ['drawing'],
      extraTools: [{ tool: libraryTool, permission: 'library-search' }]
    });
    const callWithout = await withoutPermissionRuntime.waitForCall(0);
    expect(callWithout.request.tools?.some((tool) => tool.name === LIBRARY_SEARCH_TOOL_NAME)).toBe(
      false
    );
    expect(callWithout.request.tools?.some((tool) => tool.name === 'draw_mermaid')).toBe(true);
    callWithout.finish();
    await withoutPermission.dispose();

    const withPermissionRuntime = createControllableRuntime();
    const withPermission = await createManager();
    withPermission.startRun({
      scope,
      threadId: 'thread-1',
      messageId: 'a1',
      attempt: 1,
      messages: [{ role: 'user', content: '你好' }],
      executor: withPermissionRuntime,
      toolPermissions: ['library-search'],
      extraTools: [{ tool: libraryTool, permission: 'library-search' }]
    });
    const callWith = await withPermissionRuntime.waitForCall(0);
    expect(callWith.request.tools?.some((tool) => tool.name === LIBRARY_SEARCH_TOOL_NAME)).toBe(true);
    callWith.finish();
    await withPermission.dispose();
  });

  it('资料库列举失败返回可读领域错误且不写入消息、不调用运行时', async () => {
    const library = libraryStub([]);
    library.listEntries = async () => {
      throw new Error('资料库索引损坏');
    };
    const h = createHarness(library);
    const created = await h.service.createThread({ ...EXAM_SCOPE, title: '列举失败' });
    const threadId = created.activeThreadId!;

    let caught: unknown;
    try {
      await h.service.sendMessage({ ...EXAM_SCOPE, threadId, content: '请解释动量守恒' });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(ReferenceRetrievalError);
    expect(caught).toMatchObject({ code: 'library-list-failed' });
    expect((caught as Error).message).toContain('读取资料库失败');
    expect((caught as Error).message).toContain('资料库索引损坏');
    expect(h.runtime.requests).toHaveLength(0);
    const stored = await h.getSnapshot();
    expect(stored.threads[0]!.messages).toHaveLength(0);
  });

  it('结构化引用指向不存在/跨工作区条目时返回领域错误，不吞掉', async () => {
    const library = libraryStub([libraryEntry('lib-physics', '物理讲义')]);
    const h = createHarness(library);
    const created = await h.service.createThread({ ...EXAM_SCOPE, title: '无效引用' });
    const threadId = created.activeThreadId!;

    let caught: unknown;
    try {
      await h.service.sendMessage({
        ...EXAM_SCOPE,
        threadId,
        content: '请解释这一段',
        references: [{ entryId: 'other-workspace-entry' }]
      });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(ReferenceRetrievalError);
    expect(caught).toMatchObject({
      code: 'reference-not-found',
      message: '引用的资料不存在'
    });
    expect(h.runtime.requests).toHaveLength(0);
    expect((await h.getSnapshot()).threads[0]!.messages).toHaveLength(0);
  });

  it('消化产物读取失败时工具执行抛出可诊断领域错误', async () => {
    const library = libraryStub([libraryEntry('lib-physics', '物理讲义')]);
    library.readDigest = async () => {
      throw new Error('消化产物文件丢失');
    };
    const h = createHarness(library);
    const created = await h.service.createThread({ ...EXAM_SCOPE, title: '读取失败' });
    const threadId = created.activeThreadId!;
    await h.service.sendMessage({
      ...EXAM_SCOPE,
      threadId,
      content: '请根据《物理讲义》解释动量守恒'
    });
    const call = await h.runtime.waitForCall(0);
    const tool = call.request.tools?.find((item) => item.name === LIBRARY_SEARCH_TOOL_NAME);
    expect(tool).toBeDefined();
    let caught: unknown;
    try {
      await tool!.execute({ query: '动量' });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(ReferenceRetrievalError);
    expect(caught).toMatchObject({ code: 'library-read-failed' });
    expect((caught as Error).message).toContain('物理讲义');
    expect((caught as Error).message).toContain('消化产物文件丢失');
    call.finish();
  });

  it('send 与 retry 共用装配：工具权限、引用规则与结构化引用保持一致', async () => {
    const library = libraryStub([libraryEntry('lib-notes', '学习笔记')]);
    library.readDigest = async (_scope, entryId) => {
      library.readCalls.push(entryId);
      return '# 学习笔记\n\n第一段：极限。\n\n第二段：导数是函数的变化率。';
    };
    const h = createHarness(library);
    const created = await h.service.createThread({ ...EXAM_SCOPE, title: '重试装配' });
    const threadId = created.activeThreadId!;
    const references = [{ entryId: 'lib-notes', locator: '第 2 段' }];

    await h.service.sendMessage({
      ...EXAM_SCOPE,
      threadId,
      content: '请解释这一段',
      references
    });
    const first = await h.runtime.waitForCall(0);
    first.fail(new AgentRuntimeError('network'));
    const failedMessageId = (await h.getSnapshot()).threads[0]!.messages.at(-1)!.id;
    await h.events.waitFor(
      (event) =>
        event.type === 'message-updated' &&
        event.message.id === failedMessageId &&
        event.message.status === 'error'
    );

    await h.service.retryMessage({ ...EXAM_SCOPE, threadId, messageId: failedMessageId });
    const second = await h.runtime.waitForCall(1);
    expect(second.request.toolPermissions).toEqual(first.request.toolPermissions);
    expect(second.request.systemPrompt).toContain('资料引用规则');
    expect(second.request.tools?.some((tool) => tool.name === LIBRARY_SEARCH_TOOL_NAME)).toBe(true);
    const stored = await h.getSnapshot();
    const userMessage = stored.threads[0]!.messages.find(
      (message) => message.role === 'user' && message.references !== undefined
    );
    expect(userMessage?.references).toEqual(references);
    const result = (await second.request.tools!
      .find((tool) => tool.name === LIBRARY_SEARCH_TOOL_NAME)!
      .execute({ query: '导数' })) as { output: unknown };
    expect(String(result.output)).toContain('第 2 段');
    await finishCall(h, 1, '导数是函数的变化率。');
    expect((await h.getSnapshot()).threads[0]!.messages.at(-1)!.content).toContain(
      '《学习笔记》· 第 2 段'
    );
  });
});
