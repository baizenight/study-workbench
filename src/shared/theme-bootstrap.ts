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

type DocumentObserver = Pick<MutationObserver, 'disconnect'>;

/**
 * 观察 document 子树，在解析器插入 <html> 的那一刻就触发回调，
 * 不必等到 readyState=interactive / DOMContentLoaded。
 * 对最小的 fake document（非真实 Node）或缺少 MutationObserver 的环境返回 null，
 * 由调用方继续用事件监听兜底。
 */
function observeDocumentElement(doc: Document, onChange: () => void): DocumentObserver | null {
  if (typeof (doc as { nodeType?: unknown }).nodeType !== 'number') return null;
  if (typeof MutationObserver !== 'function') return null;

  let observer: MutationObserver | null = null;
  try {
    observer = new MutationObserver(onChange);
    observer.observe(doc, { childList: true, subtree: true });
    return observer;
  } catch {
    observer?.disconnect();
    return null;
  }
}

/**
 * 在页面首帧绘制前把持久化主题写入 <html data-theme>，避免亮/暗主题闪烁。
 * 初始立即尝试写入；documentElement 尚未就绪时同时挂载：
 * - MutationObserver（document 子树）：<html> 一出现立即写入并断开；
 * - readystatechange / DOMContentLoaded：环境不支持观察器时的兜底。
 * 写入成功后清理所有监听与观察器；重复调用为幂等操作。
 */
export function applyBootThemeToDocument(theme: Theme, doc: Document): void {
  let applied = false;
  let observer: DocumentObserver | null = null;

  const cleanup = (): void => {
    doc.removeEventListener('readystatechange', onReady);
    doc.removeEventListener('DOMContentLoaded', onReady);
    if (observer) {
      observer.disconnect();
      observer = null;
    }
  };

  const apply = (): boolean => {
    if (applied) return true;
    const root = doc.documentElement;
    if (!root) return false;
    root.dataset.theme = theme;
    applied = true;
    cleanup();
    return true;
  };

  function onReady(): void {
    apply();
  }

  if (apply()) return;

  doc.addEventListener('readystatechange', onReady);
  doc.addEventListener('DOMContentLoaded', onReady);
  observer = observeDocumentElement(doc, onReady);
  // 安装监听/观察器期间 documentElement 可能已经出现，补一次尝试。
  apply();
}
