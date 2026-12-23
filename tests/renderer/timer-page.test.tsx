// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WorkbenchApi } from '../../src/shared/contract';
import type { TimerSnapshot } from '../../src/shared/timer';
import { TimerNoticeBanner } from '../../src/renderer/components/timer/TimerNoticeBanner';
import { TimerPage } from '../../src/renderer/pages/TimerPage';
import { TimerProvider } from '../../src/renderer/timer/TimerContext';
import { WhiteNoiseProvider } from '../../src/renderer/white-noise/WhiteNoiseContext';
import { createWorkbenchHarness, type WorkbenchHarness } from '../helpers/workbench-harness';

// 在安装假时钟前捕获真实计时器，用于等待后端真实文件 IPC 完成。
const realSetTimeout = globalThis.setTimeout.bind(globalThis);
const realDateNow = Date.now.bind(Date);

type User = ReturnType<typeof userEvent.setup>;

function setupUser(): User {
  return userEvent.setup({
    delay: null,
    advanceTimers: (ms) => {
      vi.advanceTimersByTime(ms);
    }
  });
}

/** 让真实事件循环推进一小段时间，并冲刷期间的 React 状态更新。 */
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

/** 推进假时钟（触发控制器 tick），再等待真实的后端写入完成。 */
async function advanceFake(ms: number): Promise<void> {
  await act(async () => {
    vi.advanceTimersByTime(ms);
    await Promise.resolve();
  });
  await flushReal(15);
}

