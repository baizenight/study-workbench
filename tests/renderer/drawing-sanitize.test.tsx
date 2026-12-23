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

  it('拒绝含 script、内联事件、foreignObject、iframe、object 与 embed 的 SVG', () => {
    const malicious = [
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10" onload="window.__sanitizeXss = true"><rect width="5" height="5"/></svg>',
      '<svg xmlns="http://www.w3.org/2000/svg"><script>window.__sanitizeXss = true</script></svg>',
      '<svg xmlns="http://www.w3.org/2000/svg"><rect width="5" height="5" onmouseover="window.__sanitizeXss = true"/></svg>',
      '<svg xmlns="http://www.w3.org/2000/svg"><foreignObject><div xmlns="http://www.w3.org/1999/xhtml">html</div></foreignObject></svg>',
      '<svg xmlns="http://www.w3.org/2000/svg"><iframe src="https://evil.example/frame"></iframe></svg>',
      '<svg xmlns="http://www.w3.org/2000/svg"><object data="https://evil.example/object"></object></svg>',
      '<svg xmlns="http://www.w3.org/2000/svg"><embed src="https://evil.example/embed"/></svg>',
      '<svg xmlns="http://www.w3.org/2000/svg"><a href="javascript:window.__sanitizeXss = true"><text>可点击</text></a></svg>'
    ];
    for (const svg of malicious) {
      expect(sanitizeSvgMarkup(svg)).toBeNull();
    }
  });

  it('拒绝外链 href/xlink:href、远程 image/feImage 与 SVG data 图；保留片段引用与内嵌光栅 data 图', () => {
    const malicious = [
      '<svg xmlns="http://www.w3.org/2000/svg"><use href="https://evil.example/a.svg#p"/></svg>',
      '<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink"><textPath xlink:href="https://evil.example/x">外链路径</textPath></svg>',
      '<svg xmlns="http://www.w3.org/2000/svg"><image href="https://evil.example/x.png" width="10" height="10"/></svg>',
      '<svg xmlns="http://www.w3.org/2000/svg"><feImage href="https://evil.example/z.png"/></svg>',
      '<svg xmlns="http://www.w3.org/2000/svg"><image href="data:image/svg+xml;base64,PHN2Zy8+" width="4" height="4"/></svg>'
    ];
    for (const svg of malicious) {
      expect(sanitizeSvgMarkup(svg)).toBeNull();
    }

    const safe = expectWellFormedSvg(
      sanitizeSvgMarkup(
        [
          '<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 20 20">',
          '  <defs><path id="p" d="M0 0L5 5"/></defs>',
          '  <textPath href="#p">沿路径</textPath>',
          '  <textPath xlink:href="#local">本地路径</textPath>',
          '  <image href="data:image/png;base64,iVBORw0KGgo=" width="4" height="4"/>',
          '</svg>'
        ].join('')
      )
    );
    expect(safe).toContain('href="#p"');
    expect(safe).toContain('xlink:href="#local"');
    expect(safe).toMatch(/xmlns:xlink=/);
    expect(safe).toContain('data:image/png;base64,iVBORw0KGgo=');
  });

  it('拒绝危险 style 属性与 style 标签，保留安全内联样式与安全样式表', () => {
    const malicious = [
      '<svg xmlns="http://www.w3.org/2000/svg"><rect style="fill:url(https://evil.example/a)" width="4" height="4"/></svg>',
      '<svg xmlns="http://www.w3.org/2000/svg"><rect style="width:expression(window.__sanitizeXss = true)" width="4" height="4"/></svg>',
      '<svg xmlns="http://www.w3.org/2000/svg"><rect style="background:url(#local)" width="4" height="4"/></svg>',
      '<svg xmlns="http://www.w3.org/2000/svg"><style>@import url("https://evil.example/x.css");</style><rect width="4" height="4"/></svg>',
      '<svg xmlns="http://www.w3.org/2000/svg"><style>.x{fill:url(https://evil.example/x)}</style><rect class="x" width="4" height="4"/></svg>',
      '<svg xmlns="http://www.w3.org/2000/svg"><style>.x{width:expression(window.__sanitizeXss = true)}</style><rect width="4" height="4"/></svg>',
      '<svg xmlns="http://www.w3.org/2000/svg"><style>.x{background:url("//evil.example/x")}</style><rect width="4" height="4"/></svg>',
      '<svg xmlns="http://www.w3.org/2000/svg"><style>.x{background:u\\72 l(https://evil.example/x)}</style><rect width="4" height="4"/></svg>',
      '<svg xmlns="http://www.w3.org/2000/svg"><style>.x{behavior:url(https://evil.example/x.htc)}</style><rect width="4" height="4"/></svg>'
    ];
    for (const svg of malicious) {
      expect(sanitizeSvgMarkup(svg)).toBeNull();
    }

    const safe = expectWellFormedSvg(
      sanitizeSvgMarkup(
        [
          '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20">',
          '  <style>.label{fill:currentColor}</style>',
          '  <rect width="4" height="4" style="opacity:0.5;fill:currentColor" class="label"/>',
          '</svg>'
        ].join('')
      )
    );
    expect(safe).toContain('.label{fill:currentColor}');
    expect(safe).toContain('opacity:0.5');
  });

  it('拒绝命名空间事件属性与非标准 xmlns:*，保留标准 xmlns 与 xlink 声明', () => {
    const malicious = [
      '<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink"><rect xlink:onload="alert(1)"/></svg>',
      '<svg xmlns="http://www.w3.org/2000/svg"><rect foo:action="alert(1)"/></svg>',
      '<svg xmlns="http://www.w3.org/2000/svg" xmlns:foo="urn:foo"><rect width="4" height="4"/></svg>'
    ];
    for (const svg of malicious) {
      expect(sanitizeSvgMarkup(svg)).toBeNull();
    }

    const safe = expectWellFormedSvg(
      sanitizeSvgMarkup(
        '<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink"><use xlink:href="#a"/></svg>'
      )
    );
    expect(safe).toMatch(/xmlns="http:\/\/www\.w3\.org\/2000\/svg"/);
    expect(safe).toMatch(/xmlns:xlink="http:\/\/www\.w3\.org\/1999\/xlink"/);
  });

  it('移除展示属性中的外部 url() 引用，拒绝含外部引用或 javascript: 文本的输入保持策略一致', () => {
    const malicious =
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><defs><filter id="f"/></defs><rect width="5" height="5" fill="url(https://evil.example/g)" filter="url(#f)"/></svg>';
    expect(sanitizeSvgMarkup(malicious)).toBeNull();

    const safe = expectWellFormedSvg(
      sanitizeSvgMarkup(
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><defs><filter id="f"/></defs><rect width="5" height="5" filter="url(#f)"/></svg>'
      )
    );
    expect(safe).toContain('filter="url(#f)"');
  });

  it('合法文本中的 javascript: 不被误伤', () => {
    const safe = expectWellFormedSvg(
      sanitizeSvgMarkup(
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 20"><text x="1" y="14">javascript: 是协议</text></svg>'
      )
    );
    expect(safe).toContain('javascript: 是协议');
  });

  it('空串、纯文本与非 SVG 内容返回 null', () => {
    expect(sanitizeSvgMarkup('')).toBeNull();
    expect(sanitizeSvgMarkup('   \n\t ')).toBeNull();
    expect(sanitizeSvgMarkup('plain text')).toBeNull();
    expect(sanitizeSvgMarkup('<div>not svg</div>')).toBeNull();
    expect(sanitizeSvgMarkup('<html><body><p>html</p></body></html>')).toBeNull();
  });
});
