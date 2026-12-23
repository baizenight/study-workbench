// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../src/renderer/App';
import { createWorkbenchHarness, type WorkbenchHarness } from '../helpers/workbench-harness';
import { createWindowControlsStub } from '../helpers/window-controls-stub';

const STORAGE_KEY = 'study-workbench:right-panel-width';
const RESIZER_NAME = '调整右侧栏宽度';

// jsdom 26 不提供 PointerEvent；补一个基于 MouseEvent 的最小实现，供 fireEvent.pointer* 携带 clientX/button/pointerType。
if (typeof window.PointerEvent !== 'function') {
  class PointerEventPolyfill extends MouseEvent {
    readonly pointerId: number;
    readonly pointerType: string;
    readonly isPrimary: boolean;

    constructor(type: string, init: PointerEventInit = {}) {
      super(type, init);
      this.pointerId = init.pointerId ?? 1;
      this.pointerType = init.pointerType ?? 'mouse';
      this.isPrimary = init.isPrimary ?? true;
    }
  }
  Object.defineProperty(window, 'PointerEvent', {
    configurable: true,
    writable: true,
    value: PointerEventPolyfill
  });
}

function getSidebar(): HTMLElement {
  return screen.getByRole('complementary', { name: '侧边栏' });
}

function getResizer(): HTMLElement {
  return screen.getByRole('separator', { name: RESIZER_NAME });
}

function expectPanelWidth(container: HTMLElement, expectedPx: number): void {
  const workspace = container.querySelector<HTMLElement>('.chat-workspace');
  expect(workspace).not.toBeNull();
  expect(workspace?.style.getPropertyValue('--chat-right-panel-width')).toBe(`${expectedPx}px`);
  const separator = getResizer();
  expect(separator).toHaveAttribute('aria-valuenow', String(expectedPx));
  expect(separator).toHaveAttribute('aria-valuemin', '280');
  expect(separator).toHaveAttribute('aria-valuemax', '640');
}

