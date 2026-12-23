import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { digestPptx } from '../../src/main/backend/digest/pptx-digest';
import {
  buildPptxZip,
  slideXml,
  textShapeXml,
  titleShapeXml
} from './pptx-digest-fixtures';

/** 构造真实的 OMML 结构（而非把 ^、\frac 写进单个 m:t 文本）。 */
const mr = (text: string): string => `<m:r><m:t>${text}</m:t></m:r>`;
const m = (tag: string, inner: string): string => `<m:${tag}>${inner}</m:${tag}>`;
const sSup = (base: string, sup: string): string =>
  `<m:sSup><m:e>${base}</m:e><m:sup>${sup}</m:sup></m:sSup>`;
const sSub = (base: string, sub: string): string =>
  `<m:sSub><m:e>${base}</m:e><m:sub>${sub}</m:sub></m:sSub>`;
const sSubSup = (base: string, sub: string, sup: string): string =>
  `<m:sSubSup><m:e>${base}</m:e><m:sub>${sub}</m:sub><m:sup>${sup}</m:sup></m:sSubSup>`;
const frac = (num: string, den: string): string =>
  `<m:f><m:num>${num}</m:num><m:den>${den}</m:den></m:f>`;
const rad = (body: string, deg = '', hideDeg = false): string =>
  `<m:rad><m:radPr>${hideDeg ? '<m:degHide m:val="1"/>' : ''}</m:radPr><m:deg>${deg}</m:deg><m:e>${body}</m:e></m:rad>`;
const nary = (chr: string, sub: string, sup: string, body: string): string =>
  `<m:nary><m:naryPr>${chr ? `<m:chr m:val="${chr}"/>` : ''}</m:naryPr><m:sub>${sub}</m:sub><m:sup>${sup}</m:sup><m:e>${body}</m:e></m:nary>`;
const delim = (
  open: string,
  close: string,
  bodies: string | readonly string[],
  sep = ''
): string => {
  const cells = (Array.isArray(bodies) ? bodies : [bodies]) as readonly string[];
  const content = cells.map((body) => `<m:e>${body}</m:e>`).join('');
  return `<m:d><m:dPr><m:begChr m:val="${open}"/><m:endChr m:val="${close}"/>${sep ? `<m:sepChr m:val="${sep}"/>` : ''}</m:dPr>${content}</m:d>`;
};
const func = (name: string, arg: string): string =>
  `<m:func><m:fName>${name}</m:fName><m:e>${arg}</m:e></m:func>`;
const limLow = (base: string, lim: string): string =>
  `<m:limLow><m:e>${base}</m:e><m:lim>${lim}</m:lim></m:limLow>`;
const limUpp = (base: string, lim: string): string =>
  `<m:limUpp><m:e>${base}</m:e><m:lim>${lim}</m:lim></m:limUpp>`;

function blockParagraph(mathXml: string): string {
  return `<a:p><a14:m><m:oMathPara><m:oMath>${mathXml}</m:oMath></m:oMathPara></a14:m></a:p>`;
}

function inlineParagraph(prefix: string, mathXml: string): string {
  return `<a:p><a:r><a:t>${prefix}</a:t></a:r><m:oMath>${mathXml}</m:oMath></a:p>`;
}

function digestParagraphs(paragraphs: string): string {
  const deck = buildPptxZip(
    [
      {
        number: 1,
        xml: slideXml(titleShapeXml('公式结构') + textShapeXml(paragraphs))
      }
    ],
    { presentationOrder: [1] }
  );
  return digestPptx(deck, { title: 'OMML 测试' });
}

function expectBlock(mathXml: string, expected: string): void {
  const markdown = digestParagraphs(blockParagraph(mathXml));
  expect(markdown).toContain(`$$${expected}$$`);
}

