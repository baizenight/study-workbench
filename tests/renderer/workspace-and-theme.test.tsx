// @vitest-environment jsdom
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

describe('工作区交互、模式隔离与主题', () => {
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

  it('新建工作区后自动选中并进入备考工作区对话界面', async () => {
    const user = userEvent.setup();
    await renderApp();
    const sidebar = screen.getByRole('complementary', { name: '侧边栏' });

    await user.click(within(sidebar).getByRole('button', { name: '新建工作区' }));
    const input = within(sidebar).getByRole('textbox', { name: '新建工作区名称' });
    await user.type(input, '高数冲刺');
    await user.click(within(sidebar).getByRole('button', { name: '创建' }));

    expect(await screen.findByRole('heading', { level: 1, name: '高数冲刺' })).toBeInTheDocument();
    expect(within(sidebar).getByRole('button', { name: '高数冲刺' })).toBeInTheDocument();
    expect(within(sidebar).queryByRole('textbox', { name: '新建工作区名称' })).not.toBeInTheDocument();
    expect(await screen.findByRole('textbox', { name: '输入消息' })).toBeInTheDocument();
    expect(window.location.hash).toBe('#/workspace');

    const snapshot = await harness.api.getSnapshot();
    const created = snapshot.workspaces.find((workspace) => workspace.name === '高数冲刺');
    expect(created?.mode).toBe('exam');
    expect(snapshot.settings.selectedWorkspaceByMode.exam).toBe(created?.id);
    expect(
      await pathExists(path.join(harness.dataRoot, 'workspaces', 'exam', created?.id ?? '', 'workspace.json'))
    ).toBe(true);
  });

  it('新建空名或纯空格名称时展示错误且不创建工作区，可取消', async () => {
    const user = userEvent.setup();
    await renderApp();
    const sidebar = screen.getByRole('complementary', { name: '侧边栏' });

    await user.click(within(sidebar).getByRole('button', { name: '新建工作区' }));
    const input = within(sidebar).getByRole('textbox', { name: '新建工作区名称' });
    await user.type(input, '   ');
    await user.click(within(sidebar).getByRole('button', { name: '创建' }));

    expect(await within(sidebar).findByRole('alert')).toHaveTextContent('工作区名称不能为空');
    const snapshot = await harness.api.getSnapshot();
    expect(snapshot.workspaces.filter((workspace) => workspace.mode === 'exam')).toHaveLength(1);

    await user.click(within(sidebar).getByRole('button', { name: '取消' }));
    expect(within(sidebar).queryByRole('textbox', { name: '新建工作区名称' })).not.toBeInTheDocument();
    expect(within(sidebar).queryByRole('alert')).not.toBeInTheDocument();
  });

  it('内联重命名工作区，重启后名称仍在且目录 id 不变', async () => {
    const user = userEvent.setup();
    const view = await renderApp();
    const sidebar = screen.getByRole('complementary', { name: '侧边栏' });

    const before = await harness.api.getSnapshot();
    const original = before.workspaces.find((workspace) => workspace.mode === 'exam');
    expect(original).toBeDefined();

    await user.click(within(sidebar).getByRole('button', { name: '重命名工作区 默认工作区' }));
    const input = within(sidebar).getByRole('textbox', { name: '重命名工作区' });
    expect(input).toHaveValue('默认工作区');
    await user.clear(input);
    await user.type(input, '英语阅读');
    await user.click(within(sidebar).getByRole('button', { name: '保存' }));

    expect(await within(sidebar).findByRole('button', { name: '英语阅读' })).toBeInTheDocument();
    expect(within(sidebar).queryByRole('button', { name: '默认工作区' })).not.toBeInTheDocument();

    const afterRename = await harness.api.getSnapshot();
    const renamed = afterRename.workspaces.find((workspace) => workspace.id === original?.id);
    expect(renamed?.name).toBe('英语阅读');
    expect(renamed?.id).toBe(original?.id);

    view.unmount();
    await harness.restart();
    window.location.hash = '';
    await renderApp();

    const restartedSidebar = screen.getByRole('complementary', { name: '侧边栏' });
    expect(within(restartedSidebar).getByRole('button', { name: '英语阅读' })).toBeInTheDocument();
    expect(within(restartedSidebar).queryByRole('button', { name: '默认工作区' })).not.toBeInTheDocument();
    expect(
      await pathExists(path.join(harness.dataRoot, 'workspaces', 'exam', original?.id ?? '', 'workspace.json'))
    ).toBe(true);
  });

  it('重命名非法名称时展示原因并保留编辑，取消后恢复原名称', async () => {
    const user = userEvent.setup();
    await renderApp();
    const sidebar = screen.getByRole('complementary', { name: '侧边栏' });

    await user.click(within(sidebar).getByRole('button', { name: '重命名工作区 默认工作区' }));
    const input = within(sidebar).getByRole('textbox', { name: '重命名工作区' });
    await user.clear(input);
    await user.type(input, '   ');
    await user.click(within(sidebar).getByRole('button', { name: '保存' }));

    expect(await within(sidebar).findByRole('alert')).toHaveTextContent('工作区名称不能为空');
    expect(within(sidebar).getByRole('textbox', { name: '重命名工作区' })).toBeInTheDocument();
    expect((await harness.api.getSnapshot()).workspaces.find((workspace) => workspace.mode === 'exam')?.name).toBe(
      '默认工作区'
    );

    await user.click(within(sidebar).getByRole('button', { name: '取消' }));
    expect(within(sidebar).queryByRole('textbox', { name: '重命名工作区' })).not.toBeInTheDocument();
    expect(within(sidebar).getByRole('button', { name: '默认工作区' })).toBeInTheDocument();
  });

  it('删除工作区前需要确认，取消/关闭不删除，确认后从列表消失并回到仍有工作区的界面', async () => {
    const user = userEvent.setup();
    await renderApp();
    const sidebar = screen.getByRole('complementary', { name: '侧边栏' });

    await user.click(within(sidebar).getByRole('button', { name: '新建工作区' }));
    await user.type(within(sidebar).getByRole('textbox', { name: '新建工作区名称' }), '临时工作区');
    await user.click(within(sidebar).getByRole('button', { name: '创建' }));
    await screen.findByRole('heading', { level: 1, name: '临时工作区' });

    await user.click(within(sidebar).getByRole('button', { name: '删除工作区 临时工作区' }));
    const dialog = await screen.findByRole('dialog', { name: '删除工作区' });
    expect(within(dialog).getByText(/临时工作区/)).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: '取消' })).toHaveFocus();

    await user.click(within(dialog).getByRole('button', { name: '取消' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(within(sidebar).getByRole('button', { name: '临时工作区' })).toBeInTheDocument();

    await user.click(within(sidebar).getByRole('button', { name: '删除工作区 临时工作区' }));
    await screen.findByRole('dialog', { name: '删除工作区' });
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(within(sidebar).getByRole('button', { name: '临时工作区' })).toBeInTheDocument();

    await user.click(within(sidebar).getByRole('button', { name: '删除工作区 临时工作区' }));
    const confirmDialog = await screen.findByRole('dialog', { name: '删除工作区' });
    await user.click(within(confirmDialog).getByRole('button', { name: '删除' }));

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(within(sidebar).queryByRole('button', { name: '临时工作区' })).not.toBeInTheDocument();
    expect(await screen.findByRole('heading', { level: 1, name: '默认工作区' })).toBeInTheDocument();
    expect(await screen.findByRole('textbox', { name: '输入消息' })).toBeInTheDocument();
  });

  it('删除最后一个备考工作区后自动重建「默认工作区」', async () => {
    const user = userEvent.setup();
    const before = await harness.api.getSnapshot();
    const original = before.workspaces.find((workspace) => workspace.mode === 'exam');
    await renderApp();
    const sidebar = screen.getByRole('complementary', { name: '侧边栏' });

    await user.click(within(sidebar).getByRole('button', { name: '删除工作区 默认工作区' }));
    const dialog = await screen.findByRole('dialog', { name: '删除工作区' });
    await user.click(within(dialog).getByRole('button', { name: '删除' }));

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await waitFor(() => expect(within(sidebar).getByRole('button', { name: '默认工作区' })).toBeInTheDocument());

    const after = await harness.api.getSnapshot();
    const examWorkspaces = after.workspaces.filter((workspace) => workspace.mode === 'exam');
    expect(examWorkspaces).toHaveLength(1);
    expect(examWorkspaces[0]?.name).toBe('默认工作区');
    expect(examWorkspaces[0]?.id).not.toBe(original?.id);
  });

  it('两种模式的工作区列表互不可见，探索模式展示占位与空态，全局页面保持当前页面', async () => {
    const user = userEvent.setup();
    await renderApp();
    const sidebar = screen.getByRole('complementary', { name: '侧边栏' });
    const modeSelect = within(sidebar).getByRole('combobox', { name: '切换模式' });

    await user.click(within(sidebar).getByRole('button', { name: '默认工作区' }));
    expect(await screen.findByRole('heading', { level: 1, name: '默认工作区' })).toBeInTheDocument();

    await user.selectOptions(modeSelect, 'exploration');
    await waitFor(() => expect(modeSelect).toHaveValue('exploration'));
    expect(await screen.findByRole('heading', { level: 1, name: '工作区' })).toBeInTheDocument();
    expect(screen.getByText('探索模式暂无工作区')).toBeInTheDocument();
    expect(within(sidebar).queryByRole('button', { name: '默认工作区' })).not.toBeInTheDocument();
    expect(within(sidebar).getByText('暂无工作区')).toBeInTheDocument();

    await user.click(within(sidebar).getByRole('link', { name: '待办' }));
    expect(await screen.findByRole('heading', { level: 1, name: '待办' })).toBeInTheDocument();

    const moreButton = within(sidebar).getByRole('button', { name: '更多' });
    if (moreButton.getAttribute('aria-expanded') === 'false') {
      await user.click(moreButton);
    }
    await user.click(within(sidebar).getByRole('link', { name: '学习统计' }));
    expect(await screen.findByRole('heading', { level: 1, name: '学习统计' })).toBeInTheDocument();
    expect(modeSelect).toHaveValue('exploration');

    await user.click(within(sidebar).getByRole('button', { name: '新建工作区' }));
    await user.type(within(sidebar).getByRole('textbox', { name: '新建工作区名称' }), '探索笔记');
    await user.click(within(sidebar).getByRole('button', { name: '创建' }));

    expect(await screen.findByRole('heading', { level: 1, name: '探索笔记' })).toBeInTheDocument();
    expect(screen.getByText('探索模式 · 即将上线')).toBeInTheDocument();
    expect(within(sidebar).getByRole('button', { name: '探索笔记' })).toBeInTheDocument();
    expect(within(sidebar).queryByRole('button', { name: '默认工作区' })).not.toBeInTheDocument();

    await user.selectOptions(modeSelect, 'exam');
    await waitFor(() => expect(modeSelect).toHaveValue('exam'));
    expect(within(sidebar).getByRole('button', { name: '默认工作区' })).toBeInTheDocument();
    expect(within(sidebar).queryByRole('button', { name: '探索笔记' })).not.toBeInTheDocument();
    expect(await screen.findByRole('heading', { level: 1, name: '默认工作区' })).toBeInTheDocument();
    expect(await screen.findByRole('textbox', { name: '输入消息' })).toBeInTheDocument();
  });

  it('探索模式可新建、切换、重命名、删除工作区，且不影响备考工作区与对话线程', async () => {
    const user = userEvent.setup();
    await renderApp();
    const sidebar = screen.getByRole('complementary', { name: '侧边栏' });
    const modeSelect = within(sidebar).getByRole('combobox', { name: '切换模式' });

    await user.click(within(sidebar).getByRole('button', { name: '默认工作区' }));
    expect(await screen.findByRole('heading', { level: 1, name: '默认工作区' })).toBeInTheDocument();
    const before = await harness.api.getSnapshot();
    const originalExam = before.workspaces.find((workspace) => workspace.mode === 'exam');
    expect(originalExam).toBeDefined();

    await user.click(within(sidebar).getByRole('button', { name: '新建对话' }));
    expect(await within(sidebar).findByRole('button', { name: '新对话' })).toBeInTheDocument();

    await user.selectOptions(modeSelect, 'exploration');
    await waitFor(() => expect(modeSelect).toHaveValue('exploration'));
    expect(await screen.findByRole('heading', { level: 1, name: '工作区' })).toBeInTheDocument();

    await user.click(within(sidebar).getByRole('button', { name: '新建工作区' }));
    await user.type(within(sidebar).getByRole('textbox', { name: '新建工作区名称' }), '探索一');
    await user.click(within(sidebar).getByRole('button', { name: '创建' }));
    expect(await screen.findByRole('heading', { level: 1, name: '探索一' })).toBeInTheDocument();

    await user.click(within(sidebar).getByRole('button', { name: '新建工作区' }));
    await user.type(within(sidebar).getByRole('textbox', { name: '新建工作区名称' }), '探索二');
    await user.click(within(sidebar).getByRole('button', { name: '创建' }));
    expect(await screen.findByRole('heading', { level: 1, name: '探索二' })).toBeInTheDocument();
    expect(within(sidebar).getByRole('button', { name: '探索一' })).toBeInTheDocument();
    expect(within(sidebar).getByRole('button', { name: '探索二' })).toBeInTheDocument();

    await user.click(within(sidebar).getByRole('button', { name: '探索一' }));
    expect(await screen.findByRole('heading', { level: 1, name: '探索一' })).toBeInTheDocument();
    await user.click(within(sidebar).getByRole('button', { name: '重命名工作区 探索一' }));
    const renameInput = within(sidebar).getByRole('textbox', { name: '重命名工作区' });
    await user.clear(renameInput);
    await user.type(renameInput, '探索书目');
    await user.click(within(sidebar).getByRole('button', { name: '保存' }));
    expect(await screen.findByRole('heading', { level: 1, name: '探索书目' })).toBeInTheDocument();
    expect(within(sidebar).queryByRole('button', { name: '探索一' })).not.toBeInTheDocument();

    await user.click(within(sidebar).getByRole('button', { name: '删除工作区 探索二' }));
    const deleteSecond = await screen.findByRole('dialog', { name: '删除工作区' });
    await user.click(within(deleteSecond).getByRole('button', { name: '删除' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(within(sidebar).queryByRole('button', { name: '探索二' })).not.toBeInTheDocument();
    expect(await screen.findByRole('heading', { level: 1, name: '探索书目' })).toBeInTheDocument();

    await user.click(within(sidebar).getByRole('button', { name: '删除工作区 探索书目' }));
    const deleteLast = await screen.findByRole('dialog', { name: '删除工作区' });
    await user.click(within(deleteLast).getByRole('button', { name: '删除' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(await screen.findByRole('heading', { level: 1, name: '工作区' })).toBeInTheDocument();
    expect(screen.getByText('探索模式暂无工作区')).toBeInTheDocument();
    expect(within(sidebar).getByText('暂无工作区')).toBeInTheDocument();

    await user.selectOptions(modeSelect, 'exam');
    await waitFor(() => expect(modeSelect).toHaveValue('exam'));
    expect(await screen.findByRole('heading', { level: 1, name: '默认工作区' })).toBeInTheDocument();
    expect(await within(sidebar).findByRole('button', { name: '新对话' })).toBeInTheDocument();
    expect(within(sidebar).queryByRole('button', { name: '探索书目' })).not.toBeInTheDocument();

    const after = await harness.api.getSnapshot();
    const examWorkspaces = after.workspaces.filter((workspace) => workspace.mode === 'exam');
    expect(examWorkspaces.map((workspace) => ({ id: workspace.id, name: workspace.name }))).toEqual([
      { id: originalExam?.id, name: '默认工作区' }
    ]);
    expect(after.workspaces.filter((workspace) => workspace.mode === 'exploration')).toHaveLength(0);
    expect(after.settings.selectedWorkspaceByMode.exam).toBe(originalExam?.id);
    expect(await harness.api.getChatSnapshot({ mode: 'exam', workspaceId: originalExam!.id })).toMatchObject({
      mode: 'exam',
      workspaceId: originalExam!.id,
      threads: [{ title: '新对话' }]
    });
  });

  it('资料库入口打开当前工作区的资料库，探索模式无工作区时给出引导', async () => {
    const user = userEvent.setup();
    await renderApp();
    const sidebar = screen.getByRole('complementary', { name: '侧边栏' });

    await user.click(within(sidebar).getByRole('link', { name: '资料库' }));
    expect(await screen.findByRole('heading', { level: 1, name: '资料库' })).toBeInTheDocument();
    expect(screen.getByText('当前工作区：默认工作区（备考）')).toBeInTheDocument();

    await user.selectOptions(within(sidebar).getByRole('combobox', { name: '切换模式' }), 'exploration');
    await waitFor(() => expect(within(sidebar).getByRole('combobox', { name: '切换模式' })).toHaveValue('exploration'));
    expect(await screen.findByRole('heading', { level: 1, name: '资料库' })).toBeInTheDocument();
    expect(screen.getByText('请先选择或创建工作区')).toBeInTheDocument();
  });

  it('切换亮/暗主题并同步设计令牌，重启后保留模式、主题与选中工作区', async () => {
    const user = userEvent.setup();
    const view = await renderApp();
    const sidebar = screen.getByRole('complementary', { name: '侧边栏' });
    expect(document.documentElement.dataset.theme).toBe('dark');

    await user.click(within(sidebar).getByRole('button', { name: '切换到浅色主题' }));
    await waitFor(() => expect(document.documentElement.dataset.theme).toBe('light'));
    expect(within(sidebar).getByRole('button', { name: '切换到深色主题' })).toBeInTheDocument();

    await user.click(within(sidebar).getByRole('button', { name: '新建工作区' }));
    await user.type(within(sidebar).getByRole('textbox', { name: '新建工作区名称' }), '持久工作区');
    await user.click(within(sidebar).getByRole('button', { name: '创建' }));
    await screen.findByRole('heading', { level: 1, name: '持久工作区' });

    await user.selectOptions(within(sidebar).getByRole('combobox', { name: '切换模式' }), 'exploration');
    await waitFor(() => expect(within(sidebar).getByRole('combobox', { name: '切换模式' })).toHaveValue('exploration'));
    await user.click(within(sidebar).getByRole('button', { name: '新建工作区' }));
    await user.type(within(sidebar).getByRole('textbox', { name: '新建工作区名称' }), '探索持久');
    await user.click(within(sidebar).getByRole('button', { name: '创建' }));
    await screen.findByRole('heading', { level: 1, name: '探索持久' });

    const snapshot = await harness.api.getSnapshot();
    expect(snapshot.settings.theme).toBe('light');
    expect(snapshot.settings.activeMode).toBe('exploration');
    expect(snapshot.workspaces.find((workspace) => workspace.name === '持久工作区')?.mode).toBe('exam');
    expect(snapshot.workspaces.find((workspace) => workspace.name === '探索持久')?.mode).toBe('exploration');

    view.unmount();
    await harness.restart();
    window.location.hash = '';
    await renderApp();
    const restartedSidebar = screen.getByRole('complementary', { name: '侧边栏' });

    expect(document.documentElement.dataset.theme).toBe('light');
    expect(within(restartedSidebar).getByRole('combobox', { name: '切换模式' })).toHaveValue('exploration');
    expect(within(restartedSidebar).getByRole('button', { name: '探索持久' })).toBeInTheDocument();
    expect(within(restartedSidebar).queryByRole('button', { name: '持久工作区' })).not.toBeInTheDocument();

    await user.click(within(restartedSidebar).getByRole('button', { name: '探索持久' }));
    expect(await screen.findByRole('heading', { level: 1, name: '探索持久' })).toBeInTheDocument();
    expect(screen.getByText('探索模式 · 即将上线')).toBeInTheDocument();

    await user.selectOptions(within(restartedSidebar).getByRole('combobox', { name: '切换模式' }), 'exam');
    await waitFor(() =>
      expect(within(restartedSidebar).getByRole('combobox', { name: '切换模式' })).toHaveValue('exam')
    );
    expect(within(restartedSidebar).getByRole('button', { name: '持久工作区' })).toBeInTheDocument();
    expect(within(restartedSidebar).queryByRole('button', { name: '探索持久' })).not.toBeInTheDocument();
    expect(await screen.findByRole('heading', { level: 1, name: '持久工作区' })).toBeInTheDocument();

    await user.click(within(restartedSidebar).getByRole('button', { name: '切换到深色主题' }));
    await waitFor(() => expect(document.documentElement.dataset.theme).toBe('dark'));
    expect(within(restartedSidebar).getByRole('button', { name: '切换到浅色主题' })).toBeInTheDocument();
    expect((await harness.api.getSnapshot()).settings.theme).toBe('dark');
  });

  it('从待办点击新建对话会创建真实线程并进入当前工作区页面', async () => {
    const user = userEvent.setup();
    await renderApp();
    const sidebar = screen.getByRole('complementary', { name: '侧边栏' });

    await user.click(within(sidebar).getByRole('link', { name: '待办' }));
    expect(await screen.findByRole('heading', { level: 1, name: '待办' })).toBeInTheDocument();

    await user.click(within(sidebar).getByRole('button', { name: '新建对话' }));
    expect(await screen.findByRole('heading', { level: 1, name: '默认工作区' })).toBeInTheDocument();
    expect(await screen.findByRole('textbox', { name: '输入消息' })).toBeInTheDocument();
    expect(await within(sidebar).findByRole('button', { name: '新对话' })).toHaveAttribute(
      'aria-current',
      'true'
    );
    expect(window.location.hash).toBe('#/workspace');

    const snapshot = await harness.api.getSnapshot();
    const workspace = snapshot.workspaces.find((item) => item.mode === 'exam');
    expect(workspace).toBeDefined();
    const chatSnapshot = await harness.api.getChatSnapshot({
      mode: 'exam',
      workspaceId: workspace?.id ?? ''
    });
    expect(chatSnapshot.threads).toHaveLength(1);
    expect(chatSnapshot.threads[0]?.title).toBe('新对话');
    expect(chatSnapshot.activeThreadId).toBe(chatSnapshot.threads[0]?.id);
  });

  it('未知路由展示页面不存在并可返回主页', async () => {
    const user = userEvent.setup();
    window.location.hash = '#/not-a-real-page';
    render(<App />);

    expect(await screen.findByRole('heading', { level: 1, name: '页面不存在' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '返回主页' }));
    expect(await screen.findByRole('heading', { level: 1, name: '主页' })).toBeInTheDocument();
  });
});