describe('WorkspacePage 右侧栏宽度与折叠行为', () => {
  let harness: WorkbenchHarness | undefined;

  beforeEach(() => {
    window.windowControls = createWindowControlsStub().api;
    window.location.hash = '';
    document.documentElement.dataset.theme = 'dark';
    window.localStorage.clear();
  });

  afterEach(async () => {
    cleanup();
    window.localStorage.clear();
    window.location.hash = '';
    Reflect.deleteProperty(window, 'workbench');
    Reflect.deleteProperty(window, 'windowControls');
    delete document.documentElement.dataset.windowMaximized;
    if (harness !== undefined) {
      await harness.dispose();
      harness = undefined;
    }
  });

  async function startHarness(): Promise<void> {
    const created = await createWorkbenchHarness();
    harness = created;
    window.workbench = created.api;
  }

  async function renderWorkspace(): Promise<HTMLElement> {
    // 重新挂载时把路由复位，确保每次都从主页进入工作区。
    window.location.hash = '';
    const { container } = render(<App />);
    expect(await screen.findByRole('heading', { level: 1, name: '主页' })).toBeInTheDocument();
    fireEvent.click(within(getSidebar()).getByRole('button', { name: '默认工作区' }));
    expect(
      await screen.findByRole('heading', { level: 1, name: '默认工作区' })
    ).toBeInTheDocument();
    return container;
  }

  it('默认以 340px 渲染右侧栏，并将宽度同步到 CSS 变量与分隔条 aria-valuenow', async () => {
    await startHarness();
    const container = await renderWorkspace();

    expectPanelWidth(container, 340);
    const separator = getResizer();
    expect(separator).toHaveClass('chat-right-panel-resizer');
    expect(separator).toHaveAttribute('role', 'separator');
    expect(separator).toHaveAttribute('aria-label', RESIZER_NAME);
    expect(separator).toHaveAttribute('aria-orientation', 'vertical');
    expect(separator).toHaveAttribute('aria-valuenow', '340');
    expect(separator).toHaveAttribute('aria-valuemin', '280');
    expect(separator).toHaveAttribute('aria-valuemax', '640');
    expect(separator).toHaveAttribute('tabindex', '0');
    expect(screen.getByRole('complementary', { name: '右侧栏' })).toHaveAttribute(
      'id',
      'chat-right-panel'
    );
    expect(window.localStorage.getItem(STORAGE_KEY)).toBe('340');
  });

  it('键盘方向键按 24px 增减宽度，Home/End 跳转边界并夹紧', async () => {
    await startHarness();
    const container = await renderWorkspace();
    const separator = getResizer();

    fireEvent.keyDown(separator, { key: 'ArrowLeft' });
    expectPanelWidth(container, 364);
    expect(window.localStorage.getItem(STORAGE_KEY)).toBe('364');

    fireEvent.keyDown(separator, { key: 'ArrowLeft' });
    expectPanelWidth(container, 388);

    fireEvent.keyDown(separator, { key: 'ArrowRight' });
    expectPanelWidth(container, 364);
    expect(window.localStorage.getItem(STORAGE_KEY)).toBe('364');

    fireEvent.keyDown(separator, { key: 'Home' });
    expectPanelWidth(container, 280);
    expect(window.localStorage.getItem(STORAGE_KEY)).toBe('280');

    fireEvent.keyDown(separator, { key: 'ArrowRight' });
    expectPanelWidth(container, 280);

    fireEvent.keyDown(separator, { key: 'End' });
    expectPanelWidth(container, 640);
    expect(window.localStorage.getItem(STORAGE_KEY)).toBe('640');

    fireEvent.keyDown(separator, { key: 'ArrowLeft' });
    expectPanelWidth(container, 640);

    fireEvent.keyDown(separator, { key: 'ArrowRight' });
    expectPanelWidth(container, 616);

    fireEvent.keyDown(separator, { key: 'Tab' });
    expectPanelWidth(container, 616);
  });

  it('指针拖动分隔条实时调整并夹紧宽度、持久化，pointerup 后不再响应移动', async () => {
    await startHarness();
    const container = await renderWorkspace();
    const separator = getResizer();
    const pointerInit = { pointerId: 1, pointerType: 'mouse', button: 0 };

    fireEvent.pointerDown(separator, { ...pointerInit, clientX: 400 });
    // 向左拖 80px：340 + 80 = 420。
    fireEvent.pointerMove(window, { pointerId: 1, pointerType: 'mouse', clientX: 320 });
    expectPanelWidth(container, 420);
    expect(window.localStorage.getItem(STORAGE_KEY)).toBe('420');

    // 继续向左拖动超过上限，夹紧到 640。
    fireEvent.pointerMove(window, { pointerId: 1, pointerType: 'mouse', clientX: -200 });
    expectPanelWidth(container, 640);
    expect(window.localStorage.getItem(STORAGE_KEY)).toBe('640');

    // 向右拖过下限，夹紧到 280。
    fireEvent.pointerMove(window, { pointerId: 1, pointerType: 'mouse', clientX: 1000 });
    expectPanelWidth(container, 280);
    expect(window.localStorage.getItem(STORAGE_KEY)).toBe('280');

    fireEvent.pointerMove(window, { pointerId: 1, pointerType: 'mouse', clientX: 320 });
    expectPanelWidth(container, 420);
    expect(window.localStorage.getItem(STORAGE_KEY)).toBe('420');

    fireEvent.pointerUp(window, { pointerId: 1, pointerType: 'mouse' });
    fireEvent.pointerMove(window, { pointerId: 1, pointerType: 'mouse', clientX: 0 });
    expectPanelWidth(container, 420);
    expect(window.localStorage.getItem(STORAGE_KEY)).toBe('420');
  });

  it('拖拽过程中卸载组件会移除 window 上的指针监听', async () => {
    await startHarness();
    await renderWorkspace();
    const addSpy = vi.spyOn(window, 'addEventListener');
    const removeSpy = vi.spyOn(window, 'removeEventListener');
    const separator = getResizer();

    fireEvent.pointerDown(separator, {
      clientX: 400,
      pointerId: 1,
      pointerType: 'mouse',
      button: 0
    });
    const moveRegistrations = addSpy.mock.calls.filter(([type]) => type === 'pointermove');
    expect(moveRegistrations.length).toBeGreaterThan(0);

    cleanup();

    for (const registration of moveRegistrations) {
      expect(removeSpy).toHaveBeenCalledWith(registration[0], registration[1]);
    }
  });

  it('从 localStorage 恢复宽度，重挂载保留调整值，越界夹紧且非法值回退默认', async () => {
    await startHarness();
    window.localStorage.setItem(STORAGE_KEY, '480');
    let container = await renderWorkspace();
    expectPanelWidth(container, 480);

    fireEvent.keyDown(getResizer(), { key: 'ArrowLeft' });
    expectPanelWidth(container, 504);
    expect(window.localStorage.getItem(STORAGE_KEY)).toBe('504');

    cleanup();
    window.localStorage.setItem(STORAGE_KEY, '504');
    container = await renderWorkspace();
    expectPanelWidth(container, 504);

    const cases: ReadonlyArray<readonly [string, number]> = [
      ['900', 640],
      ['100', 280],
      ['not-a-number', 340]
    ];
    for (const [stored, expected] of cases) {
      cleanup();
      window.localStorage.setItem(STORAGE_KEY, stored);
      container = await renderWorkspace();
      expectPanelWidth(container, expected);
      expect(window.localStorage.getItem(STORAGE_KEY)).toBe(String(expected));
    }
  });

  it('收起右侧栏时卸载面板与分隔条，重新展开恢复原宽度', async () => {
    await startHarness();
    const container = await renderWorkspace();
    fireEvent.keyDown(getResizer(), { key: 'ArrowLeft' });
    fireEvent.keyDown(getResizer(), { key: 'ArrowLeft' });
    expectPanelWidth(container, 388);

    const collapse = screen.getByRole('button', { name: '收起右侧栏' });
    expect(collapse).toHaveAttribute('aria-expanded', 'true');
    expect(collapse).toHaveAttribute('aria-controls', 'chat-right-panel');
    fireEvent.click(collapse);

    const expand = screen.getByRole('button', { name: '展开右侧栏' });
    expect(expand).toHaveAttribute('aria-expanded', 'false');
    expect(expand).toHaveAttribute('aria-controls', 'chat-right-panel');
    expect(screen.queryByRole('separator', { name: RESIZER_NAME })).not.toBeInTheDocument();
    expect(screen.queryByRole('complementary', { name: '右侧栏' })).not.toBeInTheDocument();
    expect(container.querySelector('#chat-right-panel')).toBeNull();
    expect(container.querySelector('.chat-right-panel-resizer')).toBeNull();
    expect(window.localStorage.getItem(STORAGE_KEY)).toBe('388');

    fireEvent.click(expand);
    expect(screen.getByRole('button', { name: '收起右侧栏' })).toHaveAttribute(
      'aria-expanded',
      'true'
    );
    expect(screen.getByRole('complementary', { name: '右侧栏' })).toHaveAttribute(
      'id',
      'chat-right-panel'
    );
    expectPanelWidth(container, 388);
    expect(window.localStorage.getItem(STORAGE_KEY)).toBe('388');
  });
});
