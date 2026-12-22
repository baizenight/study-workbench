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

  it('存在 documentElement 时立即写入 data-theme，不挂载观察器', () => {
    const doc = document.implementation.createHTMLDocument('test');
    const observeSpy = vi.spyOn(MutationObserver.prototype, 'observe');

    applyBootThemeToDocument('light', doc);
    expect(doc.documentElement.dataset.theme).toBe('light');

    applyBootThemeToDocument('dark', doc);
    expect(doc.documentElement.dataset.theme).toBe('dark');
    expect(observeSpy).not.toHaveBeenCalled();
  });

  it('documentElement 稍后出现时由 MutationObserver 立即写入主题并断开观察', async () => {
    const doc = document.implementation.createHTMLDocument('observer-test');
    const originalRoot = doc.documentElement;
    expect(originalRoot).not.toBeNull();
    doc.removeChild(originalRoot);
    expect(doc.documentElement).toBeNull();

    const observeSpy = vi.spyOn(MutationObserver.prototype, 'observe');
    const disconnectSpy = vi.spyOn(MutationObserver.prototype, 'disconnect');

    applyBootThemeToDocument('light', doc);
    expect(observeSpy).toHaveBeenCalledTimes(1);
    expect(observeSpy).toHaveBeenCalledWith(doc, { childList: true, subtree: true });
    expect(disconnectSpy).not.toHaveBeenCalled();

    const root = doc.createElement('html');
    doc.appendChild(root);
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 0);
    });

    expect(root.dataset.theme).toBe('light');
    expect(disconnectSpy).toHaveBeenCalledTimes(1);
  });

  it('documentElement 尚未就绪时等待 readystatechange 后写入并清理监听（兼容最小 fake document）', () => {
    const observeSpy = vi.spyOn(MutationObserver.prototype, 'observe');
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
    expect(observeSpy).not.toHaveBeenCalled();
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

  it('documentElement 缺失时只注册监听，不抛错也不尝试观察非真实文档', () => {
    const observeSpy = vi.spyOn(MutationObserver.prototype, 'observe');
    const addEventListener = vi.fn();
    const fakeDoc = {
      documentElement: null,
      addEventListener,
      removeEventListener: vi.fn()
    } as unknown as Document;

    expect(() => applyBootThemeToDocument('dark', fakeDoc)).not.toThrow();
    expect(addEventListener).toHaveBeenCalledWith('readystatechange', expect.any(Function));
    expect(addEventListener).toHaveBeenCalledWith('DOMContentLoaded', expect.any(Function));
    expect(observeSpy).not.toHaveBeenCalled();
  });

  it('DOMContentLoaded 兜底同样写入主题并清理全部监听', () => {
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

    applyBootThemeToDocument('dark', fakeDoc);
    root = { dataset: {} };
    for (const listener of [...(listeners.get('DOMContentLoaded') ?? [])]) {
      listener();
    }

    expect(root.dataset.theme).toBe('dark');
    expect(listeners.get('readystatechange')?.size ?? 0).toBe(0);
    expect(listeners.get('DOMContentLoaded')?.size ?? 0).toBe(0);
  });
});
