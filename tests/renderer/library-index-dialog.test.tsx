// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DeleteLibraryEntryDialog } from '../../src/renderer/components/DeleteLibraryEntryDialog';
import { LibraryIndexDialog } from '../../src/renderer/components/LibraryIndexDialog';
import type { LibraryEntry } from '../../src/shared/library';

describe('LibraryIndexDialog', () => {
  afterEach(() => {
    cleanup();
  });

  it('渲染索引对话框并使用现有 modal-index-markdown 样式类', () => {
    const onClose = vi.fn();
    render(<LibraryIndexDialog markdown={'# 索引文件\n\n条目'} onClose={onClose} />);

    const dialog = screen.getByRole('dialog', { name: '索引文件 INDEX.md' });
    expect(dialog).toHaveAttribute('aria-modal', 'true');

    const content = within(dialog).getByLabelText('索引文件内容');
    expect(content.tagName).toBe('PRE');
    expect(content).toHaveClass('modal-index-markdown');
    expect(content).not.toHaveClass('library-index-content');
    expect(content).toHaveTextContent('# 索引文件');
    expect(content).toHaveTextContent('条目');
  });

  it('点击关闭按钮、点击遮罩与按 Escape 都会调用 onClose', () => {
    const onClose = vi.fn();
    render(<LibraryIndexDialog markdown={'# 索引文件'} onClose={onClose} />);

    const dialog = screen.getByRole('dialog', { name: '索引文件 INDEX.md' });
    expect(onClose).not.toHaveBeenCalled();

    fireEvent.click(within(dialog).getByRole('button', { name: '关闭' }));
    expect(onClose).toHaveBeenCalledTimes(1);

    const backdrop = dialog.parentElement!;
    expect(backdrop).toHaveClass('modal-backdrop');
    fireEvent.mouseDown(backdrop);
    expect(onClose).toHaveBeenCalledTimes(2);

    fireEvent.mouseDown(dialog);
    expect(onClose).toHaveBeenCalledTimes(2);

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(3);
  });

  it('打开时聚焦弹窗内控件，Tab 不会逃到背景，背景焦点被拉回且卸载后恢复', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    const trigger = document.createElement('button');
    trigger.textContent = '打开索引';
    document.body.appendChild(trigger);
    trigger.focus();

    try {
      const view = render(<LibraryIndexDialog markdown={'# 索引文件'} onClose={onClose} />);
      const dialog = screen.getByRole('dialog', { name: '索引文件 INDEX.md' });
      const closeButton = within(dialog).getByRole('button', { name: '关闭' });

      expect(closeButton).toHaveFocus();
      await user.tab();
      expect(closeButton).toHaveFocus();
      await user.tab({ shift: true });
      expect(closeButton).toHaveFocus();

      trigger.focus();
      expect(closeButton).toHaveFocus();

      view.unmount();
      expect(trigger).toHaveFocus();
    } finally {
      trigger.remove();
    }
  });
});

describe('DeleteLibraryEntryDialog', () => {
  afterEach(() => {
    cleanup();
  });

  const entry: LibraryEntry = {
    id: 'entry-1',
    title: '讲义',
    fileName: '讲义.pdf',
    extension: '.pdf',
    type: 'pdf',
    size: 1024,
    importedAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    digest: { status: 'done', updatedAt: '2026-01-01T00:00:00.000Z' }
  };

  it('打开时聚焦取消按钮，Tab/Shift+Tab 在弹窗内循环，背景焦点被拉回且卸载后恢复', async () => {
    const user = userEvent.setup();
    const onCancel = vi.fn();
    const onDelete = vi.fn().mockResolvedValue(undefined);
    const background = document.createElement('button');
    background.textContent = '背景删除按钮';
    document.body.appendChild(background);
    background.focus();

    try {
      const view = render(
        <DeleteLibraryEntryDialog entry={entry} onCancel={onCancel} onDelete={onDelete} />
      );
      const dialog = screen.getByRole('dialog', { name: '删除资料' });
      const cancel = within(dialog).getByRole('button', { name: '取消' });
      const confirm = within(dialog).getByRole('button', { name: '删除' });

      expect(cancel).toHaveFocus();
      await user.tab();
      expect(confirm).toHaveFocus();
      await user.tab();
      expect(cancel).toHaveFocus();
      await user.tab({ shift: true });
      expect(confirm).toHaveFocus();
      await user.tab({ shift: true });
      expect(cancel).toHaveFocus();

      background.focus();
      expect(cancel).toHaveFocus();

      view.unmount();
      expect(background).toHaveFocus();
    } finally {
      background.remove();
    }
  });

  it('删除进行中禁用按钮并保留 Escape 取消行为', async () => {
    const user = userEvent.setup();
    const onCancel = vi.fn();
    let releaseDelete!: () => void;
    const pendingDelete = new Promise<void>((resolve) => {
      releaseDelete = resolve;
    });
    const onDelete = vi.fn().mockReturnValue(pendingDelete);

    render(<DeleteLibraryEntryDialog entry={entry} onCancel={onCancel} onDelete={onDelete} />);
    const dialog = screen.getByRole('dialog', { name: '删除资料' });
    const confirm = within(dialog).getByRole('button', { name: '删除' });

    await user.click(confirm);
    expect(await within(dialog).findByText('正在删除…')).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: '取消' })).toBeDisabled();
    expect(within(dialog).getByRole('button', { name: '正在删除…' })).toBeDisabled();

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onCancel).not.toHaveBeenCalled();

    releaseDelete();
  });
});
