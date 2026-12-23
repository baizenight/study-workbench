import { attrByLocalName, isElement, textContent, type XmlElement } from './xml';

/**
 * 结构化 OMML（Office Math Markup Language）到 LaTeX 的转换器。
 * 约定：单字符/数字上下标不加花括号，复合内容加花括号；分式/根式/函数参数使用花括号；
 * 未识别的容器按文档顺序降级拼接子节点，保证公式内容不丢失。
 */

const LIM_LIKE_BASES = new Set([
  'lim',
  'max',
  'min',
  'sup',
  'inf',
  'limsup',
  'liminf',
  'argmax',
  'argmin',
  'det',
  'gcd',
  'lcm',
  'Pr'
]);

const KNOWN_FUNCTIONS = new Set([
  'sin',
  'cos',
  'tan',
  'cot',
  'sec',
  'csc',
  'arcsin',
  'arccos',
  'arctan',
  'sinh',
  'cosh',
  'tanh',
  'coth',
  'log',
  'ln',
  'lg',
  'exp',
  'lim',
  'max',
  'min',
  'sup',
  'inf',
  'limsup',
  'liminf',
  'det',
  'dim',
  'ker',
  'deg',
  'gcd',
  'arg',
  'Pr',
  'hom',
  'lcm'
]);

const NARY_OPERATORS: Record<string, string> = {
  '∑': '\\sum',
  '∏': '\\prod',
  '∐': '\\coprod',
  '∫': '\\int',
  '∬': '\\iint',
  '∭': '\\iiint',
  '∮': '\\oint',
  '⋃': '\\bigcup',
  '⋂': '\\bigcap',
  '⋁': '\\bigvee',
  '⋀': '\\bigwedge',
  '⨁': '\\bigoplus',
  '⨂': '\\bigotimes',
  '⨀': '\\bigodot',
  '⊔': '\\bigsqcup'
};

const ACCENTS: Record<string, string> = {
  '\u0302': 'hat',
  '^': 'hat',
  '\u0304': 'bar',
  '\u00af': 'bar',
  '\u0303': 'tilde',
  '~': 'tilde',
  '\u20d7': 'vec',
  '\u2192': 'vec',
  '\u0307': 'dot',
  '\u0308': 'ddot',
  '\u0301': 'acute',
  '\u0300': 'grave',
  '\u030c': 'check',
  '\u0306': 'breve'
};

function isMathTag(element: XmlElement): boolean {
  return element.prefix === 'm' || element.prefix === '';
}

function childByLocalName(element: XmlElement, localName: string): XmlElement | undefined {
  for (const child of element.children) {
    if (!isElement(child)) continue;
    if (child.localName === localName && isMathTag(child)) return child;
  }
  return undefined;
}

function childrenByLocalName(element: XmlElement, localName: string): XmlElement[] {
  const result: XmlElement[] = [];
  for (const child of element.children) {
    if (!isElement(child)) continue;
    if (child.localName === localName && isMathTag(child)) result.push(child);
  }
  return result;
}

function convertChild(element: XmlElement, localName: string): string {
  const child = childByLocalName(element, localName);
  return child ? convertMathElement(child) : '';
}

function isPropertyElement(element: XmlElement): boolean {
  return element.localName.endsWith('Pr');
}

function convertMathChildren(element: XmlElement): string {
  let output = '';
  for (const child of element.children) {
    if (!isElement(child)) continue;
    if (isPropertyElement(child)) continue;
    output += convertMathElement(child);
  }
  return output;
}

function convertRunText(element: XmlElement): string {
  let output = '';
  const visit = (node: XmlElement): void => {
    for (const child of node.children) {
      if (!isElement(child)) continue;
      if (isPropertyElement(child)) continue;
      if (child.localName === 't' && isMathTag(child)) {
        output += textContent(child);
        continue;
      }
      visit(child);
    }
  };
  visit(element);
  return output;
}

function isSingleAtom(text: string): boolean {
  const chars = Array.from(text);
  if (chars.length !== 1) return false;
  return /[\p{L}\p{N}]/u.test(chars[0]!);
}

/** 单字符原子不加花括号；多字符或复合表达式用花括号包裹。 */
function wrapAtom(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) return '';
  return isSingleAtom(trimmed) ? trimmed : `{${trimmed}}`;
}

function readValAttr(element: XmlElement | undefined): string | undefined {
  if (!element) return undefined;
  return attrByLocalName(element, 'val');
}

function flagValue(element: XmlElement | undefined): boolean {
  const value = readValAttr(element)?.trim().toLowerCase();
  return value === '1' || value === 'true' || value === 'on';
}

