import { afterEach, describe, expect, it } from 'vitest';
import {
  AgentRuntimeError,
  type AgentRuntimeModelConfig,
  type ChatModelResolver
} from '../../src/main/backend/agent-runtime';
import {
  CHAT_BASE_SYSTEM_PROMPT
} from '../../src/main/backend/system-prompt';
import { createDefaultModeRegistry } from '../../src/main/backend/mode-runtime';
import {
  createDefaultBuiltinPresets,
  type Preset
} from '../../src/shared/presets';
import {
  EXAM_SCOPE,
  EXPLORATION_SCOPE,
  createChatHarness,
  createClock,
  createControllableRuntime,
  disposeActiveChatHarnesses,
  type ChatHarness
} from '../helpers/chat-harness';

afterEach(disposeActiveChatHarnesses);

function model(
  configId: string,
  overrides: Partial<AgentRuntimeModelConfig> = {}
): AgentRuntimeModelConfig {
  return {
    configId,
    name: `模型-${configId}`,
    providerTemplateId: 'openai',
    baseUrl: 'https://api.openai.com/v1',
    model: `model-${configId}`,
    apiKey: `key-${configId}`,
    ...overrides
  };
}

function createResolver(
  models: Record<string, AgentRuntimeModelConfig>,
  defaultId = 'model-a'
): ChatModelResolver {
  return async (configId) => {
    const id = configId ?? defaultId;
    const found = models[id];
    if (!found) {
      throw new AgentRuntimeError(
        'model-config',
        '所选模型配置已失效，请在输入区重新选择模型后重试'
      );
    }
    return found;
  };
}

function presetMap(): Map<string, Preset> {
  const map = new Map<string, Preset>();
  for (const preset of createDefaultBuiltinPresets('2026-01-01T00:00:00.000Z')) {
    map.set(preset.id, preset);
  }
  map.set('preset-custom', {
    id: 'preset-custom',
    name: '物理',
    description: '物理专用',
    icon: '物',
    prompt: '## 学习策略\n- 先画受力分析图，再列方程。',
    tools: ['drawing', 'artifact-write'],
    outputConstraints: {
      maxCharacters: 1500,
      contentLimits: '只讲物理题',
      style: '严谨简洁',
      mustInclude: ['受力分析'],
      mustAvoid: ['跳步']
    },
    defaultModelConfigId: 'model-b',
    builtin: false,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z'
  });
  return map;
}

function createPresetChatHarness(options: {
  presets?: Map<string, Preset>;
  models?: Record<string, AgentRuntimeModelConfig>;
  extra?: Parameters<typeof createChatHarness>[0];
} = {}): ChatHarness {
  const presets = options.presets ?? presetMap();
  const models = options.models ?? {
    'model-a': model('model-a'),
    'model-b': model('model-b')
  };
  return createChatHarness({
    resolveModel: createResolver(models),
    resolvePreset: async (presetId) => presets.get(presetId) ?? null,
    ...options.extra
  });
}

async function completeTurn(h: ChatHarness, callIndex: number, chunks: string[]): Promise<void> {
  const call = await h.runtime.waitForCall(callIndex);
  for (const chunk of chunks) call.push(chunk);
  call.finish();
  const assistantId = (await h.getSnapshot()).threads[0]!.messages.at(-1)!.id;
  await h.events.waitFor(
    (event) =>
      event.type === 'message-updated' &&
      event.message.id === assistantId &&
      event.message.status === 'complete'
  );
}

