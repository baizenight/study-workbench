// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LibraryIndexDialog } from '../../src/renderer/components/LibraryIndexDialog';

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
});
