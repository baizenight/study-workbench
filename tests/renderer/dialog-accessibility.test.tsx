// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../src/renderer/App';
import { DeleteWorkspaceDialog } from '../../src/renderer/components/DeleteWorkspaceDialog';
import { InlineNameForm } from '../../src/renderer/components/InlineNameForm';
import type { Workspace } from '../../src/shared/domain';
import { createWorkbenchHarness, type WorkbenchHarness } from '../helpers/workbench-harness';
import { createWindowControlsStub } from '../helpers/window-controls-stub';

async function renderApp(): Promise<ReturnType<typeof render>> {
  const view = render(<App />);
  await screen.findByRole('heading', { level: 1, name: '主页' });
  return view;
}

describe('删除确认框与内联表单的可访问性', () => {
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

  it('打开删除确认框后焦点在取消按钮，Tab/Shift+Tab 在框内循环，关闭后焦点回到删除按钮', async () => {
    const user = userEvent.setup();
    await renderApp();
    const sidebar = screen.getByRole('complementary', { name: '侧边栏' });
    const deleteTrigger = within(sidebar).getByRole('button', { name: '删除工作区 默认工作区' });

    await user.click(deleteTrigger);
    const dialog = await screen.findByRole('dialog', { name: '删除工作区' });
    const cancelButton = within(dialog).getByRole('button', { name: '取消' });
    const deleteButton = within(dialog).getByRole('button', { name: '删除' });

    expect(cancelButton).toHaveFocus();

    await user.tab();
    expect(deleteButton).toHaveFocus();
    await user.tab();
    expect(cancelButton).toHaveFocus();
    await user.tab({ shift: true });
    expect(deleteButton).toHaveFocus();
    await user.tab({ shift: true });
    expect(cancelButton).toHaveFocus();

    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    await waitFor(() => expect(deleteTrigger).toHaveFocus());

    await user.click(deleteTrigger);
    await screen.findByRole('dialog', { name: '删除工作区' });
    await user.click(screen.getByRole('button', { name: '取消' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    await waitFor(() => expect(deleteTrigger).toHaveFocus());
  });

  it('点击遮罩关闭删除确认框并恢复焦点', async () => {
    const user = userEvent.setup();
    await renderApp();
    const sidebar = screen.getByRole('complementary', { name: '侧边栏' });
    const deleteTrigger = within(sidebar).getByRole('button', { name: '删除工作区 默认工作区' });

    await user.click(deleteTrigger);
    const dialog = await screen.findByRole('dialog', { name: '删除工作区' });
    const backdrop = dialog.parentElement;
    expect(backdrop).not.toBeNull();
    fireEvent.mouseDown(backdrop as HTMLElement);

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    await waitFor(() => expect(deleteTrigger).toHaveFocus());
  });

  it('删除进行中按钮禁用时 Tab 不逃出确认框，Escape 不关闭，失败后显示 role=alert', async () => {
    const user = userEvent.setup();
    const workspace: Workspace = {
      id: 'workspace-1',
      name: '测试工作区',
      mode: 'exam',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z'
    };
    const onCancel = vi.fn();
    let rejectDelete: (error: Error) => void = () => {};
    const pendingDelete = new Promise<void>((_resolve, reject) => {
      rejectDelete = reject;
    });

    render(<DeleteWorkspaceDialog workspace={workspace} onCancel={onCancel} onDelete={() => pendingDelete} />);
    const dialog = screen.getByRole('dialog', { name: '删除工作区' });
    const cancelButton = within(dialog).getByRole('button', { name: '取消' });
    const deleteButton = within(dialog).getByRole('button', { name: '删除' });
    expect(cancelButton).toHaveFocus();

    await user.click(deleteButton);
    await waitFor(() => expect(deleteButton).toBeDisabled());
    expect(cancelButton).toBeDisabled();

    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Tab' });
    expect(dialog.contains(document.activeElement)).toBe(true);
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Tab', shiftKey: true });
    expect(dialog.contains(document.activeElement)).toBe(true);

    await user.keyboard('{Escape}');
    expect(onCancel).not.toHaveBeenCalled();
    expect(screen.getByRole('dialog', { name: '删除工作区' })).toBeInTheDocument();

    rejectDelete(new Error('删除失败，请重试'));
    expect(await screen.findByRole('alert')).toHaveTextContent('删除失败，请重试');
    expect(deleteButton).toBeEnabled();
  });

  it('重命名表单焦点在保存或取消按钮时按 Escape 取消并恢复原视图', async () => {
    const user = userEvent.setup();
    await renderApp();
    const sidebar = screen.getByRole('complementary', { name: '侧边栏' });

    await user.click(within(sidebar).getByRole('button', { name: '重命名工作区 默认工作区' }));
    const input = within(sidebar).getByRole('textbox', { name: '重命名工作区' });
    expect(input).toHaveFocus();

    await user.tab();
    expect(within(sidebar).getByRole('button', { name: '保存' })).toHaveFocus();
    await user.keyboard('{Escape}');
    expect(within(sidebar).queryByRole('textbox', { name: '重命名工作区' })).not.toBeInTheDocument();
    expect(within(sidebar).getByRole('button', { name: '默认工作区' })).toBeInTheDocument();

    await user.click(within(sidebar).getByRole('button', { name: '重命名工作区 默认工作区' }));
    await within(sidebar).findByRole('textbox', { name: '重命名工作区' });
    await user.tab();
    await user.tab();
    expect(within(sidebar).getByRole('button', { name: '取消' })).toHaveFocus();
    await user.keyboard('{Escape}');
    expect(within(sidebar).queryByRole('textbox', { name: '重命名工作区' })).not.toBeInTheDocument();
    expect(within(sidebar).getByRole('button', { name: '默认工作区' })).toBeInTheDocument();
  });

  it('输入法组合输入期间按 Escape 不取消重命名，结束后按 Escape 正常取消', async () => {
    const user = userEvent.setup();
    await renderApp();
    const sidebar = screen.getByRole('complementary', { name: '侧边栏' });

    await user.click(within(sidebar).getByRole('button', { name: '重命名工作区 默认工作区' }));
    const input = within(sidebar).getByRole('textbox', { name: '重命名工作区' });
    expect(input).toHaveFocus();

    fireEvent.keyDown(input, { key: 'Escape', isComposing: true });
    expect(within(sidebar).getByRole('textbox', { name: '重命名工作区' })).toBeInTheDocument();

    await user.keyboard('{Escape}');
    expect(within(sidebar).queryByRole('textbox', { name: '重命名工作区' })).not.toBeInTheDocument();
    expect(within(sidebar).getByRole('button', { name: '默认工作区' })).toBeInTheDocument();
  });

  it('重命名仍保留校验错误、保存提交与删除确认结果', async () => {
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

    await user.clear(input);
    await user.type(input, '英语阅读');
    await user.click(within(sidebar).getByRole('button', { name: '保存' }));
    expect(await within(sidebar).findByRole('button', { name: '英语阅读' })).toBeInTheDocument();
    expect(within(sidebar).queryByRole('textbox', { name: '重命名工作区' })).not.toBeInTheDocument();

    await user.click(within(sidebar).getByRole('button', { name: '删除工作区 英语阅读' }));
    const dialog = await screen.findByRole('dialog', { name: '删除工作区' });
    await user.click(within(dialog).getByRole('button', { name: '删除' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(within(sidebar).queryByRole('button', { name: '英语阅读' })).not.toBeInTheDocument();
    await waitFor(() => expect(within(sidebar).getByRole('button', { name: '默认工作区' })).toBeInTheDocument());
  });

  it('内联表单卸载后 Escape 监听不会泄漏', () => {
    const onCancel = vi.fn();
    const { unmount } = render(
      <InlineNameForm inputLabel="测试名称" submitLabel="保存" onSubmit={async () => {}} onCancel={onCancel} />
    );
    const input = screen.getByRole('textbox', { name: '测试名称' });
    expect(input).toHaveFocus();

    fireEvent.keyDown(input, { key: 'Escape', isComposing: true });
    expect(onCancel).not.toHaveBeenCalled();

    fireEvent.keyDown(input, { key: 'Escape' });
    expect(onCancel).toHaveBeenCalledTimes(1);

    unmount();
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(onCancel).toHaveBeenCalledTimes(1);
  });
});
