import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { WINDOW_BACKGROUND_BY_THEME } from '../../src/main/window-options';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const rendererDir = path.join(repoRoot, 'src', 'renderer');
const tokensPath = path.join(rendererDir, 'styles', 'tokens.css');
const indexHtmlPath = path.join(repoRoot, 'index.html');

type Theme = 'dark' | 'light';
const THEMES: readonly Theme[] = ['dark', 'light'];
const MIN_CONTRAST = 4.5;

interface CssRule {
  selector: string;
  body: string;
}

interface CssDeclaration {
  property: string;
  value: string;
}

interface CssFile {
  filePath: string;
  relativePath: string;
  content: string;
  clean: string;
}

interface RgbaColor {
  r: number;
  g: number;
  b: number;
  a: number;
}

const REQUIRED_THEME_TOKENS = [
  '--color-bg',
  '--color-main',
  '--color-sidebar',
  '--color-surface',
  '--color-text',
  '--color-text-muted',
  '--color-text-faint',
  '--color-accent',
  '--color-success',
  '--color-success-soft',
  '--color-warning',
  '--color-warning-soft',
  '--color-danger',
  '--color-danger-soft',
  '--color-on-brand',
  '--color-on-gradient',
  '--gradient-brand',
  '--gradient-primary',
  '--gradient-aurora',
  '--shadow-card'
] as const;

const REQUIRED_SHARED_TOKENS = [
  '--font-sans',
  '--space-4',
  '--radius-card',
  '--sidebar-width',
  '--titlebar-height'
] as const;

const NAMED_COLORS = new Set([
  'aliceblue',
  'antiquewhite',
  'aqua',
  'aquamarine',
  'azure',
  'beige',
  'bisque',
  'black',
  'blanchedalmond',
  'blue',
  'blueviolet',
  'brown',
  'burlywood',
  'cadetblue',
  'chartreuse',
  'chocolate',
  'coral',
  'cornflowerblue',
  'cornsilk',
  'crimson',
  'cyan',
  'darkblue',
  'darkcyan',
  'darkgoldenrod',
  'darkgray',
  'darkgreen',
  'darkgrey',
  'darkkhaki',
  'darkmagenta',
  'darkolivegreen',
  'darkorange',
  'darkorchid',
  'darkred',
  'darksalmon',
  'darkseagreen',
  'darkslateblue',
  'darkslategray',
  'darkslategrey',
  'darkturquoise',
  'darkviolet',
  'deeppink',
  'deepskyblue',
  'dimgray',
  'dimgrey',
  'dodgerblue',
  'firebrick',
  'floralwhite',
  'forestgreen',
  'fuchsia',
  'gainsboro',
  'ghostwhite',
  'gold',
  'goldenrod',
  'gray',
  'green',
  'greenyellow',
  'grey',
  'honeydew',
  'hotpink',
  'indianred',
  'indigo',
  'ivory',
  'khaki',
  'lavender',
  'lavenderblush',
  'lawngreen',
  'lemonchiffon',
  'lightblue',
  'lightcoral',
  'lightcyan',
  'lightgoldenrodyellow',
  'lightgray',
  'lightgreen',
  'lightgrey',
  'lightpink',
  'lightsalmon',
  'lightseagreen',
  'lightskyblue',
  'lightslategray',
  'lightslategrey',
  'lightsteelblue',
  'lightyellow',
  'lime',
  'limegreen',
  'linen',
  'magenta',
  'maroon',
  'mediumaquamarine',
  'mediumblue',
  'mediumorchid',
  'mediumpurple',
  'mediumseagreen',
  'mediumslateblue',
  'mediumspringgreen',
  'mediumturquoise',
  'mediumvioletred',
  'midnightblue',
  'mintcream',
  'mistyrose',
  'moccasin',
  'navajowhite',
  'navy',
  'oldlace',
  'olive',
  'olivedrab',
  'orange',
  'orangered',
  'orchid',
  'palegoldenrod',
  'palegreen',
  'paleturquoise',
  'palevioletred',
  'papayawhip',
  'peachpuff',
  'peru',
  'pink',
  'plum',
  'powderblue',
  'purple',
  'rebeccapurple',
  'red',
  'rosybrown',
  'royalblue',
  'saddlebrown',
  'salmon',
  'sandybrown',
  'seagreen',
  'seashell',
  'sienna',
  'silver',
  'skyblue',
  'slateblue',
  'slategray',
  'slategrey',
  'snow',
  'springgreen',
  'steelblue',
  'tan',
  'teal',
  'thistle',
  'tomato',
  'turquoise',
  'violet',
  'wheat',
  'white',
  'whitesmoke',
  'yellow',
  'yellowgreen'
]);

const WHITE_CANVAS: RgbaColor = { r: 255, g: 255, b: 255, a: 1 };

