// @vitest-environment jsdom
import fs from 'node:fs/promises';
import path from 'node:path';
import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { App } from '../../src/renderer/App';
import { createWorkbenchHarness, type WorkbenchHarness } from '../helpers/workbench-harness';
import { createWindowControlsStub } from '../helpers/window-controls-stub';

async function readDirectorySnapshot(root: string): Promise<Record<string, string>> {
  const snapshot: Record<string, string> = {};
  const walk = async (dir: string): Promise<void> => {
    const entries = await fs.readdir(dir, { withFileTypes: true });
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        await walk(fullPath);
      } else if (entry.isFile()) {
        const relativePath = path.relative(root, fullPath).split(path.sep).join('/');
        snapshot[relativePath] = await fs.readFile(fullPath, 'utf8');
      }
    }
  };
  await walk(root);
  return snapshot;
}

describe('主页视觉骨架', () => {
  let harness: WorkbenchHarness;

  beforeEach(async () => {
    harness = await createWorkbenchHarness();
    window.workbench = harness.api;
    window.windowControls = createWindowControlsStub().api;
    window.location.hash = '';
  });

  afterEach(async () => {
    window.location.hash = '';
    Reflect.deleteProperty(window, 'workbench');
    Reflect.deleteProperty(window, 'windowControls');
    delete document.documentElement.dataset.windowMaximized;
    await harness.dispose();
  });

  async function renderHome(): Promise<HTMLElement> {
    render(<App />);
    await screen.findByRole('heading', { level: 1, name: '主页' });
    return screen.getByRole('main');
  }

  it('渲染唯一 h1、英雄卡与三列卡片骨架', async () => {
    const main = await renderHome();

    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
    expect(screen.getByRole('heading', { level: 1, name: '主页' })).toBeInTheDocument();

    const heroTitles = within(main).getAllByText('你好，今天想学什么？', { exact: true });
    expect(heroTitles).toHaveLength(1);
    expect(heroTitles[0]?.textContent).toBe('你好，今天想学什么？');
    expect(heroTitles[0]?.childElementCount).toBe(0);

    expect(within(main).getByText(/期末备考中/)).toBeInTheDocument();

    const presets = await Promise.all(
      [/数学/, /语言/, /计算机/].map((pattern) => within(main).findByRole('button', { name: pattern }))
    );
    expect(new Set(presets).size).toBe(3);
    for (const preset of presets) {
      expect(preset).toBeDisabled();
    }
    expect(within(main).getByText('定义与公式先行，完整推导与例题不跳步')).toBeInTheDocument();
    expect(within(main).queryByRole('button', { name: /微积分/ })).not.toBeInTheDocument();
    expect(within(main).queryByRole('button', { name: /线性代数/ })).not.toBeInTheDocument();
    expect(within(main).queryByRole('button', { name: /英语/ })).not.toBeInTheDocument();
    expect(within(main).getByRole('button', { name: /快速开始/ })).toBeInTheDocument();

    for (const cardTitle of ['待办', '计时器', '统计', '灵感']) {
      expect(within(main).getByRole('heading', { name: cardTitle })).toBeInTheDocument();
    }

    expect(within(main).getByText('18:42')).toBeVisible();
    expect(within(main).getByRole('button', { name: /换一批/ })).toBeInTheDocument();

    for (const timerMode of ['正计时', '倒计时', '番茄钟']) {
      expect(within(main).getAllByText(timerMode, { exact: true }).length).toBeGreaterThan(0);
    }
    expect(within(main).getByText(/白噪音/)).toBeInTheDocument();

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('主页占位按钮保持禁用且点击后仍停留在主页，无弹窗且不产生后端写入', async () => {
    const user = userEvent.setup();
    const main = await renderHome();
    const pinnedPresets = await Promise.all(
      [/数学/, /语言/, /计算机/].map((pattern) => within(main).findByRole('button', { name: pattern }))
    );
    for (const preset of pinnedPresets) {
      expect(preset).toBeDisabled();
    }

    expect(within(main).getByRole('button', { name: /添加待办/ })).toBeInTheDocument();
    const quickStart = within(main).getByRole('button', { name: /快速开始/ });
    const refresh = within(main).getByRole('button', { name: /换一批/ });
    const pause = within(main).getByRole('button', { name: /暂停/ });
    const stop = within(main).getByRole('button', { name: /结束/ });
    for (const placeholderButton of [quickStart, refresh, pause, stop]) {
      expect(placeholderButton).toBeDisabled();
    }
    for (const timerMode of ['正计时', '倒计时', '番茄钟']) {
      expect(within(main).getByRole('button', { name: timerMode })).toBeDisabled();
    }

    const snapshotBefore = await harness.api.getSnapshot();
    const filesBefore = await readDirectorySnapshot(harness.dataRoot);

    const buttons = within(main).getAllByRole('button');
    expect(buttons.length).toBeGreaterThanOrEqual(10);

    for (const button of buttons) {
      if ((button as HTMLButtonElement).disabled) {
        fireEvent.click(button);
      } else {
        await user.click(button);
      }
      expect(window.location.hash).toBe('#/home');
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    }

    expect(window.location.hash).toBe('#/home');
    expect(screen.getByRole('heading', { level: 1, name: '主页' })).toBeInTheDocument();
    expect(await harness.api.getSnapshot()).toEqual(snapshotBefore);
    expect(await readDirectorySnapshot(harness.dataRoot)).toEqual(filesBefore);
  });
});
