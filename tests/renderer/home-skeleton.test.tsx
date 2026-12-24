// @vitest-environment jsdom
import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { App } from '../../src/renderer/App';
import { formatStatsDateLabel, formatStatsShortDate } from '../../src/shared/stats';
import { toLocalDateKey } from '../../src/shared/timer';
import { createWorkbenchHarness, type WorkbenchHarness } from '../helpers/workbench-harness';
import { createWindowControlsStub } from '../helpers/window-controls-stub';

describe('主页控制台骨架（真实数据）', () => {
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

  async function renderHome(): Promise<HTMLElement> {
    render(<App />);
    await screen.findByRole('heading', { level: 1, name: '主页' });
    return screen.getByRole('main');
  }

  it('启动默认进入主页，渲染唯一 h1、英雄卡与四张真实数据卡片', async () => {
    const main = await renderHome();

    expect(window.location.hash).toBe('#/home');
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
    expect(screen.getByRole('heading', { level: 1, name: '主页' })).toBeInTheDocument();

    const heroTitles = within(main).getAllByText('你好，今天想学什么？', { exact: true });
    expect(heroTitles).toHaveLength(1);
    expect(heroTitles[0]?.childElementCount).toBe(0);

    const today = toLocalDateKey(new Date());
    expect(
      within(main).getByText(new RegExp(`${formatStatsDateLabel(today)}.*备考模式`))
    ).toBeInTheDocument();
    expect(within(main).queryByText(/期末备考中/)).not.toBeInTheDocument();

    const presets = await Promise.all(
      [/数学/, /语言/, /计算机/].map((pattern) => within(main).findByRole('button', { name: pattern }))
    );
    expect(new Set(presets).size).toBe(3);
    for (const preset of presets) {
      expect(preset).toBeEnabled();
    }
    expect(within(main).getByText(/定义与公式先行，完整推导与例题不跳步/)).toBeInTheDocument();
    expect(within(main).queryByRole('button', { name: /微积分/ })).not.toBeInTheDocument();
    expect(within(main).queryByRole('button', { name: /线性代数/ })).not.toBeInTheDocument();
    expect(within(main).queryByRole('button', { name: /英语/ })).not.toBeInTheDocument();

    const quickStart = within(main).getByRole('button', { name: /快速开始/ });
    expect(quickStart).toBeEnabled();
    expect(quickStart).not.toHaveTextContent(/期末冲刺/);

    for (const cardTitle of ['待办', '计时器', '统计', '灵感']) {
      expect(within(main).getByRole('heading', { name: cardTitle })).toBeInTheDocument();
    }

    // 不渲染 home-preview-data 的假数据，展示真实空态与真实计时状态。
    expect(within(main).queryByText('18:42')).not.toBeInTheDocument();
    expect(within(main).queryByText(/2h 45m/)).not.toBeInTheDocument();
    expect(within(main).queryByText(/雨声/)).not.toBeInTheDocument();
    expect(within(main).queryByText(/复习微积分/)).not.toBeInTheDocument();
    expect(within(main).getByText('今天还没有待办')).toBeInTheDocument();

    const timerCard = within(main).getByRole('region', { name: '计时器' });
    expect(within(timerCard).getByRole('timer')).toHaveTextContent('00:00');
    expect(within(timerCard).getByText('准备开始')).toBeInTheDocument();
    for (const timerMode of ['正计时', '倒计时', '番茄钟']) {
      expect(within(timerCard).getByRole('button', { name: timerMode })).toBeInTheDocument();
    }
    expect(within(timerCard).getByRole('button', { name: '正计时' })).toHaveAttribute(
      'aria-pressed',
      'true'
    );
    expect(within(timerCard).getByRole('button', { name: '开始' })).toBeDisabled();
    expect(within(timerCard).getByRole('button', { name: '结束' })).toBeDisabled();
    expect(within(timerCard).getByLabelText('选择计时科目')).toBeInTheDocument();
    expect(
      await within(timerCard).findByText(/请先在计时页添加学习科目/)
    ).toBeInTheDocument();

    const statsCard = within(main).getByRole('region', { name: '统计' });
    expect(await within(statsCard).findByText('0 秒')).toBeInTheDocument();
    expect(
      await within(statsCard).findByRole('img', { name: /最近 7 天每日学习时长趋势/ })
    ).toBeInTheDocument();
    expect(within(statsCard).getByText(formatStatsShortDate(today))).toBeInTheDocument();

    const inspirationCard = within(main).getByRole('region', { name: '灵感' });
    expect(within(inspirationCard).getByRole('link', { name: '灵感' })).toHaveAttribute(
      'href',
      '#/inspiration'
    );
    expect(within(inspirationCard).getByRole('button', { name: /换一批/ })).toBeInTheDocument();

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });
});
