// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WorkbenchApi } from '../../src/shared/contract';
import {
  formatSharePercentage,
  formatStatsDateLabel,
  formatStatsShortDate,
  shiftDateKey
} from '../../src/shared/stats';
import type { Subject, TimerRecord, TimerSnapshot } from '../../src/shared/timer';
import { formatEffectiveDuration, toLocalDateKey } from '../../src/shared/timer';
import { StatsPage } from '../../src/renderer/pages/StatsPage';
import { TimerProvider } from '../../src/renderer/timer/TimerContext';
import { createWorkbenchHarness, type WorkbenchHarness } from '../helpers/workbench-harness';

function localNoonIso(dateKey: string): string {
  const [year, month, day] = dateKey.split('-').map(Number);
  if (year === undefined || month === undefined || day === undefined) {
    throw new Error(`无效日期键: ${dateKey}`);
  }
  return new Date(year, month - 1, day, 12, 0, 0, 0).toISOString();
}

function makeRecord(params: {
  id: string;
  subject: Subject;
  date: string;
  seconds: number;
}): TimerRecord {
  const { id, subject, date, seconds } = params;
  const startedAt = localNoonIso(date);
  const endedAt = new Date(Date.parse(startedAt) + seconds * 1000).toISOString();
  return {
    id,
    subjectId: subject.id,
    subjectName: subject.name,
    mode: 'stopwatch',
    startedAt,
    endedAt,
    effectiveSeconds: seconds,
    date
  };
}

