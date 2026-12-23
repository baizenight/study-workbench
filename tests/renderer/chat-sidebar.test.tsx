// @vitest-environment jsdom
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { App } from '../../src/renderer/App';
import { createWorkbenchHarness, type WorkbenchHarness } from '../helpers/workbench-harness';
import { createWindowControlsStub } from '../helpers/window-controls-stub';
import { pathExists } from '../helpers/temp-dir';

async function renderApp(): Promise<ReturnType<typeof render>> {
  const view = render(<App />);
  await screen.findByRole('heading', { level: 1, name: '主页' });
  return view;
}

async function examScope(
  harness: WorkbenchHarness
): Promise<{ mode: 'exam'; workspaceId: string }> {
  const snapshot = await harness.api.getSnapshot();
  const workspace = snapshot.workspaces.find((item) => item.mode === 'exam');
  expect(workspace).toBeDefined();
  return { mode: 'exam', workspaceId: workspace?.id ?? '' };
}

describe('侧边栏对话线程', () => {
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
    document.documentElement.dataset.windowMaximized = '';
    await harness.dispose();
  });

  it('点击新建对话会创建并激活真实线程，同时进入当前工作区页面', async () => {
    const user = userEvent.setup();
    await renderApp();
    const sidebar = screen.getByRole('complementary', { name: '侧边栏' });
    const scope = await examScope(harness);

    expect(within(sidebar).getByText('暂无对话线程')).toBeInTheDocument();
    expect(within(sidebar).queryByRole('list', { name: '对话线程列表' })).not.toBeInTheDocument();

    await user.click(within(sidebar).getByRole('button', { name: '新建对话' }));

    const threadButton = await within(sidebar).findByRole('button', { name: '新对话' });
    expect(threadButton).toHaveAttribute('aria-current', 'true');
    expect(within(sidebar).getByRole('list', { name: '对话线程列表' })).toBeInTheDocument();
    expect(within(sidebar).queryByText('暂无对话线程')).not.toBeInTheDocument();
    expect(window.location.hash).toBe('#/workspace');

    const chatSnapshot = await harness.api.getChatSnapshot(scope);
    expect(chatSnapshot.threads).toHaveLength(1);
    expect(chatSnapshot.threads[0]?.title).toBe('新对话');
    expect(chatSnapshot.activeThreadId).toBe(chatSnapshot.threads[0]?.id);
  });

  it('再次新建会得到第二个线程，点击旧线程可切换激活并返回工作区页面', async () => {
    const user = userEvent.setup();
    await renderApp();
    const sidebar = screen.getByRole('complementary', { name: '侧边栏' });
    const scope = await examScope(harness);

    await user.click(within(sidebar).getByRole('button', { name: '新建对话' }));
    await within(sidebar).findByRole('button', { name: '新对话' });
    const firstSnapshot = await harness.api.getChatSnapshot(scope);
    expect(firstSnapshot.threads).toHaveLength(1);
    const firstId = firstSnapshot.threads[0]?.id;

    await user.click(within(sidebar).getByRole('button', { name: '新建对话' }));
    await waitFor(() => {
      expect(within(sidebar).getAllByRole('button', { name: '新对话' })).toHaveLength(2);
    });
    const secondSnapshot = await harness.api.getChatSnapshot(scope);
    expect(secondSnapshot.threads).toHaveLength(2);
    const secondId = secondSnapshot.threads[1]?.id;
    expect(secondSnapshot.activeThreadId).toBe(secondId);

    const createdButtons = within(sidebar).getAllByRole('button', { name: '新对话' });
    expect(createdButtons[0]).not.toHaveAttribute('aria-current');
    expect(createdButtons[1]).toHaveAttribute('aria-current', 'true');

    await user.click(within(sidebar).getByRole('link', { name: '待办' }));
    expect(await screen.findByRole('heading', { level: 1, name: '待办' })).toBeInTheDocument();

    await user.click(within(sidebar).getAllByRole('button', { name: '新对话' })[0]!);
    await waitFor(async () => {
      const next = await harness.api.getChatSnapshot(scope);
      expect(next.activeThreadId).toBe(firstId);
    });
    expect(window.location.hash).toBe('#/workspace');
    await waitFor(() => {
      const buttons = within(sidebar).getAllByRole('button', { name: '新对话' });
      expect(buttons[0]).toHaveAttribute('aria-current', 'true');
      expect(buttons[1]).not.toHaveAttribute('aria-current');
    });
  });

  it('通过重命名按钮内联重命名线程并持久化，空标题提示错误且保留编辑表单', async () => {
    const user = userEvent.setup();
    await renderApp();
    const sidebar = screen.getByRole('complementary', { name: '侧边栏' });
    const scope = await examScope(harness);

    await user.click(within(sidebar).getByRole('button', { name: '新建对话' }));
    await within(sidebar).findByRole('button', { name: '新对话' });

    await user.click(within(sidebar).getByRole('button', { name: '重命名对话线程 新对话' }));
    const input = within(sidebar).getByRole('textbox', { name: '重命名对话线程' });
    expect(input).toHaveValue('新对话');

    await user.clear(input);
    await user.type(input, '   ');
    await user.click(within(sidebar).getByRole('button', { name: '保存' }));
    expect(await within(sidebar).findByRole('alert')).toHaveTextContent('对话标题不能为空');
    expect(within(sidebar).getByRole('textbox', { name: '重命名对话线程' })).toBeInTheDocument();
    expect((await harness.api.getChatSnapshot(scope)).threads[0]?.title).toBe('新对话');

    await user.clear(input);
    await user.type(input, '导数复习');
    await user.click(within(sidebar).getByRole('button', { name: '保存' }));

    expect(await within(sidebar).findByRole('button', { name: '导数复习' })).toBeInTheDocument();
    expect(within(sidebar).queryByRole('textbox', { name: '重命名对话线程' })).not.toBeInTheDocument();
    expect(within(sidebar).queryByRole('button', { name: '新对话' })).not.toBeInTheDocument();
    const renamed = await harness.api.getChatSnapshot(scope);
    expect(renamed.threads).toHaveLength(1);
    expect(renamed.threads[0]?.title).toBe('导数复习');
  });

  it('删除线程后从列表和快照中移除并恢复空态', async () => {
    const user = userEvent.setup();
    await renderApp();
    const sidebar = screen.getByRole('complementary', { name: '侧边栏' });
    const scope = await examScope(harness);

    await user.click(within(sidebar).getByRole('button', { name: '新建对话' }));
    await within(sidebar).findByRole('button', { name: '新对话' });

    await user.click(within(sidebar).getByRole('button', { name: '删除对话线程 新对话' }));

    expect(await within(sidebar).findByText('暂无对话线程')).toBeInTheDocument();
    expect(within(sidebar).queryByRole('button', { name: '新对话' })).not.toBeInTheDocument();
    expect(within(sidebar).queryByRole('alert')).not.toBeInTheDocument();
    const snapshot = await harness.api.getChatSnapshot(scope);
    expect(snapshot.threads).toHaveLength(0);
    expect(snapshot.activeThreadId).toBeNull();
  });

  it('线程在应用重启后仍保留在侧边栏中', async () => {
    const user = userEvent.setup();
    const view = await renderApp();
    const sidebar = screen.getByRole('complementary', { name: '侧边栏' });

    await user.click(within(sidebar).getByRole('button', { name: '新建对话' }));
    await within(sidebar).findByRole('button', { name: '新对话' });
    await user.click(within(sidebar).getByRole('button', { name: '重命名对话线程 新对话' }));
    const input = within(sidebar).getByRole('textbox', { name: '重命名对话线程' });
    await user.clear(input);
    await user.type(input, '持久线程');
    await user.click(within(sidebar).getByRole('button', { name: '保存' }));
    expect(await within(sidebar).findByRole('button', { name: '持久线程' })).toBeInTheDocument();

    view.unmount();
    await harness.restart();
    window.location.hash = '';
    await renderApp();

    const restartedSidebar = screen.getByRole('complementary', { name: '侧边栏' });
    expect(await within(restartedSidebar).findByRole('button', { name: '持久线程' })).toBeInTheDocument();
    expect(within(restartedSidebar).queryByText('暂无对话线程')).not.toBeInTheDocument();
  });

  it('对话线程按工作区隔离，切换工作区互不可见', async () => {
    const user = userEvent.setup();
    await renderApp();
    const sidebar = screen.getByRole('complementary', { name: '侧边栏' });
    const scopeA = await examScope(harness);

    await user.click(within(sidebar).getByRole('button', { name: '新建对话' }));
    await within(sidebar).findByRole('button', { name: '新对话' });

    await user.click(within(sidebar).getByRole('button', { name: '新建工作区' }));
    await user.type(within(sidebar).getByRole('textbox', { name: '新建工作区名称' }), '工作区B');
    await user.click(within(sidebar).getByRole('button', { name: '创建' }));
    expect(await screen.findByRole('heading', { level: 1, name: '工作区B' })).toBeInTheDocument();

    const snapshot = await harness.api.getSnapshot();
    const workspaceB = snapshot.workspaces.find((item) => item.name === '工作区B');
    expect(workspaceB).toBeDefined();
    const scopeB = { mode: 'exam' as const, workspaceId: workspaceB?.id ?? '' };

    expect(within(sidebar).getByText('暂无对话线程')).toBeInTheDocument();
    expect(within(sidebar).queryByRole('button', { name: '新对话' })).not.toBeInTheDocument();

    await user.click(within(sidebar).getByRole('button', { name: '新建对话' }));
    await within(sidebar).findByRole('button', { name: '新对话' });
    await user.click(within(sidebar).getByRole('button', { name: '重命名对话线程 新对话' }));
    const input = within(sidebar).getByRole('textbox', { name: '重命名对话线程' });
    await user.clear(input);
    await user.type(input, 'B线程');
    await user.click(within(sidebar).getByRole('button', { name: '保存' }));
    expect(await within(sidebar).findByRole('button', { name: 'B线程' })).toBeInTheDocument();

    await user.click(within(sidebar).getByRole('button', { name: '默认工作区' }));
    expect(await screen.findByRole('heading', { level: 1, name: '默认工作区' })).toBeInTheDocument();
    expect(await within(sidebar).findByRole('button', { name: '新对话' })).toBeInTheDocument();
    expect(within(sidebar).queryByRole('button', { name: 'B线程' })).not.toBeInTheDocument();

    expect((await harness.api.getChatSnapshot(scopeA)).threads.map((thread) => thread.title)).toEqual([
      '新对话'
    ]);
    expect((await harness.api.getChatSnapshot(scopeB)).threads.map((thread) => thread.title)).toEqual([
      'B线程'
    ]);
  });

  it('探索模式不显示备考线程，新建对话只进入工作区占位且不创建线程数据', async () => {
    const user = userEvent.setup();
    await renderApp();
    const sidebar = screen.getByRole('complementary', { name: '侧边栏' });
    const modeSelect = within(sidebar).getByRole('combobox', { name: '切换模式' });

    await user.click(within(sidebar).getByRole('button', { name: '新建对话' }));
    await within(sidebar).findByRole('button', { name: '新对话' });
    await user.click(within(sidebar).getByRole('button', { name: '重命名对话线程 新对话' }));
    const input = within(sidebar).getByRole('textbox', { name: '重命名对话线程' });
    await user.clear(input);
    await user.type(input, '备考线程');
    await user.click(within(sidebar).getByRole('button', { name: '保存' }));
    expect(await within(sidebar).findByRole('button', { name: '备考线程' })).toBeInTheDocument();

    await user.selectOptions(modeSelect, 'exploration');
    await waitFor(() => expect(modeSelect).toHaveValue('exploration'));
    expect(await screen.findByRole('heading', { level: 1, name: '工作区' })).toBeInTheDocument();

    await user.click(within(sidebar).getByRole('button', { name: '新建工作区' }));
    await user.type(within(sidebar).getByRole('textbox', { name: '新建工作区名称' }), '探索笔记');
    await user.click(within(sidebar).getByRole('button', { name: '创建' }));
    expect(await screen.findByRole('heading', { level: 1, name: '探索笔记' })).toBeInTheDocument();
    expect(screen.getByText('探索模式 · 即将上线')).toBeInTheDocument();
    expect(within(sidebar).getByText('暂无对话线程')).toBeInTheDocument();
    expect(within(sidebar).queryByRole('button', { name: '备考线程' })).not.toBeInTheDocument();

    await user.click(within(sidebar).getByRole('link', { name: '待办' }));
    expect(await screen.findByRole('heading', { level: 1, name: '待办' })).toBeInTheDocument();
    await user.click(within(sidebar).getByRole('button', { name: '新建对话' }));
    expect(await screen.findByRole('heading', { level: 1, name: '探索笔记' })).toBeInTheDocument();
    expect(window.location.hash).toBe('#/workspace');
    expect(within(sidebar).queryByRole('alert')).not.toBeInTheDocument();

    const snapshot = await harness.api.getSnapshot();
    const explorationWorkspace = snapshot.workspaces.find((item) => item.mode === 'exploration');
    expect(explorationWorkspace).toBeDefined();
    const threadsFile = path.join(
      harness.dataRoot,
      'workspaces',
      'exploration',
      explorationWorkspace?.id ?? '',
      'threads',
      'threads.json'
    );
    if (await pathExists(threadsFile)) {
      const persisted = JSON.parse(await readFile(threadsFile, 'utf8')) as {
        threads: unknown[];
        activeThreadId?: string | null;
      };
      expect(persisted.threads).toEqual([]);
      expect(persisted.activeThreadId ?? null).toBeNull();
    }

    await user.selectOptions(modeSelect, 'exam');
    await waitFor(() => expect(modeSelect).toHaveValue('exam'));
    expect(await screen.findByRole('heading', { level: 1, name: '默认工作区' })).toBeInTheDocument();
    expect(await within(sidebar).findByRole('button', { name: '备考线程' })).toBeInTheDocument();
  });
});
