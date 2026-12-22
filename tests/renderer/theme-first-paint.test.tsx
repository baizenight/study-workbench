// @vitest-environment jsdom
import { act, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../src/renderer/App';
import type { Snapshot } from '../../src/shared/domain';
import { createWorkbenchHarness, type WorkbenchHarness } from '../helpers/workbench-harness';
import { createWindowControlsStub } from '../helpers/window-controls-stub';

interface Deferred<T> {
  promise: Promise<T>;
  resolve(value: T): void;
  reject(error: unknown): void;
}

function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe('主题首帧与加载态', () => {
  let harness: WorkbenchHarness;
  let consoleError: ReturnType<typeof vi.spyOn>;

  beforeEach(async () => {
    harness = await createWorkbenchHarness();
    window.workbench = harness.api;
    window.windowControls = createWindowControlsStub().api;
    window.location.hash = '';
    document.documentElement.dataset.theme = 'light';
    consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(async () => {
    try {
      expect(consoleError).not.toHaveBeenCalled();
    } finally {
      consoleError.mockRestore();
      window.location.hash = '';
      Reflect.deleteProperty(window, 'workbench');
      Reflect.deleteProperty(window, 'windowControls');
      delete document.documentElement.dataset.theme;
      delete document.documentElement.dataset.windowMaximized;
      await harness.dispose();
    }
  });

  function snapshotWithTheme(base: Snapshot, theme: Snapshot['settings']['theme']): Snapshot {
    return { ...base, settings: { ...base.settings, theme } };
  }

  it('getSnapshot 挂起时加载态保持 preload boot 亮色，解析出 light 快照后仍为 light', async () => {
    const base = await harness.api.getSnapshot();
    const lightSnapshot = snapshotWithTheme(base, 'light');
    const deferred = createDeferred<Snapshot>();
    const getSnapshot = vi.fn(() => deferred.promise);
    window.workbench = { ...harness.api, getSnapshot };
    document.documentElement.dataset.theme = 'light';

    const view = render(<App />);
    expect(screen.getByText('正在载入…')).toBeInTheDocument();
    expect(document.documentElement.dataset.theme).toBe('light');
    expect(getSnapshot).toHaveBeenCalledTimes(1);

    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.getByText('正在载入…')).toBeInTheDocument();
    expect(document.documentElement.dataset.theme).toBe('light');

    await act(async () => {
      deferred.resolve(lightSnapshot);
    });
    expect(await screen.findByRole('heading', { level: 1, name: '主页' })).toBeInTheDocument();
    expect(document.documentElement.dataset.theme).toBe('light');

    view.unmount();
  });

  it('持久化为暗色时加载态先保持 boot 亮色，拿到 snapshot 后才切为 dark', async () => {
    const base = await harness.api.getSnapshot();
    const darkSnapshot = snapshotWithTheme(base, 'dark');
    const deferred = createDeferred<Snapshot>();
    window.workbench = { ...harness.api, getSnapshot: vi.fn(() => deferred.promise) };
    document.documentElement.dataset.theme = 'light';

    const view = render(<App />);
    expect(screen.getByText('正在载入…')).toBeInTheDocument();
    expect(document.documentElement.dataset.theme).toBe('light');

    await act(async () => {
      await Promise.resolve();
    });
    expect(document.documentElement.dataset.theme).toBe('light');

    await act(async () => {
      deferred.resolve(darkSnapshot);
    });
    expect(await screen.findByRole('heading', { level: 1, name: '主页' })).toBeInTheDocument();
    expect(document.documentElement.dataset.theme).toBe('dark');

    view.unmount();
  });

  it('载入失败展示错误态时同样保留 boot 主题，不写入默认 dark', async () => {
    window.workbench = {
      ...harness.api,
      getSnapshot: vi.fn(async () => {
        throw new Error('读取失败');
      })
    };
    document.documentElement.dataset.theme = 'light';

    const view = render(<App />);
    expect(await screen.findByRole('heading', { level: 1, name: '无法载入学习工作台' })).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('读取失败');
    expect(document.documentElement.dataset.theme).toBe('light');

    view.unmount();
  });
});
