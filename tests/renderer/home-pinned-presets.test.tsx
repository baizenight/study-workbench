// @vitest-environment jsdom
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { App } from '../../src/renderer/App';
import { createWorkbenchHarness, type WorkbenchHarness } from '../helpers/workbench-harness';
import { createWindowControlsStub } from '../helpers/window-controls-stub';

describe('主页置顶预设展示与持久化', () => {
  let harness: WorkbenchHarness;

  beforeEach(async () => {
    harness = await createWorkbenchHarness();
    window.workbench = harness.api;
    window.windowControls = createWindowControlsStub().api;
    window.location.hash = '';
  });

  afterEach(async () => {
    cleanup();
    window.location.hash = '';
    Reflect.deleteProperty(window, 'workbench');
    Reflect.deleteProperty(window, 'windowControls');
    delete document.documentElement.dataset.windowMaximized;
    await harness.dispose();
  });

  it('主页按默认置顶展示 数学/语言/计算机（占位禁用），管理页修改置顶后主页同步并跨重启持久化', async () => {
    const user = userEvent.setup();
    render(<App />);
    expect(await screen.findByRole('heading', { level: 1, name: '主页' })).toBeInTheDocument();
    const main = screen.getByRole('main');
    for (const name of ['数学', '语言', '计算机']) {
      expect(await within(main).findByRole('button', { name: new RegExp(name) })).toBeDisabled();
    }

    act(() => {
      window.location.hash = '#/management';
      window.dispatchEvent(new HashChangeEvent('hashchange'));
    });
    expect(
      await screen.findByRole('heading', { level: 1, name: '预设与技巧管理' })
    ).toBeInTheDocument();
    await screen.findByRole('heading', { level: 3, name: '计算机' });

    await user.click(screen.getByRole('checkbox', { name: '置顶 计算机' }));
    await waitFor(() =>
      expect(screen.getByRole('checkbox', { name: '置顶 计算机' })).not.toBeChecked()
    );
    await user.click(screen.getByRole('checkbox', { name: '置顶 水课' }));
    await waitFor(() => expect(screen.getByRole('checkbox', { name: '置顶 水课' })).toBeChecked());
    expect(screen.getByText('已置顶 3/3')).toBeInTheDocument();

    act(() => {
      window.location.hash = '#/home';
      window.dispatchEvent(new HashChangeEvent('hashchange'));
    });
    expect(await screen.findByRole('heading', { level: 1, name: '主页' })).toBeInTheDocument();
    const homeMain = screen.getByRole('main');
    expect(await within(homeMain).findByRole('button', { name: /水课/ })).toBeDisabled();
    expect(within(homeMain).queryByRole('button', { name: /计算机/ })).not.toBeInTheDocument();

    await harness.restart();
    cleanup();
    window.location.hash = '#/home';
    render(<App />);
    expect(await screen.findByRole('heading', { level: 1, name: '主页' })).toBeInTheDocument();
    const reloadedMain = screen.getByRole('main');
    const math = await within(reloadedMain).findByRole('button', { name: /数学/ });
    const language = within(reloadedMain).getByRole('button', { name: /语言/ });
    const water = within(reloadedMain).getByRole('button', { name: /水课/ });
    for (const button of [math, language, water]) {
      expect(button).toBeDisabled();
    }
    expect(
      within(reloadedMain).queryByRole('button', { name: /计算机/ })
    ).not.toBeInTheDocument();
  });
});