function stripCssComments(css: string): string {
  // 保留换行，便于违规报告仍指向原始行号。
  return css.replace(/\/\*[\s\S]*?\*\//g, (comment) => comment.replace(/[^\n]/g, ' '));
}

function parseCssRules(css: string): CssRule[] {
  const clean = stripCssComments(css);
  const rules: CssRule[] = [];
  const blockPattern = /([^{}]+)\{([^{}]*)\}/g;
  let match: RegExpExecArray | null;
  while ((match = blockPattern.exec(clean)) !== null) {
    const selector = (match[1] ?? '').trim();
    const body = match[2] ?? '';
    if (selector.length > 0) {
      rules.push({ selector, body });
    }
  }
  return rules;
}

function splitSelectors(selector: string): string[] {
  return selector
    .split(',')
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
}

function parseDeclarations(body: string): CssDeclaration[] {
  const declarations: CssDeclaration[] = [];
  for (const chunk of body.split(';')) {
    const colonIndex = chunk.indexOf(':');
    if (colonIndex === -1) continue;
    const property = chunk.slice(0, colonIndex).trim();
    const value = chunk.slice(colonIndex + 1).trim();
    if (property.length > 0) {
      declarations.push({ property, value });
    }
  }
  return declarations;
}

function collectCustomProperties(rules: readonly CssRule[]): Map<string, string> {
  const tokens = new Map<string, string>();
  for (const rule of rules) {
    for (const declaration of parseDeclarations(rule.body)) {
      if (declaration.property.startsWith('--')) {
        tokens.set(declaration.property, declaration.value);
      }
    }
  }
  return tokens;
}

function isThemeSelectorPart(part: string, theme: Theme): boolean {
  const normalized = part.replace(/\s+/g, ' ').trim();
  const pattern = new RegExp(`^(?:(?:html|:root)\\s*)?\\[data-theme\\s*=\\s*(['"])${theme}\\1\\]$`);
  return pattern.test(normalized);
}

function selectorTargetsTheme(selector: string, theme: Theme): boolean {
  return splitSelectors(selector).some((part) => isThemeSelectorPart(part, theme));
}

function themeTokens(rules: readonly CssRule[], theme: Theme): Map<string, string> {
  const themeRules = rules.filter((rule) => selectorTargetsTheme(rule.selector, theme));
  return collectCustomProperties(themeRules);
}

function collectSharedCustomProperties(rules: readonly CssRule[]): Map<string, string> {
  const tokens = new Map<string, string>();
  for (const rule of rules) {
    if (selectorTargetsTheme(rule.selector, 'dark') || selectorTargetsTheme(rule.selector, 'light')) {
      continue;
    }
    for (const declaration of parseDeclarations(rule.body)) {
      if (declaration.property.startsWith('--')) {
        tokens.set(declaration.property, declaration.value);
      }
    }
  }
  return tokens;
}

function buildThemeVariables(rules: readonly CssRule[], theme: Theme): Map<string, string> {
  const merged = new Map(collectSharedCustomProperties(rules));
  for (const [name, value] of themeTokens(rules, theme)) {
    merged.set(name, value);
  }
  return merged;
}

function missingTokens(tokens: ReadonlyMap<string, string>, names: readonly string[]): string[] {
  return names.filter((name) => {
    const value = tokens.get(name);
    return value === undefined || value.trim().length === 0;
  });
}

/** 递归解析 var()，支持回退值并检测循环引用。 */
function resolveCssVars(
  value: string,
  vars: ReadonlyMap<string, string>,
  resolving: ReadonlySet<string> = new Set()
): string {
  let result = '';
  let cursor = 0;
  for (;;) {
    const start = value.indexOf('var(', cursor);
    if (start === -1) {
      result += value.slice(cursor);
      return result;
    }
    result += value.slice(cursor, start);
    let depth = 1;
    let index = start + 4;
    while (index < value.length && depth > 0) {
      const char = value[index];
      if (char === '(') depth += 1;
      else if (char === ')') depth -= 1;
      index += 1;
    }
    if (depth !== 0) {
      throw new Error(`var() 缺少右括号: ${value}`);
    }
    const inner = value.slice(start + 4, index - 1);
    let commaIndex = -1;
    let innerDepth = 0;
    for (let i = 0; i < inner.length; i += 1) {
      const char = inner[i];
      if (char === '(') innerDepth += 1;
      else if (char === ')') innerDepth -= 1;
      else if (char === ',' && innerDepth === 0) {
        commaIndex = i;
        break;
      }
    }
    const name = (commaIndex === -1 ? inner : inner.slice(0, commaIndex)).trim();
    const fallback = commaIndex === -1 ? undefined : inner.slice(commaIndex + 1).trim();
    if (!name.startsWith('--')) {
      throw new Error(`var() 名称非法: var(${inner})`);
    }
    if (resolving.has(name)) {
      throw new Error(`令牌 ${name} 存在循环引用`);
    }
    const raw = vars.get(name);
    if (raw === undefined) {
      if (fallback === undefined) {
        throw new Error(`引用了未定义的令牌 var(${name})`);
      }
      result += resolveCssVars(fallback, vars, resolving);
    } else {
      const nextResolving = new Set(resolving);
      nextResolving.add(name);
      result += resolveCssVars(raw.trim(), vars, nextResolving);
    }
    cursor = index;
  }
}

function resolveToken(name: string, vars: ReadonlyMap<string, string>): string {
  const raw = vars.get(name);
  if (raw === undefined || raw.trim().length === 0) {
    throw new Error(`令牌 ${name} 未定义或为空`);
  }
  return resolveCssVars(raw.trim(), vars, new Set([name])).trim();
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function parseRgbChannel(raw: string, whole: string): number {
  const token = raw.trim().toLowerCase();
  if (token.length === 0) {
    throw new Error(`无法解析颜色值 "${whole}"：缺少通道值`);
  }
  if (token.endsWith('%')) {
    const value = Number(token.slice(0, -1));
    if (!Number.isFinite(value)) throw new Error(`无法解析颜色值 "${whole}"`);
    return clamp((value / 100) * 255, 0, 255);
  }
  if (!/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(token)) {
    throw new Error(`无法解析颜色值 "${whole}"`);
  }
  const value = Number(token);
  if (!Number.isFinite(value)) throw new Error(`无法解析颜色值 "${whole}"`);
  return clamp(value, 0, 255);
}

function parseAlphaComponent(raw: string, whole: string): number {
  const token = raw.trim().toLowerCase();
  if (token.length === 0) throw new Error(`无法解析颜色值 "${whole}"：缺少透明度`);
  if (token.endsWith('%')) {
    const value = Number(token.slice(0, -1));
    if (!Number.isFinite(value)) throw new Error(`无法解析颜色值 "${whole}"`);
    return clamp(value / 100, 0, 1);
  }
  if (!/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(token)) {
    throw new Error(`无法解析颜色值 "${whole}"`);
  }
  const value = Number(token);
  if (!Number.isFinite(value)) throw new Error(`无法解析颜色值 "${whole}"`);
  return clamp(value, 0, 1);
}

function parseHue(raw: string, whole: string): number {
  const token = raw.trim().toLowerCase();
  const match = /^(-?(?:\d+\.?\d*|\.\d+))(deg|rad|grad|turn)?$/.exec(token);
  if (!match) throw new Error(`无法解析颜色值 "${whole}"：色相非法`);
  const value = Number(match[1] ?? '');
  const unit = match[2] ?? 'deg';
  if (!Number.isFinite(value)) throw new Error(`无法解析颜色值 "${whole}"`);
  if (unit === 'deg') return value;
  if (unit === 'rad') return (value * 180) / Math.PI;
  if (unit === 'grad') return value * 0.9;
  if (unit === 'turn') return value * 360;
  throw new Error(`无法解析颜色值 "${whole}"：色相单位非法`);
}

function hslToRgb(hue: number, saturation: number, lightness: number): { r: number; g: number; b: number } {
  const h = ((hue % 360) + 360) % 360;
  const s = clamp(saturation, 0, 1);
  const l = clamp(lightness, 0, 1);
  const chroma = (1 - Math.abs(2 * l - 1)) * s;
  const x = chroma * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = l - chroma / 2;
  let r = 0;
  let g = 0;
  let b = 0;
  if (h < 60) {
    r = chroma;
    g = x;
  } else if (h < 120) {
    r = x;
    g = chroma;
  } else if (h < 180) {
    g = chroma;
    b = x;
  } else if (h < 240) {
    g = x;
    b = chroma;
  } else if (h < 300) {
    r = x;
    b = chroma;
  } else {
    r = chroma;
    b = x;
  }
  return { r: (r + m) * 255, g: (g + m) * 255, b: (b + m) * 255 };
}

const BASIC_NAMED_COLORS: Record<string, RgbaColor> = {
  transparent: { r: 0, g: 0, b: 0, a: 0 },
  white: { r: 255, g: 255, b: 255, a: 1 },
  black: { r: 0, g: 0, b: 0, a: 1 }
};

function parseColor(input: string): RgbaColor {
  const value = input.trim().toLowerCase();
  if (value.length === 0) {
    throw new Error('无法解析空颜色值');
  }

  const basic = BASIC_NAMED_COLORS[value];
  if (basic) return { ...basic };

  if (value.startsWith('#')) {
    const digits = value.slice(1);
    if (!/^[0-9a-f]+$/.test(digits) || ![3, 4, 6, 8].includes(digits.length)) {
      throw new Error(`无法解析颜色值 "${input}"：十六进制格式非法`);
    }
    const parsePair = (index: number): number => parseInt(digits.slice(index, index + 2), 16);
    if (digits.length === 3 || digits.length === 4) {
      const r = parseInt(`${digits[0] ?? '0'}${digits[0] ?? '0'}`, 16);
      const g = parseInt(`${digits[1] ?? '0'}${digits[1] ?? '0'}`, 16);
      const b = parseInt(`${digits[2] ?? '0'}${digits[2] ?? '0'}`, 16);
      const a = digits.length === 4 ? parseInt(`${digits[3] ?? '0'}${digits[3] ?? '0'}`, 16) / 255 : 1;
      return { r, g, b, a };
    }
    const a = digits.length === 8 ? parsePair(6) / 255 : 1;
    return { r: parsePair(0), g: parsePair(2), b: parsePair(4), a };
  }

  const functional = /^(rgba?|hsla?)\(([\s\S]*)\)$/.exec(value);
  if (!functional) {
    throw new Error(`无法解析颜色值 "${input}"`);
  }
  const functionName = functional[1] ?? '';
  const body = (functional[2] ?? '').trim();
  let colorPart = body;
  let alphaPart: string | null = null;
  const slashIndex = body.indexOf('/');
  if (slashIndex !== -1) {
    colorPart = body.slice(0, slashIndex).trim();
    alphaPart = body.slice(slashIndex + 1).trim();
    if (alphaPart.includes('/')) {
      throw new Error(`无法解析颜色值 "${input}"`);
    }
  }

  let components: string[];
  if (colorPart.includes(',')) {
    if (alphaPart !== null) {
      throw new Error(`无法解析颜色值 "${input}"：混用逗号与斜杠语法`);
    }
    const parts = colorPart.split(',').map((part) => part.trim());
    if (parts.length === 4) {
      alphaPart = parts[3] ?? null;
      components = parts.slice(0, 3);
    } else if (parts.length === 3) {
      components = parts;
    } else {
      throw new Error(`无法解析颜色值 "${input}"：参数个数非法`);
    }
  } else {
    components = colorPart.split(/\s+/).filter((part) => part.length > 0);
    if (components.length === 4 && alphaPart === null) {
      alphaPart = components[3] ?? null;
      components = components.slice(0, 3);
    } else if (components.length !== 3) {
      throw new Error(`无法解析颜色值 "${input}"：参数个数非法`);
    }
  }

  const alpha = alphaPart === null ? 1 : parseAlphaComponent(alphaPart, input);
  if (functionName.startsWith('rgb')) {
    return {
      r: parseRgbChannel(components[0] ?? '', input),
      g: parseRgbChannel(components[1] ?? '', input),
      b: parseRgbChannel(components[2] ?? '', input),
      a: alpha
    };
  }

  const hue = parseHue(components[0] ?? '', input);
  const saturationRaw = (components[1] ?? '').trim().toLowerCase();
  const lightnessRaw = (components[2] ?? '').trim().toLowerCase();
  if (!saturationRaw.endsWith('%') || !lightnessRaw.endsWith('%')) {
    throw new Error(`无法解析颜色值 "${input}"：hsl 饱和度/亮度需为百分比`);
  }
  const saturation = Number(saturationRaw.slice(0, -1)) / 100;
  const lightness = Number(lightnessRaw.slice(0, -1)) / 100;
  if (!Number.isFinite(saturation) || !Number.isFinite(lightness)) {
    throw new Error(`无法解析颜色值 "${input}"`);
  }
  const rgb = hslToRgb(hue, saturation, lightness);
  return { r: rgb.r, g: rgb.g, b: rgb.b, a: alpha };
}

function blendColors(foreground: RgbaColor, background: RgbaColor): RgbaColor {
  const fgA = clamp(foreground.a, 0, 1);
  const bgA = clamp(background.a, 0, 1);
  const outA = fgA + bgA * (1 - fgA);
  if (outA <= 0) return { r: 0, g: 0, b: 0, a: 0 };
  return {
    r: (foreground.r * fgA + background.r * bgA * (1 - fgA)) / outA,
    g: (foreground.g * fgA + background.g * bgA * (1 - fgA)) / outA,
    b: (foreground.b * fgA + background.b * bgA * (1 - fgA)) / outA,
    a: outA
  };
}

/** 将可能半透明的颜色合成到不透明背板上，返回不透明颜色。 */
function flattenColor(color: RgbaColor, opaqueBackdrop: RgbaColor): RgbaColor {
  if (color.a >= 1) {
    return { r: color.r, g: color.g, b: color.b, a: 1 };
  }
  const blended = blendColors(color, { ...opaqueBackdrop, a: 1 });
  return { r: blended.r, g: blended.g, b: blended.b, a: 1 };
}

function srgbToLinear(channel: number): number {
  const value = clamp(channel, 0, 255) / 255;
  return value <= 0.04045 ? value / 12.92 : Math.pow((value + 0.055) / 1.055, 2.4);
}

function relativeLuminance(color: RgbaColor): number {
  return (
    0.2126 * srgbToLinear(color.r) + 0.7152 * srgbToLinear(color.g) + 0.0722 * srgbToLinear(color.b)
  );
}

function contrastRatio(foreground: RgbaColor, background: RgbaColor): number {
  const l1 = relativeLuminance(foreground);
  const l2 = relativeLuminance(background);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

function formatContrastFailure(
  theme: Theme,
  pair: string,
  foreground: string,
  background: string,
  ratio: number,
  threshold: number
): string {
  return `[${theme}] ${pair}: 前景 ${foreground} / 背景 ${background}，对比度 ${ratio.toFixed(
    2
  )}:1 < 阈值 ${threshold.toFixed(2)}:1`;
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

interface SolidPairOptions {
  threshold?: number;
  /** 当背景令牌本身半透明时，用它指定的不透明令牌作为合成背板。 */
  backgroundBackdropToken?: string;
}

function evaluateSolidPair(
  theme: Theme,
  vars: ReadonlyMap<string, string>,
  foregroundToken: string,
  backgroundToken: string,
  options: SolidPairOptions = {}
): string[] {
  const threshold = options.threshold ?? MIN_CONTRAST;
  const pairLabel = `${foregroundToken} on ${backgroundToken}`;
  try {
    const foregroundRaw = resolveToken(foregroundToken, vars);
    const backgroundRaw = resolveToken(backgroundToken, vars);
    const foregroundColor = parseColor(foregroundRaw);
    const backgroundColor = parseColor(backgroundRaw);

    let backdrop = WHITE_CANVAS;
    const backdropToken = options.backgroundBackdropToken;
    if (backdropToken !== undefined && backdropToken !== backgroundToken) {
      const backdropRaw = resolveToken(backdropToken, vars);
      backdrop = flattenColor(parseColor(backdropRaw), WHITE_CANVAS);
    }
    const opaqueBackground = flattenColor(backgroundColor, backdrop);
    const opaqueForeground = flattenColor(foregroundColor, opaqueBackground);
    const ratio = contrastRatio(opaqueForeground, opaqueBackground);
    if (ratio >= threshold) return [];
    return [formatContrastFailure(theme, pairLabel, foregroundRaw, backgroundRaw, ratio, threshold)];
  } catch (error) {
    return [`[${theme}] ${pairLabel}: ${describeError(error)}`];
  }
}

function evaluateSoftPair(
  theme: Theme,
  vars: ReadonlyMap<string, string>,
  foregroundToken: string,
  softBackgroundToken: string,
  baseToken: string
): string[] {
  const pairLabel = `${foregroundToken} on ${softBackgroundToken}（叠于 ${baseToken}）`;
  try {
    const foregroundRaw = resolveToken(foregroundToken, vars);
    const softRaw = resolveToken(softBackgroundToken, vars);
    const baseRaw = resolveToken(baseToken, vars);
    const foregroundColor = parseColor(foregroundRaw);
    const softColor = parseColor(softRaw);
    const baseColor = flattenColor(parseColor(baseRaw), WHITE_CANVAS);
    const effectiveBackground = flattenColor(softColor, baseColor);
    const effectiveForeground = flattenColor(foregroundColor, effectiveBackground);
    const ratio = contrastRatio(effectiveForeground, effectiveBackground);
    if (ratio >= MIN_CONTRAST) return [];
    return [
      formatContrastFailure(
        theme,
        pairLabel,
        foregroundRaw,
        `${softRaw} over ${baseRaw}`,
        ratio,
        MIN_CONTRAST
      )
    ];
  } catch (error) {
    return [`[${theme}] ${pairLabel}: ${describeError(error)}`];
  }
}

/** 按出现顺序提取渐变中的颜色停靠点；遇到无法识别的颜色语法时显式失败。 */
function extractGradientColorStops(gradientValue: string): string[] {
  if (/var\(/i.test(gradientValue)) {
    throw new Error(`渐变中仍有未解析的 var(): ${gradientValue}`);
  }
  if (/\b(?:oklch|oklab|lch|lab|hwb|color-mix|color)\s*\(/i.test(gradientValue)) {
    throw new Error(`渐变包含暂不支持的色彩函数: ${gradientValue}`);
  }
  const cleaned = gradientValue.replace(/url\([^)]*\)/gi, (match) => match.replace(/[^\n]/g, ' '));
  const stopPattern =
    /#[0-9a-fA-F]{8}\b|#[0-9a-fA-F]{6}\b|#[0-9a-fA-F]{4}\b|#[0-9a-fA-F]{3}\b|\b(?:rgba?|hsla?)\([^()]*\)|\btransparent\b/gi;
  const stops = [...cleaned.matchAll(stopPattern)].map((match) => match[0]);
  if (stops.length === 0) {
    throw new Error(`未能在渐变中解析出颜色停靠点: ${gradientValue}`);
  }
  return stops;
}

function evaluateGradientPair(
  theme: Theme,
  vars: ReadonlyMap<string, string>,
  gradientToken: string,
  foregroundToken: string
): string[] {
  try {
    const gradientRaw = resolveToken(gradientToken, vars);
    const stops = extractGradientColorStops(gradientRaw);
    const foregroundRaw = resolveToken(foregroundToken, vars);
    const foregroundColor = parseColor(foregroundRaw);

    let baseBackdrop = WHITE_CANVAS;
    try {
      const bgValue = vars.get('--color-bg');
      if (bgValue !== undefined) {
        baseBackdrop = flattenColor(parseColor(resolveToken('--color-bg', vars)), WHITE_CANVAS);
      }
    } catch {
      // --color-bg 自身的问题由其它断言报告；这里退回白色背板继续检查渐变停靠点。
    }

    const failures: string[] = [];
    stops.forEach((stop, index) => {
      const pairLabel = `${foregroundToken} on ${gradientToken} 停靠点#${index + 1}(${stop})`;
      try {
        const opaqueStop = flattenColor(parseColor(stop), baseBackdrop);
        const opaqueForeground = flattenColor(foregroundColor, opaqueStop);
        const ratio = contrastRatio(opaqueForeground, opaqueStop);
        if (ratio < MIN_CONTRAST) {
          failures.push(
            formatContrastFailure(theme, pairLabel, foregroundRaw, stop, ratio, MIN_CONTRAST)
          );
        }
      } catch (error) {
        failures.push(`[${theme}] ${pairLabel}: ${describeError(error)}`);
      }
    });
    return failures;
  } catch (error) {
    return [`[${theme}] ${foregroundToken} on ${gradientToken}: ${describeError(error)}`];
  }
}

function lineOfIndex(source: string, index: number): number {
  return source.slice(0, index).split('\n').length;
}

function readFilesRecursive(dir: string, extensions: readonly string[]): string[] {
  const files: string[] = [];
  const entries = fs
    .readdirSync(dir, { withFileTypes: true })
    .sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...readFilesRecursive(fullPath, extensions));
    } else if (entry.isFile() && extensions.some((extension) => entry.name.endsWith(extension))) {
      files.push(fullPath);
    }
  }
  return files;
}

function toPosixRelative(filePath: string): string {
  return path.relative(repoRoot, filePath).split(path.sep).join('/');
}

function listRenderCssFiles(): CssFile[] {
  return readFilesRecursive(rendererDir, ['.css']).map((filePath) => {
    const content = fs.readFileSync(filePath, 'utf8');
    return {
      filePath,
      relativePath: toPosixRelative(filePath),
      content,
      clean: stripCssComments(content)
    };
  });
}

function isTokensCss(file: CssFile): boolean {
  return path.resolve(file.filePath) === path.resolve(tokensPath);
}

function collectMatches(source: string, pattern: RegExp): RegExpExecArray[] {
  const flags = pattern.flags.includes('g') ? pattern.flags : `${pattern.flags}g`;
  const regex = new RegExp(pattern.source, flags);
  const matches: RegExpExecArray[] = [];
  let match: RegExpExecArray | null;
  while ((match = regex.exec(source)) !== null) {
    if (match[0].length === 0) {
      regex.lastIndex += 1;
      continue;
    }
    matches.push(match);
  }
  return matches;
}

function findCssColorLiteralViolations(file: CssFile): string[] {
  const sanitized = file.clean.replace(/url\(\s*#[^)]*\)/g, (match) =>
    match.replace(/[^\n]/g, ' ')
  );
  const violations: string[] = [];
  const hexPattern =
    /#(?:[0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{4}|[0-9a-fA-F]{3})(?![0-9a-zA-Z_-])/g;
  for (const match of collectMatches(sanitized, hexPattern)) {
    violations.push(
      `${file.relativePath}:${lineOfIndex(sanitized, match.index)} 硬编码十六进制颜色 ${match[0]}`
    );
  }
  const colorFunctionPattern =
    /\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color-mix|color)\s*\(/gi;
  for (const match of collectMatches(sanitized, colorFunctionPattern)) {
    violations.push(
      `${file.relativePath}:${lineOfIndex(sanitized, match.index)} 硬编码颜色函数 ${match[0].replace(
        /\s+/g,
        ''
      )}`
    );
  }
  const gradientPattern = /\b(?:repeating-)?(?:linear|radial|conic)-gradient\s*\(/gi;
  for (const match of collectMatches(sanitized, gradientPattern)) {
    violations.push(
      `${file.relativePath}:${lineOfIndex(sanitized, match.index)} 硬编码渐变 ${match[0].replace(
        /\s+/g,
        ''
      )}`
    );
  }
  return violations;
}

function mapNamedColorsInValue(value: string): string[] {
  const sanitized = value
    .replace(/\burl\((?:[^()]|\([^()]*\))*\)/gi, ' ')
    .replace(/\bvar\((?:[^()]|\([^()]*\))*\)/gi, ' ')
    .replace(/(['"])[^'"]*\1/g, ' ');
  const words = sanitized.match(/[a-zA-Z][a-zA-Z-]*/g) ?? [];
  return words.filter((word) => NAMED_COLORS.has(word.toLowerCase()));
}

function findCssNamedColorViolations(file: CssFile): string[] {
  const violations: string[] = [];
  for (const rule of parseCssRules(file.content)) {
    for (const declaration of parseDeclarations(rule.body)) {
      const offending = mapNamedColorsInValue(declaration.value);
      if (offending.length > 0) {
        violations.push(
          `${file.relativePath} ${rule.selector} -> ${declaration.property}: ${declaration.value} (${offending.join(
            ', '
          )})`
        );
      }
    }
  }
  return violations;
}

/** 保留字符串与换行，把 TS/TSX 注释替换为等长空白。 */
function stripTsComments(source: string): string {
  let output = '';
  let index = 0;
  let quote: "'" | '"' | '`' | null = null;
  while (index < source.length) {
    const char = source[index] ?? '';
    const next = source[index + 1];
    if (quote !== null) {
      output += char;
      if (char === '\\') {
        if (next !== undefined) {
          output += next;
          index += 2;
          continue;
        }
      } else if (char === quote) {
        quote = null;
      }
      index += 1;
      continue;
    }
    if (char === '/' && next === '/') {
      while (index < source.length && source[index] !== '\n') {
        output += ' ';
        index += 1;
      }
      continue;
    }
    if (char === '/' && next === '*') {
      output += '  ';
      index += 2;
      while (index < source.length && !(source[index] === '*' && source[index + 1] === '/')) {
        output += source[index] === '\n' ? '\n' : ' ';
        index += 1;
      }
      if (index < source.length) {
        output += '  ';
        index += 2;
      }
      continue;
    }
    if (char === "'" || char === '"' || char === '`') {
      quote = char;
    }
    output += char;
    index += 1;
  }
  return output;
}

function findTsHardcodedColorViolations(relativePath: string, source: string): string[] {
  const clean = stripTsComments(source);
  const sanitized = clean.replace(/url\(\s*#[^)]*\)/g, (match) => match.replace(/[^\n]/g, ' '));
  const violations: string[] = [];

  const hexPattern =
    /#(?:[0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{4}|[0-9a-fA-F]{3})(?![0-9a-zA-Z_-])/g;
  for (const match of collectMatches(sanitized, hexPattern)) {
    violations.push(
      `${relativePath}:${lineOfIndex(sanitized, match.index)} 硬编码十六进制颜色 ${match[0]}`
    );
  }

  const colorFunctionPattern =
    /\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color-mix|color)\s*\(/gi;
  for (const match of collectMatches(sanitized, colorFunctionPattern)) {
    violations.push(
      `${relativePath}:${lineOfIndex(sanitized, match.index)} 硬编码颜色函数 ${match[0].replace(
        /\s+/g,
        ''
      )}`
    );
  }

  // 命名颜色只在 style 对象 / JSX 颜色属性 / 内联 style 字符串等典型用法中识别，
  // 避免误报路由 "#/home"、fill="none"、stroke="currentColor" 等。
  const jsxAttributePattern =
    /\b(?:fill|stroke|stopColor|stop-color|floodColor|flood-color|lightingColor|lighting-color|color|caretColor|accentColor)\s*=\s*(?:"([^"]*)"|'([^']*)'|\{\s*(?:"([^"]*)"|'([^']*)')\s*\})/g;
  for (const match of collectMatches(sanitized, jsxAttributePattern)) {
    const attributeValue = match[1] ?? match[2] ?? match[3] ?? match[4] ?? '';
    const offending = mapNamedColorsInValue(attributeValue);
    if (offending.length > 0) {
      violations.push(
        `${relativePath}:${lineOfIndex(
          sanitized,
          match.index
        )} 硬编码命名颜色 ${match[0].trim()} (${offending.join(', ')})`
      );
    }
  }

  const styleObjectPattern =
    /\b(?:color|background|backgroundColor|backgroundImage|borderColor|outlineColor|fill|stroke|stopColor|textDecorationColor|caretColor|accentColor|boxShadow|textShadow)\s*:\s*(['"])([^'"]*)\1/g;
  for (const match of collectMatches(sanitized, styleObjectPattern)) {
    const styleValue = match[2] ?? '';
    const offending = mapNamedColorsInValue(styleValue);
    if (offending.length > 0) {
      violations.push(
        `${relativePath}:${lineOfIndex(
          sanitized,
          match.index
        )} 硬编码命名颜色 ${match[0].trim()} (${offending.join(', ')})`
      );
    }
  }

  const inlineStylePattern = /\bstyle\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  for (const match of collectMatches(sanitized, inlineStylePattern)) {
    const styleValue = match[1] ?? match[2] ?? '';
    const offending = mapNamedColorsInValue(styleValue);
    if (offending.length > 0) {
      violations.push(
        `${relativePath}:${lineOfIndex(
          sanitized,
          match.index
        )} 内联样式含硬编码命名颜色 ${match[0].trim()} (${offending.join(', ')})`
      );
    }
  }

  return violations;
}

function readTokensRules(): CssRule[] {
  return parseCssRules(fs.readFileSync(tokensPath, 'utf8'));
}

function readAllRenderCssRules(): CssRule[] {
  return listRenderCssFiles().flatMap((file) => parseCssRules(file.content));
}

describe('设计令牌与主题基线', () => {
  it('tokens.css 为暗色与亮色主题定义同一组语义令牌，关键令牌齐全', () => {
    expect(fs.existsSync(tokensPath)).toBe(true);
    const rules = readTokensRules();
    const dark = themeTokens(rules, 'dark');
    const light = themeTokens(rules, 'light');

    expect(dark.size).toBeGreaterThan(0);
    expect(light.size).toBeGreaterThan(0);
    expect(missingTokens(dark, REQUIRED_THEME_TOKENS)).toEqual([]);
    expect(missingTokens(light, REQUIRED_THEME_TOKENS)).toEqual([]);
    expect([...light.keys()].sort()).toEqual([...dark.keys()].sort());
    expect(
      [...dark.entries()].filter(([, value]) => value.trim().length === 0).map(([name]) => name)
    ).toEqual([]);
    expect(
      [...light.entries()].filter(([, value]) => value.trim().length === 0).map(([name]) => name)
    ).toEqual([]);

    const allTokens = collectCustomProperties(rules);
    expect(missingTokens(allTokens, REQUIRED_SHARED_TOKENS)).toEqual([]);
  });

  it('暗色/亮色 --color-bg 与主进程窗口底色严格一致', () => {
    const rules = readTokensRules();
    for (const theme of THEMES) {
      const vars = buildThemeVariables(rules, theme);
      const resolved = resolveToken('--color-bg', vars);
      const cssColor = parseColor(resolved);
      const windowColor = parseColor(WINDOW_BACKGROUND_BY_THEME[theme]);
      expect(
        {
          r: Math.round(cssColor.r),
          g: Math.round(cssColor.g),
          b: Math.round(cssColor.b),
          a: Number(cssColor.a.toFixed(4))
        },
        `[${theme}] tokens.css --color-bg=${resolved} 与主进程底色=${WINDOW_BACKGROUND_BY_THEME[theme]} 不一致`
      ).toEqual({
        r: Math.round(windowColor.r),
        g: Math.round(windowColor.g),
        b: Math.round(windowColor.b),
        a: Number(windowColor.a.toFixed(4))
      });
    }
  });

  it('index.html 不预设静态 data-theme，由 preload 在首帧前写入', () => {
    const indexHtml = fs.readFileSync(indexHtmlPath, 'utf8');
    const htmlTag = indexHtml.match(/<html\b[^>]*>/i)?.[0] ?? '';
    expect(htmlTag).not.toBe('');
    expect(htmlTag).not.toMatch(/\bdata-theme\s*=/i);
  });

  it('除 tokens.css 外所有渲染层 CSS 不含硬编码颜色或渐变字面量', () => {
    const cssFiles = listRenderCssFiles();
    const relativePaths = cssFiles.map((file) => file.relativePath);
    expect(relativePaths).toContain('src/renderer/styles/tokens.css');
    expect(relativePaths).toContain('src/renderer/styles/app.css');
    expect(relativePaths).toContain('src/renderer/styles/todo.css');

    const violations = cssFiles
      .filter((file) => !isTokensCss(file))
      .flatMap((file) => findCssColorLiteralViolations(file));
    expect(violations).toEqual([]);
  });

  it('除 tokens.css 外所有渲染层 CSS 声明不直接使用命名颜色', () => {
    const violations = listRenderCssFiles()
      .filter((file) => !isTokensCss(file))
      .flatMap((file) => findCssNamedColorViolations(file));
    expect(violations).toEqual([]);
  });

  it('渲染层所有 CSS 中 var(--*) 引用的自定义属性均已定义', () => {
    const cssFiles = listRenderCssFiles();
    expect(cssFiles.length).toBeGreaterThan(0);
    const defined = new Set<string>();
    for (const file of cssFiles) {
      for (const match of collectMatches(file.clean, /(--[a-zA-Z0-9_-]+)\s*:/g)) {
        if (match[1] !== undefined) defined.add(match[1]);
      }
    }

    const missing: string[] = [];
    for (const file of cssFiles) {
      for (const match of collectMatches(file.clean, /var\(\s*(--[a-zA-Z0-9_-]+)/g)) {
        const name = match[1];
        if (name !== undefined && !defined.has(name)) {
          missing.push(
            `${file.relativePath}:${lineOfIndex(file.clean, match.index)} 引用了未定义变量 ${name}`
          );
        }
      }
    }
    expect(missing).toEqual([]);
  });

  it('渲染层所有 TS/TSX 不含硬编码颜色', () => {
    const sourceFiles = readFilesRecursive(rendererDir, ['.ts', '.tsx']);
    expect(sourceFiles.length).toBeGreaterThan(0);
    const violations = sourceFiles.flatMap((file) =>
      findTsHardcodedColorViolations(toPosixRelative(file), fs.readFileSync(file, 'utf8'))
    );
    expect(violations).toEqual([]);
  });

  it('标题栏可拖动、控制区 no-drag 与最大化状态规则存在', () => {
    const rules = readAllRenderCssRules();

    const titleBarRules = rules.filter((rule) =>
      splitSelectors(rule.selector).some((selector) => selector === '.title-bar')
    );
    const hasDrag = titleBarRules
      .flatMap((rule) => parseDeclarations(rule.body))
      .some(
        (declaration) =>
          declaration.property.toLowerCase() === '-webkit-app-region' &&
          declaration.value.toLowerCase() === 'drag'
      );
    expect(hasDrag).toBe(true);

    const controlRules = rules.filter((rule) =>
      splitSelectors(rule.selector).some((selector) => selector.startsWith('.title-bar-control'))
    );
    const hasNoDrag = controlRules
      .flatMap((rule) => parseDeclarations(rule.body))
      .some(
        (declaration) =>
          declaration.property.toLowerCase() === '-webkit-app-region' &&
          declaration.value.toLowerCase().includes('no-drag')
      );
    expect(hasNoDrag).toBe(true);

    const normalizedSelectors = rules
      .flatMap((rule) => splitSelectors(rule.selector))
      .map((selector) => selector.replace(/\s+/g, ' '));
    const maximizedSelectors = normalizedSelectors.filter((selector) =>
      /html\[data-window-maximized\s*=\s*['"]true['"]\]/.test(selector)
    );
    expect(maximizedSelectors.length).toBeGreaterThan(0);

    const missingMaximizedTargets = ['.app-body', '.sidebar', '.app-main'].filter(
      (target) => !maximizedSelectors.some((selector) => selector.includes(target))
    );
    expect(missingMaximizedTargets).toEqual([]);
  });
});

describe('WCAG 2.1 对比度（A5）', () => {
  it('暗色/亮色文本层级令牌在四类表面背景上对比度均 >= 4.5', () => {
    const rules = readTokensRules();
    const textTokens = ['--color-text', '--color-text-muted', '--color-text-faint'] as const;
    const backgroundTokens = [
      '--color-bg',
      '--color-main',
      '--color-surface',
      '--color-sidebar'
    ] as const;
    const failures: string[] = [];

    for (const theme of THEMES) {
      const vars = buildThemeVariables(rules, theme);
      for (const foregroundToken of textTokens) {
        for (const backgroundToken of backgroundTokens) {
          failures.push(
            ...evaluateSolidPair(theme, vars, foregroundToken, backgroundToken, {
              backgroundBackdropToken: '--color-bg'
            })
          );
        }
      }
    }

    expect(failures).toEqual([]);
  });

  it('暗色/亮色状态色在背景/主区/卡片及 soft 底色上对比度均 >= 4.5', () => {
    const rules = readTokensRules();
    const statusPairs = [
      { foreground: '--color-success', soft: '--color-success-soft' },
      { foreground: '--color-warning', soft: '--color-warning-soft' },
      { foreground: '--color-danger', soft: '--color-danger-soft' }
    ] as const;
    const backgroundTokens = ['--color-bg', '--color-main', '--color-surface'] as const;
    const failures: string[] = [];

    for (const theme of THEMES) {
      const vars = buildThemeVariables(rules, theme);
      for (const { foreground, soft } of statusPairs) {
        for (const backgroundToken of backgroundTokens) {
          failures.push(
            ...evaluateSolidPair(theme, vars, foreground, backgroundToken, {
              backgroundBackdropToken: '--color-bg'
            })
          );
        }
        // soft 底色通常为半透明 rgba，按票要求叠在 --color-surface 上合成后计算。
        failures.push(...evaluateSoftPair(theme, vars, foreground, soft, '--color-surface'));
      }
    }

    expect(failures).toEqual([]);
  });

  it('渐变按钮文字 --color-on-gradient 在 --gradient-primary 及 hover 每个停靠点上对比度均 >= 4.5', () => {
    const rules = readTokensRules();
    const failures: string[] = [];

    for (const theme of THEMES) {
      const vars = buildThemeVariables(rules, theme);
      failures.push(
        ...evaluateGradientPair(theme, vars, '--gradient-primary', '--color-on-gradient')
      );
      if (vars.has('--gradient-primary-hover')) {
        failures.push(
          ...evaluateGradientPair(theme, vars, '--gradient-primary-hover', '--color-on-gradient')
        );
      }
    }

    // 说明：--gradient-brand 仅用于品牌图标/勾选标记等装饰性图形（.brand-mark、
    // .title-bar-brand-icon、.todo-check），不作为正文按钮文字底色，因此不套用文字 4.5:1 阈值。
    expect(failures).toEqual([]);
  });

  it('--color-accent 与 --color-accent-contrast 对比度 >= 4.5（两套主题定义时）', () => {
    const rules = readTokensRules();
    const failures: string[] = [];

    for (const theme of THEMES) {
      const vars = buildThemeVariables(rules, theme);
      if (vars.has('--color-accent') && vars.has('--color-accent-contrast')) {
        failures.push(
          ...evaluateSolidPair(theme, vars, '--color-accent-contrast', '--color-accent')
        );
      }
    }

    expect(failures).toEqual([]);
  });
});
