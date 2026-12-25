// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createMockAgentRuntime } from '../../src/main/backend/mock-agent-runtime';
import { App } from '../../src/renderer/App';
import {
  createWorkbenchHarness,
  type WorkbenchHarness,
  type WorkbenchHarnessOptions
} from '../helpers/workbench-harness';
import { createWindowControlsStub } from '../helpers/window-controls-stub';

type User = ReturnType<typeof userEvent.setup>;

function getMain(): HTMLElement {
  return screen.getByRole('main');
}

function getSidebar(): HTMLElement {
  return screen.getByRole('complementary', { name: '侧边栏' });
}

function getInput(): HTMLTextAreaElement {
  return within(getMain()).getByRole('textbox', { name: '输入消息' }) as HTMLTextAreaElement;
}

async function openDefaultWorkspace(user: User): Promise<void> {
  render(<App />);
  expect(await screen.findByRole('heading', { level: 1, name: '主页' })).toBeInTheDocument();
  await user.click(within(getSidebar()).getByRole('button', { name: '默认工作区' }));
  expect(
    await screen.findByRole('heading', { level: 1, name: '默认工作区' })
  ).toBeInTheDocument();
}

async function createThread(user: User): Promise<void> {
  await user.click(within(getSidebar()).getByRole('button', { name: '新建对话' }));
  await waitFor(() => {
    expect(within(getMain()).getByRole('heading', { level: 2, name: '新对话' })).toBeInTheDocument();
  });
  await within(getMain()).findByRole('log', { name: '对话消息' });
}

async function sendMessage(user: User, content: string): Promise<void> {
  const input = getInput();
  await waitFor(() => expect(input).toBeEnabled());
  fireEvent.change(input, { target: { value: content } });
  await user.click(within(getMain()).getByRole('button', { name: '发送' }));
}

