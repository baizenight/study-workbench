import { afterEach, describe, expect, it } from 'vitest';
import { AgentRuntimeError } from '../../src/main/backend/agent-runtime';
import type { ArtifactToolStore } from '../../src/main/backend/builtin-tools';
import { openPresetStore, type PresetStore } from '../../src/main/backend/preset-store';
import {
  ALL_TOOL_PERMISSIONS,
  type Preset,
  type PresetDraft,
  type PresetToolId
} from '../../src/shared/presets';
import {
  createChatHarness,
  deltaEvents,
  EXAM_SCOPE,
  type ChatHarness
} from '../helpers/chat-harness';
import { createTempDir, removeTempDir } from '../helpers/temp-dir';

const DRAW_TOOL_NAMES = ['draw_mermaid', 'draw_svg', 'draw_function', 'draw_geometry'];
const ALL_TOOL_NAMES = [...DRAW_TOOL_NAMES, 'save_artifact'];

const activeHarnesses: ChatHarness[] = [];
const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  await Promise.all(activeHarnesses.splice(0).map((harness) => harness.dispose()));
  for (const cleanup of cleanups.splice(0).reverse()) {
    await cleanup();
  }
});

async function createPresetStoreForTest(): Promise<PresetStore> {
  const dataRoot = await createTempDir();
  const store = await openPresetStore({ dataRoot });
  cleanups.push(async () => {
    await store.dispose();
    await removeTempDir(dataRoot);
  });
  return store;
}

function presetDraft(name: string, tools: PresetToolId[]): PresetDraft {
  return {
    name,
    description: '权限集成测试',
    icon: '',
    prompt: `${name} 学习策略`,
    tools,
    outputConstraints: {
      maxCharacters: null,
      contentLimits: '',
      style: '',
      mustInclude: [],
      mustAvoid: []
    },
    defaultModelConfigId: null
  };
}

async function createPreset(
  store: PresetStore,
  name: string,
  tools: PresetToolId[]
): Promise<Preset> {
  const snapshot = await store.createPreset(presetDraft(name, tools));
  const created = snapshot.presets.find((preset) => preset.name === name);
  if (!created) throw new Error('测试预设创建失败');
  return created;
}

function createPresetDrivenHarness(
  store: PresetStore,
  options: { artifactStore?: ArtifactToolStore } = {}
): ChatHarness {
  const harness = createChatHarness({
    resolvePreset: (presetId) => store.getPreset(presetId),
    ...(options.artifactStore ? { artifactStore: options.artifactStore } : {})
  });
  activeHarnesses.push(harness);
  return harness;
}

async function createThreadWithPreset(
  harness: ChatHarness,
  presetId: string,
  title = '绘图与产物'
): Promise<string> {
  const created = await harness.service.createThread({ ...EXAM_SCOPE, title });
  const threadId = created.activeThreadId!;
  await harness.service.selectPreset({ ...EXAM_SCOPE, threadId, presetId });
  return threadId;
}

async function startRun(
  harness: ChatHarness,
  threadId: string,
  content: string
) {
  const callIndex = harness.runtime.calls.length;
  await harness.service.sendMessage({ ...EXAM_SCOPE, threadId, content });
  return harness.runtime.waitForCall(callIndex);
}

async function failAndRetry(
  harness: ChatHarness,
  threadId: string,
  call: Awaited<ReturnType<typeof startRun>>
) {
  call.fail(new AgentRuntimeError('network'));
  const failed = await harness.events.waitFor(
    (event) => event.type === 'message-updated' && event.message.status === 'error'
  );
  const failedMessageId = failed.type === 'message-updated' ? failed.message.id : '';
  const retryIndex = harness.runtime.calls.length;
  await harness.service.retryMessage({ ...EXAM_SCOPE, threadId, messageId: failedMessageId });
  return harness.runtime.waitForCall(retryIndex);
}

async function finishRetry(
  harness: ChatHarness,
  retryCall: Awaited<ReturnType<typeof startRun>>
): Promise<void> {
  retryCall.push('重试完成');
  retryCall.finish();
  await harness.events.waitFor(
    (event) => event.type === 'message-updated' && event.message.status === 'complete'
  );
}

