// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { EditorView } from '@codemirror/view';
import { MarkdownEditorSurface } from '../../src/renderer/editor/MarkdownEditorSurface';
import { readEditorText, syncEditorText } from '../../src/renderer/editor/codemirror';

afterEach(() => {
  cleanup();
});

describe('MarkdownEditorSurface（CodeMirror 6）', () => {
  it('挂载受控文档、触发变更回调、同步外部值并响应 Ctrl+S', () => {
    const onChange = vi.fn();
    const onSave = vi.fn();
    const renderSurface = (value: string) => (
      <MarkdownEditorSurface
        value={value}
        ariaLabel="Markdown 编辑区：笔记.md"
        onChange={onChange}
        onSave={onSave}
      />
    );
    const { rerender } = render(renderSurface('# 标题'));

    const host = screen.getByTestId('markdown-editor-surface');
    const editorElement = host.querySelector<HTMLElement>('.cm-editor');
    expect(editorElement).not.toBeNull();
    const editorView = EditorView.findFromDOM(editorElement!);
    expect(editorView).not.toBeNull();
    const view = editorView!;
    expect(readEditorText(view)).toBe('# 标题');
    const content = view.contentDOM;
    expect(content.getAttribute('aria-label')).toBe('Markdown 编辑区：笔记.md');

    act(() => {
      view.dispatch({
        changes: { from: 0, to: view.state.doc.length, insert: '# 新标题\n\n正文' }
      });
    });
    expect(onChange).toHaveBeenLastCalledWith('# 新标题\n\n正文');

    rerender(renderSurface('# 外部同步'));
    expect(readEditorText(view)).toBe('# 外部同步');

    act(() => {
      syncEditorText(view, '# 再同步');
    });
    expect(readEditorText(view)).toBe('# 再同步');

    fireEvent.keyDown(content, { key: 's', code: 'KeyS', ctrlKey: true });
    expect(onSave).toHaveBeenCalledTimes(1);
  });

  it('CRLF 文档在 CodeMirror 中归一化为 LF，外部同步不会因换行差异误触发变更', () => {
    const onChange = vi.fn();
    render(
      <MarkdownEditorSurface
        value={'# 标题\r\n\r\n正文'}
        ariaLabel="Markdown 编辑区：CRLF.md"
        onChange={onChange}
      />
    );
    const host = screen.getByTestId('markdown-editor-surface');
    const view = EditorView.findFromDOM(host.querySelector<HTMLElement>('.cm-editor')!)!;
    expect(readEditorText(view)).toBe('# 标题\n\n正文');
    expect(view.state.doc.toString()).toBe('# 标题\n\n正文');
    expect(onChange).not.toHaveBeenCalled();
  });
});
