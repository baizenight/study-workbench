// @vitest-environment jsdom
import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LibraryDigestView } from '../../src/renderer/components/LibraryDigestView';
import { SafeMarkdown } from '../../src/renderer/components/SafeMarkdown';
import { parseInline } from '../../src/renderer/markdown/inline';
import {
  MARKDOWN_LIMIT_NOTICES,
  MARKDOWN_LIMITS,
  MATH_LIMITS,
  MATH_LIMIT_NOTICES,
  createParseContext
} from '../../src/renderer/markdown/limits';
import { parseMarkdown } from '../../src/renderer/markdown/parser';
import type { LibraryEntry } from '../../src/shared/library';

function makeEntry(): LibraryEntry {
  return {
    id: 'entry-limits',
    title: '极限输入测试',
    fileName: '极限输入测试.pdf',
    extension: '.pdf',
    type: 'pdf',
    size: 1024,
    importedAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    digest: { status: 'done', updatedAt: '2026-01-01T00:00:00.000Z' }
  };
}

afterEach(() => {
  cleanup();
  Reflect.deleteProperty(window, 'workbench');
});

describe('SafeMarkdown 稳定性上限', () => {
  it('深层引用块超过块级嵌套上限时安全降级并显示提示', () => {
    const markdown = `${'> '.repeat(MARKDOWN_LIMITS.maxBlockDepth * 8)}深层引用正文`;
    const { container } = render(<SafeMarkdown markdown={markdown} />);

    const quotes = container.querySelectorAll('blockquote');
    expect(quotes.length).toBeGreaterThan(0);
    expect(quotes.length).toBeLessThanOrEqual(MARKDOWN_LIMITS.maxBlockDepth);
    expect(container.textContent).toContain('块级嵌套层级超出安全上限');
    expect(container.textContent).toContain('请复制 Markdown 原文查看');
  });

  it('深层嵌套列表超过块级嵌套上限时安全降级且不无限递归', () => {
    const markdown = Array.from(
      { length: MARKDOWN_LIMITS.maxBlockDepth * 3 },
      (_, index) => `${'  '.repeat(index)}- 列表项 ${index}`
    ).join('\n');
    const { container } = render(<SafeMarkdown markdown={markdown} />);

    const lists = container.querySelectorAll('ul');
    expect(lists.length).toBeGreaterThan(0);
    expect(lists.length).toBeLessThanOrEqual(MARKDOWN_LIMITS.maxBlockDepth);
    expect(container.textContent).toContain('列表项 0');
    expect(container.textContent).toContain('块级嵌套层级超出安全上限');
  });

  it('深层嵌套链接与图片不会生成外链/图片也不会栈溢出', () => {
    const nestedLink = `${'['.repeat(80)}深层链接${'](https://example.com/path)'.repeat(80)}`;
    const nestedImage = `${'!['.repeat(80)}深层图片${']'.repeat(80)}(https://example.com/pixel.png)`;
    const { container } = render(<SafeMarkdown markdown={`${nestedLink}\n\n${nestedImage}`} />);

    expect(container.querySelector('a')).toBeNull();
    expect(container.querySelector('img')).toBeNull();
    expect(container.textContent).toContain('深层链接');
    expect(container.textContent).toContain('深层图片');
    expect(container.textContent).toContain('链接嵌套层级超出安全上限');
    expect(container.querySelectorAll('.library-md-link-text').length).toBeLessThanOrEqual(
      MARKDOWN_LIMITS.maxLinkDepth
    );
  });

  it('行内嵌套达到上限时直接降级为字面文本并记录提示', () => {
    const ctx = createParseContext(16);
    const nodes = parseInline(
      '**粗体** 与 `code`',
      ctx,
      0,
      0
    );
    expect(nodes.length).toBeGreaterThan(0);

    const limitedCtx = createParseContext(16);
    const limited = parseInline(
      '**粗体** 与 `code`',
      limitedCtx,
      MARKDOWN_LIMITS.maxInlineDepth,
      0
    );
    expect(limited).toEqual([{ type: 'text', value: '**粗体** 与 `code`' }]);
    expect(limitedCtx.degraded).toBe(true);
    expect(limitedCtx.notices).toContain(MARKDOWN_LIMIT_NOTICES.inlineDepth);
  });

  it('未闭合的大量方括号不会触发 O(n²) 卡死，并安全降级为文本', () => {
    const markdown = '['.repeat(5000);
    const { container } = render(<SafeMarkdown markdown={markdown} />);

    expect(container.textContent?.length).toBeGreaterThanOrEqual(5000);
    expect(container.querySelector('a')).toBeNull();
  });

  it('无效公式显示可读降级提示，不抛出且不显示未解析定界符', () => {
    const markdown = [
      '行内错误公式 $\\frac{1}{$ 后续正文。',
      '',
      '$$',
      '\\notacommand{x}',
      '$$'
    ].join('\n');
    const { container } = render(<SafeMarkdown markdown={markdown} />);

    expect(container.querySelectorAll('.library-md-math-fallback')).toHaveLength(2);
    expect(container.querySelectorAll('.katex')).toHaveLength(0);
    expect(container.textContent).toContain(MATH_LIMIT_NOTICES.renderFailed);
    expect(container.textContent).toContain('原文：\\frac{1}{');
    expect(container.textContent).toContain('原文：\\notacommand{x}');
    expect(container).not.toHaveTextContent('$');
    expect(container.querySelectorAll('[role="math"]')).toHaveLength(2);
  });

  it('超过单条公式长度上限时跳过排版并显示可读降级提示', () => {
    const overlong = 'x'.repeat(MATH_LIMITS.maxFormulaChars + 1);
    const { container } = render(<SafeMarkdown markdown={`前文 $${overlong}$ 后文`} />);

    expect(container.querySelectorAll('.library-md-math-fallback')).toHaveLength(1);
    expect(container.querySelectorAll('.katex')).toHaveLength(0);
    expect(container.textContent).toContain(
      MATH_LIMIT_NOTICES.formulaTooLong(overlong.length)
    );
    expect(container).not.toHaveTextContent('$');
    expect(container.textContent).toContain('后文');
  });

  it('公式数量超出文档预算时仅渲染预算内公式，其余显示可读降级提示', () => {
    const markdown = Array.from({ length: MATH_LIMITS.maxFormulasPerDocument + 3 }, () => '$x$').join(
      ' '
    );
    const { container } = render(<SafeMarkdown markdown={markdown} />);

    expect(container.querySelectorAll('.katex')).toHaveLength(MATH_LIMITS.maxFormulasPerDocument);
    expect(container.querySelectorAll('.library-md-math-fallback')).toHaveLength(3);
    expect(container.textContent).toContain(MATH_LIMIT_NOTICES.formulaBudget);
    expect(container.querySelectorAll('[role="math"]')).toHaveLength(
      MATH_LIMITS.maxFormulasPerDocument + 3
    );
    expect(container).not.toHaveTextContent('$');
  });

  it('公式总字符数超出文档预算时后续公式降级显示', () => {
    const body = 'x'.repeat(MATH_LIMITS.maxFormulaChars - 10);
    const formula = `$\\text{${body}}$`;
    const markdown = Array.from({ length: 11 }, () => formula).join(' ');
    const { container } = render(<SafeMarkdown markdown={markdown} />);

    expect(container.querySelectorAll('.katex')).toHaveLength(10);
    expect(container.querySelectorAll('.library-md-math-fallback')).toHaveLength(1);
    expect(container.textContent).toContain(MATH_LIMIT_NOTICES.formulaBudget);
    expect(container).not.toHaveTextContent('$');
  });

  it('未闭合与畸形标记不会抛出且保留为安全文本', () => {
    const markdown = [
      '**粗体未闭合',
      '',
      '$$',
      'x + y',
      '',
      '[未闭合链接](https://example.com',
      '',
      '![未闭合图片](',
      '',
      '| a | b |',
      '| --- |',
      '',
      '<div onclick="alert(1)"'
    ].join('\n');
    const { container } = render(<SafeMarkdown markdown={markdown} />);

    expect(container.querySelector('script, img, iframe, svg, a')).toBeNull();
    expect(container.textContent).toContain('**粗体未闭合');
    expect(container.textContent).toContain('未闭合链接');
    expect(container.textContent).toContain('<div onclick="alert(1)"');

    const unclosedFence = render(<SafeMarkdown markdown={'```ts\nconst x = 1\n'} />);
    expect(unclosedFence.container.querySelector('pre code')).toHaveTextContent('const x = 1');
  });

  it('20 万字符、数千节点的文档可以正常渲染且节点数受限', () => {
    const paragraphBody = '安'.repeat(120);
    const bigDoc = Array.from(
      { length: 1600 },
      (_, index) => `段落 ${index} ${paragraphBody}`
    ).join('\n\n');
    expect(bigDoc.length).toBeGreaterThan(200_000);
    expect(bigDoc.length).toBeLessThan(MARKDOWN_LIMITS.maxInputChars);

    const { container } = render(<SafeMarkdown markdown={bigDoc} />);
    const paragraphs = container.querySelectorAll('p.library-md-paragraph');
    expect(paragraphs.length).toBe(1600);
    expect(container.querySelectorAll('*').length).toBeLessThanOrEqual(MARKDOWN_LIMITS.maxNodes + 8);
    expect(container.textContent).not.toContain('请复制 Markdown 原文查看');
  });

  it('超过输入字符上限时直接降级为提示，不解析正文', () => {
    const huge = 'A'.repeat(MARKDOWN_LIMITS.maxInputChars + 1);
    const document = parseMarkdown(huge);
    expect(document.degraded).toBe(true);
    expect(document.blocks).toHaveLength(1);
    expect(document.blocks[0]?.type).toBe('notice');

    const { container } = render(<SafeMarkdown markdown={huge} />);
    expect(container.querySelector('p.library-md-paragraph')).toBeNull();
    expect(container.textContent).toContain('上限');
    expect(container.textContent).toContain('请复制 Markdown 原文查看');
  });

  it('超过行数上限时降级为提示', () => {
    const manyLines = Array.from({ length: MARKDOWN_LIMITS.maxLines + 1 }, () => 'x').join('\n');
    const document = parseMarkdown(manyLines);
    expect(document.degraded).toBe(true);

    const { container } = render(<SafeMarkdown markdown={manyLines} />);
    expect(container.querySelectorAll('p.library-md-paragraph').length).toBe(0);
    expect(container.textContent).toContain('行数过多');
  });

  it('超过节点上限时截断渲染并附加降级提示', () => {
    const inlineHeavy = '**x** '.repeat(6000);
    const document = parseMarkdown(inlineHeavy);
    expect(document.degraded).toBe(true);

    const { container } = render(<SafeMarkdown markdown={inlineHeavy} />);
    const strongCount = container.querySelectorAll('strong').length;
    expect(strongCount).toBeGreaterThan(0);
    expect(strongCount).toBeLessThanOrEqual(MARKDOWN_LIMITS.maxNodes);
    expect(container.textContent).toContain('请复制 Markdown 原文查看');
  });

  it('LibraryDigestView 在超长文本时仍完整展示原文并渲染降级提示', async () => {
    const huge = `# 标题\n\n${'x'.repeat(MARKDOWN_LIMITS.maxInputChars)}`;
    window.workbench = {
      readLibraryDigest: vi.fn().mockResolvedValue({ markdown: huge })
    } as unknown as typeof window.workbench;

    render(<LibraryDigestView entry={makeEntry()} mode="exam" workspaceId="ws-1" />);

    const rendered = await screen.findByLabelText('消化产物渲染视图');
    expect(within(rendered).getByText(/请复制 Markdown 原文查看/)).toBeInTheDocument();
    expect(within(rendered).queryByRole('heading')).not.toBeInTheDocument();

    const raw = screen.getByLabelText('消化产物 Markdown');
    expect(raw.textContent).toBe(huge);
    expect(raw.textContent?.length).toBe(huge.length);
    expect(screen.getByRole('button', { name: '复制 Markdown 原文' })).toBeInTheDocument();
  });
});
