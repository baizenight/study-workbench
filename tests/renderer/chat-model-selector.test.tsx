// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  AgentRuntime,
  AgentRuntimeRequest
} from '../../src/main/backend/agent-runtime';
import { CHAT_BASE_SYSTEM_PROMPT } from '../../src/main/backend/system-prompt';
import { App } from '../../src/renderer/App';
import type { ChatScope } from '../../src/shared/chat';
import { DEFAULT_PRESET_ID } from '../../src/shared/presets';
import {
  createWorkbenchHarness,
  type WorkbenchHarness,
  type WorkbenchHarnessOptions
} from '../helpers/workbench-harness';
import { createWindowControlsStub } from '../helpers/window-controls-stub';

type User = ReturnType<typeof userEvent.setup>;

const OPENAI_BASE_URL = 'https://api.openai.com/v1';
const NO_MODEL_GUIDANCE = '尚未配置模型，请先在「个人 → 模型设置」中配置模型。';
const ATTACH_PLACEHOLDER_HINT =
  '可拖入图片、TXT、MD、PDF、PPTX 或粘贴截图。点击“引用资料”选择资料、段落或学习档案。';
const BUILTIN_PRESET_NAMES = ['通用', '数学', '语言', '计算机', '水课'];

interface CapturingRuntime {
  runtime: AgentRuntime;
  requests: AgentRuntimeRequest[];
}

function createCapturingRuntime(
  reply: (request: AgentRuntimeRequest) => string = (request) =>
    `回复：${request.messages.at(-1)?.content ?? ''}`
): CapturingRuntime {
  const requests: AgentRuntimeRequest[] = [];
  return {
    requests,
    runtime: {
      async *stream(request: AgentRuntimeRequest): AsyncGenerator<string, void, undefined> {
        requests.push(request);
        yield reply(request);
      }
    }
  };
}

function getMain(): HTMLElement {
  return screen.getByRole('main');
}

function getSidebar(): HTMLElement {
  return screen.getByRole('complementary', { name: '侧边栏' });
}

function getModelSelect(): HTMLSelectElement {
  return within(getMain()).getByRole('combobox', { name: '模型选择' }) as HTMLSelectElement;
}

function getPresetSelect(): HTMLSelectElement {
  return within(getMain()).getByRole('combobox', { name: '预设选择' }) as HTMLSelectElement;
}

async function renderHome(): Promise<ReturnType<typeof render>> {
  const view = render(<App />);
  expect(await screen.findByRole('heading', { level: 1, name: '主页' })).toBeInTheDocument();
  return view;
}

async function openDefaultWorkspace(user: User): Promise<void> {
  await user.click(within(getSidebar()).getByRole('button', { name: '默认工作区' }));
  expect(await screen.findByRole('heading', { level: 1, name: '默认工作区' })).toBeInTheDocument();
}

async function createThreadFromSidebar(user: User): Promise<void> {
  await user.click(within(getSidebar()).getByRole('button', { name: '新建对话' }));
  await waitFor(() => {
    expect(within(getMain()).getByRole('heading', { level: 2, name: '新对话' })).toBeInTheDocument();
  });
  await within(getMain()).findByRole('log', { name: '对话消息' });
}

async function sendChatMessage(user: User, content: string): Promise<void> {
  const main = getMain();
  const input = within(main).getByRole('textbox', { name: '输入消息' });
  await waitFor(() => expect(input).toBeEnabled());
  fireEvent.change(input, { target: { value: content } });
  const sendButton = within(main).getByRole('button', { name: '发送' });
  expect(sendButton).toBeEnabled();
  await user.click(sendButton);
}

async function waitForAssistantText(text: string): Promise<void> {
  await waitFor(() => {
    const assistant = within(getMain()).getByRole('article', { name: '助手消息' });
    expect(assistant).toHaveTextContent(text);
    expect(within(assistant).queryByRole('status')).not.toBeInTheDocument();
  });
}

