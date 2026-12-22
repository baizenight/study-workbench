// @vitest-environment jsdom
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { App } from '../../src/renderer/App';
import { createWorkbenchHarness, type WorkbenchHarness } from '../helpers/workbench-harness';
import { createWindowControlsStub } from '../helpers/window-controls-stub';

describe('侧边栏视觉结构', () => {
  let harness: WorkbenchHarness;

  beforeEach(async () => {
    harness = await createWorkbenchHarness();
    window.workbench = harness.api;
    window.windowControls = createWindowControlsStub().api;
    window.location.hash = '';
    document.documentElement.dataset.theme = 'dark';
  });

  afterEach(async () => {
    window.location.hash = '';
    Reflect.deleteProperty(window, 'workbench');
    Reflect.deleteProperty(window, 'windowControls');
    delete document.documentElement.dataset.windowMaximized;
    await harness.dispose();
  });

  async function renderSidebar(): Promise<HTMLElement> {
    render(<App />);
    await screen.findByRole('heading', { level: 1, name: '主页' });
    return screen.getByRole('complementary', { name: '侧边栏' });
  }

  it('展示品牌头、分组标签与装饰性品牌图标，且「工作区」文本唯一', async () => {
    const sidebar = await renderSidebar();

    expect(within(sidebar).getByText('学习工作台')).toBeInTheDocument();
    expect(within(sidebar).getByText('v1.0 · 本地优先')).toBeInTheDocument();
    expect(within(sidebar).getByText('快速工具')).toBeInTheDocument();
    expect(within(sidebar).getByText('工作区')).toBeInTheDocument();

    const brand = sidebar.querySelector('.sidebar-brand');
    expect(brand).not.toBeNull();
    const brandIcon = brand?.querySelector('svg');
    expect(brandIcon).not.toBeNull();
    expect(brandIcon).toHaveAttribute('aria-hidden', 'true');
    expect(brand?.querySelector('[aria-hidden="true"]')).not.toBeNull();

    for (const decorative of sidebar.querySelectorAll('.nav-badge, .nav-status-dot')) {
      expect(decorative).toHaveAttribute('aria-hidden', 'true');
    }

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('主导航 landmark 与全部链接可访问名称保持精确，点击「更多」后子项可见', async () => {
    const user = userEvent.setup();
    const sidebar = await renderSidebar();
    const mainNav = within(sidebar).getByRole('navigation', { name: '主导航' });

    for (const name of ['主页', '待办', '计时', '资料库', '个人']) {
      expect(within(mainNav).getByRole('link', { name })).toBeInTheDocument();
    }
    expect(within(mainNav).getByRole('link', { name: '待办' })).toHaveAccessibleName('待办');
    expect(within(mainNav).getByRole('link', { name: '计时' })).toHaveAccessibleName('计时');

    const moreButton = within(mainNav).getByRole('button', { name: '更多' });
    expect(moreButton).toHaveAttribute('aria-expanded', 'false');
    expect(within(mainNav).queryByRole('link', { name: '学习统计' })).not.toBeInTheDocument();

    await user.click(moreButton);

    expect(within(mainNav).getByRole('button', { name: '更多' })).toHaveAttribute('aria-expanded', 'true');
    for (const name of ['学习统计', '每日灵感', '预设与技巧管理']) {
      expect(within(mainNav).getByRole('link', { name })).toBeInTheDocument();
    }

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('保留模式切换、新建工作区与主题切换按钮，点击主题按钮后名称随主题变化', async () => {
    const user = userEvent.setup();
    const sidebar = await renderSidebar();

    expect(within(sidebar).getByRole('combobox', { name: '切换模式' })).toHaveValue('exam');
    expect(within(sidebar).getByRole('button', { name: '新建工作区' })).toBeInTheDocument();

    expect(document.documentElement.dataset.theme).toBe('dark');
    const lightToggle = within(sidebar).getByRole('button', { name: '切换到浅色主题' });
    await user.click(lightToggle);

    await waitFor(() => expect(document.documentElement.dataset.theme).toBe('light'));
    expect(within(sidebar).getByRole('button', { name: '切换到深色主题' })).toBeInTheDocument();
    expect(within(sidebar).queryByRole('button', { name: '切换到浅色主题' })).not.toBeInTheDocument();

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });
});
