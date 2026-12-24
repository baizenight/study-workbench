// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../src/renderer/App';
import {
  formatEffectiveDuration,
  toLocalDateKey,
  type Subject,
  type TimerSnapshot
} from '../../src/shared/timer';
import { createWorkbenchHarness, type WorkbenchHarness } from '../helpers/workbench-harness';

const realSetTimeout = globalThis.setTimeout.bind(globalThis);
const realDateNow = Date.now.bind(Date);

async function flushReal(ms = 12): Promise<void> {
  await act(async () => {
    await new Promise<void>((resolve) => {
      realSetTimeout(resolve, ms);
    });
  });
}

async function waitUntil(predicate: () => boolean, message = '等待界面更新超时'): Promise<void> {
  const started = realDateNow();
  for (;;) {
    if (predicate()) return;
    if (realDateNow() - started > 4000) throw new Error(message);
    await flushReal(10);
  }
}

async function advanceFake(ms: number): Promise<void> {
  await act(async () => {
    vi.advanceTimersByTime(ms);
    await Promise.resolve();
  });
  await flushReal(15);
}

function sidebar(): HTMLElement {
  return screen.getByRole('complementary', { name: '侧边栏' });
}

describe('主页控制台：计时器卡片', () => {
  let harness: WorkbenchHarness;
  let subject: Subject;

  beforeEach(async () => {
    harness = await createWorkbenchHarness();
    const snapshot = await harness.api.addSubject({ name: '微积分' });
    subject = snapshot.subjects[0]!;
    window.workbench = harness.api;
    window.location.hash = '';
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 11, 22, 14, 5, 0));
    (globalThis as unknown as { jest?: { advanceTimersByTime: (ms: number) => void } }).jest = {
      advanceTimersByTime: (ms) => {
        vi.advanceTimersByTime(ms);
      }
    };
  });

  afterEach(async () => {
    cleanup();
    Reflect.deleteProperty(globalThis, 'jest');
    vi.useRealTimers();
    vi.restoreAllMocks();
    window.location.hash = '';
    Reflect.deleteProperty(window, 'workbench');
    await harness.dispose();
  });

  async function waitForTimerSnapshot(
    predicate: (snapshot: TimerSnapshot) => boolean,
    message: string
  ): Promise<TimerSnapshot> {
    const started = realDateNow();
    for (;;) {
      const snapshot = await act(async () => harness.api.getTimerSnapshot());
      if (predicate(snapshot)) return snapshot;
      if (realDateNow() - started > 4000) throw new Error(message);
      await flushReal(10);
    }
  }

  it('未选科目禁止开始并提示；选科目、切模式、开始/暂停/结束与计时页实时一致，往返状态保持', async () => {
    render(<App />);
    await waitUntil(
      () => screen.queryByRole('heading', { level: 1, name: '主页' }) !== null,
      '未进入主页'
    );
    await waitUntil(
      () => screen.queryByRole('region', { name: '计时器' }) !== null,
      '计时器卡片未渲染'
    );
    const card = screen.getByRole('region', { name: '计时器' });
    await waitUntil(
      () => within(card).queryByRole('button', { name: '开始' }) !== null,
      '计时器未就绪'
    );

    const startButton = () => within(card).getByRole('button', { name: '开始' }) as HTMLButtonElement;
    expect(startButton()).toBeDisabled();
    expect(within(card).getByRole('status')).toHaveTextContent('请先选择学习科目后再开始计时');
    expect(within(card).getByRole('button', { name: '结束' })).toBeDisabled();

    const subjectSelect = within(card).getByLabelText('选择计时科目') as HTMLSelectElement;
    await waitUntil(
      () => within(card).queryByRole('option', { name: '微积分' }) !== null,
      '科目选项未载入'
    );
    expect(subjectSelect.value).toBe('');
    fireEvent.change(subjectSelect, { target: { value: subject.id } });
    await waitUntil(() => startButton().disabled === false, '选择科目后开始按钮仍禁用');
    expect(within(card).queryByText('请先选择学习科目后再开始计时')).not.toBeInTheDocument();
    expect(subjectSelect.value).toBe(subject.id);

    fireEvent.click(within(card).getByRole('button', { name: '番茄钟' }));
    await waitUntil(
      () => within(card).getByRole('button', { name: '番茄钟' }).getAttribute('aria-pressed') === 'true',
      '未切到番茄钟'
    );
    await waitUntil(
      () => within(card).getByRole('timer').textContent === '25:00',
      '番茄钟初始时间不是 25:00'
    );

    fireEvent.click(startButton());
    await waitUntil(
      () => within(card).queryByRole('button', { name: '暂停' }) !== null,
      '计时未开始'
    );
    expect(within(card).getByText('番茄钟 · 专注中')).toBeInTheDocument();
    expect(within(card).getByRole('button', { name: '番茄钟' })).toBeDisabled();
    expect(subjectSelect).toBeDisabled();
    expect(within(card).getByRole('button', { name: '结束' })).toBeEnabled();

    await advanceFake(3000);
    expect(within(card).getByRole('timer')).toHaveTextContent('24:57');
    await waitForTimerSnapshot((snapshot) => snapshot.activeSession !== null, '计时会话未落盘');

    fireEvent.click(within(card).getByRole('link', { name: '计时器' }));
    await waitUntil(
      () => screen.queryByRole('heading', { level: 1, name: '计时' }) !== null,
      '点击标题未进入计时页'
    );
    expect(screen.getByRole('timer')).toHaveTextContent('24:57');
    expect(screen.getByRole('tab', { name: '番茄钟' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByText('微积分', { selector: '.timer-subject-pill-name' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '暂停' }));
    await waitUntil(
      () => screen.queryByRole('button', { name: '继续' }) !== null,
      '计时页未暂停'
    );
    const pausedClock = screen.getByRole('timer').textContent;
    expect(screen.getByText('已暂停')).toBeInTheDocument();

    fireEvent.click(within(sidebar()).getByRole('link', { name: '主页' }));
    await waitUntil(
      () => screen.queryByRole('heading', { level: 1, name: '主页' }) !== null,
      '返回主页失败'
    );
    const homeCard = screen.getByRole('region', { name: '计时器' });
    expect(within(homeCard).getByRole('timer').textContent).toBe(pausedClock);
    expect(within(homeCard).getByText('已暂停')).toBeInTheDocument();
    expect(within(homeCard).getByRole('button', { name: '继续' })).toBeInTheDocument();

    fireEvent.click(within(homeCard).getByRole('button', { name: '继续' }));
    await waitUntil(
      () => within(homeCard).queryByRole('button', { name: '暂停' }) !== null,
      '主页继续计时失败'
    );
    await advanceFake(5000);
    expect(within(homeCard).getByRole('timer')).toHaveTextContent('24:52');

    fireEvent.click(within(homeCard).getByRole('button', { name: '结束' }));
    await waitUntil(
      () => within(homeCard).queryByRole('button', { name: '开始' }) !== null,
      '结束后未回到空闲态'
    );
    const afterEnd = await waitForTimerSnapshot(
      (snapshot) => snapshot.activeSession === null && snapshot.records.length === 1,
      '结束后未写入计时记录'
    );
    expect(afterEnd.records[0]).toMatchObject({
      subjectId: subject.id,
      subjectName: '微积分',
      mode: 'pomodoro',
      date: toLocalDateKey(new Date())
    });
    expect(afterEnd.records[0]!.effectiveSeconds).toBeGreaterThan(0);

    const statsCard = screen.getByRole('region', { name: '统计' });
    expect(
      within(statsCard).getByText(formatEffectiveDuration(afterEnd.records[0]!.effectiveSeconds))
    ).toBeInTheDocument();

    fireEvent.click(within(homeCard).getByRole('link', { name: '计时页' }));
    await waitUntil(
      () => screen.queryByRole('heading', { level: 1, name: '计时' }) !== null,
      '未进入计时页'
    );
    expect(await screen.findByRole('tab', { name: '番茄钟' })).toHaveAttribute(
      'aria-selected',
      'true'
    );
  });
});
