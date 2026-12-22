// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LibraryDigestView } from '../../src/renderer/components/LibraryDigestView';
import { MarkdownErrorBoundary } from '../../src/renderer/markdown/ErrorBoundary';
import type { LibraryEntry } from '../../src/shared/library';

vi.mock('../../src/renderer/components/SafeMarkdown', () => ({
  SafeMarkdown: () => {
    throw new Error('模拟渲染崩溃');
  }
}));

function makeEntry(): LibraryEntry {
  return {
    id: 'entry-boundary',
    title: '边界测试',
    fileName: '边界测试.pdf',
    extension: '.pdf',
    type: 'pdf',
    size: 1024,
    importedAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    digest: { status: 'done', updatedAt: '2026-01-01T00:00:00.000Z' }
  };
}

let consoleError: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

afterEach(() => {
  cleanup();
  consoleError.mockRestore();
  Reflect.deleteProperty(window, 'workbench');
});

describe('MarkdownErrorBoundary', () => {
  it('子节点渲染抛错时展示可读回退提示', () => {
    function ThrowingChild(): React.JSX.Element {
      throw new Error('渲染失败模拟');
    }

    render(
      <MarkdownErrorBoundary>
        <ThrowingChild />
      </MarkdownErrorBoundary>
    );

    const fallback = screen.getByRole('alert');
    expect(fallback).toHaveTextContent('渲染失败，请复制 Markdown 原文查看');
  });

  it('LibraryDigestView 渲染崩溃时保留原文与复制按钮并展示回退提示', async () => {
    const markdown = '# 原始标题\n\n**原始正文**';
    window.workbench = {
      readLibraryDigest: vi.fn().mockResolvedValue({ markdown })
    } as unknown as typeof window.workbench;

    render(<LibraryDigestView entry={makeEntry()} mode="exam" workspaceId="ws-1" />);

    const rendered = await screen.findByLabelText('消化产物渲染视图');
    expect(rendered).toHaveTextContent('渲染失败，请复制 Markdown 原文查看');
    expect(screen.getByLabelText('消化产物 Markdown')).toHaveTextContent('# 原始标题');
    expect(screen.getByRole('button', { name: '复制 Markdown 原文' })).toBeInTheDocument();
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
  });
});
