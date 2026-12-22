import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { WINDOW_BACKGROUND_BY_THEME } from '../../src/main/window-options';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const rendererDir = path.join(repoRoot, 'src', 'renderer');
const tokensPath = path.join(rendererDir, 'styles', 'tokens.css');
const appCssPath = path.join(rendererDir, 'styles', 'app.css');
const indexHtmlPath = path.join(repoRoot, 'index.html');

interface CssRule {
  selector: string;
  body: string;
}

interface CssDeclaration {
  property: string;
  value: string;
}

const DARK_BG = '#17151f';
const LIGHT_BG = '#f3f0e8';

const REQUIRED_THEME_TOKENS = [
  '--color-bg',
  '--color-surface',
  '--color-surface-raised',
  '--color-surface-glass',
  '--color-text',
  '--color-text-muted',
  '--color-text-faint',
  '--color-border',
  '--color-border-strong',
  '--color-accent',
  '--color-accent-hover',
  '--color-accent-soft',
  '--color-accent-pink',
  '--color-accent-peach',
  '--color-success',
  '--color-warning',
  '--color-danger',
  '--color-danger-soft',
  '--color-nav-active-bg',
  '--color-nav-active-text',
  '--color-window-btn',
  '--color-window-close-bg',
  '--color-ring-start',
  '--color-ring-end',
  '--color-chart-line-start',
  '--color-chart-fill-start',
  '--color-chart-grid',
  '--color-tile-purple',
  '--color-tile-warm',
  '--color-tile-mint',
  '--gradient-brand',
  '--gradient-primary',
  '--gradient-title',
  '--gradient-hero',
  '--gradient-aurora',
  '--gradient-sidebar',
  '--shadow-sm',
  '--shadow-md',
  '--shadow-lg',
  '--shadow-window',
  '--shadow-card'
] as const;

const REQUIRED_SHARED_TOKENS = [
  '--font-sans',
  '--font-display',
  '--font-mono',
  '--space-4',
  '--space-8',
  '--radius-sm',
  '--radius-card',
  '--radius-panel',
  '--radius-xl',
  '--radius-full',
  '--sidebar-width',
  '--titlebar-height',
  '--window-inset',
  '--window-gap',
  '--window-radius',
  '--text-hero',
  '--text-timer',
  '--focus-ring',
  '--transition-fast'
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

function stripCssComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, '');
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

function selectorsThemeRoot(selector: string, theme: 'dark' | 'light'): boolean {
  const pattern = new RegExp(`^\\[data-theme\\s*=\\s*(['"])${theme}\\1\\]$`);
  return splitSelectors(selector).some((part) => pattern.test(part));
}

function themeTokens(rules: readonly CssRule[], theme: 'dark' | 'light'): Map<string, string> {
  const themeRules = rules.filter((rule) => selectorsThemeRoot(rule.selector, theme));
  return collectCustomProperties(themeRules);
}

function missingTokens(tokens: ReadonlyMap<string, string>, names: readonly string[]): string[] {
  return names.filter((name) => {
    const value = tokens.get(name);
    return value === undefined || value.trim().length === 0;
  });
}

function readFilesRecursive(dir: string, extension: string): string[] {
  const files: string[] = [];
  const entries = fs
    .readdirSync(dir, { withFileTypes: true })
    .sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...readFilesRecursive(fullPath, extension));
    } else if (entry.isFile() && entry.name.endsWith(extension)) {
      files.push(fullPath);
    }
  }
  return files;
}

/**
 * 只识别典型的十六进制颜色与 rgb/hsl 函数字面量。
 * 已排除 SVG url(#id) 引用；路由字符串（如 #/home）因 / 不是十六进制不会命中。
 */
