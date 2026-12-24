import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AgentRuntime, AgentRuntimeRequest } from '../../src/main/backend/agent-runtime';
import { createSkillTools } from '../../src/main/backend/builtin-tools';
import { createMockAgentRuntime } from '../../src/main/backend/mock-agent-runtime';
import { SKILL_PRECEDENCE_RULE } from '../../src/main/backend/skill-prompt';
import type { ChatScope } from '../../src/shared/chat';
import { createDefaultBuiltinPresets } from '../../src/shared/presets';
import {
  BUILTIN_SKILL_IDS,
  createDefaultBuiltinSkills,
  skillDraftOf,
  type SkillDraft
} from '../../src/shared/skills';
import { createWorkbenchHarness, type WorkbenchHarness, type WorkbenchHarnessOptions } from '../helpers/workbench-harness';
import { createTempDir, removeTempDir } from '../helpers/temp-dir';

const harnesses: WorkbenchHarness[] = [];
const tempRoots: string[] = [];

afterEach(async () => {
  while (harnesses.length > 0) {
    await harnesses.pop()?.dispose();
  }
  while (tempRoots.length > 0) {
    const root = tempRoots.pop();
    if (root) await removeTempDir(root);
  }
});

async function startHarness(options?: WorkbenchHarnessOptions): Promise<WorkbenchHarness> {
  const harness = await createWorkbenchHarness(undefined, options);
  harnesses.push(harness);
  return harness;
}

function createCapturingRuntime(): { runtime: AgentRuntime; requests: AgentRuntimeRequest[] } {
  const requests: AgentRuntimeRequest[] = [];
  return {
    requests,
    runtime: {
      async *stream(request) {
        requests.push(request);
        yield `回复：${request.messages.at(-1)?.content ?? ''}`;
      }
    }
  };
}

function toolNamesOf(request: AgentRuntimeRequest): string[] {
  return (request.tools ?? []).map((tool) => tool.name);
}

async function waitForRequestCount(
  requests: AgentRuntimeRequest[],
  expected: number
): Promise<AgentRuntimeRequest> {
  await vi.waitFor(() => expect(requests).toHaveLength(expected), {
    timeout: 2000,
    interval: 10
  });
  return requests[expected - 1]!;
}

async function waitForAssistantComplete(
  harness: WorkbenchHarness,
  scope: ChatScope,
  threadId: string,
  expectedAssistantCount = 1
) {
  let thread: Awaited<ReturnType<WorkbenchHarness['api']['getChatSnapshot']>>['threads'][number] | undefined;
  await vi.waitFor(async () => {
    const snapshot = await harness.api.getChatSnapshot(scope);
    thread = snapshot.threads.find((item) => item.id === threadId);
    const assistants = thread?.messages.filter((message) => message.role === 'assistant') ?? [];
    expect(assistants).toHaveLength(expectedAssistantCount);
    expect(assistants.every((message) => message.status === 'complete')).toBe(true);
  });
  if (!thread) throw new Error('对话线程尚未完成');
  return thread;
}

async function getExamScope(harness: WorkbenchHarness): Promise<ChatScope> {
  const snapshot = await harness.api.getSnapshot();
  const workspace = snapshot.workspaces.find((item) => item.mode === 'exam');
  if (!workspace) throw new Error('缺少备考工作区');
  return { mode: 'exam', workspaceId: workspace.id };
}

async function addModel(harness: WorkbenchHarness): Promise<void> {
  await harness.api.createModelConfig({
    name: '测试模型',
    providerTemplateId: 'openai',
    baseUrl: 'https://api.openai.com/v1',
    model: 'gpt-test',
    apiKey: 'sk-test-skill'
  });
}

async function createThreadWithModelAndMessage(harness: WorkbenchHarness): Promise<{
  scope: ChatScope;
  threadId: string;
}> {
  await addModel(harness);
  const scope = await getExamScope(harness);
  const snapshot = await harness.api.createChatThread({ ...scope, title: '技巧测试' });
  const threadId = snapshot.activeThreadId!;
  await harness.api.sendChatMessage({ ...scope, threadId, content: '你好' });
  await waitForAssistantComplete(harness, scope, threadId);
  return { scope, threadId };
}

const CUSTOM_AUTO: SkillDraft = {
  name: '自定义速讲',
  description: '当用户要求极速讲清一个概念时调用。',
  instruction: '用一句话定义，再补一个例子。',
  trigger: 'auto',
  enabled: true
};

