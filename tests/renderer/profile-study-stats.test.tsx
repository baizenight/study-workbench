// @vitest-environment jsdom
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../src/renderer/App';
import type { WorkbenchApi } from '../../src/shared/contract';
import { shiftDateKey } from '../../src/shared/stats';
import {
  toLocalDateKey,
  type TimerRecord,
  type TimerSnapshot
} from '../../src/shared/timer';
import { createWorkbenchHarness, type WorkbenchHarness } from '../helpers/workbench-harness';

type User = ReturnType<typeof userEvent.setup>;

function splitDateKey(dateKey: string): [number, number, number] {
  const [year, month, day] = dateKey.split('-').map(Number);
  if (!year || !month || !day) {
    throw new Error(`无效的日期键：${dateKey}`);
  }
  return [year, month, day];
}

function localNoonIso(dateKey: string): string {
  const [year, month, day] = splitDateKey(dateKey);
  return new Date(year, month - 1, day, 12, 0, 0, 0).toISOString();
}

function makeRecord(input: {
  id: string;
  subjectId: string;
  subjectName: string;
  date: string;
  effectiveSeconds: number;
}): TimerRecord {
  const startedAt = localNoonIso(input.date);
  const endedAt = new Date(
    Date.parse(startedAt) + (input.effectiveSeconds + 60) * 1000
  ).toISOString();
  return {
    id: input.id,
    subjectId: input.subjectId,
    subjectName: input.subjectName,
    mode: 'stopwatch',
    startedAt,
    endedAt,
    effectiveSeconds: input.effectiveSeconds,
    date: input.date
  };
}

async function openProfile(user: User): Promise<ReturnType<typeof render>> {
  const view = render(<App />);
  await screen.findByRole('heading', { level: 1, name: '主页' });
  await user.click(screen.getByRole('link', { name: '个人' }));
  expect(await screen.findByRole('heading', { level: 1, name: '个人' })).toBeInTheDocument();
  return view;
}

async function addSubject(name: string): Promise<string> {
  const snapshot = await harness.api.addSubject({ name });
  const subject = snapshot.subjects.find((item) => item.name === name);
  if (!subject) {
    throw new Error(`未能创建测试科目：${name}`);
  }
  return subject.id;
}

let harness: WorkbenchHarness;

describe('个人页学习统计卡片', () => {
  beforeEach(async () => {
    harness = await createWorkbenchHarness();
    window.workbench = harness.api;
    window.location.hash = '';
    delete document.documentElement.dataset.theme;
  });

  afterEach(async () => {
    cleanup();
    window.location.hash = '';
    delete document.documentElement.dataset.theme;
    Reflect.deleteProperty(window, 'workbench');
    await harness.dispose();
  });

  it('无记录时展示学习统计卡片、累计 0 秒、空状态引导与学习统计入口', async () => {
    const user = userEvent.setup();
    await openProfile(user);

    const stats = await screen.findByRole('region', { name: '学习统计' });
    expect(
      within(stats).getByRole('heading', { level: 2, name: '学习统计' })
    ).toBeInTheDocument();

    await within(stats).findByText('累计学习时长');
    expect(within(stats).getAllByText('0 秒').length).toBeGreaterThanOrEqual(2);
    expect(within(stats).getByText('今日学习')).toBeInTheDocument();
    expect(within(stats).getByText('学习天数')).toBeInTheDocument();
    expect(within(stats).getByText('0 天')).toBeInTheDocument();
    expect(
      within(stats).getByText('还没有计时记录，开始一次计时后这里会显示你的累计学习时长')
    ).toBeInTheDocument();

    const link = within(stats).getByRole('link', { name: '查看学习统计' });
    expect(link).toHaveAttribute('href', '#/stats');
  });

  it('展示今天与昨天多条记录（含已删除科目）的累计、今日与学习天数，并可跳转到统计页', async () => {
    const todayKey = toLocalDateKey(new Date());
    const yesterdayKey = shiftDateKey(todayKey, -1);

    const mathId = await addSubject('数学');
    const englishId = await addSubject('英语');
    const historyId = await addSubject('历史');

    await harness.api.commitTimerRecords({
      records: [
        makeRecord({
          id: 'rec-today-math',
          subjectId: mathId,
          subjectName: '数学',
          date: todayKey,
          effectiveSeconds: 600
        }),
        makeRecord({
          id: 'rec-today-english',
          subjectId: englishId,
          subjectName: '英语',
          date: todayKey,
          effectiveSeconds: 900
        }),
        makeRecord({
          id: 'rec-yesterday-math',
          subjectId: mathId,
          subjectName: '数学',
          date: yesterdayKey,
          effectiveSeconds: 3000
        }),
        makeRecord({
          id: 'rec-yesterday-history',
          subjectId: historyId,
          subjectName: '历史',
          date: yesterdayKey,
          effectiveSeconds: 120
        })
      ],
      session: null
    });
    await harness.api.deleteSubject({ id: historyId });

    const user = userEvent.setup();
    await openProfile(user);

    const stats = await screen.findByRole('region', { name: '学习统计' });
    await within(stats).findByText('累计学习时长');

    expect(within(stats).getByText('1 小时 17 分')).toBeInTheDocument();
    expect(within(stats).getByText('今日学习')).toBeInTheDocument();
    expect(within(stats).getByText('25 分')).toBeInTheDocument();
    expect(within(stats).getByText('学习天数')).toBeInTheDocument();
    expect(within(stats).getByText('2 天')).toBeInTheDocument();
    expect(
      within(stats).queryByText('还没有计时记录，开始一次计时后这里会显示你的累计学习时长')
    ).not.toBeInTheDocument();

    const main = screen.getByRole('main');
    await user.click(within(stats).getByRole('link', { name: '查看学习统计' }));
    expect(
      await within(main).findByRole('heading', { level: 1, name: '学习统计' })
    ).toBeInTheDocument();
    expect(window.location.hash).toBe('#/stats');
  });

  it('计时快照载入失败时展示 alert 与重试，点击重试后恢复累计时长展示', async () => {
    const failingApi: WorkbenchApi = {
      ...harness.api,
      getTimerSnapshot: vi
        .fn<() => Promise<TimerSnapshot>>()
        .mockRejectedValueOnce(new Error('读取计时数据失败'))
        .mockImplementation(() => harness.api.getTimerSnapshot())
    };
    window.workbench = failingApi;

    const user = userEvent.setup();
    await openProfile(user);

    const stats = await screen.findByRole('region', { name: '学习统计' });
    const alert = await within(stats).findByRole('alert');
    expect(alert).toHaveTextContent('读取计时数据失败');
    expect(within(stats).getByRole('link', { name: '查看学习统计' })).toBeInTheDocument();

    await user.click(within(stats).getByRole('button', { name: '重试' }));
    const zeroValues = await within(stats).findAllByText('0 秒');
    expect(zeroValues.length).toBeGreaterThanOrEqual(2);
    expect(within(stats).queryByRole('alert')).not.toBeInTheDocument();
    expect(within(stats).getByText('0 天')).toBeInTheDocument();
  });
});
