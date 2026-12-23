// @vitest-environment jsdom
import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LibraryDigestView } from '../../src/renderer/components/LibraryDigestView';
import { SafeMarkdown } from '../../src/renderer/components/SafeMarkdown';
import type { LibraryEntry } from '../../src/shared/library';

const MALICIOUS_MARKDOWN = [
  '# 安全标题',
  '',
  '正文 **粗体** 与 `code`。',
  '',
  '<script>alert(1)</script>',
  '',
  '<img src=x onerror="alert(1)">',
  '',
  '<iframe src="https://evil.example/embed"></iframe>',
  '',
  '<svg onload="alert(1)"></svg>',
  '',
  '[恶意链接](javascript:alert(1))',
  '',
  '[正常链接](https://evil.example/path)',
  '',
  '![示意图](https://evil.example/pixel.png)',
  '',
  '![跟踪图](javascript:alert(2))',
  '',
  '| 列 | 值 |',
  '| --- | --- |',
  '| 公式 | $a^2+b^2=c^2$ |',
  '',
  '恶意公式 $\\href{javascript:alert(1)}{x}$ 不应生成链接或执行脚本',
  '',
  '图片公式 $\\includegraphics{https://evil.example/pixel.png}$ 不应生成图片或发起请求'
].join('\n');

const DANGEROUS_SELECTOR =
  'script, img, iframe, svg, object, embed, a, link, style, [onerror], [onload], [onclick], [src], [href]';