function findHardcodedColorLiterals(source: string): string[] {
  const withoutSvgUrlReferences = source.replace(/url\(\s*#[^)]*\)/g, 'url()');
  const hexMatches = withoutSvgUrlReferences.match(/#[0-9a-fA-F]{3,8}\b/g) ?? [];
  const functionMatches = withoutSvgUrlReferences.match(/\b(?:rgba?|hsla?)\s*\(/gi) ?? [];
  return [...hexMatches, ...functionMatches];
}

function readCssRules(filePath: string): CssRule[] {
  return parseCssRules(fs.readFileSync(filePath, 'utf8'));
}

describe('设计令牌与主题基线', () => {
  it('tokens.css 为暗色与亮色主题定义同一组语义令牌，关键令牌齐全', () => {
    expect(fs.existsSync(tokensPath)).toBe(true);
    const rules = readCssRules(tokensPath);
    const dark = themeTokens(rules, 'dark');
    const light = themeTokens(rules, 'light');

    expect(dark.size).toBeGreaterThan(0);
    expect(light.size).toBeGreaterThan(0);
    expect(missingTokens(dark, REQUIRED_THEME_TOKENS)).toEqual([]);
    expect(missingTokens(light, REQUIRED_THEME_TOKENS)).toEqual([]);
    expect([...light.keys()].sort()).toEqual([...dark.keys()].sort());

    const allTokens = collectCustomProperties(rules);
    expect(missingTokens(allTokens, REQUIRED_SHARED_TOKENS)).toEqual([]);
  });

  it('暗色/亮色 --color-bg 与主进程窗口底色严格一致', () => {
    const rules = readCssRules(tokensPath);
    const darkBg = (themeTokens(rules, 'dark').get('--color-bg') ?? '').trim().toLowerCase();
    const lightBg = (themeTokens(rules, 'light').get('--color-bg') ?? '').trim().toLowerCase();

    expect(darkBg).toBe(DARK_BG);
    expect(lightBg).toBe(LIGHT_BG);
    expect(WINDOW_BACKGROUND_BY_THEME.dark.trim().toLowerCase()).toBe(darkBg);
    expect(WINDOW_BACKGROUND_BY_THEME.light.trim().toLowerCase()).toBe(lightBg);
  });

  it('index.html 的 html 元素默认使用 data-theme="dark"', () => {
    const indexHtml = fs.readFileSync(indexHtmlPath, 'utf8');
    const htmlTag = indexHtml.match(/<html\b[^>]*>/i)?.[0] ?? '';
    expect(htmlTag).not.toBe('');
    expect(htmlTag).toMatch(/\bdata-theme\s*=\s*(['"])dark\1/i);
  });

  it('除 tokens.css 外渲染层 TSX 与 app.css 不含硬编码颜色', () => {
    const tsxFiles = readFilesRecursive(rendererDir, '.tsx');
    expect(tsxFiles.length).toBeGreaterThan(0);

    const tsxViolations = tsxFiles.flatMap((file) =>
      findHardcodedColorLiterals(fs.readFileSync(file, 'utf8')).map(
        (literal) => `${path.relative(repoRoot, file)}: ${literal}`
      )
    );
    expect(tsxViolations).toEqual([]);

    const appCss = stripCssComments(fs.readFileSync(appCssPath, 'utf8'));
    expect(findHardcodedColorLiterals(appCss)).toEqual([]);
    expect(appCss.match(/(?:linear|radial)-gradient\s*\(/gi) ?? []).toEqual([]);
  });

  it('app.css 的 border-radius / box-shadow / background 属性值不直接使用颜色字面量', () => {
    const rules = readCssRules(appCssPath);
    const propertiesToScan = new Set(['border-radius', 'box-shadow', 'background', 'background-color']);
    const violations: string[] = [];

    for (const rule of rules) {
      for (const declaration of parseDeclarations(rule.body)) {
        const property = declaration.property.toLowerCase();
        if (!propertiesToScan.has(property)) continue;

        const sanitized = declaration.value
          .replace(/var\([^)]*\)/g, ' ')
          .replace(/url\([^)]*\)/g, ' ')
          .replace(/(['"])[^'"]*\1/g, ' ');
        const words = sanitized.match(/[a-zA-Z][a-zA-Z-]*/g) ?? [];
        const offending = words.filter((word) => NAMED_COLORS.has(word.toLowerCase()));
        if (offending.length > 0) {
          violations.push(`${rule.selector} -> ${declaration.property}: ${declaration.value} (${offending.join(', ')})`);
        }
      }
    }

    expect(violations).toEqual([]);
  });

  it('标题栏可拖动、控制区 no-drag 与最大化状态规则存在', () => {
    const rules = readCssRules(appCssPath);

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

    const missingMaximizedTargets = ['.app-backdrop', '.window-frame', '.app-body', '.sidebar', '.app-main'].filter(
      (target) => !maximizedSelectors.some((selector) => selector.includes(target))
    );
    expect(missingMaximizedTargets).toEqual([]);
  });
});
