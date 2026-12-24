// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../src/renderer/App';
import type { InspirationModelClient } from '../../src/main/backend/inspiration-model-client';
import { formatStatsShortDate, shiftDateKey } from '../../src/shared/stats';
import { formatEffectiveDuration, toLocalDateKey, type Subject, type TimerRecord } from '../../src/shared/timer';
import { createWorkbenchHarness, type WorkbenchHarness } from '../helpers/workbench-harness';
import { createWindowControlsStub } from '../helpers/window-controls-stub';

function sidebar(): HTMLElement {
  return screen.getByRole('complementary', { name: '侧边栏' });
}

async function goHome(user: ReturnType<typeof userEvent.setup>): Promise<HTMLElement> {
  await user.click(within(sidebar()).getByRole('link', { name: '主页' }));
  expect(await screen.findByRole('heading', { level: 1, name: '主页' })).toBeInTheDocument();
  return screen.getByRole('main');
}

function localNoonIso(dateKey: string): string {
  const [year, month, day] = dateKey.split('-').map(Number);
  return new Date(year!, month! - 1, day!, 12, 0, 0, 0).toISOString();
}

function makeRecord(params: {
  id: string;
  subject: Subject;
  date: string;
  seconds: number;
}): TimerRecord {
  const startedAt = localNoonIso(params.date);
  return {
    id: params.id,
    subjectId: params.subject.id,
    subjectName: params.subject.name,
    mode: 'stopwatch',
    startedAt,
    endedAt: new Date(Date.parse(startedAt) + params.seconds * 1000).toISOString(),
    effectiveSeconds: params.seconds,
    date: params.date
  };
}

