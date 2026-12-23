// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { EditorView } from '@codemirror/view';
import { MarkdownEditorSurface } from '../../src/renderer/editor/MarkdownEditorSurface';
import { readEditorText, syncEditorText } from '../../src/renderer/editor/codemirror';

afterEach(() => {
  cleanup();
});

describe('MarkdownEditorSurface（CodeMirror 6）', () => {
  it('挂载受控文档、触发变更回调、同步外部值并响应 Ctrl+S', () => {
    let view: EditorView | null = null;
    const onChange = vi.fn();
    const onSave = vi.fn();
    const { rerender } = render(
      <MarkdownEditorSurface
        value="# 标题"
        ariaLabel="Markdown 编辑区：笔记.md"
        onChange={onChange}
        onSave={onSave}
        onReady={(ready) => {
          view = ready;
        }}
      />
    );

    expect(view).not.toBeNull();
    const editorView = view as unknown as EditorView;
    expect(readEditorText(editorView)).toBe('# 标题');
    const content = editorView.contentDOM;
    expect(content.getAttribute('aria-label')).toBe('Markdown 编辑区：笔记.md');

    act(() => {
      editorView.dispatch({
        changes: { from: 0, to: editorView.state.doc.length, insert: '# 新标题\n\n正文' }
      });
    });
    expect(onChange).toHaveBeenLastCalledWith('# 新标题\n\n正文');

    rerender(
      <MarkdownEditorSurface
        value="# 外部同步"
        ariaLabel="Markdown 编辑区：笔记.md"
        onChange={onChange}
        onSave={onSave}
        onReady={(ready) => {
          view = ready;
        }}
      />
    );
    expect(readEditorText(editorView)).toBe('# 外部同步');

    act(() => {
      syncEditorText(editorView, '# 再同步');
    });
    expect(readEditorText(editorView)).toBe('# 再同步');

    fireEvent.keyDown(editorView.contentDOM, { key: 's', code: 'KeyS', ctrlKey: true });
    expect(onSave).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('markdown-editor-surface')).toBeInTheDocument();
  });
});
