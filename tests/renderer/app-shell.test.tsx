// @vitest-environment jsdom
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { App } from '../../src/renderer/App';
import { createWorkbenchHarness, type WorkbenchHarness } from '../helpers/workbench-harness';
import { createWindowControlsStub } from '../helpers/window-controls-stub';

describe('应用骨架与页面路由', () => {
  let harness: WorkbenchHarness;

  beforeEach(async () => {
    harness = await createWorkbenchHarness();
    window.workbench = harness.api;
    window.windowControls = createWindowControlsStub().api;
    window.location.hash = '';
  });

  afterEach(async () => {
    window.location.hash = '';
    Reflect.deleteProperty(window, 'workbench');
    Reflect.deleteProperty(window, 'windowControls');
    document.documentElement.dataset.windowMaximized = '';
    await harness.dispose();
  });

  it('启动后直达主页占位，不出现引导弹窗或通知', async () => {
    render(<App />);

    expect(await screen.findByRole('heading', { level: 1, name: '主页' })).toBeInTheDocument();
    expect(screen.getByText('你好，今天想学什么？')).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(window.location.hash).toBe('#/home');
  });

  it('左侧边栏包含全部入口，点击可切换到对应占位页面', async () => {
    const user = userEvent.setup();
    render(<App />);
    await screen.findByRole('heading', { level: 1, name: '主页' });

    const sidebar = screen.getByRole('complementary', { name: '侧边栏' });
    const mainNav = within(sidebar).getByRole('navigation', { name: '主导航' });

    expect(within(mainNav).getByRole('link', { name: '主页' })).toHaveAttribute('aria-current', 'page');
    expect(within(mainNav).getByRole('link', { name: '待办' })).toBeInTheDocument();
    expect(within(mainNav).getByRole('link', { name: '计时' })).toBeInTheDocument();
    const moreButton = within(mainNav).getByRole('button', { name: '更多' });
    expect(moreButton).toHaveAttribute('aria-expanded', 'true');
    for (const name of ['学习统计', '每日灵感', '预设与技巧管理']) {
      expect(within(mainNav).getByRole('link', { name })).toBeInTheDocument();
    }

    await user.click(moreButton);
    expect(moreButton).toHaveAttribute('aria-expanded', 'false');
    for (const name of ['学习统计', '每日灵感', '预设与技巧管理']) {
      expect(within(mainNav).queryByRole('link', { name })).not.toBeInTheDocument();
    }

    await user.click(moreButton);
    expect(moreButton).toHaveAttribute('aria-expanded', 'true');
    for (const name of ['学习统计', '每日灵感', '预设与技巧管理']) {
      expect(within(mainNav).getByRole('link', { name })).toBeInTheDocument();
    }
    const routes: Array<[string, string]> = [
      ['待办', '待办'],
      ['计时', '计时'],
      ['学习统计', '学习统计'],
      ['每日灵感', '每日灵感'],
      ['预设与技巧管理', '预设与技巧管理'],
      ['资料库', '资料库'],
      ['个人', '个人']
    ];

    for (const [navigationName, heading] of routes) {
      await user.click(within(mainNav).getByRole('link', { name: navigationName }));
      expect(await screen.findByRole('heading', { level: 1, name: heading })).toBeInTheDocument();
      expect(within(mainNav).getByRole('link', { name: navigationName })).toHaveAttribute('aria-current', 'page');
    }

    await user.click(within(mainNav).getByRole('link', { name: '主页' }));
    expect(await screen.findByRole('heading', { level: 1, name: '主页' })).toBeInTheDocument();
  });

  it('左侧边栏显示工作区块的标题、模式切换、新建工作区、工作区列表与对话线程空态', async () => {
    const user = userEvent.setup();
    render(<App />);
    await screen.findByRole('heading', { level: 1, name: '主页' });

    const sidebar = screen.getByRole('complementary', { name: '侧边栏' });
    expect(within(sidebar).getByText('工作区')).toBeInTheDocument();
    expect(within(sidebar).getByRole('combobox', { name: '切换模式' })).toHaveValue('exam');
    expect(within(sidebar).getByRole('button', { name: '新建工作区' })).toBeInTheDocument();

    const workspaceButton = within(sidebar).getByRole('button', { name: '默认工作区' });
    expect(workspaceButton).toBeInTheDocument();

    expect(within(sidebar).getByRole('button', { name: '新建对话' })).toBeInTheDocument();
    expect(within(sidebar).getByText('暂无对话线程')).toBeInTheDocument();

    await user.click(within(sidebar).getByRole('button', { name: /收起对话线程/ }));
    expect(within(sidebar).queryByRole('button', { name: '新建对话' })).not.toBeInTheDocument();

    await user.click(within(sidebar).getByRole('button', { name: /展开对话线程/ }));
    expect(within(sidebar).getByRole('button', { name: '新建对话' })).toBeInTheDocument();

    await user.click(within(sidebar).getByRole('button', { name: '默认工作区' }));
    expect(await screen.findByRole('heading', { level: 1, name: '默认工作区' })).toBeInTheDocument();
    expect(await screen.findByRole('textbox', { name: '输入消息' })).toBeInTheDocument();
  });
});
