// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import {
  applyBootThemeToDocument,
  formatThemeArgument,
  parseThemeArgument,
  THEME_ARGUMENT_PREFIX
} from '../../src/shared/theme-bootstrap';

describe('主题首帧引导', () => {
  it('格式化并解析主题启动参数，未知或缺失回退 dark', () => {
    expect(THEME_ARGUMENT_PREFIX).toBe('--workbench-theme=');
    expect(formatThemeArgument('dark')).toBe('--workbench-theme=dark');
    expect(formatThemeArgument('light')).toBe('--workbench-theme=light');
    expect(parseThemeArgument(['electron', '--workbench-theme=light'])).toBe('light');
    expect(parseThemeArgument(['--workbench-theme=dark'])).toBe('dark');
    expect(parseThemeArgument(['--workbench-theme=sepia'])).toBe('dark');
    expect(parseThemeArgument(['--workbench-theme='])).toBe('dark');
    expect(parseThemeArgument(['--other=light'])).toBe('dark');
    expect(parseThemeArgument([])).toBe('dark');
  });

  it('存在 documentElement 时立即写入 data-theme', () => {
    const doc = document.implementation.createHTMLDocument('test');

    applyBootThemeToDocument('light', doc);
    expect(doc.documentElement.dataset.theme).toBe('light');

    applyBootThemeToDocument('dark', doc);
    expect(doc.documentElement.dataset.theme).toBe('dark');
  });

  it('documentElement 尚未就绪时等待 readystatechange 后写入并清理监听', () => {
    const listeners = new Map<string, Set<() => void>>();
    let root: { dataset: Record<string, string> } | null = null;
    const fakeDoc = {
      get documentElement() {
        return root;
      },
      addEventListener(type: string, listener: () => void) {
        const set = listeners.get(type) ?? new Set<() => void>();
        set.add(listener);
        listeners.set(type, set);
      },
      removeEventListener(type: string, listener: () => void) {
        listeners.get(type)?.delete(listener);
      }
    } as unknown as Document;

    applyBootThemeToDocument('light', fakeDoc);
    expect(listeners.get('readystatechange')?.size).toBe(1);
    expect(listeners.get('DOMContentLoaded')?.size).toBe(1);

    root = { dataset: {} };
    for (const listener of [...(listeners.get('readystatechange') ?? [])]) {
      listener();
    }

    expect(root?.dataset.theme).toBe('light');
    expect(listeners.get('readystatechange')?.size ?? 0).toBe(0);
    expect(listeners.get('DOMContentLoaded')?.size ?? 0).toBe(0);
  });

  it('documentElement 缺失时只注册监听，不抛错', () => {
    const addEventListener = vi.fn();
    const fakeDoc = {
      documentElement: null,
      addEventListener,
      removeEventListener: vi.fn()
    } as unknown as Document;

    expect(() => applyBootThemeToDocument('dark', fakeDoc)).not.toThrow();
    expect(addEventListener).toHaveBeenCalledWith('readystatechange', expect.any(Function));
    expect(addEventListener).toHaveBeenCalledWith('DOMContentLoaded', expect.any(Function));
  });
});