function convertSuperscript(element: XmlElement): string {
  const baseText = convertChild(element, 'e');
  const supText = convertChild(element, 'sup');
  const base = wrapAtom(baseText) || '{}';
  const sup = supText.trim();
  if (!sup) return wrapAtom(baseText);
  return `${base}^${wrapAtom(supText)}`;
}

function convertSubscript(element: XmlElement): string {
  const baseText = convertChild(element, 'e');
  const subText = convertChild(element, 'sub');
  const base = wrapAtom(baseText) || '{}';
  const sub = subText.trim();
  if (!sub) return wrapAtom(baseText);
  return `${base}_${wrapAtom(subText)}`;
}

function convertSubSup(element: XmlElement): string {
  const baseText = convertChild(element, 'e');
  const subText = convertChild(element, 'sub').trim();
  const supText = convertChild(element, 'sup').trim();
  const base = wrapAtom(baseText);
  if (!subText && !supText) return base;
  const head = base || '{}';
  let output = head;
  if (subText) output += `_${wrapAtom(subText)}`;
  if (supText) output += `^${wrapAtom(supText)}`;
  return output;
}

function convertPreScripts(element: XmlElement): string {
  const base = wrapAtom(convertChild(element, 'e'));
  const subText = convertChild(element, 'sub').trim();
  const supText = convertChild(element, 'sup').trim();
  let prefix = '';
  if (subText || supText) {
    prefix = `{}_{${subText}}`;
    if (supText) prefix += `^{${supText}}`;
  }
  return `${prefix}${base}`;
}

function convertFraction(element: XmlElement): string {
  const numerator = convertChild(element, 'num');
  const denominator = convertChild(element, 'den');
  return `\\frac{${numerator}}{${denominator}}`;
}

function convertRadical(element: XmlElement): string {
  const radPr = childByLocalName(element, 'radPr');
  const hideDegree = flagValue(radPr ? childByLocalName(radPr, 'degHide') : undefined);
  const degree = convertChild(element, 'deg').trim();
  const body = convertChild(element, 'e');
  if (degree && !hideDegree) return `\\sqrt[${degree}]{${body}}`;
  return `\\sqrt{${body}}`;
}

function mapNaryOperator(raw: string): string {
  const trimmed = raw.trim().replace(/\uFE0F/g, '');
  if (!trimmed) return '\\sum';
  const mapped = NARY_OPERATORS[trimmed];
  if (mapped) return mapped;
  if (trimmed.startsWith('\\')) return trimmed;
  return trimmed;
}

function convertNary(element: XmlElement): string {
  const naryPr = childByLocalName(element, 'naryPr');
  const chrElement = naryPr ? childByLocalName(naryPr, 'chr') : undefined;
  const chrRaw = chrElement ? (readValAttr(chrElement) ?? textContent(chrElement)) : '';
  const operator = mapNaryOperator(chrRaw);
  const subHidden = flagValue(naryPr ? childByLocalName(naryPr, 'subHide') : undefined);
  const supHidden = flagValue(naryPr ? childByLocalName(naryPr, 'supHide') : undefined);
  const sub = subHidden ? '' : convertChild(element, 'sub').trim();
  const sup = supHidden ? '' : convertChild(element, 'sup').trim();
  const body = convertChild(element, 'e').trim();
  let output = operator;
  if (sub) output += `_{${sub}}`;
  if (sup) output += `^{${sup}}`;
  if (body) output += `{${body}}`;
  return output;
}

function mapDelimiter(char: string): string {
  switch (char) {
    case '':
      return '.';
    case '{':
      return '\\{';
    case '}':
      return '\\}';
    case '⟨':
    case '〈':
      return '\\langle';
    case '⟩':
    case '〉':
      return '\\rangle';
    case '‖':
      return '\\|';
    case '⌊':
      return '\\lfloor';
    case '⌋':
      return '\\rfloor';
    case '⌈':
      return '\\lceil';
    case '⌉':
      return '\\rceil';
    case '∣':
      return '\\mid';
    default:
      return char;
  }
}

function delimiterValue(
  dPr: XmlElement | undefined,
  name: string,
  fallback: string
): string {
  if (!dPr) return fallback;
  const child = childByLocalName(dPr, name);
  if (!child) return fallback;
  const value = readValAttr(child);
  return value === undefined ? fallback : value;
}

function convertDelimiter(element: XmlElement): string {
  const dPr = childByLocalName(element, 'dPr');
  const begin = delimiterValue(dPr, 'begChr', '(');
  const end = delimiterValue(dPr, 'endChr', ')');
  const separator = delimiterValue(dPr, 'sepChr', '|');
  const bodies = childrenByLocalName(element, 'e');
  const rendered = bodies.map((body) => convertMathElement(body));
  const inner =
    rendered.length > 0
      ? rendered.join(separator === '' ? '' : mapDelimiter(separator))
      : convertMathChildren(element);
  return `\\left${mapDelimiter(begin)}${inner}\\right${mapDelimiter(end)}`;
}