async function addModel(
  harness: WorkbenchHarness,
  name: string,
  model: string,
  apiKey: string
): Promise<{ id: string; name: string }> {
  const snapshot = await harness.api.createModelConfig({
    name,
    providerTemplateId: 'openai',
    baseUrl: OPENAI_BASE_URL,
    model,
    apiKey
  });
  const created = snapshot.modelConfigs.find((config) => config.name === name);
  expect(created).toBeDefined();
  return { id: created?.id ?? '', name };
}

async function examScope(harness: WorkbenchHarness): Promise<ChatScope> {
  const snapshot = await harness.api.getSnapshot();
  const workspace = snapshot.workspaces.find((item) => item.mode === 'exam');
  expect(workspace).toBeDefined();
  return { mode: 'exam', workspaceId: workspace?.id ?? '' };
}

describe('Composer 预设与模型选择器及切换', () => {
  let harness: WorkbenchHarness | undefined;

  beforeEach(() => {
    window.windowControls = createWindowControlsStub().api;
    window.location.hash = '';
    document.documentElement.dataset.theme = 'dark';
  });

  afterEach(async () => {
    cleanup();
    vi.restoreAllMocks();
    window.location.hash = '';
    Reflect.deleteProperty(window, 'workbench');
    Reflect.deleteProperty(window, 'windowControls');
    delete document.documentElement.dataset.windowMaximized;
    if (harness !== undefined) {
      await harness.dispose();
      harness = undefined;
    }
  });

  async function startHarness(options?: WorkbenchHarnessOptions): Promise<WorkbenchHarness> {
    const created = await createWorkbenchHarness(undefined, options);
    harness = created;
    window.workbench = created.api;
    return created;
  }

  it('未配置模型时展示禁用的模型选择器与配置引导，预设选择器仍可用，mock 对话仍可完成且不泄露密钥', async () => {
    const currentHarness = await startHarness();
    const user = userEvent.setup();
    await renderHome();
    await openDefaultWorkspace(user);

    const selectBeforeThread = getModelSelect();
    expect(selectBeforeThread).toBeDisabled();
    expect(selectBeforeThread).toHaveValue('');
    expect(within(selectBeforeThread).getByRole('option', { name: '未配置模型' })).toBeInTheDocument();
    expect(within(getMain()).getByText(NO_MODEL_GUIDANCE)).toBeInTheDocument();
    expect(within(getMain()).queryByText(ATTACH_PLACEHOLDER_HINT)).not.toBeInTheDocument();
    const presetBeforeThread = getPresetSelect();
    expect(presetBeforeThread).toBeDisabled();
    expect(within(getMain()).queryByRole('button', { name: '预设选择（即将上线）' })).not.toBeInTheDocument();

    await createThreadFromSidebar(user);
    const select = getModelSelect();
    expect(select).toBeDisabled();
    expect(within(select).getAllByRole('option')).toHaveLength(1);
    expect(within(getMain()).getByRole('button', { name: '添加附件' })).toBeEnabled();
    const presetSelect = getPresetSelect();
    await waitFor(() => expect(presetSelect).toBeEnabled());
    expect(presetSelect).toHaveValue(DEFAULT_PRESET_ID);
    expect(within(presetSelect).getAllByRole('option').map((option) => option.textContent)).toEqual(
      BUILTIN_PRESET_NAMES
    );
    expect(within(getMain()).queryByText('预设（占位）')).not.toBeInTheDocument();

    await sendChatMessage(user, '请解释牛顿第二定律');
    await waitFor(() => expect(within(getMain()).getAllByRole('article', { name: '助手消息' })).toHaveLength(1));
    const assistant = within(getMain()).getByRole('article', { name: '助手消息' });
    await waitFor(() => {
      expect(assistant).toHaveTextContent('请解释牛顿第二定律');
      expect(within(assistant).queryByRole('status')).not.toBeInTheDocument();
    });
    expect(getModelSelect()).toBeDisabled();
    await waitFor(() => expect(getPresetSelect()).toBeEnabled());
    expect(currentHarness.credentialStore.entries()).toEqual([]);
    const snapshotJson = JSON.stringify(await currentHarness.api.getSnapshot());
    expect(snapshotJson).not.toContain('sk-test-SECRET');
    expect(document.body.textContent ?? '').not.toContain('sk-test-SECRET');
  });

  it('列出默认模型与已配置模型，切换后持久化并在请求中携带所选模型与系统提示词', async () => {
    const captured = createCapturingRuntime((request) => `模型回答：${request.model?.name ?? '未知'}`);
    const currentHarness = await startHarness({
      runtime: captured.runtime,
      resolveModelFromStore: true
    });
    const configA = await addModel(currentHarness, '模型 A', 'gpt-4o-mini', 'sk-test-SECRET-A');
    const configB = await addModel(currentHarness, '模型 B', 'gpt-4o', 'sk-test-SECRET-B');
    expect((await currentHarness.api.getSnapshot()).defaultModelConfigId).toBe(configA.id);
    const selectModelSpy = vi.spyOn(window.workbench, 'selectChatModel');

    const user = userEvent.setup();
    await renderHome();
    await openDefaultWorkspace(user);
    await createThreadFromSidebar(user);
    const scope = await examScope(currentHarness);
    const threadId = (await currentHarness.api.getChatSnapshot(scope)).activeThreadId;
    expect(threadId).not.toBeNull();

    const select = getModelSelect();
    await waitFor(() => expect(select).toBeEnabled());
    expect(select).toHaveValue('');
    expect(within(select).getAllByRole('option').map((option) => option.textContent)).toEqual([
      '默认模型',
      '模型 A',
      '模型 B'
    ]);
    expect(within(getMain()).getByText(ATTACH_PLACEHOLDER_HINT)).toBeInTheDocument();
    expect(within(getMain()).queryByText(NO_MODEL_GUIDANCE)).not.toBeInTheDocument();

    await user.selectOptions(select, configB.id);
    await waitFor(() => expect(select).toHaveValue(configB.id));
    expect(selectModelSpy).toHaveBeenCalledWith({
      mode: 'exam',
      workspaceId: scope.workspaceId,
      threadId,
      modelConfigId: configB.id
    });
    await waitFor(async () => {
      const snapshot = await currentHarness.api.getChatSnapshot(scope);
      expect(snapshot.threads[0]?.modelConfigId).toBe(configB.id);
    });

    await sendChatMessage(user, '第一条消息');
    await waitFor(() => expect(captured.requests).toHaveLength(1));
    const request = captured.requests[0]!;
    expect(request.model).toEqual({
      configId: configB.id,
      name: '模型 B',
      providerTemplateId: 'openai',
      baseUrl: OPENAI_BASE_URL,
      model: 'gpt-4o',
      apiKey: 'sk-test-SECRET-B',
      capabilities: []
    });
    expect(request.systemPrompt).toContain(CHAT_BASE_SYSTEM_PROMPT);
    expect(request.messages).toEqual([{ role: 'user', content: '第一条消息' }]);
    await waitForAssistantText('模型回答：模型 B');
    expect(getModelSelect()).toHaveValue(configB.id);

    expect(document.body.textContent ?? '').not.toContain('sk-test-SECRET-A');
    expect(document.body.textContent ?? '').not.toContain('sk-test-SECRET-B');
    const workspaceSnapshotJson = JSON.stringify(await currentHarness.api.getSnapshot());
    expect(workspaceSnapshotJson).not.toContain('sk-test-SECRET-A');
    expect(workspaceSnapshotJson).not.toContain('sk-test-SECRET-B');
    const chatSnapshotJson = JSON.stringify(await currentHarness.api.getChatSnapshot(scope));
    expect(chatSnapshotJson).not.toContain('sk-test-SECRET');
  });

  it('对话中切换模型后后续请求使用新模型并保留上下文，切回默认使用默认模型配置', async () => {
    const captured = createCapturingRuntime();
    const currentHarness = await startHarness({
      runtime: captured.runtime,
      resolveModelFromStore: true
    });
    const configA = await addModel(currentHarness, '模型 A', 'gpt-4o-mini', 'sk-test-SECRET-A');
    const configB = await addModel(currentHarness, '模型 B', 'gpt-4o', 'sk-test-SECRET-B');
    const user = userEvent.setup();
    await renderHome();
    await openDefaultWorkspace(user);
    await createThreadFromSidebar(user);
    const scope = await examScope(currentHarness);

    await sendChatMessage(user, '第一轮问题');
    await waitFor(() => expect(captured.requests).toHaveLength(1));
    expect(captured.requests[0]?.model?.configId).toBe(configA.id);
    await waitForAssistantText('回复：第一轮问题');

    const select = getModelSelect();
    await waitFor(() => expect(select).toBeEnabled());
    await user.selectOptions(select, configB.id);
    await waitFor(() => expect(select).toHaveValue(configB.id));

    await sendChatMessage(user, '第二轮问题');
    await waitFor(() => expect(captured.requests).toHaveLength(2));
    await waitFor(() => {
      const assistants = within(getMain()).getAllByRole('article', { name: '助手消息' });
      expect(assistants).toHaveLength(2);
      expect(assistants[1]).toHaveTextContent('回复：第二轮问题');
      expect(within(assistants[1]!).queryByRole('status')).not.toBeInTheDocument();
    });
    const secondRequest = captured.requests[1]!;
    expect(secondRequest.model?.configId).toBe(configB.id);
    expect(secondRequest.model?.model).toBe('gpt-4o');
    expect(secondRequest.messages).toEqual([
      { role: 'user', content: '第一轮问题' },
      { role: 'assistant', content: '回复：第一轮问题' },
      { role: 'user', content: '第二轮问题' }
    ]);

    const selectAgain = getModelSelect();
    await waitFor(() => expect(selectAgain).toBeEnabled());
    await user.selectOptions(selectAgain, within(selectAgain).getByRole('option', { name: '默认模型' }));
    await waitFor(() => expect(selectAgain).toHaveValue(''));
    await waitFor(async () => {
      const snapshot = await currentHarness.api.getChatSnapshot(scope);
      expect(snapshot.threads[0]?.modelConfigId).toBeUndefined();
    });

    await sendChatMessage(user, '第三轮问题');
    await waitFor(() => expect(captured.requests).toHaveLength(3));
    const thirdRequest = captured.requests[2]!;
    expect(thirdRequest.model?.configId).toBe(configA.id);
    expect(thirdRequest.messages).toEqual([
      { role: 'user', content: '第一轮问题' },
      { role: 'assistant', content: '回复：第一轮问题' },
      { role: 'user', content: '第二轮问题' },
      { role: 'assistant', content: '回复：第二轮问题' },
      { role: 'user', content: '第三轮问题' }
    ]);
  });

  it('切换预设后持久化到线程并保留上下文，后续请求使用新预设提示词与输出约束', async () => {
    const captured = createCapturingRuntime();
    const currentHarness = await startHarness({
      runtime: captured.runtime,
      resolveModelFromStore: true
    });
    await addModel(currentHarness, '模型 A', 'gpt-4o-mini', 'sk-test-SECRET-A');
    const selectPresetSpy = vi.spyOn(window.workbench, 'selectChatPreset');
    const user = userEvent.setup();
    await renderHome();
    await openDefaultWorkspace(user);
    await createThreadFromSidebar(user);
    const scope = await examScope(currentHarness);
    const threadId = (await currentHarness.api.getChatSnapshot(scope)).activeThreadId;
    expect(threadId).not.toBeNull();

    const presetSelect = getPresetSelect();
    await waitFor(() => expect(presetSelect).toBeEnabled());
    expect(presetSelect).toHaveValue(DEFAULT_PRESET_ID);

    await sendChatMessage(user, '第一轮问题');
    await waitFor(() => expect(captured.requests).toHaveLength(1));
    expect(captured.requests[0]?.systemPrompt).toContain(CHAT_BASE_SYSTEM_PROMPT);
    expect(captured.requests[0]?.systemPrompt).toContain('## 当前预设：通用');
    await waitForAssistantText('回复：第一轮问题');

    await user.selectOptions(presetSelect, 'builtin-math');
    await waitFor(() => expect(presetSelect).toHaveValue('builtin-math'));
    expect(selectPresetSpy).toHaveBeenCalledWith({
      mode: 'exam',
      workspaceId: scope.workspaceId,
      threadId,
      presetId: 'builtin-math'
    });
    await waitFor(async () => {
      const snapshot = await currentHarness.api.getChatSnapshot(scope);
      expect(snapshot.threads[0]?.presetId).toBe('builtin-math');
      expect(snapshot.threads[0]?.messages).toHaveLength(2);
    });
    expect(within(getMain()).getAllByRole('article')).toHaveLength(2);

    await sendChatMessage(user, '第二轮问题');
    await waitFor(() => expect(captured.requests).toHaveLength(2));
    const secondRequest = captured.requests[1]!;
    expect(secondRequest.systemPrompt).toContain(CHAT_BASE_SYSTEM_PROMPT);
    expect(secondRequest.systemPrompt).toContain('## 当前预设：数学');
    expect(secondRequest.systemPrompt).not.toContain('## 当前预设：通用');
    expect(secondRequest.messages).toEqual([
      { role: 'user', content: '第一轮问题' },
      { role: 'assistant', content: '回复：第一轮问题' },
      { role: 'user', content: '第二轮问题' }
    ]);
    await waitFor(() => {
      const assistants = within(getMain()).getAllByRole('article', { name: '助手消息' });
      expect(assistants).toHaveLength(2);
      expect(assistants[1]).toHaveTextContent('回复：第二轮问题');
      expect(within(assistants[1]!).queryByRole('status')).not.toBeInTheDocument();
    });
  });

  it('线程模型选择在重启并重新载入应用后保持并继续生效', async () => {
    const captured = createCapturingRuntime();
    const currentHarness = await startHarness({
      runtime: captured.runtime,
      resolveModelFromStore: true
    });
    await addModel(currentHarness, '模型 A', 'gpt-4o-mini', 'sk-test-SECRET-A');
    const configB = await addModel(currentHarness, '模型 B', 'gpt-4o', 'sk-test-SECRET-B');
    const user = userEvent.setup();
    await renderHome();
    await openDefaultWorkspace(user);
    await createThreadFromSidebar(user);
    const scope = await examScope(currentHarness);

    const select = getModelSelect();
    await waitFor(() => expect(select).toBeEnabled());
    await user.selectOptions(select, configB.id);
    await waitFor(() => expect(select).toHaveValue(configB.id));
    await waitFor(async () => {
      const snapshot = await currentHarness.api.getChatSnapshot(scope);
      expect(snapshot.threads[0]?.modelConfigId).toBe(configB.id);
    });

    await currentHarness.restart();
    cleanup();
    window.location.hash = '#/workspace';
    render(<App />);
    expect(
      await screen.findByRole('heading', { level: 1, name: '默认工作区' })
    ).toBeInTheDocument();
    await within(getMain()).findByRole('combobox', { name: '模型选择' });
    const restoredSelect = getModelSelect();
    await waitFor(() => expect(restoredSelect).toBeEnabled());
    expect(restoredSelect).toHaveValue(configB.id);
    expect(within(restoredSelect).getByRole('option', { name: '模型 B' })).toBeInTheDocument();

    await sendChatMessage(user, '重启后的问题');
    await waitFor(() => expect(captured.requests).toHaveLength(1));
    expect(captured.requests[0]?.model?.configId).toBe(configB.id);
    await waitForAssistantText('回复：重启后的问题');
  });
});
