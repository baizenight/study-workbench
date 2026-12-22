// OMML 公式夹具：构造结构化 m:sSup / m:f，并用 fast-xml-parser 按标签结构校验而非仅文本匹配。
import { assert } from './shared.mjs';
import {
  childElements,
  childrenNamed,
  findElements,
  parseXml,
  tagName,
  textOf
} from './xml-tools.mjs';

export const MATH_NAMESPACE = 'http://schemas.openxmlformats.org/officeDocument/2006/math';
export const A14_NAMESPACE = 'http://schemas.microsoft.com/office/drawing/2010/main';

/** 单个块级公式段落：a:p > a14:m > m:oMathPara > m:oMathParaPr + m:oMath。 */
export function buildFormulaParagraph(innerMathXml) {
  return `          <a:p>
            <a14:m xmlns:a14="${A14_NAMESPACE}">
              <m:oMathPara>
                <m:oMathParaPr><m:jc m:val="centerGroup"/></m:oMathParaPr>
                <m:oMath>
                  ${innerMathXml}
                </m:oMath>
              </m:oMathPara>
            </a14:m>
          </a:p>`;
}

/** E = m + c^2：前三个 m:r 文本组成 "E = m"，随后 m:sSup(m:e=c, m:sup=2)。 */
export function buildEnergyMathXml() {
  return [
    '<m:r><m:t>E</m:t></m:r>',
    '<m:r><m:t> = </m:t></m:r>',
    '<m:r><m:t>m</m:t></m:r>',
    '<m:sSup>',
    '  <m:e><m:r><m:t>c</m:t></m:r></m:e>',
    '  <m:sup><m:r><m:t>2</m:t></m:r></m:sup>',
    '</m:sSup>'
  ].join('\n                  ');
}

/** 独立分式：m:f > m:num(a) + m:den(b)，对应 \frac{a}{b}。 */
export function buildFractionMathXml() {
  return [
    '<m:f>',
    '  <m:num><m:r><m:t>a</m:t></m:r></m:num>',
    '  <m:den><m:r><m:t>b</m:t></m:r></m:den>',
    '</m:f>'
  ].join('\n                  ');
}

/** 将受支持的 OMML 结构按标签渲染为 LaTeX（不使用 m:t 拼接捷径）。 */
function renderMathLatex(node) {
  const name = tagName(node);
  if (name === 'm:r') return textOf(node);
  if (name === 'm:sSup') {
    const base = childrenNamed(node, 'm:e').map(renderMathLatex).join('');
    const sup = childrenNamed(node, 'm:sup').map(renderMathLatex).join('');
    assert(base.length > 0 && sup.length > 0, `OMML m:sSup 缺少 m:e 或 m:sup：base=${JSON.stringify(base)} sup=${JSON.stringify(sup)}`);
    return `${base}^${sup}`;
  }
  if (name === 'm:f') {
    const num = childrenNamed(node, 'm:num').map(renderMathLatex).join('');
    const den = childrenNamed(node, 'm:den').map(renderMathLatex).join('');
    assert(num.length > 0 && den.length > 0, `OMML m:f 缺少 m:num 或 m:den：num=${JSON.stringify(num)} den=${JSON.stringify(den)}`);
    return `\\frac{${num}}{${den}}`;
  }
  if (name === 'm:oMathParaPr') return '';
  if (name === 'm:oMath' || name === 'm:oMathPara' || name === 'm:e' || name === 'm:num' || name === 'm:den') {
    return childElements(node).map(renderMathLatex).join('');
  }
  return childElements(node).map(renderMathLatex).join('');
}

/**
 * 校验第 3 页幻灯片中的结构化 OMML：
 * 1) 两个 m:oMathPara；2) 第一个含 m:sSup(c, 2) 且前缀 runs 为 "E = m"；3) 第二个含 m:f(num=a, den=b)。
 */