/** KaTeX 会在自身排版节点上写入仅含数值/颜色的内联样式；其他元素不允许携带内联样式。 */
function expectOnlyKatexInlineStyles(root: HTMLElement): void {
  const styled = Array.from(root.querySelectorAll<HTMLElement>('[style]'));
  for (const element of styled) {
    expect(element.closest('.katex')).not.toBeNull();
    const style = element.getAttribute('style') ?? '';
    expect(style).not.toMatch(/url\s*\(|expression\s*\(|javascript:|@import/i);
  }
}

function makeEntry(): LibraryEntry {
  return {
    id: 'entry-1',
    title: '安全渲染测试',
    fileName: '安全渲染测试.pdf',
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

describe('SafeMarkdown', () => {
  it('渲染 h1-h6 标题并保留标题层级', () => {
    const labels = ['一级', '二级', '三级', '四级', '五级', '六级'];
    const markdown = labels.map((label, index) => `${'#'.repeat(index + 1)} ${label}`).join('\n\n');
    const { container } = render(<SafeMarkdown markdown={markdown} />);

    for (let level = 1; level <= 6; level += 1) {
      const heading = container.querySelector(`h${level}`);
      expect(heading, `缺少 h${level}`).not.toBeNull();
      expect(heading).toHaveTextContent(labels[level - 1]!);
    }
  });

  it('渲染段落、粗体、斜体与行内代码', () => {
    const { container } = render(
      <SafeMarkdown markdown={'普通段落 **粗体** 与 *斜体* 以及 `const x = 1`。'} />
    );

    expect(container.querySelector('p')).toHaveTextContent('普通段落');
    expect(container.querySelector('strong')).toHaveTextContent('粗体');
    expect(container.querySelector('em')).toHaveTextContent('斜体');
    expect(container.querySelector('p code')).toHaveTextContent('const x = 1');
  });

  it('渲染围栏代码块并原样保留内容', () => {
    const markdown = [
      '```ts',
      'const answer = 42;',
      '<script>alert(1)</script>',
      '```'
    ].join('\n');
    const { container } = render(<SafeMarkdown markdown={markdown} />);

    const code = container.querySelector('pre code');
    expect(code).not.toBeNull();
    expect(code!.textContent).toContain('const answer = 42;');
    expect(code!.textContent).toContain('<script>alert(1)</script>');
    expect(container.querySelector('script')).toBeNull();
  });

  it('渲染 GFM 表格为 thead/tbody/th/td，并支持单元格内公式与格式', () => {
    const markdown = [
      '| 名称 | 公式 |',
      '| --- | :---: |',
      '| 勾股定理 | $a^2 + b^2 = c^2$ |',
      "| 导数 | **f'(x)** |"
    ].join('\n');
    const { container } = render(<SafeMarkdown markdown={markdown} />);

    expect(container.querySelector('table')).not.toBeNull();
    expect(container.querySelectorAll('thead th')).toHaveLength(2);
    expect(container.querySelectorAll('tbody tr')).toHaveLength(2);
    const cells = container.querySelectorAll('tbody td');
    expect(cells).toHaveLength(4);
    expect(cells[0]).toHaveTextContent('勾股定理');
    const cellMath = within(cells[1] as HTMLElement).getByRole('math');
    expect(cellMath.querySelector('.katex .katex-html')).not.toBeNull();
    expect(cellMath.textContent?.replace(/\s+/g, '')).toBe('a2+b2=c2');
    expect(cellMath).not.toHaveTextContent('$');
    expect(cells[2]).toHaveTextContent('导数');
    expect(cells[3]!.querySelector('strong')).toHaveTextContent("f'(x)");
  });

  it('渲染有序/无序列表并支持缩进嵌套', () => {
    const markdown = [
      '- 第一项',
      '  - 子项 A',
      '  - 子项 B',
      '- 第二项',
      '',
      '1. 步骤一',
      '2. 步骤二',
      '',
      '- 外层',
      '  1. 内层一',
      '  2. 内层二'
    ].join('\n');
    const { container } = render(<SafeMarkdown markdown={markdown} />);

    const unorderedLists = container.querySelectorAll('ul');
    expect(unorderedLists.length).toBeGreaterThanOrEqual(1);
    const firstList = unorderedLists[0]!;
    expect(firstList.children).toHaveLength(2);
    expect(firstList.children[0]).toHaveTextContent('第一项');
    expect(firstList.children[0]).toHaveTextContent('子项 A');
    expect(firstList.children[0]!.querySelector('ul')).not.toBeNull();
    expect(firstList.children[0]!.querySelectorAll('ul li')).toHaveLength(2);

    const orderedList = container.querySelector('ol');
    expect(orderedList).not.toBeNull();
    expect(orderedList!.querySelectorAll('li')).toHaveLength(2);
  });

  it('渲染引用块与水平线', () => {
    const markdown = ['> 引用 **重点**', '> 续行', '', '---'].join('\n');
    const { container } = render(<SafeMarkdown markdown={markdown} />);

    const quote = container.querySelector('blockquote');
    expect(quote).not.toBeNull();
    expect(quote).toHaveTextContent('引用');
    expect(quote).toHaveTextContent('续行');
    expect(quote!.querySelector('strong')).toHaveTextContent('重点');
    expect(container.querySelector('hr')).not.toBeNull();
  });

  it('渲染行内公式与块级公式，带 role=math 与 aria-label 且不加载外部资源', () => {
    const markdown = [
      '质能方程 $E = mc^2$ 是行内公式。',
      '',
      '$$',
      '\\int_0^1 x \\, dx = \\frac{1}{2}',
      '$$'
    ].join('\n');
    const { container } = render(<SafeMarkdown markdown={markdown} />);

    const formulas = container.querySelectorAll<HTMLElement>('[role="math"]');
    expect(formulas).toHaveLength(2);
    const inlineFormula = formulas[0]!;
    const blockFormula = formulas[1]!;
    expect(inlineFormula.querySelector('.library-md-math-inline .katex .katex-html')).not.toBeNull();
    expect(inlineFormula.querySelector('.katex-display')).toBeNull();
    expect(inlineFormula.textContent?.replace(/\s+/g, '')).toBe('E=mc2');
    expect(inlineFormula.getAttribute('aria-label')).toContain('E = mc^2');
    expect(blockFormula.querySelector('.library-md-math-block .katex-display .katex')).not.toBeNull();
    expect(blockFormula.querySelector('.katex .mop .op-symbol')).not.toBeNull();
    expect(blockFormula.querySelector('.katex .mfrac')).not.toBeNull();
    expect(blockFormula.textContent).not.toContain('\\int_0^1');
    expect(blockFormula.getAttribute('aria-label')).toContain('\\int_0^1');
    expectOnlyKatexInlineStyles(container);
    expect(container.querySelector('img, script, iframe')).toBeNull();
  });

  it('渲染 Markdown 与公式时不发起网络请求（无 fetch/XHR）', () => {
    const fetchSpy = vi.fn(() => Promise.reject(new Error('不应发起网络请求')));
    const openSpy = vi.spyOn(XMLHttpRequest.prototype, 'open');
    const originalFetch = globalThis.fetch;
    globalThis.fetch = fetchSpy as unknown as typeof fetch;
    try {
      const { container } = render(
        <SafeMarkdown markdown={'公式 $\\frac{a}{b} + \\int_0^1 x \\, dx$，**正文**。'} />
      );
      expect(container.querySelector('.library-md-math-inline .katex .katex-html')).not.toBeNull();
      expect(container.querySelector('img, script, iframe')).toBeNull();
      expect(fetchSpy).not.toHaveBeenCalled();
      expect(openSpy).not.toHaveBeenCalled();
    } finally {
      globalThis.fetch = originalFetch;
      openSpy.mockRestore();
    }
  });
});

describe('SafeMarkdown 安全边界', () => {
  it('原始 HTML、Markdown 图片与链接不生成危险 DOM 或外链', () => {
    const { container } = render(<SafeMarkdown markdown={MALICIOUS_MARKDOWN} />);

    expect(container.querySelectorAll(DANGEROUS_SELECTOR)).toHaveLength(0);
    expectOnlyKatexInlineStyles(container);
    expect(container.querySelector('a')).toBeNull();
    expect(container.querySelector('img')).toBeNull();

    expect(container.textContent).toContain('<script>alert(1)</script>');
    expect(container.textContent).toContain('<img src=x onerror="alert(1)">');
    expect(container.textContent).toContain('<iframe src="https://evil.example/embed"></iframe>');
    expect(container.textContent).toContain('<svg onload="alert(1)"></svg>');

    expect(container.textContent).toContain('图片：示意图');
    expect(container.textContent).toContain('图片：跟踪图');
    expect(container.textContent).not.toContain('![示意图]');
    expect(container.textContent).toContain('恶意链接');
    expect(container.textContent).toContain('正常链接');
    expect(container.textContent).not.toContain('javascript:');
    expect(container.textContent).not.toContain('evil.example/pixel.png');
    expect(container.querySelector('a[href]')).toBeNull();
    expect(container.querySelectorAll('.library-md-math-inline .katex')).toHaveLength(3);

    expect(container.querySelector('h1')).toHaveTextContent('安全标题');
    expect(container.querySelector('strong')).toHaveTextContent('粗体');
    expect(container.querySelector('code')).toHaveTextContent('code');
    expect(container.querySelector('table')).not.toBeNull();
  });
});

describe('LibraryDigestView 消化产物安全渲染', () => {
  it('同时展示渲染视图与 Markdown 原文，保留复制按钮且无编辑入口或危险元素', async () => {
    const readLibraryDigest = vi.fn().mockResolvedValue({ markdown: MALICIOUS_MARKDOWN });
    window.workbench = { readLibraryDigest } as unknown as typeof window.workbench;
    const entry = makeEntry();

    const { container } = render(
      <LibraryDigestView entry={entry} mode="exam" workspaceId="ws-1" />
    );

    const rendered = await screen.findByLabelText('消化产物渲染视图');
    expect(readLibraryDigest).toHaveBeenCalledWith({
      mode: 'exam',
      workspaceId: 'ws-1',
      entryId: entry.id
    });

    const raw = screen.getByLabelText('消化产物 Markdown');
    expect(raw.tagName.toLowerCase()).toBe('pre');
    expect(raw).toHaveTextContent('# 安全标题');
    expect(raw).toHaveTextContent('<script>alert(1)</script>');

    expect(screen.getByRole('button', { name: '复制 Markdown 原文' })).toBeInTheDocument();
    expect(within(rendered).getByRole('heading', { level: 1, name: '安全标题' })).toBeInTheDocument();
    expect(within(rendered).getByText('图片：示意图')).toBeInTheDocument();
    expect(rendered.querySelectorAll(DANGEROUS_SELECTOR)).toHaveLength(0);
    expectOnlyKatexInlineStyles(rendered);

    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /编辑|保存/ })).not.toBeInTheDocument();
    expect(
      container.querySelector('textarea, [contenteditable="true"], [contenteditable=""]')
    ).toBeNull();
    expect(container.querySelectorAll('script, img, iframe, svg')).toHaveLength(0);
  });
});
