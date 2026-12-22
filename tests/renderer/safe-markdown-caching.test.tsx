// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LibraryDigestView } from '../../src/renderer/components/LibraryDigestView';
import { SafeMarkdown } from '../../src/renderer/components/SafeMarkdown';
import { parseMarkdown } from '../../src/renderer/markdown/parser';
import type { LibraryEntry } from '../../src/shared/library';

vi.mock('../../src/renderer/markdown/parser', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/renderer/markdown/parser')>();
  return {
    ...actual,
    parseMarkdown: vi.fn(actual.parseMarkdown)
  };
});

const parseMock = vi.mocked(parseMarkdown);

function makeEntry(): LibraryEntry {
  return {
    id: 'entry-cache',
    title: '缓存测试',
    fileName: '缓存测试.pdf',
    extension: '.pdf',
    type: 'pdf',
    size: 1024,
    importedAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    digest: { status: 'done', updatedAt: '2026-01-01T00:00:00.000Z' }
  };
}

beforeEach(() => {
  parseMock.mockClear();
});

afterEach(() => {
  cleanup();
  Reflect.deleteProperty(window, 'workbench');
  Reflect.deleteProperty(navigator, 'clipboard');
});

describe('SafeMarkdown 解析缓存', () => {
  it('LibraryDigestView 点击复制导致重渲染时不重新解析 Markdown', async () => {
    const markdown = '# 缓存标题\n\n正文 **重点**。';
    const readLibraryDigest = vi.fn().mockResolvedValue({ markdown });
    window.workbench = { readLibraryDigest } as unknown as typeof window.workbench;
    const user = userEvent.setup();
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });

    render(<LibraryDigestView entry={makeEntry()} mode="exam" workspaceId="ws-1" />);

    const rendered = await screen.findByLabelText('消化产物渲染视图');
    expect(rendered).toHaveTextContent('缓存标题');
    expect(parseMock).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole('button', { name: '复制 Markdown 原文' }));
    expect(await screen.findByText('已复制')).toBeInTheDocument();
    expect(writeText).toHaveBeenCalledWith(markdown);

    expect(parseMock).toHaveBeenCalledTimes(1);
  });

  it('SafeMarkdown 相同 markdown 属性重渲染时不重新解析', () => {
    const markdown = '# 稳定标题\n\n- 条目一\n- 条目二';
    const { rerender } = render(<SafeMarkdown markdown={markdown} />);
    expect(parseMock).toHaveBeenCalledTimes(1);

    rerender(<SafeMarkdown markdown={markdown} />);
    expect(parseMock).toHaveBeenCalledTimes(1);

    rerender(<SafeMarkdown markdown={`${markdown}\n\n新增段落`} />);
    expect(parseMock).toHaveBeenCalledTimes(2);
  });
});