function toolNames(call: Awaited<ReturnType<typeof startRun>>): string[] {
  return call.request.tools?.map((tool) => tool.name) ?? [];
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

describe('ChatService 应用内工具接入与预设权限门控', () => {
  it('未配置预设解析器时默认拒绝全部工具（fail-closed）', async () => {
    const harness = createChatHarness();
    activeHarnesses.push(harness);
    const { activeThreadId } = await harness.service.createThread({
      ...EXAM_SCOPE,
      title: '无预设解析器'
    });
    const call = await startRun(harness, activeThreadId!, '不要使用工具');

    expect(call.request.toolPermissions).toEqual([]);
    expect(call.request.tools).toEqual([]);
    expect(call.request.preset).toBeUndefined();

    call.push('仅文本回答。');
    call.finish();
    await harness.events.waitFor(
      (event) => event.type === 'message-updated' && event.message.status === 'complete'
    );
  });

  it('选择 tools 为空的预设后，发送与重试均不注入任何应用内工具', async () => {
    const store = await createPresetStoreForTest();
    const { store: artifactStore } = createFakeArtifactStore();
    const harness = createPresetDrivenHarness(store, { artifactStore });
    const preset = await createPreset(store, '纯文本预设', []);
    const threadId = await createThreadWithPreset(harness, preset.id);

    const call = await startRun(harness, threadId, '不要使用工具');
    expect(call.request.preset?.id).toBe(preset.id);
    expect(call.request.toolPermissions).toEqual([]);
    expect(toolNames(call)).toEqual([]);

    const retryCall = await failAndRetry(harness, threadId, call);
    expect(retryCall.request.preset?.id).toBe(preset.id);
    expect(retryCall.request.toolPermissions).toEqual([]);
    expect(toolNames(retryCall)).toEqual([]);
    await finishRetry(harness, retryCall);
  });

  it('仅开启 drawing 的预设发送与重试都注入 4 个绘图工具，且工具可执行', async () => {
    const store = await createPresetStoreForTest();
    const { store: artifactStore } = createFakeArtifactStore();
    const harness = createPresetDrivenHarness(store, { artifactStore });
    const preset = await createPreset(store, '仅绘图预设', ['drawing']);
    const threadId = await createThreadWithPreset(harness, preset.id);

    const call = await startRun(harness, threadId, '帮我画一个示意图');
    expect(call.request.preset?.id).toBe(preset.id);
    expect(call.request.toolPermissions).toEqual(['drawing']);
    expect(toolNames(call)).toEqual(DRAW_TOOL_NAMES);

    const drawSvg = call.request.tools!.find((tool) => tool.name === 'draw_svg')!;
    const result = await drawSvg.execute({
      source:
        '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20"><rect width="20" height="20" fill="#4f46e5"/></svg>'
    });
    expect(result.output).toMatchObject({ ok: true, kind: 'svg' });
    expect(result.displayMarkdown).toContain('```svg');

    await call.request.onToolEvent!({
      type: 'tool-result',
      toolName: 'draw_svg',
      toolCallId: 'call-draw',
      output: result.output,
      ...(result.displayMarkdown ? { displayMarkdown: result.displayMarkdown } : {})
    });
    call.fail(new AgentRuntimeError('network'));
    const failed = await harness.events.waitFor(
      (event) => event.type === 'message-updated' && event.message.status === 'error'
    );
    expect(
      deltaEvents(harness.events.events).some((event) => event.delta === result.displayMarkdown)
    ).toBe(true);
    const retryIndex = harness.runtime.calls.length;
    await harness.service.retryMessage({
      ...EXAM_SCOPE,
      threadId,
      messageId: failed.type === 'message-updated' ? failed.message.id : ''
    });
    const retryCall = await harness.runtime.waitForCall(retryIndex);
    expect(retryCall.request.preset?.id).toBe(preset.id);
    expect(retryCall.request.toolPermissions).toEqual(['drawing']);
    expect(toolNames(retryCall)).toEqual(DRAW_TOOL_NAMES);
    await finishRetry(harness, retryCall);
  });

  it('仅开启 artifact-write 的预设发送与重试都只注入 save_artifact，且保存结果真实写入', async () => {
    const store = await createPresetStoreForTest();
    const { store: artifactStore, calls } = createFakeArtifactStore();
    const harness = createPresetDrivenHarness(store, { artifactStore });
    const preset = await createPreset(store, '仅产物预设', ['artifact-write']);
    const threadId = await createThreadWithPreset(harness, preset.id);

    const call = await startRun(harness, threadId, '保存我的笔记');
    expect(call.request.preset?.id).toBe(preset.id);
    expect(call.request.toolPermissions).toEqual(['artifact-write']);
    expect(toolNames(call)).toEqual(['save_artifact']);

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

    const retryCall = await failAndRetry(harness, threadId, call);
    expect(retryCall.request.preset?.id).toBe(preset.id);
    expect(retryCall.request.toolPermissions).toEqual(['artifact-write']);
    expect(toolNames(retryCall)).toEqual(['save_artifact']);
    await finishRetry(harness, retryCall);
  });

  it('全开权限预设（默认通用预设）发送与重试都注入 4 个绘图工具与 save_artifact', async () => {
    const store = await createPresetStoreForTest();
    const { store: artifactStore } = createFakeArtifactStore();
    const harness = createPresetDrivenHarness(store, { artifactStore });
    const threadId = await createThreadWithPreset(harness, 'builtin-general');

    const call = await startRun(harness, threadId, '画图并保存');
    expect(call.request.preset?.id).toBe('builtin-general');
    expect(call.request.toolPermissions).toEqual(ALL_TOOL_PERMISSIONS);
    expect(toolNames(call)).toEqual(ALL_TOOL_NAMES);

    const retryCall = await failAndRetry(harness, threadId, call);
    expect(retryCall.request.preset?.id).toBe('builtin-general');
    expect(retryCall.request.toolPermissions).toEqual(ALL_TOOL_PERMISSIONS);
    expect(toolNames(retryCall)).toEqual(ALL_TOOL_NAMES);
    await finishRetry(harness, retryCall);
  });

  it('所选预设被删除/找不到时回退默认预设的权限', async () => {
    const store = await createPresetStoreForTest();
    const { store: artifactStore } = createFakeArtifactStore();
    const harness = createPresetDrivenHarness(store, { artifactStore });
    const preset = await createPreset(store, '将被删除的预设', []);
    const threadId = await createThreadWithPreset(harness, preset.id);
    await store.deletePreset({ id: preset.id });
    expect(await store.getPreset(preset.id)).toBeNull();

    const call = await startRun(harness, threadId, '预设已删除');
    expect(call.request.preset?.id).toBe('builtin-general');
    expect(call.request.toolPermissions).toEqual(ALL_TOOL_PERMISSIONS);
    expect(toolNames(call)).toEqual(ALL_TOOL_NAMES);

    const retryCall = await failAndRetry(harness, threadId, call);
    expect(retryCall.request.preset?.id).toBe('builtin-general');
    expect(retryCall.request.toolPermissions).toEqual(ALL_TOOL_PERMISSIONS);
    expect(toolNames(retryCall)).toEqual(ALL_TOOL_NAMES);
    await finishRetry(harness, retryCall);
  });

  it('重试时重新解析预设权限，预设更新后关闭的工具不再出现在新请求中', async () => {
    const store = await createPresetStoreForTest();
    const { store: artifactStore } = createFakeArtifactStore();
    const harness = createPresetDrivenHarness(store, { artifactStore });
    const preset = await createPreset(store, '可变权限预设', ['drawing', 'artifact-write']);
    const threadId = await createThreadWithPreset(harness, preset.id);

    const call = await startRun(harness, threadId, '会失败的请求');
    expect(toolNames(call)).toEqual(ALL_TOOL_NAMES);

    call.fail(new AgentRuntimeError('network'));
    const failed = await harness.events.waitFor(
      (event) => event.type === 'message-updated' && event.message.status === 'error'
    );
    await store.updatePreset({
      id: preset.id,
      ...presetDraft('可变权限预设', ['library-search'])
    });
    const retryIndex = harness.runtime.calls.length;
    await harness.service.retryMessage({
      ...EXAM_SCOPE,
      threadId,
      messageId: failed.type === 'message-updated' ? failed.message.id : ''
    });
    const retryCall = await harness.runtime.waitForCall(retryIndex);
    expect(retryCall.request.attempt).toBe(2);
    expect(retryCall.request.toolPermissions).toEqual(['library-search']);
    expect(retryCall.request.tools).toEqual([]);
    await finishRetry(harness, retryCall);
  });
});