describe('对话预设、输出约束、工具权限与默认模型覆盖', () => {
  it('默认线程使用通用预设，系统提示词与运行时请求包含预设策略、输出约束、工具权限', async () => {
    const h = createPresetChatHarness();
    const created = await h.service.createThread({ ...EXAM_SCOPE, title: '默认预设' });
    const threadId = created.activeThreadId!;
    expect(created.threads[0]?.presetId).toBeUndefined();

    await h.service.sendMessage({ ...EXAM_SCOPE, threadId, content: '帮我复习' });
    const call = await h.runtime.waitForCall(0);
    const prompt = call.request.systemPrompt ?? '';

    expect(prompt).toContain(CHAT_BASE_SYSTEM_PROMPT.trim());
    expect(prompt).toContain('不偏向特定学科');
    expect(prompt).toContain('## 输出约束');
    expect(prompt).toContain('必须包含：关键结论');
    expect(prompt).toContain('禁止内容：');
    expect(prompt).toContain('## 工具权限');
    expect(prompt).toContain('资料检索');
    expect(prompt).toContain('绘图');
    expect(prompt).toContain('产物文件写入');
    expect(prompt).toMatch(/仅当用户明确提及资料库或资料内容时/);
    expect(prompt).not.toContain('完整例题及解答');
    expect(prompt).not.toContain('学习档案内容');

    expect(call.request.preset?.id).toBe('builtin-general');
    expect(call.request.preset?.name).toBe('通用');
    expect(call.request.preset?.tools).toEqual(['library-search', 'drawing', 'artifact-write']);
    expect(call.request.preset?.outputConstraints.mustInclude).toContain('关键结论');
    await completeTurn(h, 0, ['通用回答']);
  });

  it('对话中切换预设即时生效且保留全部上下文，提示词替换为新预设', async () => {
    const h = createPresetChatHarness();
    const created = await h.service.createThread({ ...EXAM_SCOPE, title: '切换预设' });
    const threadId = created.activeThreadId!;

    await h.service.sendMessage({ ...EXAM_SCOPE, threadId, content: '第一问' });
    await completeTurn(h, 0, ['第一答']);
    expect(h.runtime.requests[0]?.preset?.id).toBe('builtin-general');

    const switched = await h.service.selectPreset({
      ...EXAM_SCOPE,
      threadId,
      presetId: 'builtin-math'
    });
    const threadAfterSwitch = switched.threads[0]!;
    expect(threadAfterSwitch.presetId).toBe('builtin-math');
    expect(threadAfterSwitch.messages).toHaveLength(2);
    expect(threadAfterSwitch.messages.map((message) => message.content)).toEqual([
      '第一问',
      '第一答'
    ]);

    await h.service.sendMessage({ ...EXAM_SCOPE, threadId, content: '第二问' });
    const secondCall = await h.runtime.waitForCall(1);
    expect(secondCall.request.messages).toEqual([
      { role: 'user', content: '第一问' },
      { role: 'assistant', content: '第一答' },
      { role: 'user', content: '第二问' }
    ]);
    expect(secondCall.request.preset?.id).toBe('builtin-math');
    const prompt = secondCall.request.systemPrompt ?? '';
    expect(prompt).toContain('先给出相关定义与公式');
    expect(prompt).toContain('关键推导');
    expect(prompt).toContain('完整例题');
    expect(prompt).toContain('使用规范数学记号');
    expect(prompt).toContain('## 输出约束');
    expect(prompt).toContain('按「定义与公式 → 推导 → 完整例题」组织回答');
    expect(prompt).toContain('资料检索');
    expect(prompt).not.toContain('不偏向特定学科');
    await completeTurn(h, 1, ['第二答']);

    const stored = await h.getSnapshot();
    expect(stored.threads[0]?.messages).toHaveLength(4);
  });

  it('默认模型覆盖生效，显式线程模型优先于预设覆盖，清空后恢复预设覆盖', async () => {
    const h = createPresetChatHarness();
    const created = await h.service.createThread({ ...EXAM_SCOPE, title: '模型覆盖' });
    const threadId = created.activeThreadId!;

    await h.service.selectPreset({
      ...EXAM_SCOPE,
      threadId,
      presetId: 'preset-custom'
    });

    await h.service.sendMessage({ ...EXAM_SCOPE, threadId, content: '第一问' });
    const firstCall = await h.runtime.waitForCall(0);
    expect(firstCall.request.model?.configId).toBe('model-b');
    expect(firstCall.request.preset?.id).toBe('preset-custom');
    expect(firstCall.request.preset?.defaultModelConfigId).toBe('model-b');
    expect(firstCall.request.systemPrompt).toContain('先画受力分析图');
    expect(firstCall.request.systemPrompt).toContain('1500');
    expect(firstCall.request.systemPrompt).toContain('产物文件写入');
    expect(firstCall.request.systemPrompt).not.toContain('资料检索');
    await completeTurn(h, 0, ['第一答']);

    await h.service.selectModel({
      ...EXAM_SCOPE,
      threadId,
      modelConfigId: 'model-a'
    });
    await h.service.sendMessage({ ...EXAM_SCOPE, threadId, content: '第二问' });
    const secondCall = await h.runtime.waitForCall(1);
    expect(secondCall.request.model?.configId).toBe('model-a');
    await completeTurn(h, 1, ['第二答']);

    await h.service.selectModel({
      ...EXAM_SCOPE,
      threadId,
      modelConfigId: null
    });
    await h.service.sendMessage({ ...EXAM_SCOPE, threadId, content: '第三问' });
    const thirdCall = await h.runtime.waitForCall(2);
    expect(thirdCall.request.model?.configId).toBe('model-b');
    await completeTurn(h, 2, ['第三答']);
  });

  it('selectPreset 校验线程与预设有效性，拒绝生成中切换且不破坏已有状态', async () => {
    const h = createPresetChatHarness();
    const created = await h.service.createThread({ ...EXAM_SCOPE, title: '校验' });
    const threadId = created.activeThreadId!;

    await expect(
      h.service.selectPreset({ ...EXAM_SCOPE, threadId: 'missing', presetId: 'builtin-math' })
    ).rejects.toThrow('对话线程不存在');
    await expect(
      h.service.selectPreset({ ...EXAM_SCOPE, threadId, presetId: '../bad' })
    ).rejects.toThrow('预设选择无效');
    await expect(
      h.service.selectPreset({ ...EXAM_SCOPE, threadId, presetId: 'missing-preset' })
    ).rejects.toThrow('预设不存在');
    expect(h.repository.getPersistedState(EXAM_SCOPE).threads[0]?.presetId).toBeUndefined();

    await h.service.selectPreset({ ...EXAM_SCOPE, threadId, presetId: 'builtin-math' });
    await h.service.sendMessage({ ...EXAM_SCOPE, threadId, content: '生成中' });
    await h.runtime.waitForCall(0);

    await expect(
      h.service.selectPreset({ ...EXAM_SCOPE, threadId, presetId: 'builtin-water' })
    ).rejects.toThrow('当前对话正在生成回答，请先停止');
    assertPersistedPreset(h, threadId, 'builtin-math');
  });

  it('所选自定义预设被删除后对话仍可用并回退到默认通用预设', async () => {
    const presets = presetMap();
    const h = createPresetChatHarness({ presets });
    const created = await h.service.createThread({ ...EXAM_SCOPE, title: '预设删除' });
    const threadId = created.activeThreadId!;
    await h.service.selectPreset({ ...EXAM_SCOPE, threadId, presetId: 'preset-custom' });

    presets.delete('preset-custom');
    await h.service.sendMessage({ ...EXAM_SCOPE, threadId, content: '还能回答吗' });
    const call = await h.runtime.waitForCall(0);
    expect(call.request.preset?.id).toBe('builtin-general');
    expect(call.request.systemPrompt).toContain('不偏向特定学科');
    await completeTurn(h, 0, ['可以']);
  });

  it('保留 ModeRuntimeRegistry 模式提示词扩展并与预设提示词合并，探索模式仍不可对话', async () => {
    const examRuntime = createControllableRuntime();
    const registry = createDefaultModeRegistry({
      examExecutor: examRuntime,
      examBasePrompt: '模式基础提示词',
      examPresets: {
        collect: () => [{ id: 'mode-preset', content: '模式预设片段' }]
      },
      examSkills: {
        collect: () => [{ id: 'mode-skill', content: '模式技能片段' }]
      }
    });
    const h = createPresetChatHarness({
      extra: { runtime: examRuntime, modes: registry }
    });
    const created = await h.service.createThread({ ...EXAM_SCOPE, title: '合并模式' });
    const threadId = created.activeThreadId!;

    await h.service.sendMessage({ ...EXAM_SCOPE, threadId, content: '第一问' });
    const firstCall = await examRuntime.waitForCall(0);
    const firstPrompt = firstCall.request.systemPrompt ?? '';
    expect(firstCall.request.preset?.id).toBe('builtin-general');
    expect(firstPrompt.indexOf('模式基础提示词')).toBe(0);
    expect(firstPrompt.indexOf('模式预设片段')).toBeGreaterThan(
      firstPrompt.indexOf('模式基础提示词')
    );
    expect(firstPrompt.indexOf('## 当前预设：通用')).toBeGreaterThan(
      firstPrompt.indexOf('模式预设片段')
    );
    expect(firstPrompt.indexOf('模式技能片段')).toBeGreaterThan(
      firstPrompt.indexOf('## 工具权限')
    );
    await completeTurn(h, 0, ['第一答']);

    await h.service.selectPreset({ ...EXAM_SCOPE, threadId, presetId: 'builtin-math' });
    await h.service.sendMessage({ ...EXAM_SCOPE, threadId, content: '第二问' });
    const secondCall = await examRuntime.waitForCall(1);
    const secondPrompt = secondCall.request.systemPrompt ?? '';
    expect(secondCall.request.preset?.id).toBe('builtin-math');
    expect(secondCall.request.messages).toHaveLength(3);
    expect(secondPrompt).toContain('模式基础提示词');
    expect(secondPrompt).toContain('模式预设片段');
    expect(secondPrompt).toContain('模式技能片段');
    expect(secondPrompt).toContain('先给出相关定义与公式');
    expect(secondPrompt).not.toContain('不偏向特定学科');
    await completeTurn(h, 1, ['第二答']);

    await expect(
      h.service.createThread({ ...EXPLORATION_SCOPE, title: '探索线程' })
    ).rejects.toThrow('探索模式即将上线，暂不开放对话');
  });
});

function assertPersistedPreset(h: ChatHarness, threadId: string, presetId: string): void {
  const thread = h.repository
    .getPersistedState(EXAM_SCOPE)
    .threads.find((item) => item.id === threadId);
  expect(thread?.presetId).toBe(presetId);
}
