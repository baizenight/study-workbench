// @vitest-environment jsdom
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const statsCssPath = path.join(repoRoot, 'src', 'renderer', 'styles', 'stats.css');
const appCssPath = path.join(repoRoot, 'src', 'renderer', 'styles', 'app.css');
const sharedUtilityClasses = new Set(['page', 'context-line', 'button', 'button-primary']);

function stripComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, '');
}

function extractSelectors(css: string): string[] {
  const clean = stripComments(css);
  const selectors: string[] = [];
  const rulePattern = /([^{}]+)\{/g;
  let match: RegExpExecArray | null;
  while ((match = rulePattern.exec(clean)) !== null) {
    const prelude = match[1]?.trim() ?? '';
    if (prelude === '' || prelude.startsWith('@')) continue;
    for (const selector of prelude.split(',')) {
      const trimmed = selector.trim();
      if (trimmed !== '') selectors.push(trimmed);
    }
  }
  return selectors;
}

function extractClassTokens(selector: string): string[] {
  const tokens: string[] = [];
  const classPattern = /\.(-?[_a-zA-Z]+[\w-]*)/g;
  let match: RegExpExecArray | null;
  while ((match = classPattern.exec(selector)) !== null) {
    if (match[1] !== undefined) tokens.push(match[1]);
  }
  return tokens;
}

describe('学习统计页样式隔离', () => {
  const statsCss = fs.readFileSync(statsCssPath, 'utf8');
  const appCss = fs.readFileSync(appCssPath, 'utf8');
  const selectors = extractSelectors(statsCss);

  it('stats.css 的每条选择器都通过 study-stats- 唯一前缀限定作用域', () => {
    expect(selectors.length).toBeGreaterThan(0);
    const unscoped = selectors.filter((selector) => !selector.includes('.study-stats-'));
    expect(unscoped).toEqual([]);
  });

  it('stats.css 不定义或覆盖无前缀全局类，仅允许引用既有共享工具类', () => {
    const violations: string[] = [];
    for (const selector of selectors) {
      for (const token of extractClassTokens(selector)) {
        if (token.startsWith('study-stats-') || sharedUtilityClasses.has(token)) continue;
        violations.push(`${selector} -> .${token}`);
      }
    }
    expect(violations).toEqual([]);
  });

  it('不向主页统计卡和统计摘要类注入样式，主页既有规则仍在 app.css 中', () => {
    const classTokens = new Set(selectors.flatMap((selector) => extractClassTokens(selector)));
    expect(classTokens.has('stats-card')).toBe(false);
    expect(classTokens.has('stats-summary')).toBe(false);
    expect(classTokens.has('stats-value')).toBe(false);
    expect(classTokens.has('stats-delta')).toBe(false);
    expect(classTokens.has('stats-caption')).toBe(false);
    expect(classTokens.has('trend-chart')).toBe(false);

    expect(appCss).toMatch(/\.stats-card\s*\{/);
    expect(appCss).toMatch(/\.stats-summary\s*\{/);
  });

  it('同页加载 app.css 与 stats.css 时，主页与统计页各自计算样式互不污染', () => {
    document.head.innerHTML = `<style>${appCss}\n${statsCss}</style>`;
    document.body.innerHTML = `
      <section class="card stats-card" aria-label="统计">
        <div class="stats-summary"><span class="stats-value">3.5h</span></div>
      </section>
      <section class="page study-stats-page">
        <section class="study-stats-card">
          <dl class="study-stats-summary"><div class="study-stats-summary-item"></div></dl>
        </section>
      </section>
    `;

    const homeCard = getComputedStyle(document.querySelector('.stats-card')!);
    expect(homeCard.padding).toBe('var(--space-4) var(--space-4) var(--space-3-5)');
    expect(homeCard.gap).toBe('');

    const homeSummary = getComputedStyle(document.querySelector('.stats-summary')!);
    expect(homeSummary.alignItems).toBe('baseline');
    expect(homeSummary.flexWrap).toBe('');
    expect(homeSummary.marginTop).toBe('var(--space-2)');
    expect(homeSummary.gap).toBe('var(--space-2-5)');

    const statsCard = getComputedStyle(document.querySelector('.study-stats-card')!);
    expect(statsCard.padding).toBe('var(--space-6)');
    expect(statsCard.gap).toBe('var(--space-4)');

    const statsSummary = getComputedStyle(document.querySelector('.study-stats-summary')!);
    expect(statsSummary.flexWrap).toBe('wrap');
    expect(statsSummary.alignItems).toBe('');
    expect(statsSummary.margin).toBe('0px');

    document.head.innerHTML = '';
    document.body.innerHTML = '';
  });
});
