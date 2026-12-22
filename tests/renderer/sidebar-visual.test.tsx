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
    expect(brandIcon).toHaveAttribute('focusable', 'false');
    expect(brandIcon).toHaveAttribute('viewBox', '0 0 24 24');
    expect(brandIcon).toHaveAttribute('fill', 'currentColor');
    expect(brand?.querySelectorAll('.brand-mark-star')).toHaveLength(2);
    expect(brand?.querySelectorAll('[style]')).toHaveLength(0);
    expect(brand?.querySelector('[aria-hidden="true"]')).not.toBeNull();

    // 无待办时没有假徽标；计时也不再显示常亮状态点。
    expect(sidebar.querySelector('.nav-badge')).toBeNull();
    expect(sidebar.querySelector('.nav-status-dot')).toBeNull();
    for (const decorative of sidebar.querySelectorAll('svg')) {
      expect(decorative).toHaveAttribute('aria-hidden', 'true');
      expect(decorative).toHaveAttribute('focusable', 'false');
    }

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('主导航 landmark 与全部链接可访问名称保持精确，「更多」默认展开且可切换折叠与展开', async () => {
    const user = userEvent.setup();
    const sidebar = await renderSidebar();
    const mainNav = within(sidebar).getByRole('navigation', { name: '主导航' });

    for (const name of ['主页', '待办', '计时', '资料库', '个人']) {
      expect(within(mainNav).getByRole('link', { name })).toBeInTheDocument();
    }
    expect(within(mainNav).getByRole('link', { name: '待办' })).toHaveAccessibleName('待办');
    expect(within(mainNav).getByRole('link', { name: '计时' })).toHaveAccessibleName('计时');

    const moreButton = within(mainNav).getByRole('button', { name: '更多' });
    expect(moreButton).toHaveAttribute('aria-expanded', 'true');
    const moreIcon = moreButton.querySelector('svg[data-icon="more"]');
    expect(moreIcon).not.toBeNull();
    expect(moreIcon).toHaveAttribute('aria-hidden', 'true');
    expect(moreIcon?.querySelectorAll('rect')).toHaveLength(4);

    const subItems = [
      ['学习统计', 'bar-chart'],
      ['每日灵感', 'sparkles'],
      ['预设与技巧管理', 'sliders']
    ] as const;
    for (const [name, icon] of subItems) {
      const link = within(mainNav).getByRole('link', { name });
      expect(link).toHaveAccessibleName(name);
      const svg = link.querySelector('svg');
      expect(svg).toHaveAttribute('data-icon', icon);
      expect(svg).toHaveAttribute('aria-hidden', 'true');
      expect(svg).toHaveAttribute('focusable', 'false');
    }

    await user.click(moreButton);
    expect(within(mainNav).getByRole('button', { name: '更多' })).toHaveAttribute('aria-expanded', 'false');
    for (const [name] of subItems) {
      expect(within(mainNav).queryByRole('link', { name })).not.toBeInTheDocument();
    }

    await user.click(moreButton);
    expect(within(mainNav).getByRole('button', { name: '更多' })).toHaveAttribute('aria-expanded', 'true');
    for (const [name] of subItems) {
      expect(within(mainNav).getByRole('link', { name })).toBeInTheDocument();
    }

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('待办徽标展示今天未完成待办数量、aria-hidden 且随新增与勾选实时更新', async () => {
    const user = userEvent.setup();
    await harness.api.createTodo({ title: '已存在待办' });
    await harness.api.createTodo({ title: '已完成待办' });
    const created = await harness.api.getTodos();
    const completedTodo = created.items.find((item) => item.title === '已完成待办');
    expect(completedTodo).toBeDefined();
    await harness.api.setTodoCompleted({ id: completedTodo?.id ?? '', completed: true });

    const sidebar = await renderSidebar();
    const todoLink = within(sidebar).getByRole('link', { name: '待办' });

    await waitFor(() => {
      expect(todoLink.querySelector('.nav-badge')).toHaveTextContent(/^1$/);
    });
    expect(todoLink.querySelector('.nav-badge')).toHaveAttribute('aria-hidden', 'true');
    expect(todoLink).toHaveAccessibleName('待办');
    expect(within(sidebar).getByRole('link', { name: '计时' }).querySelector('.nav-status-dot')).toBeNull();

    await user.click(todoLink);
    expect(await screen.findByRole('heading', { level: 1, name: '待办' })).toBeInTheDocument();
    const addInput = await screen.findByRole('textbox', { name: '新增待办' });
    await user.type(addInput, '新待办');
    await user.click(screen.getByRole('button', { name: '添加' }));
    expect(await screen.findByRole('checkbox', { name: '完成待办 新待办' })).toBeInTheDocument();

    await waitFor(() => {
      const currentLink = within(sidebar).getByRole('link', { name: '待办' });
      expect(currentLink.querySelector('.nav-badge')).toHaveTextContent(/^2$/);
      expect(currentLink).toHaveAccessibleName('待办');
    });

    await user.click(await screen.findByRole('checkbox', { name: '完成待办 已存在待办' }));
    await waitFor(() => {
      expect(
        within(sidebar).getByRole('link', { name: '待办' }).querySelector('.nav-badge')
      ).toHaveTextContent(/^1$/);
    });

    await user.click(await screen.findByRole('checkbox', { name: '完成待办 新待办' }));
    await waitFor(() => {
      expect(within(sidebar).getByRole('link', { name: '待办' }).querySelector('.nav-badge')).toBeNull();
    });
    expect(within(sidebar).getByRole('link', { name: '待办' })).toHaveAccessibleName('待办');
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
