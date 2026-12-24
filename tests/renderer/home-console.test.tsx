// @vitest-environment jsdom
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../src/renderer/App';
import { createWorkbenchHarness, type WorkbenchHarness } from '../helpers/workbench-harness';
import { createWindowControlsStub } from '../helpers/window-controls-stub';

function sidebar(): HTMLElement {
  return screen.getByRole('complementary', { name: '侧边栏' });
}

async function goHome(user: ReturnType<typeof userEvent.setup>): Promise<HTMLElement> {
  await user.click(within(sidebar()).getByRole('link', { name: '主页' }));
  expect(await screen.findByRole('heading', { level: 1, name: '主页' })).toBeInTheDocument();
  return screen.getByRole('main');
}

async function selectedPresetId(): Promise<string> {
  const select = (await screen.findByLabelText('预设选择')) as HTMLSelectElement;
  return select.value;
}

describe('主页控制台：预设入口与快速开始', () => {
  let harness: WorkbenchHarness;

  async function openHarness(options?: { chatNow?: () => string }) {
    harness = await createWorkbenchHarness(undefined, options);
    window.workbench = harness.api;
    window.windowControls = createWindowControlsStub().api;
    window.location.hash = '';
  }

  beforeEach(async () => {
    await openHarness();
  });

  afterEach(async () => {
    cleanup();
    window.location.hash = '';
    Reflect.deleteProperty(window, 'workbench');
    Reflect.deleteProperty(window, 'windowControls');
    delete document.documentElement.dataset.windowMaximized;
    await harness.dispose();
  });

  async function renderHome(): Promise<HTMLElement> {
    render(<App />);
    await screen.findByRole('heading', { level: 1, name: '主页' });
    return screen.getByRole('main');
  }

  it('点击置顶预设进入备考工作区并选中该预设：无对话时新建，已有则复用，快速开始沿用最近使用的预设', async () => {
    const user = userEvent.setup();
    const main = await renderHome();

    await user.click(within(main).getByRole('button', { name: /数学/ }));
    expect(await screen.findByRole('heading', { level: 1, name: '默认工作区' })).toBeInTheDocument();
    expect(window.location.hash).toBe('#/workspace');
    expect(await screen.findByRole('heading', { level: 2, name: '新对话' })).toBeInTheDocument();
    await waitFor(async () => expect(await selectedPresetId()).toBe('builtin-math'));

    const afterMath = await harness.api.getSnapshot();
    expect(afterMath.settings.activeMode).toBe('exam');
    const workspaceId = afterMath.workspaces.find((item) => item.mode === 'exam')!.id;
    expect(afterMath.settings.selectedWorkspaceByMode.exam).toBe(workspaceId);
    const mathChat = await harness.api.getChatSnapshot({ mode: 'exam', workspaceId });
    expect(mathChat.threads).toHaveLength(1);
    expect(mathChat.threads[0]).toMatchObject({ presetId: 'builtin-math', title: '新对话' });
    expect(mathChat.activeThreadId).toBe(mathChat.threads[0]!.id);

    const homeAgain = await goHome(user);
    await user.click(within(homeAgain).getByRole('button', { name: /数学/ }));
    await screen.findByRole('heading', { level: 1, name: '默认工作区' });
    await waitFor(async () => expect(await selectedPresetId()).toBe('builtin-math'));
    const reusedChat = await harness.api.getChatSnapshot({ mode: 'exam', workspaceId });
    expect(reusedChat.threads).toHaveLength(1);
    expect(reusedChat.activeThreadId).toBe(mathChat.threads[0]!.id);

    const homeForLanguage = await goHome(user);
    await user.click(within(homeForLanguage).getByRole('button', { name: /语言/ }));
    await screen.findByRole('heading', { level: 1, name: '默认工作区' });
    await waitFor(async () => expect(await selectedPresetId()).toBe('builtin-language'));
    const languageChat = await harness.api.getChatSnapshot({ mode: 'exam', workspaceId });
    expect(languageChat.threads).toHaveLength(2);
    const languageThreadId = languageChat.activeThreadId!;
    expect(languageChat.threads.find((thread) => thread.id === languageThreadId)?.presetId).toBe(
      'builtin-language'
    );

    const homeForQuickStart = await goHome(user);
    await user.click(within(homeForQuickStart).getByRole('button', { name: /快速开始/ }));
    await screen.findByRole('heading', { level: 1, name: '默认工作区' });
    await waitFor(async () => expect(await selectedPresetId()).toBe('builtin-language'));
    const quickChat = await harness.api.getChatSnapshot({ mode: 'exam', workspaceId });
    expect(quickChat.threads).toHaveLength(2);
    expect(quickChat.activeThreadId).toBe(languageThreadId);
  });

  it('跨工作区选中最新的该预设对话，忽略探索模式并切换 activeMode 为备考', async () => {
    let tick = 0;
    await openHarness({
      chatNow: () => {
        tick += 1;
        return `2026-12-${String(10 + tick).padStart(2, '0')}T08:00:00.000Z`;
      }
    });
    const created = await harness.api.createWorkspace({ mode: 'exam', name: '第二备考工作区' });
    const workspace2 = created.workspaces.find((item) => item.name === '第二备考工作区')!;
    const chatCreated = await harness.api.createChatThread({
      mode: 'exam',
      workspaceId: workspace2.id,
      title: '线代冲刺'
    });
    const thread2 = chatCreated.threads.find((item) => item.title === '线代冲刺')!;
    await harness.api.selectChatPreset({
      mode: 'exam',
      workspaceId: workspace2.id,
      threadId: thread2.id,
      presetId: 'builtin-math'
    });
    await harness.api.createWorkspace({ mode: 'exploration', name: '探索工作区' });
    await harness.api.setActiveMode({ mode: 'exploration' });

    const user = userEvent.setup();
    const main = await renderHome();
    await user.click(within(main).getByRole('button', { name: /数学/ }));

    expect(
      await screen.findByRole('heading', { level: 1, name: '第二备考工作区' })
    ).toBeInTheDocument();
    expect(await screen.findByRole('heading', { level: 2, name: '线代冲刺' })).toBeInTheDocument();
    await waitFor(async () => expect(await selectedPresetId()).toBe('builtin-math'));
    expect(window.location.hash).toBe('#/workspace');

    const snapshot = await harness.api.getSnapshot();
    expect(snapshot.settings.activeMode).toBe('exam');
    expect(snapshot.settings.selectedWorkspaceByMode.exam).toBe(workspace2.id);
    const chat = await harness.api.getChatSnapshot({ mode: 'exam', workspaceId: workspace2.id });
    expect(chat.activeThreadId).toBe(thread2.id);
  });

  it('进入预设失败时留在主页并显示可读错误，按钮恢复可用可重试', async () => {
    const failing = vi.fn(async () => {
      throw new Error('预设不存在');
    });
    window.workbench = { ...harness.api, enterHomePreset: failing };
    const user = userEvent.setup();
    const main = await renderHome();

    const mathButton = within(main).getByRole('button', { name: /数学/ });
    await user.click(mathButton);

    expect(await screen.findByRole('alert')).toHaveTextContent('预设不存在');
    expect(window.location.hash).toBe('#/home');
    expect(screen.getByRole('heading', { level: 1, name: '主页' })).toBeInTheDocument();
    expect(mathButton).toBeEnabled();
    expect(within(main).getByRole('button', { name: /快速开始/ })).toBeEnabled();
    expect(failing).toHaveBeenCalledTimes(1);

    await user.click(mathButton);
    await waitFor(() => expect(failing).toHaveBeenCalledTimes(2));
  });

  it('快速开始在没有任何对话时按默认预设创建对话并进入默认工作区', async () => {
    const user = userEvent.setup();
    const main = await renderHome();
    await user.click(within(main).getByRole('button', { name: /快速开始/ }));
    expect(await screen.findByRole('heading', { level: 1, name: '默认工作区' })).toBeInTheDocument();
    await waitFor(async () => expect(await selectedPresetId()).toBe('builtin-general'));
    const snapshot = await harness.api.getSnapshot();
    const workspaceId = snapshot.workspaces.find((item) => item.mode === 'exam')!.id;
    const chat = await harness.api.getChatSnapshot({ mode: 'exam', workspaceId });
    expect(chat.threads).toHaveLength(1);
    expect(chat.threads[0]?.presetId).toBe('builtin-general');
  });
});