describe('计时页、科目管理与全局提示', () => {
  let harness: WorkbenchHarness;

  beforeEach(async () => {
    harness = await createWorkbenchHarness();
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 11, 22, 14, 5, 0));
    // @testing-library/react 的 asyncWrapper 只识别全局 jest 假时钟；桥接 vi 的假时钟，
    // 让 userEvent 在假时钟下等待微任务队列排空时不会挂起。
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
    await harness.dispose();
  });

  function renderTimer(api: WorkbenchApi = harness.api): ReturnType<typeof render> {
    return render(
      <TimerProvider api={api}>
        <WhiteNoiseProvider api={api}>
          <TimerNoticeBanner />
          <TimerPage />
        </WhiteNoiseProvider>
      </TimerProvider>
    );
  }

  async function waitForReady(): Promise<void> {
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

  async function addSubjectAndWait(user: User, name: string): Promise<void> {
    const input = screen.getByRole('textbox', { name: '新科目名称' });
    await user.clear(input);
    await user.type(input, name);
    await user.click(screen.getByRole('button', { name: '新增科目' }));
    await waitUntil(
      () => screen.queryByRole('option', { name }) !== null,
      `科目「${name}」未出现在下拉选项中`
    );
    await waitUntil(() => {
      const current = screen.getByRole('textbox', { name: '新科目名称' }) as HTMLInputElement;
      return !current.disabled && current.value === '';
    }, '新增科目后输入框未恢复可编辑');
  }

  function isStartEnabled(): boolean {
    const start = screen.queryByRole('button', { name: '开始' });
    return start !== null && !(start as HTMLButtonElement).disabled;
  }

  function getDial(): HTMLElement {
    return screen.getByRole('region', { name: '计时器' });
  }

  function getPageMeta(): HTMLElement {
    const meta = document.querySelector<HTMLElement>('.timer-page-meta');
    if (!meta) throw new Error('未找到页面眉题');
    return meta;
  }

  function getSubjectPanel(): HTMLElement {
    return screen.getByRole('region', { name: '科目' });
  }

  function getRecordsPanel(): HTMLElement {
    return screen.getByRole('region', { name: '最近记录' });
  }

  it('载入中显示标题与加载提示，载入完成后进入就绪状态，无提示时不渲染通知横幅', async () => {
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

    renderTimer(api);
    expect(screen.getByRole('heading', { level: 1, name: '计时' })).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('正在载入计时数据…');
    expect(screen.queryByRole('tablist', { name: '计时模式' })).not.toBeInTheDocument();

    await act(async () => {
      resolveLoad(initialSnapshot);
      await pendingLoad;
    });
    await waitForReady();

    expect(screen.queryByText('正在载入计时数据…')).not.toBeInTheDocument();
    expect(screen.getByText('还没有科目，请先新增一个科目再开始计时')).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: '学习科目' })).toHaveValue('');
    expect(screen.getByRole('button', { name: '开始' })).toBeDisabled();
    expect(screen.getByText('暂无计时记录')).toBeInTheDocument();
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '知道了' })).not.toBeInTheDocument();
  });

  it('载入失败时展示错误并可点击重试恢复', async () => {
    const api: WorkbenchApi = {
      ...harness.api,
      getTimerSnapshot: vi
        .fn<() => Promise<TimerSnapshot>>()
        .mockRejectedValueOnce(new Error('读取计时数据失败'))
        .mockImplementation(() => harness.api.getTimerSnapshot())
    };

    renderTimer(api);
    await waitUntil(() => screen.queryByRole('alert') !== null, '未展示载入失败错误');
    expect(screen.getByRole('alert')).toHaveTextContent('读取计时数据失败');
    expect(screen.getByRole('heading', { level: 1, name: '计时' })).toBeInTheDocument();

    const user = setupUser();
    await user.click(screen.getByRole('button', { name: '重试' }));
    await waitForReady();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.getByText('还没有科目，请先新增一个科目再开始计时')).toBeInTheDocument();
  });

  it('空状态禁用开始并引导新增；新增首个科目后自动选中、引导消失且可以开始', async () => {
    renderTimer();
    await waitForReady();
    const user = setupUser();

    expect(screen.getByRole('button', { name: '开始' })).toBeDisabled();
    expect(screen.getByText('还没有科目，请先新增一个科目再开始计时')).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: '学习科目' })).toHaveValue('');

    await addSubjectAndWait(user, '高等数学');
    await waitUntil(
      () => (screen.getByRole('textbox', { name: '新科目名称' }) as HTMLInputElement).value === '',
      '新增科目后输入框未清空'
    );
    expect(screen.getByRole('textbox', { name: '新科目名称' })).toHaveValue('');

    const select = screen.getByRole('combobox', { name: '学习科目' }) as HTMLSelectElement;
    const option = screen.getByRole('option', { name: '高等数学' }) as HTMLOptionElement;
    await waitUntil(() => select.value === option.value && select.value !== '', '新增科目后未自动选中');
    await waitUntil(isStartEnabled, '选中科目后开始按钮仍不可用');

    expect(screen.queryByText('还没有科目，请先新增一个科目再开始计时')).not.toBeInTheDocument();
    expect(screen.queryByText('请先选择学习科目后再开始计时')).not.toBeInTheDocument();
    expect(within(getDial()).getByText('高等数学')).toBeInTheDocument();
    expect(within(getDial()).getByText('本次科目')).toBeInTheDocument();
    const idleStatusChip = within(getDial()).getByText('准备开始').parentElement;
    expect(idleStatusChip?.querySelector('.timer-status-dot')).not.toBeNull();
    expect(screen.getByRole('option', { name: '请选择科目' })).toBeInTheDocument();
  });

  it('有科目但清空选择时禁用开始并提示先选择学习科目', async () => {
    renderTimer();
    await waitForReady();
    const user = setupUser();
    await addSubjectAndWait(user, '英语');
    await waitUntil(isStartEnabled, '新增科目后开始按钮未启用');

    const select = screen.getByRole('combobox', { name: '学习科目' });
    await user.selectOptions(select, '');
    await waitUntil(() => (select as HTMLSelectElement).value === '', '清空选择后下拉未回到占位项');
    await waitUntil(
      () => (screen.getByRole('button', { name: '开始' }) as HTMLButtonElement).disabled,
      '未选择科目时开始按钮未禁用'
    );

    expect(screen.getByText('请先选择学习科目后再开始计时')).toBeInTheDocument();
    expect(screen.queryByText('还没有科目，请先新增一个科目再开始计时')).not.toBeInTheDocument();
    expect(within(getDial()).getByText('尚未选择学习科目')).toBeInTheDocument();
    expect(within(getDial()).queryByText('本次科目')).not.toBeInTheDocument();
    const snapshot = await waitForSnapshot(
      (current) => current.settings.selectedSubjectId === null,
      '清空科目选择未持久化'
    );
    expect(snapshot.settings.selectedSubjectId).toBeNull();

    const subjectId = snapshot.subjects[0]?.id ?? '';
    await user.selectOptions(screen.getByRole('combobox', { name: '学习科目' }), subjectId);
    await waitUntil(isStartEnabled, '重新选择科目后开始按钮未启用');
    expect(screen.queryByText('请先选择学习科目后再开始计时')).not.toBeInTheDocument();
  });

  it('新增空白或重名科目时展示可访问错误且不新增科目，并可编辑后成功', async () => {
    renderTimer();
    await waitForReady();
    const user = setupUser();
    await addSubjectAndWait(user, '数学');

    const panel = getSubjectPanel();
    const input = screen.getByRole('textbox', { name: '新科目名称' });
    await user.clear(input);
    await user.type(input, '   ');
    await user.click(screen.getByRole('button', { name: '新增科目' }));
    await waitUntil(() => within(panel).queryByRole('alert') !== null, '空白科目名未显示错误');
    expect(within(panel).getByRole('alert')).toHaveTextContent('科目名称不能为空');
    await waitUntil(() => !(input as HTMLInputElement).disabled, '空白科目错误后输入框未恢复可编辑');
    expect(input).toHaveValue('   ');

    await user.clear(input);
    await user.type(input, '数学');
    await user.click(screen.getByRole('button', { name: '新增科目' }));
    await waitUntil(
      () => within(panel).queryByRole('alert')?.textContent?.includes('已存在同名科目') ?? false,
      '重名科目未显示错误'
    );
    expect(within(panel).getByRole('alert')).toHaveTextContent('已存在同名科目');
    await waitUntil(() => !(input as HTMLInputElement).disabled, '重名科目错误后输入框未恢复可编辑');
    expect(within(panel).getAllByRole('listitem')).toHaveLength(1);

    const snapshot = await harness.api.getTimerSnapshot();
    expect(snapshot.subjects).toHaveLength(1);
    expect(snapshot.subjects[0]?.name).toBe('数学');
  });

  it('内联重命名科目会更新列表、下拉选项与当前科目展示，非法名称保留编辑', async () => {
    renderTimer();
    await waitForReady();
    const user = setupUser();
    await addSubjectAndWait(user, '高数');
    await waitUntil(isStartEnabled, '新增科目后开始按钮未启用');
    const panel = getSubjectPanel();

    await user.click(within(panel).getByRole('button', { name: '重命名科目 高数' }));
    const editInput = within(panel).getByRole('textbox', { name: '重命名科目' });
    expect(editInput).toHaveValue('高数');
    await user.clear(editInput);
    await user.type(editInput, '高等数学');
    await user.click(within(panel).getByRole('button', { name: '保存' }));

    await waitUntil(
      () => within(panel).queryByRole('button', { name: '重命名科目 高等数学' }) !== null,
      '重命名后列表未更新'
    );
    expect(within(panel).queryByRole('textbox', { name: '重命名科目' })).not.toBeInTheDocument();
    expect(screen.getByRole('option', { name: '高等数学' })).toBeInTheDocument();
    expect(within(getDial()).getByText('高等数学')).toBeInTheDocument();
    await waitForSnapshot(
      (snapshot) => snapshot.subjects[0]?.name === '高等数学',
      '重命名科目未持久化'
    );

    await user.click(within(panel).getByRole('button', { name: '重命名科目 高等数学' }));
    const invalidInput = within(panel).getByRole('textbox', { name: '重命名科目' });
    await user.clear(invalidInput);
    await user.type(invalidInput, '  ');
    await user.click(within(panel).getByRole('button', { name: '保存' }));
    await waitUntil(() => within(panel).queryByRole('alert') !== null, '重命名为空白未显示错误');
    expect(within(panel).getByRole('alert')).toHaveTextContent('科目名称不能为空');
    expect(within(panel).getByRole('textbox', { name: '重命名科目' })).toBeInTheDocument();

    await user.click(within(panel).getByRole('button', { name: '取消' }));
    expect(within(panel).queryByRole('textbox', { name: '重命名科目' })).not.toBeInTheDocument();
    expect(within(panel).getByRole('button', { name: '重命名科目 高等数学' })).toBeInTheDocument();
  });

  it('运行与暂停中仅禁用当前计时科目的重命名，其他科目仍可重命名，结束后恢复', async () => {
    renderTimer();
    await waitForReady();
    const user = setupUser();
    await addSubjectAndWait(user, '数学');
    await addSubjectAndWait(user, '英语');
    await waitUntil(isStartEnabled, '新增科目后开始按钮未启用');

    const panel = getSubjectPanel();
    expect(within(panel).getByRole('button', { name: '重命名科目 数学' })).toBeEnabled();
    expect(within(panel).getByRole('button', { name: '重命名科目 英语' })).toBeEnabled();

    await user.click(screen.getByRole('button', { name: '开始' }));
    await waitUntil(() => screen.queryByRole('button', { name: '暂停' }) !== null, '正计时未开始');
    await waitUntil(
      () => within(panel).queryByText('计时进行中或暂停中不可更换科目') !== null,
      '运行中未显示锁定提示'
    );
    expect(within(panel).queryByText('计时进行中不可更换科目')).not.toBeInTheDocument();

    const activeRename = within(panel).getByRole('button', { name: '重命名科目 数学' });
    expect(activeRename).toBeDisabled();
    expect(activeRename).toHaveAttribute('title', '计时进行中或暂停中不可重命名当前科目');
    expect(within(panel).getByRole('button', { name: '重命名科目 英语' })).toBeEnabled();
    expect(within(panel).getByRole('button', { name: '删除科目 数学' })).toBeEnabled();

    fireEvent.click(activeRename);
    expect(within(panel).queryByRole('textbox', { name: '重命名科目' })).not.toBeInTheDocument();

    await user.click(within(panel).getByRole('button', { name: '重命名科目 英语' }));
    expect(within(panel).getByRole('textbox', { name: '重命名科目' })).toHaveValue('英语');
    await user.click(within(panel).getByRole('button', { name: '取消' }));
    expect(within(panel).queryByRole('textbox', { name: '重命名科目' })).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: '暂停' }));
    await waitUntil(() => screen.queryByRole('button', { name: '继续' }) !== null, '暂停后未显示继续');
    expect(within(panel).getByText('计时进行中或暂停中不可更换科目')).toBeInTheDocument();
    const pausedActiveRename = within(panel).getByRole('button', { name: '重命名科目 数学' });
    expect(pausedActiveRename).toBeDisabled();
    expect(pausedActiveRename).toHaveAttribute('title', '计时进行中或暂停中不可重命名当前科目');
    expect(within(panel).getByRole('button', { name: '重命名科目 英语' })).toBeEnabled();

    await user.click(screen.getByRole('button', { name: '继续' }));
    await waitUntil(() => screen.queryByRole('button', { name: '暂停' }) !== null, '继续失败');
    await user.click(screen.getByRole('button', { name: '结束' }));
    await waitUntil(() => screen.queryByRole('button', { name: '开始' }) !== null, '结束计时失败');
    await waitUntil(
      () => within(panel).queryByText('计时进行中或暂停中不可更换科目') === null,
      '结束后锁定提示未消失'
    );
    const endedRename = within(panel).getByRole('button', { name: '重命名科目 数学' });
    expect(endedRename).toBeEnabled();
    expect(endedRename).not.toHaveAttribute('title');
    await user.click(endedRename);
    expect(within(panel).getByRole('textbox', { name: '重命名科目' })).toHaveValue('数学');
  });

  it('删除科目需要确认并说明历史记录口径，取消与 Esc 不删除，确认后从列表与下拉移除', async () => {
    renderTimer();
    await waitForReady();
    const user = setupUser();
    await addSubjectAndWait(user, '政治');
    await waitUntil(isStartEnabled, '新增科目后开始按钮未启用');

    await user.click(screen.getByRole('button', { name: '删除科目 政治' }));
    await waitUntil(() => screen.queryByRole('dialog') !== null, '未打开删除科目对话框');
    let dialog = screen.getByRole('dialog', { name: '删除科目' });
    expect(within(dialog).getByText(/不会删除历史计时记录/)).toBeInTheDocument();
    expect(within(dialog).getByText(/名称显示为「政治（已删除）」/)).toBeInTheDocument();
    expect(within(dialog).getByText(/正在计时中/)).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: '取消' })).toHaveFocus();

    await user.click(within(dialog).getByRole('button', { name: '取消' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.getByRole('option', { name: '政治' })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: '删除科目 政治' }));
    await waitUntil(() => screen.queryByRole('dialog') !== null);
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.getByRole('option', { name: '政治' })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: '删除科目 政治' }));
    await waitUntil(() => screen.queryByRole('dialog') !== null);
    dialog = screen.getByRole('dialog', { name: '删除科目' });
    await user.click(within(dialog).getByRole('button', { name: '删除科目' }));

    await waitUntil(() => screen.queryByRole('dialog') === null, '确认删除后对话框未关闭');
    await waitUntil(() => screen.queryByRole('option', { name: '政治' }) === null, '删除后下拉仍包含科目');
    expect(screen.getByText('还没有科目，请先新增一个科目再开始计时')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '开始' })).toBeDisabled();
    expect(screen.queryByText('请先选择学习科目后再开始计时')).not.toBeInTheDocument();
    const snapshot = await waitForSnapshot(
      (current) => current.subjects.length === 0,
      '删除科目未持久化'
    );
    expect(snapshot.settings.selectedSubjectId).toBeNull();
  });

  it('切换模式后展示对应时长设置，校验非法值并可持久化倒计时与番茄钟配置', async () => {
    renderTimer();
    await waitForReady();
    const user = setupUser();

    const tablist = screen.getByRole('tablist', { name: '计时模式' });
    expect(within(tablist).getAllByRole('tab')).toHaveLength(3);
    expect(within(tablist).getByRole('tab', { name: '正计时' })).toHaveAttribute(
      'aria-selected',
      'true'
    );
    expect(within(tablist).getByRole('tab', { name: '倒计时' })).toHaveAttribute(
      'aria-selected',
      'false'
    );
    expect(within(tablist).getByRole('tab', { name: '番茄钟' })).toHaveAttribute(
      'aria-selected',
      'false'
    );
    expect(
      screen.getByText('正计时从 0 开始累计有效学习时长，可随时暂停、继续或结束。')
    ).toBeInTheDocument();

    // 倒计时
    await user.click(screen.getByRole('tab', { name: '倒计时' }));
    await waitUntil(
      () => screen.queryByLabelText('倒计时时长（分钟）') !== null,
      '切换到倒计时后未显示时长设置'
    );
    expect(screen.getByRole('tab', { name: '倒计时' })).toHaveAttribute('aria-selected', 'true');
    const countdownInput = screen.getByLabelText('倒计时时长（分钟）');
    expect(countdownInput).toHaveValue(25);

    fireEvent.change(countdownInput, { target: { value: '0' } });
    await user.click(screen.getByRole('button', { name: '应用' }));
    await waitUntil(() => screen.queryByRole('alert') !== null, '非法倒计时时长未显示错误');
    expect(screen.getAllByRole('alert')).toHaveLength(1);
    expect(screen.getByRole('alert')).toHaveTextContent('倒计时时长必须在 1–600 分钟之间');
    await user.click(screen.getByRole('button', { name: '关闭' }));
    await waitUntil(() => screen.queryByRole('alert') === null, '关闭错误提示失败');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('倒计时时长（分钟）'), { target: { value: '1' } });
    await user.click(screen.getByRole('button', { name: '应用' }));
    await waitForSnapshot(
      (snapshot) => snapshot.settings.mode === 'countdown' && snapshot.settings.countdownMinutes === 1,
      '倒计时 1 分钟设置未持久化'
    );
    await waitUntil(() => screen.queryByRole('alert') === null, '保存成功后仍残留错误');
    expect(screen.getByLabelText('倒计时时长（分钟）')).toHaveValue(1);

    // 番茄钟
    await user.click(screen.getByRole('tab', { name: '番茄钟' }));
    await waitUntil(
      () => screen.queryByLabelText('专注时长（分钟）') !== null,
      '切换到番茄钟后未显示专注/休息设置'
    );
    const focusInput = screen.getByLabelText('专注时长（分钟）');
    const restInput = screen.getByLabelText('休息时长（分钟）');
    expect(focusInput).toHaveValue(25);
    expect(restInput).toHaveValue(5);
    expect(within(getDial()).getByText('第 1 轮 · 25:00 专注')).toBeInTheDocument();

    fireEvent.change(focusInput, { target: { value: '1.5' } });
    fireEvent.change(restInput, { target: { value: '5' } });
    await user.click(screen.getByRole('button', { name: '应用' }));
    await waitUntil(
      () => screen.queryByRole('alert')?.textContent?.includes('专注时长必须是整数分钟') ?? false,
      '非整数专注时长未显示错误'
    );
    expect(screen.getAllByRole('alert')).toHaveLength(1);
    await user.click(screen.getByRole('button', { name: '关闭' }));
    await waitUntil(() => screen.queryByRole('alert') === null);

    fireEvent.change(screen.getByLabelText('专注时长（分钟）'), { target: { value: '1' } });
    fireEvent.change(screen.getByLabelText('休息时长（分钟）'), { target: { value: '1' } });
    await user.click(screen.getByRole('button', { name: '应用' }));
    await waitForSnapshot(
      (snapshot) =>
        snapshot.settings.mode === 'pomodoro' &&
        snapshot.settings.pomodoroFocusMinutes === 1 &&
        snapshot.settings.pomodoroRestMinutes === 1,
      '番茄钟 1/1 设置未持久化'
    );
    await waitUntil(() => screen.queryByRole('alert') === null);
    expect(screen.getByLabelText('专注时长（分钟）')).toHaveValue(1);
    expect(screen.getByLabelText('休息时长（分钟）')).toHaveValue(1);

    // 切回正计时再回到倒计时，输入框应与已保存设置同步
    await user.click(screen.getByRole('tab', { name: '正计时' }));
    await waitUntil(
      () => screen.queryByLabelText('倒计时时长（分钟）') === null,
      '切回正计时后设置表单未切换'
    );
    await user.click(screen.getByRole('tab', { name: '倒计时' }));
    await waitUntil(() => screen.queryByLabelText('倒计时时长（分钟）') !== null);
    expect(screen.getByLabelText('倒计时时长（分钟）')).toHaveValue(1);
  });

  it('模式标签具备 tab/tabpanel 关联与 roving tabIndex，方向键循环切换并聚焦目标标签', async () => {
    renderTimer();
    await waitForReady();
    const user = setupUser();

    const tablist = screen.getByRole('tablist', { name: '计时模式' });
    const stopwatchTab = within(tablist).getByRole('tab', { name: '正计时' });
    const countdownTab = within(tablist).getByRole('tab', { name: '倒计时' });
    const pomodoroTab = within(tablist).getByRole('tab', { name: '番茄钟' });

    expect(stopwatchTab).toHaveAttribute('id', 'timer-mode-tab-stopwatch');
    expect(countdownTab).toHaveAttribute('id', 'timer-mode-tab-countdown');
    expect(pomodoroTab).toHaveAttribute('id', 'timer-mode-tab-pomodoro');
    for (const tab of [stopwatchTab, countdownTab, pomodoroTab]) {
      expect(tab).toHaveAttribute('aria-controls', 'timer-mode-panel');
    }
    expect(stopwatchTab).toHaveAttribute('tabindex', '0');
    expect(countdownTab).toHaveAttribute('tabindex', '-1');
    expect(pomodoroTab).toHaveAttribute('tabindex', '-1');

    let panel = screen.getByRole('tabpanel');
    expect(panel).toHaveAttribute('id', 'timer-mode-panel');
    expect(panel).toHaveAttribute('aria-labelledby', 'timer-mode-tab-stopwatch');
    expect(document.getElementById('timer-mode-panel')).toBe(panel);

    stopwatchTab.focus();
    expect(stopwatchTab).toHaveFocus();
    fireEvent.keyDown(stopwatchTab, { key: 'ArrowRight' });
    await waitUntil(
      () => screen.getByRole('tab', { name: '倒计时' }).getAttribute('aria-selected') === 'true',
      'ArrowRight 未切换到倒计时'
    );
    await waitUntil(
      () => screen.queryByLabelText('倒计时时长（分钟）') !== null,
      'ArrowRight 后未显示倒计时设置'
    );
    expect(screen.getByRole('tab', { name: '倒计时' })).toHaveFocus();
    expect(screen.getByRole('tab', { name: '倒计时' })).toHaveAttribute('tabindex', '0');
    expect(screen.getByRole('tab', { name: '正计时' })).toHaveAttribute('tabindex', '-1');
    panel = screen.getByRole('tabpanel');
    expect(panel).toHaveAttribute('aria-labelledby', 'timer-mode-tab-countdown');

    fireEvent.keyDown(screen.getByRole('tab', { name: '倒计时' }), { key: 'ArrowRight' });
    await waitUntil(
      () => screen.getByRole('tab', { name: '番茄钟' }).getAttribute('aria-selected') === 'true',
      '第二次 ArrowRight 未切换到番茄钟'
    );
    await waitUntil(
      () => screen.queryByLabelText('专注时长（分钟）') !== null,
      '切换到番茄钟后未显示专注设置'
    );
    expect(screen.getByRole('tab', { name: '番茄钟' })).toHaveFocus();
    expect(screen.getByRole('tabpanel')).toHaveAttribute('aria-labelledby', 'timer-mode-tab-pomodoro');

    fireEvent.keyDown(screen.getByRole('tab', { name: '番茄钟' }), { key: 'ArrowLeft' });
    await waitUntil(
      () => screen.getByRole('tab', { name: '倒计时' }).getAttribute('aria-selected') === 'true',
      'ArrowLeft 未切回倒计时'
    );
    await waitUntil(
      () => screen.queryByLabelText('倒计时时长（分钟）') !== null,
      'ArrowLeft 后未显示倒计时设置'
    );
    expect(screen.getByRole('tab', { name: '倒计时' })).toHaveFocus();

    await user.click(screen.getByRole('tab', { name: '正计时' }));
    await waitUntil(
      () => screen.getByRole('tab', { name: '正计时' }).getAttribute('aria-selected') === 'true',
      '点击正计时未切回正计时'
    );
    const stopwatchAgain = screen.getByRole('tab', { name: '正计时' });
    stopwatchAgain.focus();
    fireEvent.keyDown(stopwatchAgain, { key: 'ArrowLeft' });
    await waitUntil(
      () => screen.getByRole('tab', { name: '番茄钟' }).getAttribute('aria-selected') === 'true',
      'ArrowLeft 未从正计时循环到番茄钟'
    );
    await waitUntil(
      () => screen.queryByLabelText('专注时长（分钟）') !== null,
      '循环到番茄钟后未显示专注设置'
    );
    expect(screen.getByRole('tab', { name: '番茄钟' })).toHaveFocus();
    expect(screen.getByRole('tabpanel')).toHaveAttribute('aria-labelledby', 'timer-mode-tab-pomodoro');
  });

  it('运行中模式标签禁用且方向键不会切换模式', async () => {
    renderTimer();
    await waitForReady();
    const user = setupUser();
    await addSubjectAndWait(user, '数学');
    await waitUntil(isStartEnabled, '新增科目后开始按钮未启用');

    await user.click(screen.getByRole('button', { name: '开始' }));
    await waitUntil(() => screen.queryByRole('button', { name: '暂停' }) !== null, '正计时未开始');

    const stopwatchTab = screen.getByRole('tab', { name: '正计时' });
    const countdownTab = screen.getByRole('tab', { name: '倒计时' });
    const pomodoroTab = screen.getByRole('tab', { name: '番茄钟' });
    for (const tab of [stopwatchTab, countdownTab, pomodoroTab]) {
      expect(tab).toBeDisabled();
    }

    fireEvent.keyDown(stopwatchTab, { key: 'ArrowRight' });
    fireEvent.keyDown(stopwatchTab, { key: 'ArrowLeft' });
    fireEvent.keyDown(countdownTab, { key: 'ArrowRight' });
    await flushReal(30);

    expect(screen.getByRole('tab', { name: '正计时' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('tab', { name: '倒计时' })).toHaveAttribute('aria-selected', 'false');
    expect(screen.getByRole('tab', { name: '番茄钟' })).toHaveAttribute('aria-selected', 'false');
    expect(screen.queryByLabelText('倒计时时长（分钟）')).not.toBeInTheDocument();
    expect(
      screen.getByText('正计时从 0 开始累计有效学习时长，可随时暂停、继续或结束。')
    ).toBeInTheDocument();
    expect(screen.getByRole('tabpanel')).toHaveAttribute('aria-labelledby', 'timer-mode-tab-stopwatch');

    await user.click(screen.getByRole('button', { name: '结束' }));
    await waitUntil(() => screen.queryByRole('button', { name: '开始' }) !== null, '结束计时失败');
  });

  it('页面眉题文案随计时状态变化：运行中显示进行中，暂停显示已暂停且不显示进行中，继续后恢复', async () => {
    renderTimer();
    await waitForReady();
    const user = setupUser();
    await addSubjectAndWait(user, '数学');
    await waitUntil(isStartEnabled, '新增科目后开始按钮未启用');

    let meta = getPageMeta();
    expect(meta).toHaveTextContent('正计时 · 选择科目后开始学习');
    expect(meta).not.toHaveClass('timer-page-meta-paused');

    await user.click(screen.getByRole('button', { name: '开始' }));
    await waitUntil(() => screen.queryByRole('button', { name: '暂停' }) !== null, '正计时未开始');
    await waitUntil(
      () => getPageMeta().textContent?.includes('正计时进行中') ?? false,
      '运行中页面眉题未显示进行中'
    );
    meta = getPageMeta();
    expect(meta).toHaveTextContent('正计时进行中 · 切换页面不会中断计时');
    expect(meta).toHaveClass('timer-page-meta-active');
    expect(meta).not.toHaveClass('timer-page-meta-paused');

    await user.click(screen.getByRole('button', { name: '暂停' }));
    await waitUntil(() => screen.queryByRole('button', { name: '继续' }) !== null, '暂停后未显示继续');
    await waitUntil(
      () => getPageMeta().textContent?.includes('已暂停') ?? false,
      '暂停后页面眉题未显示已暂停'
    );
    meta = getPageMeta();
    expect(meta).toHaveTextContent('正计时已暂停 · 切换页面不会丢失进度');
    expect(meta).not.toHaveTextContent('进行中');
    expect(meta).toHaveClass('timer-page-meta-paused');

    await user.click(screen.getByRole('button', { name: '继续' }));
    await waitUntil(() => screen.queryByRole('button', { name: '暂停' }) !== null, '继续后未恢复暂停按钮');
    await waitUntil(
      () => getPageMeta().textContent?.includes('正计时进行中') ?? false,
      '继续后页面眉题未恢复进行中'
    );
    meta = getPageMeta();
    expect(meta).toHaveTextContent('正计时进行中 · 切换页面不会中断计时');
    expect(meta).not.toHaveTextContent('已暂停');
    expect(meta).not.toHaveClass('timer-page-meta-paused');

    await user.click(screen.getByRole('button', { name: '结束' }));
    await waitUntil(() => screen.queryByRole('button', { name: '开始' }) !== null, '结束计时失败');
    await waitUntil(
      () => getPageMeta().textContent?.includes('选择科目后开始学习') ?? false,
      '结束后页面眉题未回到空闲文案'
    );
    expect(getPageMeta()).toHaveTextContent('正计时 · 选择科目后开始学习');
  });

  it('正计时：开始、暂停/继续、结束并写入最近记录；运行中禁用模式与科目切换', async () => {
    renderTimer();
    await waitForReady();
    const user = setupUser();
    await addSubjectAndWait(user, '数学');
    await waitUntil(isStartEnabled, '新增科目后开始按钮未启用');

    const dial = getDial();
    expect(within(dial).getByLabelText('计时表盘 00:00')).toBeInTheDocument();
    const startButton = screen.getByRole('button', { name: '开始' });
    expect(startButton.querySelector('svg[aria-hidden="true"]')).not.toBeNull();

    await user.click(screen.getByRole('button', { name: '开始' }));
    await waitUntil(() => screen.queryByRole('button', { name: '暂停' }) !== null, '开始后未显示暂停');
    const pauseButton = screen.getByRole('button', { name: '暂停' });
    expect(pauseButton.querySelector('svg[aria-hidden="true"]')).not.toBeNull();
    const endButton = screen.getByRole('button', { name: '结束' });
    expect(endButton).toBeInTheDocument();
    expect(endButton.querySelector('svg[aria-hidden="true"]')).not.toBeNull();
    expect(screen.queryByRole('button', { name: '开始' })).not.toBeInTheDocument();
    expect(within(dial).getByText('正计时 · 计时中')).toBeInTheDocument();

    expect(screen.getByRole('tab', { name: '正计时' })).toBeDisabled();
    expect(screen.getByRole('tab', { name: '倒计时' })).toBeDisabled();
    expect(screen.getByRole('tab', { name: '番茄钟' })).toBeDisabled();
    expect(screen.getByRole('combobox', { name: '学习科目' })).toBeDisabled();
    expect(screen.getByText('计时进行中或暂停中不可更换科目')).toBeInTheDocument();

    await advanceFake(2000);
    await waitUntil(
      () => screen.queryByLabelText('计时表盘 00:02') !== null,
      '正计时 2 秒后表盘未更新到 00:02'
    );

    await user.click(screen.getByRole('button', { name: '暂停' }));
    await waitUntil(() => screen.queryByRole('button', { name: '继续' }) !== null, '暂停后未显示继续');
    expect(within(dial).getByText('已暂停')).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: '继续' }).querySelector('svg[aria-hidden="true"]')
    ).not.toBeNull();

    await advanceFake(1000);
    expect(screen.getByLabelText('计时表盘 00:02')).toBeInTheDocument();
    expect(within(dial).getByText('已暂停')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: '继续' }));
    await waitUntil(() => screen.queryByRole('button', { name: '暂停' }) !== null, '继续后未恢复暂停按钮');
    await advanceFake(1000);
    await waitUntil(
      () => screen.queryByLabelText('计时表盘 00:03') !== null,
      '继续 1 秒后表盘未更新到 00:03'
    );
    expect(screen.getByLabelText('计时表盘 00:03')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: '结束' }));
    await waitUntil(() => screen.queryByRole('button', { name: '开始' }) !== null, '结束后未回到空闲');
    expect(screen.queryByRole('button', { name: '结束' })).not.toBeInTheDocument();
    expect(within(dial).getByText('准备开始')).toBeInTheDocument();
    expect(within(dial).getByLabelText('计时表盘 00:00')).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: '倒计时' })).toBeEnabled();
    expect(screen.getByRole('combobox', { name: '学习科目' })).toBeEnabled();
    expect(screen.queryByText('计时进行中或暂停中不可更换科目')).not.toBeInTheDocument();

    const recordsPanel = getRecordsPanel();
    expect(within(recordsPanel).queryByText('暂无计时记录')).not.toBeInTheDocument();
    await waitUntil(() => within(recordsPanel).queryByText('数学') !== null, '结束后记录未出现');
    const item = within(recordsPanel).getByRole('listitem');
    expect(within(item).getByText('数学')).toBeInTheDocument();
    expect(within(item).getByText('正计时')).toBeInTheDocument();
    expect(within(item).getByText('3 秒')).toBeInTheDocument();
    expect(within(item).getByText('2026-12-22 14:05–14:05')).toBeInTheDocument();

    const snapshot = await waitForSnapshot(
      (current) => current.records.length === 1,
      '正计时记录未写入后端'
    );
    expect(snapshot.records[0]).toMatchObject({
      subjectName: '数学',
      mode: 'stopwatch',
      effectiveSeconds: 3,
      date: '2026-12-22'
    });
    expect(snapshot.activeSession).toBeNull();
  });

  it('倒计时结束：运行中设置禁用，到点展示应用内提示与 1 分钟记录，点击知道了关闭提示', async () => {
    renderTimer();
    await waitForReady();
    const user = setupUser();
    await addSubjectAndWait(user, '英语');
    await waitUntil(isStartEnabled, '新增科目后开始按钮未启用');

    await user.click(screen.getByRole('tab', { name: '倒计时' }));
    await waitUntil(() => screen.queryByLabelText('倒计时时长（分钟）') !== null);
    fireEvent.change(screen.getByLabelText('倒计时时长（分钟）'), { target: { value: '1' } });
    await user.click(screen.getByRole('button', { name: '应用' }));
    await waitForSnapshot(
      (snapshot) => snapshot.settings.countdownMinutes === 1,
      '倒计时 1 分钟设置未持久化'
    );
    const dial = getDial();
    await waitUntil(
      () => within(dial).queryByLabelText('计时表盘 01:00') !== null,
      '倒计时表盘未更新为 01:00'
    );
    await waitUntil(isStartEnabled, '倒计时设置保存后开始按钮未启用');
    expect(within(dial).getByLabelText('计时表盘 01:00')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: '开始' }));
    await waitUntil(() => screen.queryByRole('button', { name: '暂停' }) !== null, '倒计时未开始');
    expect(within(dial).getByText('倒计时 · 计时中')).toBeInTheDocument();
    expect(screen.getByLabelText('倒计时时长（分钟）')).toBeDisabled();
    expect(screen.getByRole('button', { name: '应用' })).toBeDisabled();
    expect(screen.getByRole('button', { name: '15 分钟' })).toBeDisabled();
    expect(screen.getByRole('tab', { name: '番茄钟' })).toBeDisabled();
    expect(screen.getByRole('combobox', { name: '学习科目' })).toBeDisabled();

    await advanceFake(61_000);
    await waitUntil(() => screen.queryByText('倒计时结束') !== null, '倒计时结束未展示应用内提示');
    const banner = screen.getByRole('status');
    expect(banner).toHaveTextContent('倒计时结束');
    expect(banner).toHaveTextContent('本次倒计时结束，已记录学习时长。');
    expect(within(banner).getByRole('button', { name: '知道了' })).toBeInTheDocument();

    await waitUntil(() => screen.queryByRole('button', { name: '开始' }) !== null, '倒计时结束后未回到空闲');
    expect(within(dial).getByText('准备开始')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '结束' })).not.toBeInTheDocument();
    expect(screen.getByLabelText('倒计时时长（分钟）')).toBeEnabled();

    const recordsPanel = getRecordsPanel();
    await waitUntil(() => within(recordsPanel).queryByText('英语') !== null, '倒计时记录未出现');
    expect(within(recordsPanel).queryByText('暂无计时记录')).not.toBeInTheDocument();
    const item = within(recordsPanel).getByRole('listitem');
    expect(within(item).getByText('英语')).toBeInTheDocument();
    expect(within(item).getByText('倒计时')).toBeInTheDocument();
    expect(within(item).getByText('1 分')).toBeInTheDocument();
    expect(within(item).getByText('2026-12-22 14:05–14:06')).toBeInTheDocument();

    const snapshot = await waitForSnapshot(
      (current) => current.records.length === 1,
      '倒计时记录未写入后端'
    );
    expect(snapshot.activeSession).toBeNull();
    expect(snapshot.records[0]).toMatchObject({
      subjectName: '英语',
      mode: 'countdown',
      effectiveSeconds: 60
    });

    await user.click(within(banner).getByRole('button', { name: '知道了' }));
    await waitUntil(() => screen.queryByText('倒计时结束') === null, '点击知道了后提示未关闭');
    expect(screen.queryByRole('button', { name: '知道了' })).not.toBeInTheDocument();
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });

  it('番茄钟：专注结束提示休息并记录专注时长，休息结束提示并进入第 2 轮专注', async () => {
    renderTimer();
    await waitForReady();
    const user = setupUser();
    await addSubjectAndWait(user, '政治');
    await waitUntil(isStartEnabled, '新增科目后开始按钮未启用');

    await user.click(screen.getByRole('tab', { name: '番茄钟' }));
    await waitUntil(() => screen.queryByLabelText('专注时长（分钟）') !== null);
    fireEvent.change(screen.getByLabelText('专注时长（分钟）'), { target: { value: '1' } });
    fireEvent.change(screen.getByLabelText('休息时长（分钟）'), { target: { value: '1' } });
    await user.click(screen.getByRole('button', { name: '应用' }));
    await waitForSnapshot(
      (snapshot) =>
        snapshot.settings.pomodoroFocusMinutes === 1 && snapshot.settings.pomodoroRestMinutes === 1,
      '番茄钟 1/1 设置未持久化'
    );
    const dial = getDial();
    await waitUntil(
      () => within(dial).queryByLabelText('计时表盘 01:00') !== null,
      '番茄钟表盘未更新为 01:00'
    );
    await waitUntil(isStartEnabled, '番茄钟设置保存后开始按钮未启用');
    expect(within(dial).getByText('第 1 轮 · 01:00 专注')).toBeInTheDocument();
    expect(within(dial).getByLabelText('计时表盘 01:00')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: '开始' }));
    await waitUntil(() => screen.queryByRole('button', { name: '暂停' }) !== null, '番茄钟未开始');
    expect(within(dial).getByText('番茄钟 · 专注中')).toBeInTheDocument();
    expect(within(dial).getByText('第 1 轮 · 01:00 专注')).toBeInTheDocument();

    await advanceFake(61_000);
    await waitUntil(() => screen.queryByText('专注结束') !== null, '专注结束未展示应用内提示');
    let banner = screen.getByRole('status');
    expect(banner).toHaveTextContent('专注结束');
    expect(banner).toHaveTextContent('休息 1 分钟');
    await waitUntil(() => within(dial).queryByText('第 1 轮 · 01:00 休息') !== null, '未进入休息阶段');
    expect(within(dial).getByText('番茄钟 · 休息中')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '暂停' })).toBeInTheDocument();

    const recordsPanel = getRecordsPanel();
    await waitUntil(() => within(recordsPanel).queryByText('政治') !== null, '专注记录未出现');
    const item = within(recordsPanel).getByRole('listitem');
    expect(within(item).getByText('政治')).toBeInTheDocument();
    expect(within(item).getByText('番茄钟')).toBeInTheDocument();
    expect(within(item).getByText('1 分')).toBeInTheDocument();
    expect(within(item).getByText('2026-12-22 14:05–14:06')).toBeInTheDocument();
    expect((await waitForSnapshot((current) => current.records.length === 1, '专注记录未写入')).records).toHaveLength(1);

    await advanceFake(61_000);
    await waitUntil(() => screen.queryByText('休息结束') !== null, '休息结束未展示应用内提示');
    banner = screen.getByRole('status');
    expect(banner).toHaveTextContent('休息结束');
    expect(banner).toHaveTextContent('开始第 2 轮专注');
    await waitUntil(() => within(dial).queryByText('第 2 轮 · 01:00 专注') !== null, '未进入第 2 轮专注');
    expect(within(dial).getByText('番茄钟 · 专注中')).toBeInTheDocument();
    expect(within(dial).getByText('政治')).toBeInTheDocument();

    const snapshot = await harness.api.getTimerSnapshot();
    expect(snapshot.records).toHaveLength(1);
    expect(snapshot.activeSession).toMatchObject({ mode: 'pomodoro', phase: 'focus', round: 2, status: 'running' });

    await user.click(screen.getByRole('button', { name: '结束' }));
    await waitUntil(() => screen.queryByRole('button', { name: '开始' }) !== null, '结束番茄钟后未回到空闲');
  });

  it('删除有历史记录的科目后记录保留并显示（已删除），科目从列表与下拉移除', async () => {
    renderTimer();
    await waitForReady();
    const user = setupUser();
    await addSubjectAndWait(user, '专业课');
    await waitUntil(isStartEnabled, '新增科目后开始按钮未启用');

    await user.click(screen.getByRole('button', { name: '开始' }));
    await waitUntil(() => screen.queryByRole('button', { name: '暂停' }) !== null, '正计时未开始');
    await advanceFake(1500);
    await user.click(screen.getByRole('button', { name: '结束' }));
    await waitUntil(() => screen.queryByRole('button', { name: '开始' }) !== null, '正计时未结束');

    const recordsPanel = getRecordsPanel();
    await waitUntil(() => within(recordsPanel).queryByText('专业课') !== null, '记录未出现');
    expect(within(recordsPanel).queryByText('专业课（已删除）')).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: '删除科目 专业课' }));
    await waitUntil(() => screen.queryByRole('dialog') !== null, '未打开删除确认对话框');
    const dialog = screen.getByRole('dialog', { name: '删除科目' });
    await user.click(within(dialog).getByRole('button', { name: '删除科目' }));
    await waitUntil(() => screen.queryByRole('dialog') === null, '删除对话框未关闭');

    await waitUntil(
      () => within(recordsPanel).queryByText('专业课（已删除）') !== null,
      '删除科目后历史记录未显示（已删除）'
    );
    expect(within(recordsPanel).queryByText('专业课')).not.toBeInTheDocument();
    expect(within(recordsPanel).getByText('1 秒')).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: '专业课' })).not.toBeInTheDocument();
    expect(screen.getByText('还没有科目，请先新增一个科目再开始计时')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '开始' })).toBeDisabled();
    expect(within(getDial()).getByText('尚未选择学习科目')).toBeInTheDocument();

    const snapshot = await waitForSnapshot(
      (current) => current.subjects.length === 0 && current.records.length === 1,
      '删除科目后快照不符合预期'
    );
    expect(snapshot.settings.selectedSubjectId).toBeNull();
  });

  it('计时进行中删除当前科目会被拒绝，错误显示在对话框内且科目保留', async () => {
    renderTimer();
    await waitForReady();
    const user = setupUser();
    await addSubjectAndWait(user, '数学');
    await waitUntil(isStartEnabled, '新增科目后开始按钮未启用');

    await user.click(screen.getByRole('button', { name: '开始' }));
    await waitUntil(() => screen.queryByRole('button', { name: '暂停' }) !== null, '正计时未开始');

    await user.click(screen.getByRole('button', { name: '删除科目 数学' }));
    await waitUntil(() => screen.queryByRole('dialog') !== null, '未打开删除确认对话框');
    const dialog = screen.getByRole('dialog', { name: '删除科目' });
    await user.click(within(dialog).getByRole('button', { name: '删除科目' }));

    await waitUntil(() => within(dialog).queryByRole('alert') !== null, '删除进行中科目未显示错误');
    expect(within(dialog).getByRole('alert')).toHaveTextContent('该科目正在计时中，无法删除');
    expect(screen.getByRole('dialog', { name: '删除科目' })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: '数学' })).toBeInTheDocument();
    expect(within(getDial()).getByText('数学')).toBeInTheDocument();

    await user.click(within(dialog).getByRole('button', { name: '取消' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '暂停' })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: '结束' }));
    await waitUntil(() => screen.queryByRole('button', { name: '开始' }) !== null, '结束计时失败');
  });
});
