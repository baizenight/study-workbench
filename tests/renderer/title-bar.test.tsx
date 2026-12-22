// @vitest-environment jsdom
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { TitleBar } from '../../src/renderer/components/TitleBar';
import type { WindowState } from '../../src/shared/contract';
import { createWindowControlsStub, type WindowControlsStub } from '../helpers/window-controls-stub';

const PRODUCT_NAME = '香香软软小南梁专属可爱学习大集吧';
const VERSION_LABEL = 'v1.0 · 本地优先';

async function flushMicrotasks(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

describe('TitleBar 自定义标题栏', () => {
  let stub: WindowControlsStub;

  beforeEach(() => {
    stub = createWindowControlsStub();
    window.windowControls = stub.api;
    delete document.documentElement.dataset.windowMaximized;
  });

  afterEach(() => {
    Reflect.deleteProperty(window, 'windowControls');
    delete document.documentElement.dataset.windowMaximized;
  });

  async function renderTitleBar(): Promise<ReturnType<typeof render>> {
    const view = render(<TitleBar />);
    await waitFor(() => expect(stub.getState).toHaveBeenCalled());
    await flushMicrotasks();
    return view;
  }

  it('渲染产品名、版本文本与装饰性品牌图标，且不包含 h1', async () => {
    const { container } = render(<TitleBar />);
    await flushMicrotasks();

    const header = screen.getByRole('banner');
    expect(header.tagName).toBe('HEADER');
    expect(header).toHaveClass('title-bar');
    expect(within(header).getByText(PRODUCT_NAME)).toBeVisible();
    expect(within(header).getByText(VERSION_LABEL)).toBeVisible();

    expect(container.querySelectorAll('h1')).toHaveLength(0);
    expect(screen.queryByRole('heading', { level: 1 })).not.toBeInTheDocument();

    const brand = container.querySelector('.title-bar-brand');
    expect(brand).not.toBeNull();
    expect(brand?.textContent).toContain(PRODUCT_NAME);
    expect(brand?.textContent).toContain(VERSION_LABEL);

    const decorativeIcon = brand?.querySelector('.title-bar-brand-icon');
    expect(decorativeIcon).not.toBeNull();
    expect(decorativeIcon).toHaveAttribute('aria-hidden', 'true');
    expect(brand?.querySelectorAll('[role="img"]')).toHaveLength(0);
    const brandSvg = decorativeIcon?.querySelector('svg');
    expect(brandSvg).not.toBeNull();
    expect(brandSvg).toHaveAttribute('aria-hidden', 'true');
    expect(brandSvg).toHaveAttribute('focusable', 'false');
    expect(brandSvg).toHaveAttribute('viewBox', '0 0 24 24');
    expect(brandSvg).toHaveAttribute('fill', 'currentColor');
    expect(brandSvg?.querySelectorAll('.brand-mark-star')).toHaveLength(2);
    expect(container.querySelectorAll('[style]')).toHaveLength(0);
  });

  it('右侧提供最小化、最大化、关闭三个 type=button 按钮，图标为装饰性 currentColor SVG', async () => {
    const { container } = render(<TitleBar />);
    await flushMicrotasks();

    const controls = container.querySelector('.title-bar-controls');
    expect(controls).not.toBeNull();
    const buttons = within(controls as HTMLElement).getAllByRole('button');
    expect(buttons).toHaveLength(3);

    const expectedNames = ['最小化窗口', '最大化窗口', '关闭窗口'];
    buttons.forEach((button, index) => {
      const name = expectedNames[index] ?? '';
      expect(button).toHaveAttribute('type', 'button');
      expect(button).toHaveAccessibleName(name);
      expect(button).toHaveAttribute('title', name);
      const svg = button.querySelector('svg');
      expect(svg).not.toBeNull();
      expect(svg).toHaveAttribute('aria-hidden', 'true');
      expect(svg).toHaveAttribute('stroke', 'currentColor');
    });

    expect(screen.getByRole('button', { name: '最小化窗口' })).toBe(buttons[0]);
    expect(screen.getByRole('button', { name: '最大化窗口' })).toBe(buttons[1]);
    expect(screen.getByRole('button', { name: '关闭窗口' })).toBe(buttons[2]);
  });

  it('点击三个按钮分别调用 minimize / toggleMaximize / close，且互不串扰', async () => {
    const user = userEvent.setup();
    await renderTitleBar();

    const minimizeButton = screen.getByRole('button', { name: '最小化窗口' });
    const maximizeButton = screen.getByRole('button', { name: '最大化窗口' });
    const closeButton = screen.getByRole('button', { name: '关闭窗口' });

    await user.click(minimizeButton);
    expect(stub.minimize).toHaveBeenCalledTimes(1);
    expect(stub.minimize).toHaveBeenCalledWith();
    expect(stub.toggleMaximize).not.toHaveBeenCalled();
    expect(stub.close).not.toHaveBeenCalled();

    await user.click(maximizeButton);
    expect(stub.minimize).toHaveBeenCalledTimes(1);
    expect(stub.toggleMaximize).toHaveBeenCalledTimes(1);
    expect(stub.toggleMaximize).toHaveBeenCalledWith();
    expect(stub.close).not.toHaveBeenCalled();

    await user.click(closeButton);
    expect(stub.minimize).toHaveBeenCalledTimes(1);
    expect(stub.toggleMaximize).toHaveBeenCalledTimes(1);
    expect(stub.close).toHaveBeenCalledTimes(1);
    expect(stub.close).toHaveBeenCalledWith();
    expect(stub.getState).toHaveBeenCalledTimes(1);
    expect(stub.onStateChanged).toHaveBeenCalledTimes(1);
  });

  it('toggleMaximize 返回最大化后按钮变为「还原窗口」并同步 dataset，再次切换还原', async () => {
    const user = userEvent.setup();
    const { container } = await renderTitleBar();
    expect(document.documentElement.dataset.windowMaximized).toBe('false');
    expect(stub.onStateChanged).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole('button', { name: '最大化窗口' }));

    const restoreButton = await screen.findByRole('button', { name: '还原窗口' });
    expect(restoreButton).toHaveAttribute('title', '还原窗口');
    expect(restoreButton).toHaveAttribute('type', 'button');
    expect(screen.queryByRole('button', { name: '最大化窗口' })).not.toBeInTheDocument();
    await waitFor(() => expect(document.documentElement.dataset.windowMaximized).toBe('true'));
    expect(container.querySelector('.title-bar-control-maximize')).toBe(restoreButton);
    expect(restoreButton.querySelector('svg path')).not.toBeNull();
    expect(stub.toggleMaximize).toHaveBeenCalledTimes(1);
    expect(stub.onStateChanged).toHaveBeenCalledTimes(1);

    await user.click(restoreButton);

    const maximizeButton = await screen.findByRole('button', { name: '最大化窗口' });
    expect(maximizeButton).toHaveAttribute('title', '最大化窗口');
    await waitFor(() => expect(document.documentElement.dataset.windowMaximized).toBe('false'));
    expect(stub.toggleMaximize).toHaveBeenCalledTimes(2);
    expect(stub.onStateChanged).toHaveBeenCalledTimes(1);
  });

  it('挂载时先订阅 onStateChanged 再调用 getState，并用初始状态初始化', async () => {
    stub = createWindowControlsStub({ state: { maximized: false, fullscreen: true } });
    window.windowControls = stub.api;

    render(<TitleBar />);

    expect(stub.onStateChanged).toHaveBeenCalledTimes(1);
    expect(stub.getState).toHaveBeenCalledTimes(1);
    const subscribeOrder = stub.onStateChanged.mock.invocationCallOrder[0] ?? 0;
    const getStateOrder = stub.getState.mock.invocationCallOrder[0] ?? 0;
    expect(subscribeOrder).toBeLessThan(getStateOrder);
    expect(stub.listeners).toHaveLength(1);

    const restoreButton = await screen.findByRole('button', { name: '还原窗口' });
    expect(restoreButton).toHaveAttribute('title', '还原窗口');
    await waitFor(() => expect(document.documentElement.dataset.windowMaximized).toBe('true'));
  });

  it('onStateChanged 推送状态时更新标签与 dataset（最大化或全屏均视为已填充）', async () => {
    await renderTitleBar();
    expect(stub.listeners).toHaveLength(1);
    expect(screen.getByRole('button', { name: '最大化窗口' })).toBeInTheDocument();

    act(() => {
      stub.emit({ maximized: true });
    });
    expect(screen.getByRole('button', { name: '还原窗口' })).toHaveAttribute('title', '还原窗口');
    expect(document.documentElement.dataset.windowMaximized).toBe('true');

    act(() => {
      stub.emit({ maximized: false });
    });
    expect(screen.getByRole('button', { name: '最大化窗口' })).toHaveAttribute('title', '最大化窗口');
    expect(document.documentElement.dataset.windowMaximized).toBe('false');

    act(() => {
      stub.emit({ fullscreen: true });
    });
    expect(screen.getByRole('button', { name: '还原窗口' })).toHaveAttribute('title', '还原窗口');
    expect(document.documentElement.dataset.windowMaximized).toBe('true');

    act(() => {
      stub.emit({ fullscreen: false });
    });
    expect(screen.getByRole('button', { name: '最大化窗口' })).toHaveAttribute('title', '最大化窗口');
    expect(document.documentElement.dataset.windowMaximized).toBe('false');
    expect(stub.getState).toHaveBeenCalledTimes(1);
  });

  it('卸载时取消状态订阅并清理 dataset.windowMaximized', async () => {
    const view = await renderTitleBar();
    act(() => {
      stub.emit({ maximized: true });
    });
    expect(document.documentElement.dataset.windowMaximized).toBe('true');
    expect(stub.listeners).toHaveLength(1);

    view.unmount();

    expect(stub.unsubscribe).toHaveBeenCalledTimes(1);
    expect(stub.listeners).toHaveLength(0);
    expect(document.documentElement.dataset.windowMaximized).toBeUndefined();
    expect('windowMaximized' in document.documentElement.dataset).toBe(false);

    act(() => {
      stub.emit({ maximized: true });
    });
    expect(document.documentElement.dataset.windowMaximized).toBeUndefined();
  });

  it('getState 在卸载后才返回时不更新状态也不报错', async () => {
    const deferred: { resolve?: (state: WindowState) => void } = {};
    stub.getState.mockImplementationOnce(
      () =>
        new Promise<WindowState>((resolve) => {
          deferred.resolve = resolve;
        })
    );

    const view = render(<TitleBar />);
    expect(stub.unsubscribe).toHaveBeenCalledTimes(0);
    expect(stub.listeners).toHaveLength(1);

    view.unmount();
    expect(stub.unsubscribe).toHaveBeenCalledTimes(1);
    expect(stub.listeners).toHaveLength(0);

    await act(async () => {
      deferred.resolve?.({ maximized: true, fullscreen: true });
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(document.documentElement.dataset.windowMaximized).toBeUndefined();
    expect(stub.listeners).toHaveLength(0);
  });

  it('toggleMaximize 在卸载后才 resolve 时不更新状态', async () => {
    const deferred: { resolve?: (state: WindowState) => void } = {};
    stub.toggleMaximize.mockImplementationOnce(
      () =>
        new Promise<WindowState>((resolve) => {
          deferred.resolve = resolve;
        })
    );
    const user = userEvent.setup();
    const view = await renderTitleBar();

    await user.click(screen.getByRole('button', { name: '最大化窗口' }));
    expect(stub.toggleMaximize).toHaveBeenCalledTimes(1);
    view.unmount();

    await act(async () => {
      deferred.resolve?.({ maximized: true, fullscreen: false });
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(document.documentElement.dataset.windowMaximized).toBeUndefined();
  });

  it('window.windowControls 缺失时渲染与点击均不抛错，卸载仍清理 dataset', async () => {
    Reflect.deleteProperty(window, 'windowControls');
    const user = userEvent.setup();
    const view = render(<TitleBar />);

    expect(screen.getByRole('banner')).toBeInTheDocument();
    expect(screen.getByText(PRODUCT_NAME)).toBeInTheDocument();
    expect(document.documentElement.dataset.windowMaximized).toBe('false');

    await user.click(screen.getByRole('button', { name: '最小化窗口' }));
    await user.click(screen.getByRole('button', { name: '最大化窗口' }));
    await user.click(screen.getByRole('button', { name: '关闭窗口' }));

    expect(screen.getByRole('button', { name: '最大化窗口' })).toBeInTheDocument();
    expect(document.documentElement.dataset.windowMaximized).toBe('false');

    view.unmount();
    expect(document.documentElement.dataset.windowMaximized).toBeUndefined();
  });

  it('windowControls 方法不完整时防御式忽略缺失方法', async () => {
    window.windowControls = {
      minimize: stub.api.minimize,
      onStateChanged: stub.api.onStateChanged
    } as unknown as WindowControlsStub['api'];
    const user = userEvent.setup();
    const view = render(<TitleBar />);

    await user.click(screen.getByRole('button', { name: '最大化窗口' }));
    await user.click(screen.getByRole('button', { name: '关闭窗口' }));
    expect(stub.minimize).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: '最大化窗口' })).toBeInTheDocument();

    view.unmount();
    expect(stub.unsubscribe).toHaveBeenCalledTimes(1);
  });

  it('窗口控制返回的 Promise 拒绝时被静默吞掉，不改变显示状态', async () => {
    stub.getState.mockRejectedValueOnce(new Error('get-state failed'));
    stub.minimize.mockRejectedValueOnce(new Error('minimize failed'));
    stub.toggleMaximize.mockRejectedValueOnce(new Error('toggle failed'));
    stub.close.mockRejectedValueOnce(new Error('close failed'));
    const user = userEvent.setup();
    await renderTitleBar();

    await user.click(screen.getByRole('button', { name: '最小化窗口' }));
    await user.click(screen.getByRole('button', { name: '最大化窗口' }));
    await user.click(screen.getByRole('button', { name: '关闭窗口' }));
    await flushMicrotasks();

    expect(stub.minimize).toHaveBeenCalledTimes(1);
    expect(stub.toggleMaximize).toHaveBeenCalledTimes(1);
    expect(stub.close).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: '最大化窗口' })).toBeInTheDocument();
    expect(document.documentElement.dataset.windowMaximized).toBe('false');
  });

  it('双击标题栏不会在 JS 中触发最大化切换，避免与原生双击行为重复', async () => {
    const user = userEvent.setup();
    await renderTitleBar();
    const header = screen.getByRole('banner');

    await user.dblClick(header);
    await user.dblClick(within(header).getByText(PRODUCT_NAME));

    expect(stub.toggleMaximize).not.toHaveBeenCalled();
    expect(stub.minimize).not.toHaveBeenCalled();
    expect(stub.close).not.toHaveBeenCalled();
    expect(document.documentElement.dataset.windowMaximized).toBe('false');
  });
});
