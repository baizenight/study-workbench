// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';

vi.mock('mermaid', () => ({
  default: {
    initialize: vi.fn(),
    render: vi.fn(async () => ({ svg: '<svg xmlns="http://www.w3.org/2000/svg"></svg>' }))
  }
}));

import { sanitizeSvgMarkup } from '../../src/renderer/drawing';

function expectWellFormedSvg(result: string | null): string {
  expect(result).not.toBeNull();
  const svg = result as string;
  expect(svg.trim()).toMatch(/^<svg\b/);
  const document = new DOMParser().parseFromString(svg, 'image/svg+xml');
  expect(document.querySelector('parsererror')).toBeNull();
  expect(document.documentElement.localName).toBe('svg');
  return svg;
}

describe('sanitizeSvgMarkup SVG 净化器', () => {
  it('保留安全 SVG 结构、图形、文本与本地片段引用', () => {
    const safe = expectWellFormedSvg(
      sanitizeSvgMarkup(
        [
          '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 60" width="100" height="60">',
          '  <defs><linearGradient id="g"><stop offset="0%" stop-color="currentColor"/></linearGradient></defs>',
          '  <rect x="2" y="3" width="40" height="20" fill="url(#g)" stroke="currentColor"/>',
          '  <text x="10" y="20">标题</text>',
          '</svg>'
        ].join('')
      )
    );

    expect(safe).toContain('viewBox="0 0 100 60"');
    expect(safe).toContain('<rect');
    expect(safe).toContain('fill="url(#g)"');
    expect(safe).toContain('标题');
  });

  it('移除 script、内联事件、foreignObject、iframe、object 与 embed', () => {
    const safe = expectWellFormedSvg(
      sanitizeSvgMarkup(
        [
          '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10" onload="window.__sanitizeXss = true">',
          '  <script>window.__sanitizeXss = true</script>',
          '  <rect width="5" height="5" onmouseover="window.__sanitizeXss = true" onclick="window.__sanitizeXss = true"/>',
          '  <foreignObject><div xmlns="http://www.w3.org/1999/xhtml">html</div></foreignObject>',
          '  <iframe src="https://evil.example/frame"></iframe>',
          '  <object data="https://evil.example/object"></object>',
          '  <embed src="https://evil.example/embed"/>',
          '</svg>'
        ].join('')
      )
    );

    expect(safe).not.toMatch(/<script/i);
    expect(safe).not.toMatch(/\son[a-z]+\s*=/i);
    expect(safe).not.toMatch(/foreignObject/i);
    expect(safe).not.toMatch(/<(?:iframe|object|embed|div)\b/i);
    expect(safe).not.toContain('__sanitizeXss');
    expect(safe).not.toContain('evil.example');
    expect(safe).toContain('<rect');
    expect(safe).toContain('width="5"');
  });

  it('移除 a 标签、javascript: 协议与外部链接，保留可读文字', () => {
    const safe = expectWellFormedSvg(
      sanitizeSvgMarkup(
        [
          '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 20">',
          '  <a href="javascript:window.__sanitizeXss = true"><text x="1" y="10">可点击</text></a>',
          '  <a href="https://evil.example/page"><rect width="4" height="4"/></a>',
          '  <text x="1" y="18">保留文字</text>',
          '</svg>'
        ].join('')
      )
    );

    expect(safe).not.toMatch(/<a\b/i);
    expect(safe).not.toMatch(/javascript:/i);
    expect(safe).not.toContain('evil.example');
    expect(safe).toContain('可点击');
    expect(safe).toContain('保留文字');
  });

  it('移除外链 href/xlink:href 与远程 image/feImage，保留片段引用与内嵌光栅 data 图', () => {
    const safe = expectWellFormedSvg(
      sanitizeSvgMarkup(
        [
          '<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 20 20">',
          '  <defs><path id="p" d="M0 0L5 5"/></defs>',
          '  <use href="https://evil.example/a.svg#p"/>',
          '  <textPath href="#p">沿路径</textPath>',
          '  <textPath xlink:href="#local">本地路径</textPath>',
          '  <textPath xlink:href="https://evil.example/x">外链路径</textPath>',
          '  <image href="https://evil.example/x.png" width="10" height="10"/>',
          '  <image xlink:href="//evil.example/y.png"/>',
          '  <feImage href="https://evil.example/z.png"/>',
          '  <image href="data:image/svg+xml;base64,PHN2Zy8+" width="4" height="4"/>',
          '  <image href="data:image/png;base64,iVBORw0KGgo=" width="4" height="4"/>',
          '</svg>'
        ].join('')
      )
    );

    expect(safe).not.toContain('evil.example');
    expect(safe).not.toMatch(/<feImage\b/i);
    expect(safe).not.toMatch(/<use\b/i);
    expect(safe).toContain('href="#p"');
    expect(safe).toContain('xlink:href="#local"');
    expect(safe).toMatch(/xmlns:xlink=/);
    expect(safe).not.toContain('data:image/svg+xml');
    expect(safe).toContain('data:image/png;base64,iVBORw0KGgo=');
    expect(safe).toMatch(/<image\b/);
  });

  it('剥离 style 属性中的 url()、@import、expression 等危险写法，保留安全内联样式', () => {
    const safe = expectWellFormedSvg(
      sanitizeSvgMarkup(
        [
          '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20">',
          '  <rect width="4" height="4" style="opacity:0.5;fill:currentColor"/>',
          '  <rect width="4" height="4" style="fill:url(https://evil.example/a)"/>',
          '  <rect width="4" height="4" style="width:expression(window.__sanitizeXss = true)"/>',
          '  <rect width="4" height="4" style="background:url(#local)"/>',
          '</svg>'
        ].join('')
      )
    );

    expect(safe).not.toContain('evil.example');
    expect(safe).not.toContain('expression');
    expect(safe).not.toContain('url(');
    expect(safe).not.toContain('__sanitizeXss');
    expect(safe).toContain('opacity:0.5');
  });

  it('保留安全 style 标签，整段移除含 @import、外链 url()、expression 或转义混淆的 style 标签', () => {
    const safeSheet = expectWellFormedSvg(
      sanitizeSvgMarkup(
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><style>.label{fill:currentColor}</style><text class="label" x="1" y="8">字</text></svg>'
      )
    );
    expect(safeSheet).toContain('.label{fill:currentColor}');

    const dangerousSheets = [
      '@import url("https://evil.example/x.css");',
      '.x{fill:url(https://evil.example/x)}',
      '.x{width:expression(window.__sanitizeXss = true)}',
      '.x{background:url("//evil.example/x")}',
      '.x{background:u\\72 l(https://evil.example/x)}',
      '.x{behavior:url(https://evil.example/x.htc)}'
    ];
    for (const css of dangerousSheets) {
      const output = expectWellFormedSvg(
        sanitizeSvgMarkup(
          `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><style>${css}</style><rect class="x" width="2" height="2"/></svg>`
        )
      );
      expect(output).not.toMatch(/@import|expression|evil\.example|url\(/i);
      expect(output).not.toContain('<style');
      expect(output).toContain('<rect');
    }
  });

  it('移除展示属性中的外部 url() 引用，保留本地片段引用', () => {
    const safe = expectWellFormedSvg(
      sanitizeSvgMarkup(
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><defs><filter id="f"/></defs><rect width="5" height="5" fill="url(https://evil.example/g)" filter="url(#f)"/></svg>'
      )
    );

    expect(safe).not.toContain('evil.example');
    expect(safe).not.toMatch(/url\(\s*https?:/i);
    expect(safe).toContain('filter="url(#f)"');
  });

  it('空串、纯文本与非 SVG 内容返回 null', () => {
    expect(sanitizeSvgMarkup('')).toBeNull();
    expect(sanitizeSvgMarkup('   \n\t ')).toBeNull();
    expect(sanitizeSvgMarkup('plain text')).toBeNull();
    expect(sanitizeSvgMarkup('<div>not svg</div>')).toBeNull();
    expect(sanitizeSvgMarkup('<html><body><p>html</p></body></html>')).toBeNull();
  });
});