describe('技巧 IPC 与管理', () => {
  it('提供 10 个内置技巧，支持新建/编辑/启停/删除/恢复默认、导入导出与重启持久化', async () => {
    const harness = await startHarness();
    const initial = await harness.api.getSkillSnapshot();
    expect(initial.skills.map((skill) => skill.id)).toEqual([...BUILTIN_SKILL_IDS]);
    expect(initial.skills).toHaveLength(10);
    expect(initial.skills.every((skill) => skill.builtin && skill.enabled)).toBe(true);
    expect(initial.skills.filter((skill) => skill.trigger === 'auto')).toHaveLength(5);
    expect(initial.skills.filter((skill) => skill.trigger === 'manual')).toHaveLength(5);

    const created = await harness.api.createSkill(CUSTOM_AUTO);
    const custom = created.skills.find((skill) => !skill.builtin && skill.name === CUSTOM_AUTO.name);
    expect(custom).toBeDefined();
    expect(custom?.id).toMatch(/^skill-/);

    const edited = await harness.api.updateSkill({
      ...custom!,
      instruction: '先给结论，再给一个反例。',
      trigger: 'manual',
      enabled: false
    });
    const editedSkill = edited.skills.find((skill) => skill.id === custom!.id);
    expect(editedSkill).toMatchObject({
      instruction: '先给结论，再给一个反例。',
      trigger: 'manual',
      enabled: false
    });

    await expect(harness.api.deleteSkill({ id: 'builtin-explain' })).rejects.toThrow(
      '内置技巧不可删除'
    );

    const exported = await harness.api.exportSkill({ id: custom!.id });
    expect(exported.fileName).toBe('自定义速讲.skill.json');
    const parsed = JSON.parse(exported.content);
    expect(parsed.format).toBe('study-workbench-skill');
    expect(parsed.skill).toMatchObject({
      name: '自定义速讲',
      trigger: 'manual',
      enabled: false
    });

    const imported = await harness.api.importSkill({ content: exported.content });
    expect(imported.skills.some((skill) => skill.name === '自定义速讲（导入）')).toBe(true);

    const toggled = await harness.api.updateSkill({
      ...skillDraftOf(initial.skills[0]!),
      id: initial.skills[0]!.id,
      enabled: false
    });
    expect(toggled.skills.find((skill) => skill.id === initial.skills[0]!.id)?.enabled).toBe(false);
    const restored = await harness.api.restoreSkill({ id: initial.skills[0]!.id });
    expect(restored.skills.find((skill) => skill.id === initial.skills[0]!.id)?.enabled).toBe(true);

    const deleted = await harness.api.deleteSkill({ id: custom!.id });
    expect(deleted.skills.some((skill) => skill.id === custom!.id)).toBe(false);

    await harness.restart();
    const persisted = await harness.api.getSkillSnapshot();
    expect(persisted.skills.some((skill) => skill.name === '自定义速讲（导入）')).toBe(true);
    expect(persisted.skills.some((skill) => skill.id === custom!.id)).toBe(false);
  });
});

