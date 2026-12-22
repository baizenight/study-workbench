import { isTheme, type Theme } from './domain';

export const THEME_ARGUMENT_PREFIX = '--workbench-theme=';

export function formatThemeArgument(theme: Theme): string {
  return `${THEME_ARGUMENT_PREFIX}${theme}`;
}

export function parseThemeArgument(argv: readonly string[]): Theme {
  for (let index = argv.length - 1; index >= 0; index -= 1) {
    const argument = argv[index];
    if (argument === undefined || !argument.startsWith(THEME_ARGUMENT_PREFIX)) continue;
    const value = argument.slice(THEME_ARGUMENT_PREFIX.length);
    return isTheme(value) ? value : 'dark';
  }
  return 'dark';
}

/**
 * 在页面首帧绘制前把持久化主题写入 <html data-theme>，避免亮/暗主题闪烁。
 * documentElement 尚未就绪时挂载一次性的 readystatechange / DOMContentLoaded 监听。
 */
export function applyBootThemeToDocument(theme: Theme, doc: Document): void {
  const apply = (): boolean => {
    const root = doc.documentElement;
    if (!root) return false;
    root.dataset.theme = theme;
    return true;
  };

  if (apply()) return;

  const onReady = (): void => {
    if (!apply()) return;
    doc.removeEventListener('readystatechange', onReady);
    doc.removeEventListener('DOMContentLoaded', onReady);
  };

  doc.addEventListener('readystatechange', onReady);
  doc.addEventListener('DOMContentLoaded', onReady);
}