describe('学习统计页', () => {
  let harness: WorkbenchHarness;

  beforeEach(async () => {
    harness = await createWorkbenchHarness();
    window.location.hash = '';
  });

  afterEach(async () => {
    cleanup();
    window.location.hash = '';
    vi.restoreAllMocks();
    await harness.dispose();
  });

  function renderStats(api: WorkbenchApi = harness.api): ReturnType<typeof render> {
    return render(
      <TimerProvider api={api}>
        <StatsPage />
      </TimerProvider>
    );
  }

  async function waitForStatsReady(): Promise<void> {
    await screen.findByRole('region', { name: '学习趋势' }, { timeout: 4000 });
    await screen.findByRole('region', { name: '科目占比' }, { timeout: 4000 });
  }

  async function addSubject(name: string): Promise<Subject> {
    const snapshot = await harness.api.addSubject({ name });
    const subject = snapshot.subjects.find((candidate) => candidate.name === name);
    if (!subject) {
      throw new Error(`未找到新增科目: ${name}`);
    }
    return subject;
  }

  async function commitRecords(records: TimerRecord[]): Promise<void> {
    await harness.api.commitTimerRecords({ records, session: null });
  }

  it('空数据时默认展示最近 7 天与今天的引导空状态，并可切换范围与跳转计时页', async () => {
    renderStats();
    await waitForStatsReady();

    const trend = screen.getByRole('region', { name: '学习趋势' });
    const pie = screen.getByRole('region', { name: '科目占比' });

    const sevenButton = within(trend).getByRole('button', { name: '最近 7 天' });
    const thirtyButton = within(trend).getByRole('button', { name: '最近 30 天' });
    expect(sevenButton).toHaveAttribute('aria-pressed', 'true');
    expect(thirtyButton).toHaveAttribute('aria-pressed', 'false');

    expect(within(trend).queryByRole('img')).not.toBeInTheDocument();
    expect(within(pie).queryByRole('img')).not.toBeInTheDocument();
    expect(trend.querySelectorAll('circle[data-date]')).toHaveLength(0);
    expect(pie.querySelectorAll('svg[role="img"]')).toHaveLength(0);

    const trendLink = within(trend).getByRole('link', { name: '去计时' });
    expect(trendLink).toHaveAttribute('href', '#/timer');
    expect(within(pie).getByRole('link', { name: '去计时' })).toHaveAttribute('href', '#/timer');
    expect(within(trend).getByText(/还没有计时记录/)).toBeInTheDocument();
    expect(within(pie).getByText(/还没有计时记录/)).toBeInTheDocument();

    const today = toLocalDateKey(new Date());
    const dateInput = screen.getByLabelText('选择日期') as HTMLInputElement;
    expect(dateInput.value).toBe(today);
    expect(dateInput).toHaveAttribute('max', today);
    expect(screen.getByRole('button', { name: '后一天' })).toBeDisabled();
    expect(screen.getByRole('button', { name: '前一天' })).toBeEnabled();

    const user = userEvent.setup();
    await user.click(thirtyButton);
    expect(within(trend).getByRole('button', { name: '最近 30 天' })).toHaveAttribute(
      'aria-pressed',
      'true'
    );
    expect(sevenButton).toHaveAttribute('aria-pressed', 'false');
    expect(within(trend).getByText(/最近 30 天还没有计时记录/)).toBeInTheDocument();

    await user.click(trendLink);
    expect(window.location.hash).toBe('#/timer');
  });

  it('预置多日多科目记录后展示 7/30 天折线图、当日科目占比，并支持范围与日期切换', async () => {
    const today = toLocalDateKey(new Date());
    const yesterday = shiftDateKey(today, -1);
    const earlierIn30 = shiftDateKey(today, -20);

    const math = await addSubject('数学');
    const english = await addSubject('英语');
    await commitRecords([
      makeRecord({ id: 'today-math', subject: math, date: today, seconds: 3900 }),
      makeRecord({ id: 'today-english', subject: english, date: today, seconds: 1800 }),
      makeRecord({ id: 'yesterday-math', subject: math, date: yesterday, seconds: 1200 }),
      makeRecord({ id: 'yesterday-english', subject: english, date: yesterday, seconds: 600 }),
      makeRecord({ id: 'older-math', subject: math, date: earlierIn30, seconds: 900 })
    ]);

    renderStats();
    await waitForStatsReady();

    const trend = screen.getByRole('region', { name: '学习趋势' });
    const pie = screen.getByRole('region', { name: '科目占比' });

    // 默认最近 7 天：7 个数据点、当天累计与摘要正确
    expect(within(trend).getByRole('button', { name: '最近 7 天' })).toHaveAttribute(
      'aria-pressed',
      'true'
    );
    const sevenChart = within(trend).getByRole('img', {
      name: /最近 7 天.*每日学习时长折线图/
    });
    expect(sevenChart.querySelectorAll('circle[data-date]')).toHaveLength(7);

    const todayPoint = sevenChart.querySelector(`circle[data-date="${today}"]`);
    expect(todayPoint).not.toBeNull();
    expect(todayPoint?.getAttribute('data-seconds')).toBe('5700');
    expect(todayPoint?.querySelector('title')?.textContent).toBe(
      `${formatStatsDateLabel(today)}：1 小时 35 分`
    );
    expect(sevenChart.querySelector(`circle[data-date="${earlierIn30}"]`)).toBeNull();

    expect(within(trend).getByText('2 小时 5 分')).toBeInTheDocument();
    expect(within(trend).getByText('2 天')).toBeInTheDocument();

    // 7 天横轴全部显示日期标签，纵轴刻度使用可读时长
    for (let offset = 6; offset >= 0; offset -= 1) {
      const dateKey = shiftDateKey(today, -offset);
      expect(within(sevenChart).getByText(formatStatsShortDate(dateKey))).toBeInTheDocument();
    }
    expect(within(sevenChart).getByText(formatEffectiveDuration(0))).toBeInTheDocument();
    expect(within(sevenChart).getByText('1 小时')).toBeInTheDocument();

    // 当日科目占比：饼图 + 图例（时长与百分比）
    const todayPie = within(pie).getByRole('img', {
      name: new RegExp(`${formatStatsDateLabel(today)}.*科目占比饼图`)
    });
    expect(todayPie.querySelectorAll('path')).toHaveLength(2);
    expect(within(pie).getByText(formatEffectiveDuration(5700))).toBeInTheDocument();

    const legend = within(pie).getByRole('list', { name: '科目占比图例' });
    let items = within(legend).getAllByRole('listitem');
    expect(items).toHaveLength(2);

    const todayMath = items.find((item) => within(item).queryByText('数学') !== null);
    expect(todayMath).toBeDefined();
    expect(within(todayMath!).getByText('1 小时 5 分')).toBeInTheDocument();
    expect(within(todayMath!).getByText(formatSharePercentage((3900 / 5700) * 100))).toBeInTheDocument();
    expect(formatSharePercentage((3900 / 5700) * 100)).toBe('68.4%');

    const todayEnglish = items.find((item) => within(item).queryByText('英语') !== null);
    expect(todayEnglish).toBeDefined();
    expect(within(todayEnglish!).getByText('30 分')).toBeInTheDocument();
    expect(within(todayEnglish!).getByText(formatSharePercentage((1800 / 5700) * 100))).toBeInTheDocument();
    expect(formatSharePercentage((1800 / 5700) * 100)).toBe('31.6%');

    const user = userEvent.setup();

    // 切换最近 30 天：30 个点，包含更早的记录，摘要与标签抽稀更新
    await user.click(within(trend).getByRole('button', { name: '最近 30 天' }));
    expect(within(trend).getByRole('button', { name: '最近 30 天' })).toHaveAttribute(
      'aria-pressed',
      'true'
    );
    expect(within(trend).getByRole('button', { name: '最近 7 天' })).toHaveAttribute(
      'aria-pressed',
      'false'
    );

    const thirtyChart = within(trend).getByRole('img', {
      name: /最近 30 天.*每日学习时长折线图/
    });
    expect(thirtyChart.querySelectorAll('circle[data-date]')).toHaveLength(30);
    const earlierPoint = thirtyChart.querySelector(`circle[data-date="${earlierIn30}"]`);
    expect(earlierPoint?.getAttribute('data-seconds')).toBe('900');
    expect(thirtyChart.querySelector(`circle[data-date="${today}"]`)?.getAttribute('data-seconds')).toBe(
      '5700'
    );
    expect(within(trend).getByText('2 小时 20 分')).toBeInTheDocument();
    expect(within(trend).getByText('3 天')).toBeInTheDocument();

    const xAxisLabels = [...thirtyChart.querySelectorAll('text')].filter((node) =>
      /^\d+\/\d+$/.test(node.textContent ?? '')
    );
    expect(xAxisLabels.length).toBeGreaterThanOrEqual(2);
    expect(xAxisLabels.length).toBeLessThan(30);
    expect(
      within(thirtyChart).getByText(formatStatsShortDate(shiftDateKey(today, -29)))
    ).toBeInTheDocument();
    expect(within(thirtyChart).getByText(formatStatsShortDate(today))).toBeInTheDocument();

    // 前一天按钮切到昨天：饼图、图例与当日累计随之更新
    await user.click(screen.getByRole('button', { name: '前一天' }));
    expect((screen.getByLabelText('选择日期') as HTMLInputElement).value).toBe(yesterday);
    const yesterdayPie = await within(pie).findByRole('img', {
      name: new RegExp(`${formatStatsDateLabel(yesterday)}.*科目占比饼图`)
    });
    expect(yesterdayPie.querySelectorAll('path')).toHaveLength(2);
    expect(within(pie).getByText('30 分')).toBeInTheDocument();

    items = within(within(pie).getByRole('list')).getAllByRole('listitem');
    const yesterdayMath = items.find((item) => within(item).queryByText('数学') !== null);
    expect(yesterdayMath).toBeDefined();
    expect(within(yesterdayMath!).getByText('20 分')).toBeInTheDocument();
    expect(within(yesterdayMath!).getByText(formatSharePercentage((1200 / 1800) * 100))).toBeInTheDocument();
    expect(formatSharePercentage((1200 / 1800) * 100)).toBe('66.7%');

    const yesterdayEnglish = items.find((item) => within(item).queryByText('英语') !== null);
    expect(yesterdayEnglish).toBeDefined();
    expect(within(yesterdayEnglish!).getByText('10 分')).toBeInTheDocument();
    expect(within(yesterdayEnglish!).getByText(formatSharePercentage((600 / 1800) * 100))).toBeInTheDocument();
    expect(formatSharePercentage((600 / 1800) * 100)).toBe('33.3%');

    // 后一天按钮：昨天时可点并回到今天，今天时禁用
    const nextDayButton = screen.getByRole('button', { name: '后一天' });
    expect(nextDayButton).toBeEnabled();
    await user.click(nextDayButton);
    expect((screen.getByLabelText('选择日期') as HTMLInputElement).value).toBe(today);
    expect(screen.getByRole('button', { name: '后一天' })).toBeDisabled();
    expect(
      await within(pie).findByRole('img', {
        name: new RegExp(`${formatStatsDateLabel(today)}.*科目占比饼图`)
      })
    ).toBeInTheDocument();

    // 日期输入切到更早日期：仅一个科目，使用 circle 避免 100% 弧退化
    const dateInput = screen.getByLabelText('选择日期');
    fireEvent.change(dateInput, { target: { value: earlierIn30 } });
    const olderPie = await within(pie).findByRole('img', {
      name: new RegExp(`${formatStatsDateLabel(earlierIn30)}.*科目占比饼图`)
    });
    expect((dateInput as HTMLInputElement).value).toBe(earlierIn30);
    expect(olderPie.querySelectorAll('path')).toHaveLength(0);
    expect(olderPie.querySelectorAll('circle')).toHaveLength(1);
    const olderItems = within(within(pie).getByRole('list')).getAllByRole('listitem');
    expect(olderItems).toHaveLength(1);
    expect(within(olderItems[0]!).getByText('数学')).toBeInTheDocument();
    expect(within(olderItems[0]!).getByText('15 分')).toBeInTheDocument();
    expect(within(olderItems[0]!).getByText('100%')).toBeInTheDocument();

    // 日期输入切到昨天再切回今天
    fireEvent.change(dateInput, { target: { value: yesterday } });
    await within(pie).findByRole('img', {
      name: new RegExp(`${formatStatsDateLabel(yesterday)}.*科目占比饼图`)
    });
    expect(within(within(pie).getByRole('list')).getAllByRole('listitem')).toHaveLength(2);

    fireEvent.change(dateInput, { target: { value: today } });
    await within(pie).findByRole('img', {
      name: new RegExp(`${formatStatsDateLabel(today)}.*科目占比饼图`)
    });
    expect((dateInput as HTMLInputElement).value).toBe(today);
    expect(screen.getByRole('button', { name: '后一天' })).toBeDisabled();
  });

  it('已删除科目的历史记录仍按「名称（已删除）」展示并计算占比', async () => {
    const today = toLocalDateKey(new Date());
    const physics = await addSubject('物理');
    const chemistry = await addSubject('化学');
    await commitRecords([
      makeRecord({ id: 'physics-record', subject: physics, date: today, seconds: 1800 }),
      makeRecord({ id: 'chemistry-record', subject: chemistry, date: today, seconds: 600 })
    ]);
    await harness.api.deleteSubject({ id: physics.id });

    renderStats();
    await waitForStatsReady();

    const pie = screen.getByRole('region', { name: '科目占比' });
    expect(within(pie).getByText('40 分')).toBeInTheDocument();

    const legend = within(pie).getByRole('list', { name: '科目占比图例' });
    const items = within(legend).getAllByRole('listitem');
    expect(items).toHaveLength(2);

    const physicsItem = items.find((item) => within(item).queryByText('物理（已删除）') !== null);
    expect(physicsItem).toBeDefined();
    expect(within(physicsItem!).getByText('30 分')).toBeInTheDocument();
    expect(within(physicsItem!).getByText(formatSharePercentage(75))).toBeInTheDocument();
    expect(formatSharePercentage(75)).toBe('75%');

    const chemistryItem = items.find((item) => within(item).queryByText('化学') !== null);
    expect(chemistryItem).toBeDefined();
    expect(within(chemistryItem!).getByText('10 分')).toBeInTheDocument();
    expect(within(chemistryItem!).getByText(formatSharePercentage(25))).toBeInTheDocument();
    expect(formatSharePercentage(25)).toBe('25%');
  });

  it('载入失败时展示错误提示并可点击重试恢复', async () => {
    const api: WorkbenchApi = {
      ...harness.api,
      getTimerSnapshot: vi
        .fn<() => Promise<TimerSnapshot>>()
        .mockRejectedValueOnce(new Error('读取计时数据失败'))
        .mockImplementation(() => harness.api.getTimerSnapshot())
    };

    renderStats(api);
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('读取计时数据失败');
    expect(screen.getByRole('heading', { level: 1, name: '学习统计' })).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: '学习趋势' })).not.toBeInTheDocument();

    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: '重试' }));
    await waitForStatsReady();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(within(screen.getByRole('region', { name: '学习趋势' })).getByText(/还没有计时记录/)).toBeInTheDocument();
  });

  it('就绪前显示学习统计加载提示，加载完成后进入统计内容', async () => {
    const initialSnapshot = await harness.api.getTimerSnapshot();
    let resolveLoad: (snapshot: TimerSnapshot) => void = () => undefined;
    const pendingLoad = new Promise<TimerSnapshot>((resolve) => {
      resolveLoad = resolve;
    });
    let firstCall = true;
    const api: WorkbenchApi = {
      ...harness.api,
      getTimerSnapshot: () => {
        if (firstCall) {
          firstCall = false;
          return pendingLoad;
        }
        return harness.api.getTimerSnapshot();
      }
    };

    renderStats(api);
    expect(screen.getByRole('heading', { level: 1, name: '学习统计' })).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('正在载入学习统计…');
    expect(screen.queryByRole('region', { name: '学习趋势' })).not.toBeInTheDocument();

    await act(async () => {
      resolveLoad(initialSnapshot);
      await pendingLoad;
    });
    await waitForStatsReady();

    expect(screen.queryByText('正在载入学习统计…')).not.toBeInTheDocument();
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });
});