describe('技巧与对话运行时', () => {
  it('自动触发技巧作为工具进入请求，手动与停用技巧不会进入自动工具列表', async () => {
    const { runtime, requests } = createCapturingRuntime();
    const harness = await startHarness({ runtime });
    const { scope, threadId } = await createThreadWithModelAndMessage(harness);
    const first = await waitForRequestCount(requests, 1);

    const builtinSkills = createDefaultBuiltinSkills('x');
    const autoIds = builtinSkills
      .filter((skill) => skill.trigger === 'auto')
      .map((skill) => skill.id);
    const manualIds = builtinSkills
      .filter((skill) => skill.trigger === 'manual')
      .map((skill) => skill.id);
    const firstTools = toolNamesOf(first);
    expect(autoIds.every((id) => firstTools.includes(id))).toBe(true);
    expect(manualIds.every((id) => !firstTools.includes(id))).toBe(true);
    expect(first.invokedSkill).toBeNull();

    const explainTool = first.tools?.find((tool) => tool.name === 'builtin-explain');
    expect(explainTool?.description).toContain('讲解与推导');
    const explainOutput = String((await explainTool!.execute({})).output);
    expect(explainOutput).toContain('【技巧指令：讲解与推导】');
    expect(explainOutput).toContain('你正在使用「讲解与推导」技巧。');
    expect(explainOutput).toContain(SKILL_PRECEDENCE_RULE);

    const created = await harness.api.createSkill(CUSTOM_AUTO);
    const custom = created.skills.find((skill) => skill.name === CUSTOM_AUTO.name)!;
    await harness.api.sendChatMessage({ ...scope, threadId, content: '第二问' });
    const second = await waitForRequestCount(requests, 2);
    expect(toolNamesOf(second)).toContain(custom.id);
    await waitForAssistantComplete(harness, scope, threadId, 2);

    const explain = (await harness.api.getSkillSnapshot()).skills.find(
      (skill) => skill.id === 'builtin-explain'
    )!;
    await harness.api.updateSkill({ ...skillDraftOf(explain), id: explain.id, enabled: false });
    await harness.api.updateSkill({
      ...CUSTOM_AUTO,
      id: custom.id,
      enabled: false
    });
    await harness.api.sendChatMessage({ ...scope, threadId, content: '第三问' });
    const third = await waitForRequestCount(requests, 3);
    const thirdTools = toolNamesOf(third);
    expect(thirdTools).not.toContain('builtin-explain');
    expect(thirdTools).not.toContain(custom.id);
    expect(manualIds.every((id) => !thirdTools.includes(id))).toBe(true);
    expect(thirdTools).toContain('builtin-socratic');
  });

  it('手动调用技巧（含自动触发技巧）注入本次请求系统提示词，拒绝不存在或停用技巧', async () => {
    const { runtime, requests } = createCapturingRuntime();
    const harness = await startHarness({ runtime });
    const { scope, threadId } = await createThreadWithModelAndMessage(harness);
    await waitForRequestCount(requests, 1);

    await harness.api.sendChatMessage({
      ...scope,
      threadId,
      content: '请用对比表',
      skillId: 'builtin-compare'
    });
    const manualRequest = await waitForRequestCount(requests, 2);
    expect(manualRequest.invokedSkill?.id).toBe('builtin-compare');
    expect(manualRequest.invokedSkill?.trigger).toBe('manual');
    expect(toolNamesOf(manualRequest)).not.toContain('builtin-compare');
    expect(manualRequest.systemPrompt).toContain('## 当前调用技巧：对比表');
    expect(manualRequest.systemPrompt).toContain('你正在使用「对比表」技巧。');
    expect(manualRequest.systemPrompt).toContain(SKILL_PRECEDENCE_RULE);
    await waitForAssistantComplete(harness, scope, threadId, 2);

    await harness.api.sendChatMessage({
      ...scope,
      threadId,
      content: '手动调用自动技巧',
      skillId: 'builtin-explain'
    });
    const autoManualRequest = await waitForRequestCount(requests, 3);
    expect(autoManualRequest.invokedSkill?.id).toBe('builtin-explain');
    expect(autoManualRequest.invokedSkill?.trigger).toBe('auto');
    expect(toolNamesOf(autoManualRequest)).toContain('builtin-explain');
    expect(autoManualRequest.systemPrompt).toContain('## 当前调用技巧：讲解与推导');
    expect(autoManualRequest.systemPrompt).toContain('你正在使用「讲解与推导」技巧。');
    await waitForAssistantComplete(harness, scope, threadId, 3);

    await expect(
      harness.api.sendChatMessage({
        ...scope,
        threadId,
        content: '调用不存在技巧',
        skillId: 'missing-skill'
      })
    ).rejects.toThrow('技巧不存在或已停用');
    expect(requests).toHaveLength(3);

    const mindmap = (await harness.api.getSkillSnapshot()).skills.find(
      (skill) => skill.id === 'builtin-mindmap'
    )!;
    await harness.api.updateSkill({ ...skillDraftOf(mindmap), id: mindmap.id, enabled: false });
    await expect(
      harness.api.sendChatMessage({
        ...scope,
        threadId,
        content: '停用后手动调用',
        skillId: 'builtin-mindmap'
      })
    ).rejects.toThrow('技巧不存在或已停用');
  });

  it('技巧与预设冲突时预设输出约束与工具权限优先', async () => {
    const { runtime, requests } = createCapturingRuntime();
    const harness = await startHarness({ runtime });
    const { scope, threadId } = await createThreadWithModelAndMessage(harness);
    await waitForRequestCount(requests, 1);

    const snapshots = await harness.api.getPresetSnapshot();
    const water = snapshots.presets.find((preset) => preset.id === 'builtin-water')!;
    await harness.api.selectChatPreset({ ...scope, threadId, presetId: water.id });
    await harness.api.sendChatMessage({
      ...scope,
      threadId,
      content: '用速记技巧总结',
      skillId: 'builtin-cheatsheet'
    });
    const waterRequest = await waitForRequestCount(requests, 2);
    await waitForAssistantComplete(harness, scope, threadId, 2);
    const prompt = waterRequest.systemPrompt ?? '';
    const constraintIndex = prompt.indexOf('## 输出约束');
    const skillIndex = prompt.indexOf('## 当前调用技巧：一页纸速记');
    expect(constraintIndex).toBeGreaterThanOrEqual(0);
    expect(skillIndex).toBeGreaterThan(constraintIndex);
    expect(prompt).toContain('回答长度：不超过 800 个字符');
    expect(prompt).toContain(SKILL_PRECEDENCE_RULE);
    expect(prompt).toContain('你正在使用「一页纸速记」技巧。');
    expect(waterRequest.preset?.outputConstraints.maxCharacters).toBe(800);

    const explainTool = waterRequest.tools?.find((tool) => tool.name === 'builtin-explain');
    expect(explainTool).toBeDefined();
    const toolResult = String((await explainTool!.execute({})).output);
    expect(toolResult).toContain('回答不超过 800 个字符');
    expect(toolResult).toContain(SKILL_PRECEDENCE_RULE);
    expect(toolResult.indexOf(SKILL_PRECEDENCE_RULE)).toBeLessThan(
      toolResult.indexOf('当前预设「水课」优先')
    );

    const noToolsPreset = await harness.api.createPreset({
      name: '无工具预设',
      description: '不启用任何工具',
      icon: '禁',
      prompt: '只讲核心结论。',
      tools: [],
      outputConstraints: {
        maxCharacters: 120,
        contentLimits: '只给结论',
        style: '直接',
        mustInclude: ['结论'],
        mustAvoid: ['长篇推导']
      },
      defaultModelConfigId: null
    });
    const customPreset = noToolsPreset.presets.find((preset) => preset.name === '无工具预设')!;
    await harness.api.selectChatPreset({ ...scope, threadId, presetId: customPreset.id });
    await harness.api.sendChatMessage({
      ...scope,
      threadId,
      content: '无工具预设下提问',
      skillId: 'builtin-cheatsheet'
    });
    const noToolsRequest = await waitForRequestCount(requests, 3);
    expect(noToolsRequest.preset?.id).toBe(customPreset.id);
    expect(noToolsRequest.tools ?? []).toEqual([]);
    expect(noToolsRequest.invokedSkill?.id).toBe('builtin-cheatsheet');
    expect(noToolsRequest.systemPrompt).toContain('当前预设未启用任何内置工具，不要调用或声称调用工具');
    expect(noToolsRequest.systemPrompt).toContain('回答长度：不超过 120 个字符');
  });

  it('Mock 运行时可通过 request.tools 调用自动技巧并获得指令输出', async () => {
    let captured: AgentRuntimeRequest | undefined;
    const runtime = createMockAgentRuntime({
      chunkDelayMs: 0,
      toolCalls: (request) => {
        captured = request;
        return [{ name: 'builtin-explain', input: {} }];
      },
      chunks: () => ['已按讲解与推导技巧完成回答']
    });
    const harness = await startHarness({ runtime });
    const { scope, threadId } = await createThreadWithModelAndMessage(harness);
    const snapshot = await harness.api.getChatSnapshot(scope);
    const thread = snapshot.threads.find((item) => item.id === threadId)!;
    expect(thread.messages.at(-1)?.content).toBe('已按讲解与推导技巧完成回答');

    const explainTool = captured?.tools?.find((tool) => tool.name === 'builtin-explain');
    expect(explainTool).toBeDefined();
    expect(explainTool?.description).toContain('讲解与推导');
    const output = String((await explainTool!.execute({})).output);
    expect(output).toContain('【技巧指令：讲解与推导】');
    expect(output).toContain('你正在使用「讲解与推导」技巧。');
    expect(output).toContain(SKILL_PRECEDENCE_RULE);
  });

  it('无预设或空工具权限时不暴露自动技巧工具', () => {
    const explain = createDefaultBuiltinSkills('x').find(
      (skill) => skill.id === 'builtin-explain'
    )!;
    const general = createDefaultBuiltinPresets('x').find(
      (preset) => preset.id === 'builtin-general'
    )!;
    expect(createSkillTools({ skills: [explain], preset: null, permissions: ['drawing'] })).toEqual(
      []
    );
    expect(createSkillTools({ skills: [explain], preset: general, permissions: [] })).toEqual([]);
    expect(
      createSkillTools({ skills: [explain], preset: general, permissions: general.tools }).map(
        (tool) => tool.name
      )
    ).toEqual(['builtin-explain']);
  });

  it('保留探索模式不可对话约束', async () => {
    const harness = await startHarness({ runtime: createCapturingRuntime().runtime });
    await expect(
      harness.api.sendChatMessage({
        mode: 'exploration',
        workspaceId: 'exploration-ws',
        threadId: 'any',
        content: '你好',
        skillId: 'builtin-compare'
      })
    ).rejects.toThrow('探索模式即将上线，暂不开放对话');
  });
});