describe('主页控制台：待办、统计与灵感卡片', () => {
  let harness: WorkbenchHarness;

  async function openHarness(options?: { inspirationModelClient?: InspirationModelClient }) {
    harness = await createWorkbenchHarness(undefined, options);
    window.workbench = harness.api;
    window.windowControls = createWindowControlsStub().api;
    window.location.hash = '';
  }

  beforeEach(async () => {
    await openHarness();
  });

  afterEach(async () => {
    cleanup();
    window.location.hash = '';
    Reflect.deleteProperty(window, 'workbench');
    Reflect.deleteProperty(window, 'windowControls');
    delete document.documentElement.dataset.windowMaximized;
    vi.restoreAllMocks();
    await harness.dispose();
  });

  async function renderHome(): Promise<HTMLElement> {
    render(<App />);
    await screen.findByRole('heading', { level: 1, name: '主页' });
    return screen.getByRole('main');
  }

  it('待办卡可快速添加、勾选，点击标题进待办页且与待办页数据一致，往返后状态保持', async () => {
    const user = userEvent.setup();
    await renderHome();
    const todoCard = screen.getByRole('region', { name: '待办' });

    await user.click(within(todoCard).getByRole('button', { name: '快速添加待办' }));
    const input = within(todoCard).getByRole('textbox', { name: '快速添加待办内容' });
    await user.type(input, '背单词');
    await user.click(within(todoCard).getByRole('button', { name: '添加' }));

    const checkbox = await within(todoCard).findByRole('checkbox', { name: '完成待办 背单词' });
    expect(checkbox).not.toBeChecked();
    await user.click(checkbox);
    await waitFor(() =>
      expect(within(todoCard).getByRole('checkbox', { name: '取消完成待办 背单词' })).toBeChecked()
    );

    await user.click(within(todoCard).getByRole('link', { name: '待办' }));
    expect(await screen.findByRole('heading', { level: 1, name: '待办' })).toBeInTheDocument();
    expect(await screen.findByRole('checkbox', { name: '取消完成待办 背单词' })).toBeChecked();

    const pageInput = screen.getByRole('textbox', { name: '新增待办' });
    await user.type(pageInput, '复习英语');
    await user.click(screen.getByRole('button', { name: '添加' }));
    expect(await screen.findByRole('checkbox', { name: '完成待办 复习英语' })).not.toBeChecked();

    const homeMain = await goHome(user);
    const homeTodoCard = within(homeMain).getByRole('region', { name: '待办' });
    expect(
      await within(homeTodoCard).findByRole('checkbox', { name: '取消完成待办 背单词' })
    ).toBeChecked();
    expect(within(homeTodoCard).getByRole('checkbox', { name: '完成待办 复习英语' })).not.toBeChecked();
  });

  it('统计卡与灵感卡展示与对应页面同源的真实数据并可导航，返回后数据保持', async () => {
    const generated = vi.fn(async () =>
      JSON.stringify([
        { term: '导数', explanation: '描述函数在某一点变化率的量。' },
        { term: '极限', explanation: '描述自变量趋近某值时函数的变化趋势。' },
        { term: '积分', explanation: '描述累积量与面积的数学工具。' }
      ])
    );
    const client: InspirationModelClient = { generate: generated };
    await openHarness({ inspirationModelClient: client });
    await harness.api.createModelConfig({
      name: '本地模型',
      providerTemplateId: 'ollama',
      baseUrl: 'http://localhost:11434/v1',
      model: 'qwen2.5:7b'
    });
    const todayKey = toLocalDateKey(new Date());
    const yesterdayKey = shiftDateKey(todayKey, -1);
    const withSubject = await harness.api.addSubject({ name: '高等数学' });
    const subject = withSubject.subjects[0]!;
    await harness.api.commitTimerRecords({
      records: [
        makeRecord({ id: 'r-today', subject, date: todayKey, seconds: 5400 }),
        makeRecord({ id: 'r-yesterday', subject, date: yesterdayKey, seconds: 1500 })
      ],
      session: null
    });

    const user = userEvent.setup();
    await renderHome();

    const statsCard = screen.getByRole('region', { name: '统计' });
    expect(await within(statsCard).findByText(formatEffectiveDuration(5400))).toBeInTheDocument();
    expect(within(statsCard).getByText(/学习 2 天/)).toBeInTheDocument();
    expect(within(statsCard).getByText(/今日累计学习/)).toBeInTheDocument();
    const trend = await within(statsCard).findByRole('img', { name: /最近 7 天每日学习时长趋势/ });
    expect(trend).toBeInTheDocument();
    expect(within(statsCard).getByText(formatStatsShortDate(todayKey))).toBeInTheDocument();
    expect(within(statsCard).getByText(formatStatsShortDate(yesterdayKey))).toBeInTheDocument();

    const inspirationCard = screen.getByRole('region', { name: '灵感' });
    expect(await within(inspirationCard).findByText('导数')).toBeInTheDocument();
    expect(within(inspirationCard).getByText('极限')).toBeInTheDocument();
    expect(within(inspirationCard).queryByText('积分')).not.toBeInTheDocument();
    expect(within(inspirationCard).getByText(/每日 3 条/)).toBeInTheDocument();
    expect(generated).toHaveBeenCalledTimes(1);

    await user.click(within(statsCard).getByRole('link', { name: '统计' }));
    expect(await screen.findByRole('heading', { level: 1, name: '学习统计' })).toBeInTheDocument();
    const trendRegion = await screen.findByRole('region', { name: '学习趋势' });
    const pieRegion = await screen.findByRole('region', { name: '科目占比' });
    expect(within(trendRegion).getByText('1 小时 55 分')).toBeInTheDocument();
    expect(within(pieRegion).getAllByText(formatEffectiveDuration(5400)).length).toBeGreaterThan(0);
    const todayPoint = trendRegion.querySelector(`circle[data-date="${todayKey}"]`);
    expect(todayPoint?.getAttribute('data-seconds')).toBe('5400');

    const homeAfterStats = await goHome(user);
    expect(
      await within(within(homeAfterStats).getByRole('region', { name: '统计' })).findByText(
        formatEffectiveDuration(5400)
      )
    ).toBeInTheDocument();

    const inspirationAgain = within(homeAfterStats).getByRole('region', { name: '灵感' });
    await user.click(within(inspirationAgain).getByRole('link', { name: '灵感' }));
    expect(await screen.findByRole('heading', { level: 1, name: '每日灵感' })).toBeInTheDocument();
    expect(await screen.findByText('积分')).toBeInTheDocument();
    expect(generated).toHaveBeenCalledTimes(1);

    const homeAfterInspiration = await goHome(user);
    const cardAfter = within(homeAfterInspiration).getByRole('region', { name: '灵感' });
    expect(await within(cardAfter).findByText('导数')).toBeInTheDocument();
    expect(within(cardAfter).getByText(/每日 3 条/)).toBeInTheDocument();
    expect(generated).toHaveBeenCalledTimes(1);
  });
});
