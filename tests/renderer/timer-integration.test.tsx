// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../src/renderer/App';
import type { TimerSnapshot } from '../../src/shared/timer';
import { createWorkbenchHarness, type WorkbenchHarness } from '../helpers/workbench-harness';

// 在安装假时钟前捕获真实计时器，用于等待真实文件 IPC 写入完成。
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
    if (realDateNow() - started > 4000) {
      throw new Error(message);
    }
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

describe('全局计时：切换页面连续性与跨页提示', () => {
  let harness: WorkbenchHarness;

  beforeEach(async () => {
    harness = await createWorkbenchHarness();
    window.workbench = harness.api;
    window.location.hash = '';
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 11, 22, 14, 5, 0));
  });

  afterEach(async () => {
    cleanup();
    window.location.hash = '';
    Reflect.deleteProperty(window, 'workbench');
    vi.useRealTimers();
    vi.restoreAllMocks();
    await harness.dispose();
  });

  function navLink(name: string): HTMLElement {
    return screen.getByRole('link', { name });
  }

  async function openTimerPage(): Promise<void> {
    fireEvent.click(navLink('计时'));
    await waitUntil(
      () => screen.queryByRole('tablist', { name: '计时模式' }) !== null,
      '计时页未能进入就绪状态'
    );
  }

  async function waitForSnapshot(
    predicate: (snapshot: TimerSnapshot) => boolean,
    message: string
  ): Promise<TimerSnapshot> {
    const started = realDateNow();
    for (;;) {
      const snapshot = await act(async () => harness.api.getTimerSnapshot());
      if (predicate(snapshot)) return snapshot;
      if (realDateNow() - started > 4000) {
        throw new Error(message);
      }
      await flushReal(10);
    }
  }

  async function addSubject(name: string): Promise<void> {
    fireEvent.change(screen.getByLabelText('新科目名称'), { target: { value: name } });
    fireEvent.click(screen.getByRole('button', { name: '新增科目' }));
    await waitUntil(
      () => screen.queryByRole('option', { name }) !== null,
      `科目「${name}」未出现在下拉选项中`
    );
  }

  it('倒计时运行中切到主页不中断，结束时在主页弹出应用内提示并落盘记录', async () => {
    render(<App />);
    await waitUntil(() => screen.queryByRole('heading', { level: 1, name: '主页' }) !== null);

    await openTimerPage();
    await addSubject('高等数学');

    const subjectSelect = screen.getByLabelText('学习科目') as HTMLSelectElement;
    await waitUntil(() => subjectSelect.value !== '', '新增科目后未自动选中');

    fireEvent.click(screen.getByRole('tab', { name: '倒计时' }));
    await waitUntil(
      () => screen.queryByLabelText('倒计时时长（分钟）') !== null,
      '未切换到倒计时设置'
    );
    fireEvent.change(screen.getByLabelText('倒计时时长（分钟）'), { target: { value: '1' } });
    fireEvent.click(screen.getByRole('button', { name: '应用' }));
    await waitForSnapshot(
      (snapshot) => snapshot.settings.mode === 'countdown' && snapshot.settings.countdownMinutes === 1,
      '倒计时设置未持久化'
    );

    fireEvent.click(screen.getByRole('button', { name: '开始' }));
    await waitForSnapshot((snapshot) => snapshot.activeSession !== null, '倒计时未开始');
    expect(screen.getByRole('button', { name: '暂停' })).toBeInTheDocument();
    expect(screen.getByRole('timer')).toHaveTextContent('01:00');

    await advanceFake(10_000);
    expect(screen.getByRole('timer')).toHaveTextContent('00:50');

    // 切到主页，计时器（App 级 Provider）不卸载，继续走时。
    fireEvent.click(navLink('主页'));
    await waitUntil(() => screen.queryByRole('heading', { level: 1, name: '主页' }) !== null);
    expect(screen.getByText('你好，今天想学什么？')).toBeInTheDocument();

    await advanceFake(55_000);

    // 结束时用户人在主页，应用内提示仍应全局可见。
    await waitUntil(() => screen.queryByText('倒计时结束') !== null, '主页未出现倒计时结束提示');
    expect(screen.getByText('本次倒计时结束，已记录学习时长。')).toBeInTheDocument();
    expect(screen.queryByRole('heading', { level: 1, name: '计时' })).not.toBeInTheDocument();

    const snapshot = await waitForSnapshot(
      (current) => current.activeSession === null && current.records.length === 1,
      '倒计时结束后未写入记录'
    );
    expect(snapshot.records[0]).toMatchObject({
      subjectName: '高等数学',
      mode: 'countdown',
      effectiveSeconds: 60,
      date: '2026-12-22'
    });

    // 从其它页面即可关闭提示。
    fireEvent.click(screen.getByRole('button', { name: '知道了' }));
    expect(screen.queryByText('倒计时结束')).not.toBeInTheDocument();

    // 回到计时页：显示最近记录，状态回到空闲。
    await openTimerPage();
    const recordsRegion = screen.getByRole('heading', { name: '最近记录' }).closest('section');
    expect(recordsRegion).not.toBeNull();
    const recordsCard = within(recordsRegion as HTMLElement);
    expect(recordsCard.getByText('高等数学')).toBeInTheDocument();
    expect(recordsCard.getByText('倒计时')).toBeInTheDocument();
    expect(recordsCard.getByText('1 分')).toBeInTheDocument();
    expect(screen.getByRole('timer')).toHaveTextContent('01:00');
    expect(screen.getByRole('button', { name: '开始' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '结束' })).not.toBeInTheDocument();
    expect(screen.queryByText('暂无计时记录')).not.toBeInTheDocument();
  });

  it('正计时暂停后切换页面不丢状态，暂停期间不计入有效时长', async () => {
    const added = await harness.api.addSubject({ name: '英语' });
    const subject = added.subjects[0];
    expect(subject).toBeDefined();
    await harness.api.updateTimerSettings({ selectedSubjectId: subject?.id ?? null, mode: 'stopwatch' });

    render(<App />);
    await waitUntil(() => screen.queryByRole('heading', { level: 1, name: '主页' }) !== null);
    await openTimerPage();

    expect(screen.getByLabelText('学习科目')).toHaveValue(subject?.id);
    fireEvent.click(screen.getByRole('button', { name: '开始' }));
    await waitForSnapshot((snapshot) => snapshot.activeSession?.status === 'running', '正计时未开始');

    await advanceFake(5_000);
    expect(screen.getByRole('timer')).toHaveTextContent('00:05');

    fireEvent.click(screen.getByRole('button', { name: '暂停' }));
    await waitForSnapshot((snapshot) => snapshot.activeSession?.status === 'paused', '正计时未暂停');
    expect(screen.getByRole('button', { name: '继续' })).toBeInTheDocument();
    expect(screen.getByText('已暂停')).toBeInTheDocument();

    // 暂停期间切到主页并空转 10 秒，不应计入有效时长，也不应被页面切换重置。
    fireEvent.click(navLink('主页'));
    await waitUntil(() => screen.queryByRole('heading', { level: 1, name: '主页' }) !== null);
    await advanceFake(10_000);

    await openTimerPage();
    expect(screen.getByRole('timer')).toHaveTextContent('00:05');
    expect(screen.getByText('已暂停')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '继续' })).toBeInTheDocument();
    expect(screen.getByLabelText('学习科目')).toBeDisabled();

    fireEvent.click(screen.getByRole('button', { name: '结束' }));
    const snapshot = await waitForSnapshot(
      (current) => current.activeSession === null && current.records.length === 1,
      '结束正计时后未写入记录'
    );
    expect(snapshot.records[0]).toMatchObject({
      subjectName: '英语',
      mode: 'stopwatch',
      effectiveSeconds: 5,
      date: '2026-12-22'
    });
    await waitUntil(
      () =>
        screen.queryByText('已暂停') === null &&
        screen.queryByRole('button', { name: '开始' }) !== null,
      '结束正计时后界面未回到空闲态'
    );
    expect(screen.queryByRole('button', { name: '结束' })).not.toBeInTheDocument();

    // 结束后的记录仍可在重新进入计时页时看到。
    fireEvent.click(navLink('主页'));
    await waitUntil(() => screen.queryByRole('heading', { level: 1, name: '主页' }) !== null);
    await openTimerPage();
    const recordsSection = screen.getByRole('heading', { name: '最近记录' }).closest('section');
    expect(recordsSection).not.toBeNull();
    const records = within(recordsSection as HTMLElement);
    expect(records.getByText('英语')).toBeInTheDocument();
    expect(records.getByText('5 秒')).toBeInTheDocument();
  });
});
