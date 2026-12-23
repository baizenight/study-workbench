// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { validateSvgForStorage } from '../../src/main/backend/svg-safety';
import { sanitizeSvgMarkup } from '../../src/renderer/drawing';
import {
  isAllowedSvgNamespaceDeclaration,
  isForbiddenSvgAttribute
} from '../../src/shared/svg-policy';

function mainAcceptsSvg(svg: string): boolean {
  try {
    validateSvgForStorage(svg);
    return true;
  } catch {
    return false;
  }
}

function assertSameVerdict(svg: string, expectedAccepted: boolean): string | null {
  const mainOk = mainAcceptsSvg(svg);
  const sanitized = sanitizeSvgMarkup(svg);
  expect(mainOk).toBe(expectedAccepted);
  expect(sanitized !== null).toBe(expectedAccepted);
  expect(mainOk).toBe(sanitized !== null);
  return sanitized;
}

const SVG_OPEN = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20">';

describe('SVG 主进程校验与渲染端消毒跨端一致性', () => {
  it('共享策略同时拒绝命名空间事件属性（全名与本地名）与非标准 xmlns:*', () => {
    expect(isForbiddenSvgAttribute('xlink:onload')).toBe(true);
    expect(isForbiddenSvgAttribute('foo:action')).toBe(true);
    expect(isForbiddenSvgAttribute('onload')).toBe(true);
    expect(isForbiddenSvgAttribute('href')).toBe(false);
    expect(isAllowedSvgNamespaceDeclaration('xmlns', 'http://www.w3.org/2000/svg')).toBe(true);
    expect(isAllowedSvgNamespaceDeclaration('xmlns:xlink', 'http://www.w3.org/1999/xlink')).toBe(
      true
    );
    expect(isAllowedSvgNamespaceDeclaration('xmlns:foo', 'urn:foo')).toBe(false);
  });

  it.each([
    [
      'xlink:onload',
      `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink"><rect xlink:onload="alert(1)"/></svg>`
    ],
    ['foo:action', `${SVG_OPEN}<rect foo:action="alert(1)"/></svg>`],
    ['xmlns:foo', `${SVG_OPEN.replace('>', ' xmlns:foo="urn:foo">')}<rect width="4" height="4"/></svg>`],
    [
      '不安全 style 标签',
      `${SVG_OPEN}<style>@import url("https://evil.example/x.css");</style><rect width="4" height="4"/></svg>`
    ],
    [
      '不安全 style 标签 url()',
      `${SVG_OPEN}<style>.x{fill:url(https://evil.example/x)}</style><rect class="x" width="4" height="4"/></svg>`
    ],
    [
      '不安全 image 外链',
      `${SVG_OPEN}<image href="https://evil.example/x.png" width="4" height="4"/></svg>`
    ],
    [
      '不安全 image data:image/svg+xml',
      `${SVG_OPEN}<image href="data:image/svg+xml;base64,PHN2Zy8+" width="4" height="4"/></svg>`
    ],
    [
      '危险内联 style 属性',
      `${SVG_OPEN}<rect style="fill:url(https://evil.example/x)" width="4" height="4"/></svg>`
    ]
  ])('拒绝 %s，两端判定一致', (_name, svg) => {
    assertSameVerdict(svg, false);
  });

  it('接受默认安全 SVG（含安全 style 标签、本地片段引用与内嵌光栅图）', () => {
    const safe = [
      SVG_OPEN.replace('>', '><defs><linearGradient id="g"><stop offset="0%" stop-color="#336699"/></linearGradient></defs>'),
      '<style>.safe { fill: url(#g); }</style>',
      '<rect class="safe" fill="url(#g)" style="opacity:0.5" width="10" height="10"/>',
      '<use href="#g"/>',
      '<image href="data:image/png;base64,iVBORw0KGgo=" width="4" height="4"/>',
      '</svg>'
    ].join('');
    const sanitized = assertSameVerdict(safe, true);
    expect(sanitized).not.toBeNull();
    expect(sanitized).toMatch(/^<svg\b/);
    expect(sanitized).toContain('<rect');
  });

  it('合法文本中的 javascript: 不被误伤，两端均接受并保留文本', () => {
    const svg =
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 20"><text x="1" y="14">javascript: 是协议</text></svg>';
    const sanitized = assertSameVerdict(svg, true);
    expect(sanitized).not.toBeNull();
    expect(sanitized).toContain('javascript: 是协议');
  });

  it('简单默认安全 SVG 两端均接受', () => {
    const svg =
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><rect width="10" height="10" fill="currentColor"/></svg>';
    assertSameVerdict(svg, true);
    assertSameVerdict('<svg viewBox="0 0 10 10"><rect width="10" height="10"/></svg>', true);
    assertSameVerdict('<svg><text>javascript: 是协议</text></svg>', true);
  });
});
