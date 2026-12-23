import { afterEach, describe, expect, it, vi } from 'vitest';
import type {
  AgentRuntime,
  AgentRuntimeRequest
} from '../../src/main/backend/agent-runtime';
import { openPresetStore, type PresetStore } from '../../src/main/backend/preset-store';
import { registerPresetIpc } from '../../src/main/backend/preset-ipc';
import { CHAT_BASE_SYSTEM_PROMPT } from '../../src/main/backend/system-prompt';
import { createWorkbenchApi } from '../../src/preload/api';
import type { ChatScope, ChatThread } from '../../src/shared/chat';
import { IPC_CHANNELS, type WorkbenchApi } from '../../src/shared/contract';
import {
  BUILTIN_PRESET_IDS,
  DEFAULT_PINNED_PRESET_IDS,
  PRESET_TOOL_IDS,
  type PresetDraft
} from '../../src/shared/presets';
import { createFakeIpcMain } from '../helpers/fake-ipc';
import { createTempDir, removeTempDir } from '../helpers/temp-dir';
import {
  createWorkbenchHarness,
  type WorkbenchHarness,
  type WorkbenchHarnessOptions
} from '../helpers/workbench-harness';

const harnesses: WorkbenchHarness[] = [];
const stores: PresetStore[] = [];
const tempRoots: string[] = [];

afterEach(async () => {
  await Promise.all(harnesses.splice(0).map((harness) => harness.dispose().catch(() => undefined)));
  await Promise.all(stores.splice(0).map((store) => store.dispose().catch(() => undefined)));
  await Promise.all(tempRoots.splice(0).map((root) => removeTempDir(root).catch(() => undefined)));
});

function draft(overrides: Partial<PresetDraft> = {}): PresetDraft {
  return {
    name: '物理',
    description: '物理复习专用',
    icon: '物',
    prompt: '自定义物理策略：先画受力分析图，再列方程。',
    tools: ['drawing', 'artifact-write'],
    outputConstraints: {
      maxCharacters: 1200,
      contentLimits: '只讨论物理题',
      style: '严谨简洁',
      mustInclude: ['受力分析'],
      mustAvoid: ['跳步']
    },
    defaultModelConfigId: null,
    ...overrides
  };
}

async function startHarness(options?: WorkbenchHarnessOptions): Promise<WorkbenchHarness> {
  const harness = await createWorkbenchHarness(undefined, options);
  harnesses.push(harness);
  return harness;
}

interface CapturingRuntime {
  runtime: AgentRuntime;
  requests: AgentRuntimeRequest[];
}

function createCapturingRuntime(): CapturingRuntime {
  const requests: AgentRuntimeRequest[] = [];
  return {
    requests,
    runtime: {
      async *stream(request: AgentRuntimeRequest): AsyncGenerator<string, void, undefined> {
        requests.push(request);
        yield `回复：${request.messages.at(-1)?.content ?? ''}`;
      }
    }
  };
}

async function waitForRequestCount(
  requests: AgentRuntimeRequest[],
  expected: number
): Promise<AgentRuntimeRequest> {
  await vi.waitFor(
    () => {
      expect(requests).toHaveLength(expected);
    },
    { timeout: 2000, interval: 10 }
  );
  return requests[expected - 1]!;
}

async function waitForAssistantComplete(
  api: WorkbenchApi,
  scope: ChatScope,
  threadId: string,
  expectedAssistantCount = 1
): Promise<ChatThread> {
  let finished: ChatThread | undefined;
  await vi.waitFor(
    async () => {
      const snapshot = await api.getChatSnapshot(scope);
      const thread = snapshot.threads.find((item) => item.id === threadId);
      expect(thread).toBeDefined();
      const assistants = thread!.messages.filter((message) => message.role === 'assistant');
      expect(assistants).toHaveLength(expectedAssistantCount);
      expect(assistants.at(-1)?.status).toBe('complete');
      finished = thread;
    },
    { timeout: 2000, interval: 10 }
  );
  return finished!;
}