function formatFunctionHead(name: string): string {
  if (name.startsWith('\\')) return name;
  if (KNOWN_FUNCTIONS.has(name)) return `\\${name}`;
  if (/^[A-Za-z]$/.test(name)) return name;
  return `\\operatorname{${name}}`;
}

function convertFunction(element: XmlElement): string {
  const name = convertChild(element, 'fName').trim();
  const argument = convertChild(element, 'e').trim();
  if (!name) return argument;
  const head = formatFunctionHead(name);
  if (!argument) return head;
  return `${head}{${argument}}`;
}

function limLikeCommand(base: string): string | null {
  const trimmed = base.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith('\\')) return trimmed;
  const operatorNameMatch = /^\\operatorname\{([^}]+)\}$/.exec(trimmed);
  if (operatorNameMatch) {
    const innerName = operatorNameMatch[1]!;
    if (LIM_LIKE_BASES.has(innerName)) return `\\${innerName}`;
  }
  return LIM_LIKE_BASES.has(trimmed) ? `\\${trimmed}` : null;
}

function convertLimLow(element: XmlElement): string {
  const base = convertChild(element, 'e');
  const limit = convertChild(element, 'lim').trim();
  const baseTrimmed = base.trim();
  const command = limLikeCommand(baseTrimmed);
  if (command) {
    return limit ? `${command}_{${limit}}` : command;
  }
  if (!baseTrimmed) return limit;
  return limit ? `\\underset{${limit}}{${baseTrimmed}}` : baseTrimmed;
}

function convertLimUpp(element: XmlElement): string {
  const base = convertChild(element, 'e');
  const limit = convertChild(element, 'lim').trim();
  const baseTrimmed = base.trim();
  const command = limLikeCommand(baseTrimmed);
  if (command) {
    return limit ? `${command}^{${limit}}` : command;
  }
  if (!baseTrimmed) return limit;
  return limit ? `\\overset{${limit}}{${baseTrimmed}}` : baseTrimmed;
}

function convertAccent(element: XmlElement): string {
  const accPr = childByLocalName(element, 'accPr');
  const chrElement = accPr ? childByLocalName(accPr, 'chr') : undefined;
  const chr = chrElement ? (readValAttr(chrElement) ?? textContent(chrElement)) : '\u0302';
  const command = ACCENTS[chr] ?? 'hat';
  const body = convertChild(element, 'e');
  return `\\${command}{${body}}`;
}

function convertBar(element: XmlElement): string {
  const barPr = childByLocalName(element, 'barPr');
  const posElement = barPr ? childByLocalName(barPr, 'pos') : undefined;
  const position = (readValAttr(posElement) ?? '').trim().toLowerCase();
  const body = convertChild(element, 'e');
  return position === 'bot' ? `\\underline{${body}}` : `\\overline{${body}}`;
}

function convertEquationArray(element: XmlElement): string {
  const rows = childrenByLocalName(element, 'e').map((row) =>
    convertMathElement(row).trim()
  );
  if (rows.length === 0) return '';
  return `\\begin{aligned}${rows.join(' \\\\ ')}\\end{aligned}`;
}

function convertMathElement(element: XmlElement): string {
  switch (element.localName) {
    case 'oMath':
      return convertMathChildren(element);
    case 'oMathPara': {
      const lines = childrenByLocalName(element, 'oMath').map((line) =>
        convertMathElement(line)
      );
      if (lines.length > 0) return lines.join(' \\\\ ');
      return convertMathChildren(element);
    }
    case 'r':
      return convertRunText(element);
    case 't':
      return textContent(element);
    case 'sSup':
      return convertSuperscript(element);
    case 'sSub':
      return convertSubscript(element);
    case 'sSubSup':
      return convertSubSup(element);
    case 'sPre':
      return convertPreScripts(element);
    case 'f':
      return convertFraction(element);
    case 'rad':
      return convertRadical(element);
    case 'nary':
      return convertNary(element);
    case 'd':
      return convertDelimiter(element);
    case 'func':
      return convertFunction(element);
    case 'limLow':
      return convertLimLow(element);
    case 'limUpp':
      return convertLimUpp(element);
    case 'acc':
      return convertAccent(element);
    case 'bar':
      return convertBar(element);
    case 'eqArr':
      return convertEquationArray(element);
    default:
      return convertMathChildren(element);
  }
}

/** 将 OMML 根节点（oMath/oMathPara 或 a14:m 包装）转换为归一化空格的 LaTeX 字符串。 */
export function ommlToLatex(element: XmlElement): string {
  return convertMathElement(element).replace(/\s+/g, ' ').trim();
}
