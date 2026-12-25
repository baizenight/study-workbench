import { describe, expect, it } from 'vitest';
// 验证脚本使用纯 JS ESM（不在 tsconfig 声明范围内），这里直接导入真实实现做行为测试。
// @ts-expect-error - 无类型声明的验证脚本模块
import { assertRenderedView } from '../../scripts/lib/digest-verify/expectations.mjs';

function renderedPptxSnapshot(mathEls: Array<{ text: string; label?: string }>): Record<string, unknown> {
  return {
    text: '第 1 页幻灯片 第 3 页幻灯片 质能方程 常用公式对照表',
    headings: [{ text: '第 1 页幻灯片' }, { text: '第 3 页幻灯片' }],
    tables: [{ rows: 2, cells: ['质能方程', 'E = mc^2', '常用公式对照表'] }],
    mathEls,
    images: [{ alt: '图片位置：第 3 页幻灯片' }],
    figures: []
  };
}

const PPTX_EXPECTATIONS = {
  headings: [],
  headingsAny: ['第 1 页幻灯片', '第 3 页幻灯片'],
  requireAnyHeading: true,
  tableTokensAny: ['质能方程', 'E = mc^2', '常用公式对照表'],
  requireFormula: true,
  exactFormulas: ['E = mc^2', '\\frac{a}{b}'],
  forbiddenText: ['mc2'], // 可见文本不含扁平化公式；KaTeX 的排版字形在 aria-hidden 的 visual 层
  imageTokensAny: ['图片位置', '第 3 页幻灯片'],
  textTokens: []
};

describe('digest 真机验收的公式断言', () => {
  it('接受真实 KaTeX 的排版文本，并从 aria-label 读取原始 LaTeX', () => {
    const problems = assertRenderedView(
      renderedPptxSnapshot([
        { text: 'E=mc2', label: '块级公式：E = mc^2' },
        { text: 'ba', label: '块级公式：\\frac{a}{b}' }
      ]),
      PPTX_EXPECTATIONS
    );

    expect(problems).toEqual([]);
  });

  it('仍然拒绝缺少精确 LaTeX 依据的公式元素', () => {
    const problems = assertRenderedView(
      renderedPptxSnapshot([{ text: 'E=mc2' }, { text: 'ba' }]),
      PPTX_EXPECTATIONS
    );

    expect(problems.join('\n')).toContain('公式未按精确 LaTeX 文本');
  });
});