describe('digestPptx 结构化 OMML → LaTeX', () => {
  it('m:sSup(c,2) 输出 c^2 并保留公式中的空格', () => {
    const markdown = digestParagraphs(
      blockParagraph(`${mr('E')}${mr(' = ')}${mr('m')}${sSup(mr('c'), mr('2'))}`)
    );
    expect(markdown).toContain('$$E = mc^2$$');
    expect(markdown).not.toContain('mc2');
  });

  it('m:f 输出 \\frac{num}{den}，支持行内与块级', () => {
    const fraction = frac(mr('a'), mr('b'));
    expectBlock(fraction, String.raw`\frac{a}{b}`);
    const markdown = digestParagraphs(inlineParagraph('公式 ', fraction));
    expect(markdown).toContain(String.raw`公式 $\frac{a}{b}$`);
  });

  it('m:sSub / m:sSubSup 遵守单字符不加花括号、复合内容加花括号', () => {
    expectBlock(sSub(mr('x'), mr('i')), 'x_i');
    expectBlock(sSub(mr('x'), mr('i+1')), 'x_{i+1}');
    expectBlock(sSub(mr('ab'), mr('i')), '{ab}_i');
    expectBlock(sSubSup(mr('x'), mr('i'), mr('2')), 'x_i^2');
    expectBlock(sSup(sSub(mr('x'), mr('i')), mr('2')), '{x_i}^2');
    expectBlock(sSup(mr('c'), mr('n+1')), 'c^{n+1}');
  });

  it('m:rad 输出平方根与带次数根式，并尊重 degHide', () => {
    expectBlock(rad(mr('x')), String.raw`\sqrt{x}`);
    expectBlock(rad(mr('x'), mr('3')), String.raw`\sqrt[3]{x}`);
    expectBlock(rad(mr('x'), mr('3'), true), String.raw`\sqrt{x}`);
    expectBlock(rad(frac(mr('a'), mr('b'))), String.raw`\sqrt{\frac{a}{b}}`);
  });

  it('m:nary 映射求和/连乘/积分并省略空上下限', () => {
    expectBlock(
      nary('∑', mr('i=1'), mr('n'), sSub(mr('x'), mr('i'))),
      String.raw`\sum_{i=1}^{n}{x_i}`
    );
    expectBlock(
      nary('∏', mr('k=1'), '', sSub(mr('a'), mr('k'))),
      String.raw`\prod_{k=1}{a_k}`
    );
    expectBlock(nary('∫', mr('0'), mr('1'), mr('x dx')), String.raw`\int_{0}^{1}{x dx}`);
    expectBlock(nary('∫', '', '', mr('f(x)dx')), String.raw`\int{f(x)dx}`);
    expectBlock(nary('', '', mr('n'), mr('i')), String.raw`\sum^{n}{i}`);
  });

  it('m:d 渲染可伸缩定界符与分隔符', () => {
    expectBlock(
      delim('(', ')', frac(mr('a'), mr('b'))),
      String.raw`\left(\frac{a}{b}\right)`
    );
    expectBlock(delim('{', '}', mr('x')), String.raw`\left\{x\right\}`);
    expectBlock(delim('[', ']', [mr('x'), mr('y')], ','), String.raw`\left[x,y\right]`);
  });

  it('m:func 识别标准函数名并为未知函数使用 \\operatorname', () => {
    expectBlock(func(mr('sin'), mr('x')), String.raw`\sin{x}`);
    expectBlock(func(mr('foo'), mr('x')), String.raw`\operatorname{foo}{x}`);
    expectBlock(
      func(limLow(mr('lim'), mr('x \\to 0')), mr('f(x)')),
      String.raw`\lim_{x \to 0}{f(x)}`
    );
  });

  it('m:limLow / m:limUpp 支持 lim 类函数与一般底数', () => {
    expectBlock(limLow(mr('lim'), mr('x \\to 0')), String.raw`\lim_{x \to 0}`);
    expectBlock(limLow(mr('a'), mr('k')), String.raw`\underset{k}{a}`);
    expectBlock(limUpp(mr('lim'), mr('n')), String.raw`\lim^{n}`);
    expectBlock(limUpp(mr('x'), mr('n')), String.raw`\overset{n}{x}`);
  });

  it('m:acc / m:bar / m:eqArr 与嵌套结构', () => {
    const hat = String.fromCodePoint(0x0302);
    const arrow = String.fromCodePoint(0x20d7);
    expectBlock(
      `<m:acc><m:accPr><m:chr m:val="${hat}"/></m:accPr><m:e>${mr('x')}</m:e></m:acc>`,
      String.raw`\hat{x}`
    );
    expectBlock(
      `<m:acc><m:accPr><m:chr m:val="${arrow}"/></m:accPr><m:e>${mr('v')}</m:e></m:acc>`,
      String.raw`\vec{v}`
    );
    expectBlock(
      `<m:bar><m:barPr/><m:e>${mr('x')}</m:e></m:bar>`,
      String.raw`\overline{x}`
    );
    expectBlock(
      `<m:bar><m:barPr><m:pos m:val="bot"/></m:barPr><m:e>${mr('x')}</m:e></m:bar>`,
      String.raw`\underline{x}`
    );
    expectBlock(
      `<m:eqArr><m:e>${mr('a=b')}</m:e><m:e>${mr('c=d')}</m:e></m:eqArr>`,
      String.raw`\begin{aligned}a=b \\ c=d\end{aligned}`
    );
    expectBlock(
      rad(frac(sSup(mr('x'), mr('2')), sSub(mr('y'), mr('1')))),
      String.raw`\sqrt{\frac{x^2}{y_1}}`
    );
  });

  it('保留公式内的普通文本与嵌套花括号内容', () => {
    const markdown = digestParagraphs(
      blockParagraph(`${mr('f')}${delim('(', ')', sSub(mr('x'), mr('0')))}`)
    );
    expect(markdown).toContain('$$f\\left(x_0\\right)$$');
    expect(digestParagraphs(blockParagraph(mr('a^2+b^2=c^2')))).toContain(
      '$$a^2+b^2=c^2$$'
    );
  });

  it('真实夹具 sample-slides.pptx 的结构化 OMML 输出精确匹配', () => {
    const fixturePath = path.resolve(__dirname, '../fixtures/digest/sample-slides.pptx');
    const bytes = new Uint8Array(readFileSync(fixturePath));
    const markdown = digestPptx(bytes, { title: '夹具' });
    expect(markdown).toContain('$$E = mc^2$$');
    expect(markdown).toContain('$$\\frac{a}{b}$$');
    expect(markdown).not.toContain('mc2');
  });
});