async function getExamScope(harness: WorkbenchHarness): Promise<ChatScope> {
  const snapshot = await harness.api.getSnapshot();
  const workspace = snapshot.workspaces.find((item) => item.mode === 'exam');
  expect(workspace).toBeDefined();
  return { mode: 'exam', workspaceId: workspace!.id };
}

async function addModel(
  harness: WorkbenchHarness,
  name: string,
  model: string,
  apiKey: string
): Promise<string> {
  const snapshot = await harness.api.createModelConfig({
    name,
    providerTemplateId: 'openai',
    baseUrl: 'https://api.openai.com/v1',
    model,
    apiKey
  });
  const config = snapshot.modelConfigs.find((item) => item.name === name);
  expect(config).toBeDefined();
  return config!.id;
}

describe('预设 IPC 与对话预设集成', () => {
  it('通过 workbench API 完成预设增删改查、置顶、重启持久化、导入导出与内置保护', async () => {
    const harness = await startHarness();
    const api = harness.api;

    const initial = await api.getPresetSnapshot();
    expect(initial.presets).toHaveLength(5);
    expect(initial.presets.every((preset) => preset.builtin)).toBe(true);
    expect(initial.presets.map((preset) => preset.id)).toEqual([...BUILTIN_PRESET_IDS]);
    expect(initial.presets.map((preset) => preset.name)).toEqual([
      '通用',
      '数学',
      '语言',
      '计算机',
      '水课'
    ]);
    expect(initial.pinnedPresetIds).toEqual([...DEFAULT_PINNED_PRESET_IDS]);

    const createdSnapshot = await api.createPreset(draft());
    const created = createdSnapshot.presets.find((preset) => !preset.builtin);
    expect(created).toBeDefined();
    const createdPreset = created!;
    expect(createdPreset.id).toMatch(/^preset-/);
    expect(createdPreset.name).toBe('物理');
    expect(createdPreset.builtin).toBe(false);
    expect(createdPreset.tools).toEqual(['drawing', 'artifact-write']);
    expect(createdPreset.outputConstraints).toEqual({
      maxCharacters: 1200,
      contentLimits: '只讨论物理题',
      style: '严谨简洁',
      mustInclude: ['受力分析'],
      mustAvoid: ['跳步']
    });
    expect(createdPreset.defaultModelConfigId).toBeNull();

    const updatedConstraints = {
      maxCharacters: 1500,
      contentLimits: '只讨论物理题与实验题',
      style: '严谨、简洁',
      mustInclude: ['受力分析', '单位检查'],
      mustAvoid: ['跳步计算']
    };
    const updatedSnapshot = await api.updatePreset({
      id: createdPreset.id,
      ...draft({
        name: '物理',
        description: '物理二轮复习',
        icon: '理',
        prompt: '更新后的物理策略：先画图再列方程。',
        tools: ['drawing', 'artifact-write'],
        outputConstraints: updatedConstraints,
        defaultModelConfigId: null
      })
    });
    const updated = updatedSnapshot.presets.find((preset) => preset.id === createdPreset.id);
    expect(updated).toBeDefined();
    expect(updated!.name).toBe('物理');
    expect(updated!.description).toBe('物理二轮复习');
    expect(updated!.icon).toBe('理');
    expect(updated!.prompt).toBe('更新后的物理策略：先画图再列方程。');
    expect(updated!.tools).toEqual(['drawing', 'artifact-write']);
    expect(updated!.outputConstraints).toEqual(updatedConstraints);
    expect(updated!.defaultModelConfigId).toBeNull();
    expect(updated!.builtin).toBe(false);
    expect(updated!.createdAt).toBe(createdPreset.createdAt);

    const copiedSnapshot = await api.copyPreset({ id: createdPreset.id });
    const copied = copiedSnapshot.presets.find(
      (preset) => !preset.builtin && preset.id !== createdPreset.id
    );
    expect(copied).toBeDefined();
    const copiedPreset = copied!;
    expect(copiedPreset.name).toBe('物理（副本）');
    expect(copiedPreset.builtin).toBe(false);
    expect(copiedPreset.prompt).toBe(updated!.prompt);
    expect(copiedPreset.tools).toEqual(updated!.tools);
    expect(copiedPreset.defaultModelConfigId).toBeNull();

    const pinnedCustom = await api.setPinnedPresets({ pinnedPresetIds: [createdPreset.id] });
    expect(pinnedCustom.pinnedPresetIds).toEqual([createdPreset.id]);

    await harness.restart();

    const afterRestart = await api.getPresetSnapshot();
    expect(afterRestart.presets).toHaveLength(7);
    const persisted = afterRestart.presets.find((preset) => preset.id === createdPreset.id);
    expect(persisted).toBeDefined();
    expect(persisted!.name).toBe('物理');
    expect(persisted!.description).toBe('物理二轮复习');
    expect(persisted!.prompt).toBe('更新后的物理策略：先画图再列方程。');
    expect(persisted!.outputConstraints).toEqual(updatedConstraints);
    expect(afterRestart.presets.find((preset) => preset.id === copiedPreset.id)?.name).toBe(
      '物理（副本）'
    );
    expect(afterRestart.pinnedPresetIds).toEqual([createdPreset.id]);

    const afterDelete = await api.deletePreset({ id: createdPreset.id });
    expect(afterDelete.presets.some((preset) => preset.id === createdPreset.id)).toBe(false);
    expect(afterDelete.presets.some((preset) => preset.id === copiedPreset.id)).toBe(true);
    expect(afterDelete.pinnedPresetIds).toEqual([...DEFAULT_PINNED_PRESET_IDS]);

    await expect(api.restorePreset({ id: copiedPreset.id })).rejects.toThrow(
      '仅内置预设可恢复默认'
    );
    await expect(api.restorePreset({ id: 'missing-preset' })).rejects.toThrow('预设不存在');
    await expect(api.setPinnedPresets({ pinnedPresetIds: [] })).rejects.toThrow(
      '置顶预设数量必须为 1–3 个'
    );
    await expect(
      api.setPinnedPresets({ pinnedPresetIds: ['builtin-math', 'builtin-math'] })
    ).rejects.toThrow('置顶预设不能重复');
    await expect(
      api.setPinnedPresets({ pinnedPresetIds: ['builtin-math', 'missing-preset'] })
    ).rejects.toThrow('置顶预设不存在');
    await expect(
      api.setPinnedPresets({
        pinnedPresetIds: ['builtin-math', 'builtin-language', 'builtin-computer', 'builtin-general']
      })
    ).rejects.toThrow('置顶预设数量必须为 1–3 个');

    const exported = await api.exportPreset({ id: copiedPreset.id });
    expect(exported.fileName).toBe('物理（副本）.preset.json');
    const parsedExport = JSON.parse(exported.content) as {
      format: string;
      version: number;
      preset: Record<string, unknown>;
    };
    expect(parsedExport.format).toBe('study-workbench-preset');
    expect(parsedExport.version).toBe(1);
    expect(parsedExport.preset).toMatchObject({
      name: '物理（副本）',
      description: '物理二轮复习',
      icon: '理',
      prompt: '更新后的物理策略：先画图再列方程。',
      tools: ['drawing', 'artifact-write'],
      defaultModelConfigId: null
    });
    expect(parsedExport.preset).not.toHaveProperty('id');
    expect(parsedExport.preset).not.toHaveProperty('builtin');

    const importedSnapshot = await api.importPreset({ content: exported.content });
    const imported = importedSnapshot.presets.find(
      (preset) => !preset.builtin && preset.id !== copiedPreset.id
    );
    expect(imported).toBeDefined();
    const importedPreset = imported!;
    expect(importedPreset.name).toBe('物理（副本）（导入）');
    expect(importedPreset.id).not.toBe(copiedPreset.id);
    expect(importedPreset.builtin).toBe(false);
    expect(importedPreset.prompt).toBe('更新后的物理策略：先画图再列方程。');
    expect(importedPreset.tools).toEqual(['drawing', 'artifact-write']);
    expect(importedPreset.outputConstraints).toEqual(updatedConstraints);

    const secondImportSnapshot = await api.importPreset({ content: exported.content });
    const importedAgain = secondImportSnapshot.presets.find(
      (preset) =>
        !preset.builtin && preset.id !== copiedPreset.id && preset.id !== importedPreset.id
    );
    expect(importedAgain).toBeDefined();
    expect(importedAgain!.name).toBe('物理（副本）（导入 2）');
    expect(importedAgain!.id).not.toBe(importedPreset.id);

    await expect(api.deletePreset({ id: 'builtin-math' })).rejects.toThrow('内置预设不可删除');

    const editedBuiltinSnapshot = await api.updatePreset({
      id: 'builtin-math',
      ...draft({
        name: '数学（自定义）',
        icon: '数',
        prompt: '自定义数学策略',
        tools: ['library-search', 'drawing'],
        outputConstraints: {
          maxCharacters: 500,
          contentLimits: '限时训练',
          style: '简洁',
          mustInclude: ['关键步骤'],
          mustAvoid: ['跳步']
        },
        defaultModelConfigId: null
      })
    });
    const editedMath = editedBuiltinSnapshot.presets.find(
      (preset) => preset.id === 'builtin-math'
    );
    expect(editedMath).toBeDefined();
    expect(editedMath!.builtin).toBe(true);
    expect(editedMath!.name).toBe('数学（自定义）');
    expect(editedMath!.prompt).toBe('自定义数学策略');
    expect(editedMath!.tools).toEqual(['library-search', 'drawing']);

    const restoredSnapshot = await api.restorePreset({ id: 'builtin-math' });
    const restoredMath = restoredSnapshot.presets.find(
      (preset) => preset.id === 'builtin-math'
    );
    expect(restoredMath).toBeDefined();
    expect(restoredMath!.builtin).toBe(true);
    expect(restoredMath!.name).toBe('数学');
    expect(restoredMath!.prompt).toContain('先给出相关定义与公式');
    expect(restoredMath!.tools).toEqual([...PRESET_TOOL_IDS]);
    expect(restoredMath!.outputConstraints.maxCharacters).toBeNull();
  });

  it('预设 IPC 信任守卫拒绝全部预设通道且不修改存储，受信任后可正常调用', async () => {
    const dataRoot = await createTempDir();
    tempRoots.push(dataRoot);
    const store = await openPresetStore({ dataRoot });
    stores.push(store);

    const exportedContent = (await store.exportPreset({ id: 'builtin-math' })).content;
    const before = await store.getSnapshot();
    const ipc = createFakeIpcMain();
    let trusted = false;
    const seenEvents: unknown[] = [];
    registerPresetIpc(ipc.ipcMain, store, {
      isTrustedSender: (event) => {
        seenEvents.push(event);
        return trusted;
      }
    });

    const presetChannels = [
      IPC_CHANNELS.getPresetSnapshot,
      IPC_CHANNELS.createPreset,
      IPC_CHANNELS.updatePreset,
      IPC_CHANNELS.copyPreset,
      IPC_CHANNELS.deletePreset,
      IPC_CHANNELS.restorePreset,
      IPC_CHANNELS.setPinnedPresets,
      IPC_CHANNELS.importPreset,
      IPC_CHANNELS.exportPreset
    ];
    expect(ipc.channels).toHaveLength(presetChannels.length);
    expect([...ipc.channels].sort()).toEqual([...presetChannels].sort());

    const api = createWorkbenchApi(ipc.invoke);
    const rejectedCalls: Array<() => Promise<unknown>> = [
      () => api.getPresetSnapshot(),
      () => api.createPreset(draft({ name: '未授权物理' })),
      () => api.updatePreset({ id: 'builtin-general', ...draft({ name: '未授权通用' }) }),
      () => api.copyPreset({ id: 'builtin-math' }),
      () => api.deletePreset({ id: 'builtin-math' }),
      () => api.restorePreset({ id: 'builtin-math' }),
      () => api.setPinnedPresets({ pinnedPresetIds: ['builtin-math'] }),
      () => api.importPreset({ content: exportedContent }),
      () => api.exportPreset({ id: 'builtin-math' })
    ];
    for (const call of rejectedCalls) {
      await expect(call()).rejects.toThrow('拒绝来自不受信任来源的请求');
    }
    expect(seenEvents).toHaveLength(presetChannels.length);
    expect(await store.getSnapshot()).toEqual(before);

    trusted = true;
    const snapshot = await api.getPresetSnapshot();
    expect(snapshot).toEqual(before);
    const created = await api.createPreset(draft({ name: '受信任物理' }));
    expect(created.presets.find((preset) => !preset.builtin)?.name).toBe('受信任物理');
    const pinned = await api.setPinnedPresets({ pinnedPresetIds: ['builtin-math'] });
    expect(pinned.pinnedPresetIds).toEqual(['builtin-math']);
    const exported = await api.exportPreset({ id: 'builtin-math' });
    expect(exported.fileName).toBe('数学.preset.json');
  });

  it('对话预设切换驱动运行时请求并保留上下文，支持自定义预设工具权限与默认模型覆盖', async () => {
    const captured = createCapturingRuntime();
    const harness = await startHarness({
      runtime: captured.runtime,
      resolveModelFromStore: true
    });
    const api = harness.api;
    const modelAId = await addModel(harness, '模型 A', 'gpt-4o-mini', 'sk-test-A');
    const modelBId = await addModel(harness, '模型 B', 'gpt-4o', 'sk-test-B');
    const modelSnapshot = await api.getSnapshot();
    expect(modelSnapshot.defaultModelConfigId).toBe(modelAId);
    expect(modelSnapshot.modelConfigs.map((config) => config.id)).toEqual([modelAId, modelBId]);

    const scope = await getExamScope(harness);
    const created = await api.createChatThread(scope);
    const threadId = created.activeThreadId;
    expect(threadId).not.toBeNull();
    expect(created.threads[0]?.presetId).toBeUndefined();
    expect(created.threads[0]?.messages).toEqual([]);
    const activeThreadId = threadId!;

    await api.sendChatMessage({ ...scope, threadId: activeThreadId, content: '第一问' });
    const firstRequest = await waitForRequestCount(captured.requests, 1);
    await waitForAssistantComplete(api, scope, activeThreadId, 1);
    const firstPrompt = firstRequest.systemPrompt ?? '';
    expect(firstPrompt).toContain(CHAT_BASE_SYSTEM_PROMPT);
    expect(firstPrompt).toContain('不偏向特定学科');
    expect(firstPrompt).toContain('## 输出约束');
    expect(firstPrompt).toContain('## 工具权限');
    expect(firstPrompt).toContain('资料检索');
    expect(firstPrompt).toContain('绘图');
    expect(firstPrompt).toContain('产物文件写入');
    expect(firstRequest.preset?.id).toBe('builtin-general');
    expect(firstRequest.model?.configId).toBe(modelAId);
    expect(firstRequest.messages).toEqual([{ role: 'user', content: '第一问' }]);

    const switched = await api.selectChatPreset({
      ...scope,
      threadId: activeThreadId,
      presetId: 'builtin-math'
    });
    const switchedThread = switched.threads.find((thread) => thread.id === activeThreadId)!;
    expect(switchedThread.presetId).toBe('builtin-math');
    expect(switchedThread.messages).toHaveLength(2);
    expect(switchedThread.messages.map((message) => message.content)).toEqual([
      '第一问',
      '回复：第一问'
    ]);

    await api.sendChatMessage({ ...scope, threadId: activeThreadId, content: '第二问' });
    const secondRequest = await waitForRequestCount(captured.requests, 2);
    await waitForAssistantComplete(api, scope, activeThreadId, 2);
    const secondPrompt = secondRequest.systemPrompt ?? '';
    expect(secondPrompt).toContain('先给出相关定义与公式');
    expect(secondPrompt).toContain('完整例题');
    expect(secondPrompt).toContain('使用规范数学记号');
    expect(secondPrompt).toContain('不跳步');
    expect(secondPrompt).toContain('完整例题及解答');
    expect(secondPrompt).not.toContain('不偏向特定学科');
    expect(secondRequest.preset?.id).toBe('builtin-math');
    expect(secondRequest.model?.configId).toBe(modelAId);
    expect(secondRequest.messages).toEqual([
      { role: 'user', content: '第一问' },
      { role: 'assistant', content: '回复：第一问' },
      { role: 'user', content: '第二问' }
    ]);

    const customDraft = draft({
      name: '物理',
      description: '物理专用',
      icon: '物',
      prompt: '## 学习策略\n自定义物理策略：先画受力分析图，再列方程。',
      tools: ['drawing', 'artifact-write'],
      outputConstraints: {
        maxCharacters: 1500,
        contentLimits: '只讲物理题',
        style: '严谨简洁',
        mustInclude: ['受力分析'],
        mustAvoid: ['跳步']
      },
      defaultModelConfigId: modelBId
    });
    const createdPresetSnapshot = await api.createPreset(customDraft);
    const customPreset = createdPresetSnapshot.presets.find(
      (preset) => !preset.builtin && preset.name === '物理'
    );
    expect(customPreset).toBeDefined();
    const customPresetId = customPreset!.id;
    expect(customPreset!.defaultModelConfigId).toBe(modelBId);

    const selectedCustom = await api.selectChatPreset({
      ...scope,
      threadId: activeThreadId,
      presetId: customPresetId
    });
    const selectedCustomThread = selectedCustom.threads.find(
      (thread) => thread.id === activeThreadId
    )!;
    expect(selectedCustomThread.presetId).toBe(customPresetId);
    expect(selectedCustomThread.messages).toHaveLength(4);

    await api.sendChatMessage({ ...scope, threadId: activeThreadId, content: '第三问' });
    const thirdRequest = await waitForRequestCount(captured.requests, 3);
    await waitForAssistantComplete(api, scope, activeThreadId, 3);
    expect(thirdRequest.model?.configId).toBe(modelBId);
    expect(thirdRequest.preset?.id).toBe(customPresetId);
    expect(thirdRequest.preset?.tools).toEqual(['drawing', 'artifact-write']);
    const thirdPrompt = thirdRequest.systemPrompt ?? '';
    expect(thirdPrompt).toContain('自定义物理策略');
    expect(thirdPrompt).toContain('产物文件写入');
    expect(thirdPrompt).not.toContain('资料检索');
    expect(thirdPrompt).not.toContain('不偏向特定学科');
    expect(thirdRequest.messages.map((message) => message.content)).toEqual([
      '第一问',
      '回复：第一问',
      '第二问',
      '回复：第二问',
      '第三问'
    ]);
    expect(thirdRequest.messages.map((message) => message.role)).toEqual([
      'user',
      'assistant',
      'user',
      'assistant',
      'user'
    ]);

    const selectedModelA = await api.selectChatModel({
      ...scope,
      threadId: activeThreadId,
      modelConfigId: modelAId
    });
    expect(
      selectedModelA.threads.find((thread) => thread.id === activeThreadId)?.modelConfigId
    ).toBe(modelAId);
    await api.sendChatMessage({ ...scope, threadId: activeThreadId, content: '第四问' });
    const fourthRequest = await waitForRequestCount(captured.requests, 4);
    await waitForAssistantComplete(api, scope, activeThreadId, 4);
    expect(fourthRequest.model?.configId).toBe(modelAId);
    expect(fourthRequest.preset?.id).toBe(customPresetId);
    expect(fourthRequest.systemPrompt).toContain('自定义物理策略');
    expect(fourthRequest.messages).toHaveLength(7);

    const resetModel = await api.selectChatModel({
      ...scope,
      threadId: activeThreadId,
      modelConfigId: null
    });
    expect(
      resetModel.threads.find((thread) => thread.id === activeThreadId)?.modelConfigId
    ).toBeUndefined();
    await api.sendChatMessage({ ...scope, threadId: activeThreadId, content: '第五问' });
    const fifthRequest = await waitForRequestCount(captured.requests, 5);
    await waitForAssistantComplete(api, scope, activeThreadId, 5);
    expect(fifthRequest.model?.configId).toBe(modelBId);
    expect(fifthRequest.preset?.id).toBe(customPresetId);
    expect(fifthRequest.messages).toHaveLength(9);
    expect(fifthRequest.messages.at(-1)).toEqual({ role: 'user', content: '第五问' });

    await expect(
      api.selectChatPreset({ ...scope, threadId: activeThreadId, presetId: '../bad' })
    ).rejects.toThrow('预设选择无效');
    await expect(
      api.selectChatPreset({
        ...scope,
        threadId: activeThreadId,
        presetId: 'missing-preset'
      })
    ).rejects.toThrow('预设不存在');

    const finalSnapshot = await api.getChatSnapshot(scope);
    const finalThread = finalSnapshot.threads.find((thread) => thread.id === activeThreadId)!;
    expect(finalThread.presetId).toBe(customPresetId);
    expect(finalThread.messages).toHaveLength(10);
    expect(finalThread.messages.map((message) => message.content)).toEqual([
      '第一问',
      '回复：第一问',
      '第二问',
      '回复：第二问',
      '第三问',
      '回复：第三问',
      '第四问',
      '回复：第四问',
      '第五问',
      '回复：第五问'
    ]);
  });

  it('重启后自定义预设与线程预设选择仍持久化并继续驱动运行时请求', async () => {
    const captured = createCapturingRuntime();
    const harness = await startHarness({
      runtime: captured.runtime,
      resolveModelFromStore: true
    });
    const api = harness.api;
    const modelAId = await addModel(harness, '模型 A', 'gpt-4o-mini', 'sk-test-A');
    const modelBId = await addModel(harness, '模型 B', 'gpt-4o', 'sk-test-B');
    expect(modelAId).not.toBe(modelBId);

    const createdPresetSnapshot = await api.createPreset(
      draft({
        name: '重启物理',
        prompt: '重启后仍生效的物理策略：先画图。',
        tools: ['drawing'],
        defaultModelConfigId: modelBId
      })
    );
    const customPreset = createdPresetSnapshot.presets.find(
      (preset) => !preset.builtin && preset.name === '重启物理'
    );
    expect(customPreset).toBeDefined();
    const customPresetId = customPreset!.id;

    const scope = await getExamScope(harness);
    const createdThread = await api.createChatThread(scope);
    const threadId = createdThread.activeThreadId!;
    await api.selectChatPreset({ ...scope, threadId, presetId: customPresetId });
    await api.sendChatMessage({ ...scope, threadId, content: '重启前的问题' });
    const firstRequest = await waitForRequestCount(captured.requests, 1);
    await waitForAssistantComplete(api, scope, threadId, 1);
    expect(firstRequest.preset?.id).toBe(customPresetId);
    expect(firstRequest.model?.configId).toBe(modelBId);
    expect(firstRequest.systemPrompt).toContain('重启后仍生效的物理策略');
    expect(firstRequest.preset?.tools).toEqual(['drawing']);

    await harness.restart();

    const presetSnapshot = await api.getPresetSnapshot();
    const persistedPreset = presetSnapshot.presets.find(
      (preset) => preset.id === customPresetId
    );
    expect(persistedPreset).toBeDefined();
    expect(persistedPreset!.name).toBe('重启物理');
    expect(persistedPreset!.prompt).toBe('重启后仍生效的物理策略：先画图。');
    expect(persistedPreset!.tools).toEqual(['drawing']);
    expect(persistedPreset!.defaultModelConfigId).toBe(modelBId);

    const chatSnapshot = await api.getChatSnapshot(scope);
    const persistedThread = chatSnapshot.threads.find((thread) => thread.id === threadId);
    expect(persistedThread).toBeDefined();
    expect(persistedThread!.presetId).toBe(customPresetId);
    expect(persistedThread!.messages).toHaveLength(2);
    expect(persistedThread!.messages.map((message) => message.content)).toEqual([
      '重启前的问题',
      '回复：重启前的问题'
    ]);

    await api.sendChatMessage({ ...scope, threadId, content: '重启后的问题' });
    const secondRequest = await waitForRequestCount(captured.requests, 2);
    await waitForAssistantComplete(api, scope, threadId, 2);
    expect(secondRequest.preset?.id).toBe(customPresetId);
    expect(secondRequest.model?.configId).toBe(modelBId);
    const secondPrompt = secondRequest.systemPrompt ?? '';
    expect(secondPrompt).toContain('重启后仍生效的物理策略');
    expect(secondPrompt).toContain('绘图');
    expect(secondPrompt).not.toContain('资料检索');
    expect(secondPrompt).not.toContain('产物文件写入');
    expect(secondRequest.messages).toEqual([
      { role: 'user', content: '重启前的问题' },
      { role: 'assistant', content: '回复：重启前的问题' },
      { role: 'user', content: '重启后的问题' }
    ]);
  });

  it('生成中切换预设被拒绝且不破坏线程预设，完成后可正常切换', async () => {
    let release = (): void => undefined;
    const gate = new Promise<void>((resolve) => {
      release = () => resolve();
    });
    const requests: AgentRuntimeRequest[] = [];
    const runtime: AgentRuntime = {
      async *stream(request: AgentRuntimeRequest): AsyncGenerator<string, void, undefined> {
        requests.push(request);
        await new Promise<void>((resolve, reject) => {
          const onAbort = (): void => {
            const error = new Error('已取消生成');
            error.name = 'AbortError';
            reject(error);
          };
          if (request.signal.aborted) {
            onAbort();
            return;
          }
          request.signal.addEventListener('abort', onAbort, { once: true });
          void gate.then(() => {
            request.signal.removeEventListener('abort', onAbort);
            resolve();
          });
        });
        yield `回复：${request.messages.at(-1)?.content ?? ''}`;
      }
    };
    const harness = await startHarness({ runtime, resolveModelFromStore: true });
    const api = harness.api;
    await addModel(harness, '模型 A', 'gpt-4o-mini', 'sk-test-A');
    const scope = await getExamScope(harness);
    const created = await api.createChatThread(scope);
    const threadId = created.activeThreadId!;
    await api.selectChatPreset({ ...scope, threadId, presetId: 'builtin-math' });
    await api.sendChatMessage({ ...scope, threadId, content: '生成中' });
    const request = await waitForRequestCount(requests, 1);
    expect(request.preset?.id).toBe('builtin-math');

    try {
      await expect(
        api.selectChatPreset({ ...scope, threadId, presetId: 'builtin-water' })
      ).rejects.toThrow('当前对话正在生成回答，请先停止');
      const snapshot = await api.getChatSnapshot(scope);
      expect(
        snapshot.threads.find((thread) => thread.id === threadId)?.presetId
      ).toBe('builtin-math');
    } finally {
      release();
    }

    await waitForAssistantComplete(api, scope, threadId, 1);
    const afterComplete = await api.selectChatPreset({
      ...scope,
      threadId,
      presetId: 'builtin-water'
    });
    expect(afterComplete.threads.find((thread) => thread.id === threadId)?.presetId).toBe(
      'builtin-water'
    );
  });
});