export function inspectStructuredOmml(slideXml, label) {
  const doc = parseXml(slideXml);
  const paragraphs = findElements(doc, 'm:oMathPara');
  assert(paragraphs.length === 2, `${label}: 应包含 2 个 m:oMathPara（能量公式与分式），实际 ${paragraphs.length}`);
  const supCount = findElements(doc, 'm:sSup').length;
  const fractionCount = findElements(doc, 'm:f').length;
  assert(supCount === 1, `${label}: 应包含且仅包含 1 个 m:sSup，实际 ${supCount}`);
  assert(fractionCount === 1, `${label}: 应包含且仅包含 1 个 m:f，实际 ${fractionCount}`);

  const mathNodes = paragraphs.map((paragraph) => {
    const oMathChildren = childrenNamed(paragraph, 'm:oMath');
    assert(oMathChildren.length === 1, `${label}: 每个 m:oMathPara 应包含 1 个 m:oMath`);
    return oMathChildren[0];
  });

  const energyMath = mathNodes[0];
  const energyChildren = childElements(energyMath).map((child) => tagName(child));
  assert(
    energyChildren.length === 4 &&
      energyChildren[0] === 'm:r' &&
      energyChildren[1] === 'm:r' &&
      energyChildren[2] === 'm:r' &&
      energyChildren[3] === 'm:sSup',
    `${label}: 能量公式应为 m:r,m:r,m:r,m:sSup 结构，实际 ${energyChildren.join(',')}`
  );
  const prefix = childrenNamed(energyMath, 'm:r').map((run) => textOf(run)).join('');
  assert(prefix === 'E = m', `${label}: 能量公式 m:r 前缀应为 "E = m"，实际 ${JSON.stringify(prefix)}`);
  const sup = childrenNamed(energyMath, 'm:sSup')[0];
  const supBase = childrenNamed(sup, 'm:e')
    .map((node) => childrenNamed(node, 'm:r').map((run) => textOf(run)).join(''))
    .join('')
    .trim();
  const supExponent = childrenNamed(sup, 'm:sup')
    .map((node) => childrenNamed(node, 'm:r').map((run) => textOf(run)).join(''))
    .join('')
    .trim();
  assert(supBase === 'c', `${label}: m:sSup 的 m:e 应仅含文本 c，实际 ${JSON.stringify(supBase)}`);
  assert(supExponent === '2', `${label}: m:sSup 的 m:sup 应仅含文本 2，实际 ${JSON.stringify(supExponent)}`);
  const energyLatex = renderMathLatex(energyMath);
  assert(energyLatex === 'E = mc^2', `${label}: 能量公式结构渲染应为 "E = mc^2"，实际 ${JSON.stringify(energyLatex)}`);

  const fractionMath = mathNodes[1];
  const fractionChildren = childElements(fractionMath).map((child) => tagName(child));
  assert(
    fractionChildren.length === 1 && fractionChildren[0] === 'm:f',
    `${label}: 分式公式应仅包含 m:f，实际 ${fractionChildren.join(',')}`
  );
  const fraction = childrenNamed(fractionMath, 'm:f')[0];
  const numerator = childrenNamed(fraction, 'm:num')
    .map((node) => childrenNamed(node, 'm:r').map((run) => textOf(run)).join(''))
    .join('')
    .trim();
  const denominator = childrenNamed(fraction, 'm:den')
    .map((node) => childrenNamed(node, 'm:r').map((run) => textOf(run)).join(''))
    .join('')
    .trim();
  assert(numerator === 'a', `${label}: m:f 的 m:num 应仅含文本 a，实际 ${JSON.stringify(numerator)}`);
  assert(denominator === 'b', `${label}: m:f 的 m:den 应仅含文本 b，实际 ${JSON.stringify(denominator)}`);
  const fractionLatex = renderMathLatex(fractionMath);
  assert(fractionLatex === '\\frac{a}{b}', `${label}: 分式结构渲染应为 "\\frac{a}{b}"，实际 ${JSON.stringify(fractionLatex)}`);

  const mathTexts = findElements(doc, 'm:t').map((node) => textOf(node));
  assert(
    !mathTexts.some((text) => text.includes('mc2') || text.includes('^') || text.includes('/')),
    `${label}: OMML 中不得存在扁平化/手写上标或分式文本：${JSON.stringify(mathTexts)}`
  );

  return {
    energy: { prefix, base: supBase, exponent: supExponent, latex: energyLatex },
    fraction: { numerator, denominator, latex: fractionLatex },
    summary: `OMML 结构 OK：oMathPara×2；m:sSup(m:e=c, m:sup=2) 与前缀 m:r "E = m" → "E = mc^2"；m:f(m:num=a, m:den=b) → "\\frac{a}{b}"`
  };
}