describe('备考对话页布局、Composer 骨架与侧边栏线程同步', () => {
  let harness: WorkbenchHarness | undefined;

  beforeEach(() => {
    window.windowControls = createWindowControlsStub().api;
    window.location.hash = '';
    document.documentElement.dataset.theme = 'dark';
  });

  afterEach(async () => {
    cleanup();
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
    const created = await createWorkbenchHarness(
      undefined,
      options ?? { runtime: createMockAgentRuntime({ chunkDelayMs: 0 }) }
    );
    harness = created;
    window.workbench = created.api;
    return created;
  }

  it('顶部显示工作区信息与当前线程，右上角按钮折叠/展开右侧栏时保留聊天状态', async () => {
    await startHarness();
    const user = userEvent.setup();
    await openDefaultWorkspace(user);
    const main = getMain();

    expect(within(main).getByRole('heading', { level: 1, name: '默认工作区' })).toBeInTheDocument();
    expect(within(main).getByText('备考模式 · 工作区')).toBeInTheDocument();

    const toggle = within(main).getByRole('button', { name: '收起右侧栏' });
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(toggle).toHaveAttribute('aria-controls', 'chat-right-panel');
    const panel = within(main).getByRole('complementary', { name: '右侧栏' });
    expect(panel).toHaveAttribute('id', 'chat-right-panel');
    expect(panel).toHaveTextContent('实时预览');
    expect(panel).not.toHaveTextContent('右侧栏内容占位');
    expect(await within(panel).findByRole('button', { name: /学习档案\.md/ })).toBeInTheDocument();

    await createThread(user);
    await sendMessage(user, '请解释动量守恒定律');
    await waitFor(() => {
      expect(within(main).getAllByRole('article', { name: '助手消息' })).toHaveLength(1);
    });
    const assistant = within(main).getByRole('article', { name: '助手消息' });
    await waitFor(() => {
      expect(assistant).toHaveTextContent('第1次');
      expect(within(assistant).queryByRole('status')).not.toBeInTheDocument();
    });

    const input = getInput();
    await waitFor(() => expect(input).toBeEnabled());
    fireEvent.change(input, { target: { value: '草稿：继续复习动能定理' } });

    await user.click(toggle);
    expect(within(main).getByRole('button', { name: '展开右侧栏' })).toHaveAttribute(
      'aria-expanded',
      'false'
    );
    expect(within(main).queryByRole('complementary', { name: '右侧栏' })).not.toBeInTheDocument();
    expect(within(main).getByRole('heading', { level: 2, name: '新对话' })).toBeInTheDocument();
    expect(input).toHaveValue('草稿：继续复习动能定理');
    expect(within(main).getByRole('log', { name: '对话消息' })).toContainElement(assistant);

    await user.click(within(main).getByRole('button', { name: '展开右侧栏' }));
    expect(within(main).getByRole('button', { name: '收起右侧栏' })).toHaveAttribute(
      'aria-expanded',
      'true'
    );
    expect(within(main).getByRole('complementary', { name: '右侧栏' })).toBeInTheDocument();
    expect(input).toHaveValue('草稿：继续复习动能定理');
    expect(within(main).getByRole('article', { name: '助手消息' })).toHaveTextContent('第1次');
  });

  it('底部 Composer 保留附件占位入口与可用预设选择器，模型选择器在未配置模型时禁用并给出配置引导', async () => {
    await startHarness();
    const user = userEvent.setup();
    await openDefaultWorkspace(user);
    await createThread(user);
    const composer = within(getMain()).getByRole('form', { name: '发送消息' });

    const attach = within(composer).getByRole('button', { name: '添加附件' });
    const preset = within(composer).getByRole('combobox', { name: '预设选择' });
    const model = within(composer).getByRole('combobox', { name: '模型选择' });
    const skill = within(composer).getByRole('combobox', { name: '技巧选择' });

    await waitFor(() => expect(preset).toBeEnabled());
    expect(skill).toBeEnabled();
    expect(skill).toHaveAttribute('title', '选择本次调用的技巧');
    expect(skill).toHaveValue('');
    expect(within(skill).getAllByRole('option').map((option) => option.textContent)).toEqual([
      '不使用技巧',
      '讲解与推导',
      '苏格拉底提问',
      '费曼复述',
      '出题机（出题+批改）',
      '错题归因',
      '对比表',
      '思维导图',
      '一页纸速记',
      '双语精读',
      '作文批改'
    ]);
    expect(within(skill).getByRole('option', { name: '讲解与推导' })).toBeInTheDocument();
    expect(attach).toBeEnabled();
    expect(model).toBeDisabled();
    expect(attach).toHaveAttribute('title', '添加附件（图片、TXT、MD、PDF、PPTX）');
    expect(preset).toHaveAttribute('title', '选择预设');
    expect(preset).toHaveValue('builtin-general');
    expect(within(preset).getAllByRole('option').map((option) => option.textContent)).toEqual([
      '通用',
      '数学',
      '语言',
      '计算机',
      '水课'
    ]);
    expect(within(composer).getAllByRole('combobox')).toHaveLength(3);
    expect(
      within(composer).queryByRole('button', { name: '预设选择（即将上线）' })
    ).not.toBeInTheDocument();
    expect(within(composer).queryByText('预设（占位）')).not.toBeInTheDocument();
    expect(within(model).getByRole('option', { name: '未配置模型' })).toBeInTheDocument();
    expect(
      within(composer).getByText('尚未配置模型，请先在「个人 → 模型设置」中配置模型。')
    ).toBeInTheDocument();
    expect(within(composer).queryByText('占位控件将在后续版本接入。')).not.toBeInTheDocument();
    expect(
      within(composer).queryByRole('button', { name: '模型选择（即将上线）' })
    ).not.toBeInTheDocument();

    const input = within(composer).getByRole('textbox', { name: '输入消息' });
    expect(input).toHaveAttribute('placeholder', '输入你的学习问题…');
    const send = within(composer).getByRole('button', { name: '发送' });
    expect(send).toBeDisabled();
    fireEvent.change(input, { target: { value: '请解释动量定理' } });
    expect(send).toBeEnabled();
    expect(attach).toBeEnabled();
    expect(preset).toBeEnabled();
    expect(model).toBeDisabled();

    await user.click(send);
    await waitFor(() => {
      expect(within(getMain()).getAllByRole('article', { name: '助手消息' })).toHaveLength(1);
    });
    const assistant = within(getMain()).getByRole('article', { name: '助手消息' });
    await waitFor(() => {
      expect(assistant).toHaveTextContent('第1次');
      expect(within(assistant).queryByRole('status')).not.toBeInTheDocument();
    });
    await waitFor(() =>
      expect(within(composer).getByRole('button', { name: '添加附件' })).toBeEnabled()
    );
    await waitFor(() =>
      expect(within(composer).getByRole('combobox', { name: '预设选择' })).toBeEnabled()
    );
    expect(within(composer).getByRole('combobox', { name: '技巧选择' })).toBeEnabled();
    expect(within(composer).getByRole('combobox', { name: '模型选择' })).toBeDisabled();
  });

  it('线程重命名/删除同步到侧边栏，并在工作区与模式切换时展示对应线程', async () => {
    const currentHarness = await startHarness();
    const user = userEvent.setup();
    await openDefaultWorkspace(user);
    const main = getMain();
    const sidebar = getSidebar();
    await createThread(user);

    await user.click(within(main).getByRole('button', { name: '重命名对话线程 新对话' }));
    const renameInput = within(main).getByRole('textbox', { name: '重命名对话线程' });
    await user.clear(renameInput);
    await user.type(renameInput, '力学复习');
    await user.click(within(main).getByRole('button', { name: '保存' }));
    await waitFor(() => {
      expect(within(main).getByRole('heading', { level: 2, name: '力学复习' })).toBeInTheDocument();
    });
    expect(await within(sidebar).findByRole('button', { name: '力学复习' })).toHaveAttribute(
      'aria-current',
      'true'
    );
    expect(within(sidebar).queryByRole('button', { name: '新对话' })).not.toBeInTheDocument();

    const modeSelect = within(sidebar).getByRole('combobox', { name: '切换模式' });
    await user.selectOptions(modeSelect, 'exploration');
    await waitFor(() => expect(modeSelect).toHaveValue('exploration'));
    expect(await screen.findByRole('heading', { level: 1, name: '工作区' })).toBeInTheDocument();
    expect(within(sidebar).queryByRole('button', { name: '力学复习' })).not.toBeInTheDocument();

    await user.selectOptions(modeSelect, 'exam');
    await waitFor(() => expect(modeSelect).toHaveValue('exam'));
    expect(
      await screen.findByRole('heading', { level: 1, name: '默认工作区' })
    ).toBeInTheDocument();
    expect(await within(sidebar).findByRole('button', { name: '力学复习' })).toBeInTheDocument();

    await user.click(within(sidebar).getByRole('button', { name: '新建工作区' }));
    await user.type(within(sidebar).getByRole('textbox', { name: '新建工作区名称' }), '工作区B');
    await user.click(within(sidebar).getByRole('button', { name: '创建' }));
    expect(await screen.findByRole('heading', { level: 1, name: '工作区B' })).toBeInTheDocument();
    expect(within(sidebar).getByText('暂无对话线程')).toBeInTheDocument();
    expect(within(sidebar).queryByRole('button', { name: '力学复习' })).not.toBeInTheDocument();

    await user.click(within(sidebar).getByRole('button', { name: '默认工作区' }));
    expect(
      await screen.findByRole('heading', { level: 1, name: '默认工作区' })
    ).toBeInTheDocument();
    expect(await within(sidebar).findByRole('button', { name: '力学复习' })).toBeInTheDocument();

    await user.click(within(getMain()).getByRole('button', { name: '删除对话线程 力学复习' }));
    expect(
      await within(getMain()).findByRole('heading', { level: 2, name: '开始新的备考对话' })
    ).toBeInTheDocument();
    expect(within(sidebar).getByText('暂无对话线程')).toBeInTheDocument();
    expect(within(sidebar).queryByRole('button', { name: '力学复习' })).not.toBeInTheDocument();

    const snapshot = await currentHarness.api.getSnapshot();
    const workspace = snapshot.workspaces.find((item) => item.mode === 'exam' && item.name === '默认工作区');
    expect(workspace).toBeDefined();
    const chatSnapshot = await currentHarness.api.getChatSnapshot({
      mode: 'exam',
      workspaceId: workspace?.id ?? ''
    });
    expect(chatSnapshot.threads).toHaveLength(0);
    expect(chatSnapshot.activeThreadId).toBeNull();
  });
});
