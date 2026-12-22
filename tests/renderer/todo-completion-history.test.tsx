// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { App } from '../../src/renderer/App';
import { addDays, formatShortDate, todayKey } from '../../src/shared/todo';
import { createWorkbenchHarness, type WorkbenchHarness } from '../helpers/workbench-harness';

type User = ReturnType<typeof userEvent.setup>;

function getSidebar(): HTMLElement {
  return screen.getByRole('complementary', { name: '侧边栏' });
}

function getDateInput(): HTMLInputElement {
  return screen.getByLabelText('选择日期') as HTMLInputElement;
}

async function renderTodoPage(user: User): Promise<void> {
  render(<App />);
  expect(await screen.findByRole('heading', { level: 1, name: '主页' })).toBeInTheDocument();
  await user.click(within(getSidebar()).getByRole('link', { name: '待办' }));
  expect(await screen.findByRole('heading', { level: 1, name: '待办' })).toBeInTheDocument();
}

async function changeSelectedDate(date: string): Promise<void> {
  fireEvent.change(getDateInput(), { target: { value: date } });
  await waitFor(() => expect(getDateInput().value).toBe(date));
}

interface CompletedHistoryFixture {
  id: string;
  today: string;
  createdOn: string;
  completedOn: string;
}

async function seedCompletedHistoryTodo(harness: WorkbenchHarness): Promise<CompletedHistoryFixture> {
  const today = todayKey(new Date());
  const createdOn = addDays(today, -2);
  const completedOn = addDays(today, -1);

  const createdSnapshot = await harness.api.createTodo({
    title: '历史已完成',
    date: createdOn
  });
  const createdTodo = createdSnapshot.items.find((item) => item.title === '历史已完成');
  if (!createdTodo) {
    throw new Error('夹具创建失败：未找到「历史已完成」待办');
  }

  const completedSnapshot = await harness.api.setTodoCompleted({
    id: createdTodo.id,
    completed: true,
    date: completedOn
  });
  const completedTodo = completedSnapshot.items.find((item) => item.id === createdTodo.id);
  if (!completedTodo || !completedTodo.completed || completedTodo.completedOn !== completedOn) {
    throw new Error('夹具初始化失败：未按完成日记录完成状态');
  }

  return { id: createdTodo.id, today, createdOn, completedOn };
}

describe('待办：按完成日回看与取消完成', () => {
  let harness: WorkbenchHarness;

  beforeEach(async () => {
    harness = await createWorkbenchHarness();
    window.workbench = harness.api;
    window.location.hash = '';
  });

  afterEach(async () => {
    window.location.hash = '';
    Reflect.deleteProperty(window, 'workbench');
    await harness.dispose();
  });

  it('早于完成日只读展示完成记录，等于完成日可取消勾选，晚于完成日不再显示', async () => {
    const user = userEvent.setup();
    const fixture = await seedCompletedHistoryTodo(harness);
    await renderTodoPage(user);

    // 晚于完成日（默认今天）：已完成待办不再出现在当天列表
    expect(await screen.findByText('这一天还没有待办')).toBeInTheDocument();
    expect(getDateInput().value).toBe(fixture.today);
    expect(
      screen.queryByRole('checkbox', { name: '完成待办 历史已完成' })
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('checkbox', { name: '取消完成待办 历史已完成' })
    ).not.toBeInTheDocument();

    // 早于完成日（创建日）：显示为未勾选但禁用，并标注实际完成日期
    await changeSelectedDate(fixture.createdOn);
    const earlierCheckbox = await screen.findByRole('checkbox', { name: '完成待办 历史已完成' });
    expect(earlierCheckbox).not.toBeChecked();
    expect(earlierCheckbox).toBeDisabled();
    expect(screen.getByText(`已于 ${formatShortDate(fixture.completedOn)} 完成`)).toBeVisible();

    // 在更早日期点击不生效，仍保持禁用且未勾选
    fireEvent.click(earlierCheckbox);
    await waitFor(() => {
      expect(earlierCheckbox).toBeDisabled();
      expect(earlierCheckbox).not.toBeChecked();
    });

    // 等于完成日：可取消勾选，且不再显示「已于 ... 完成」
    await changeSelectedDate(fixture.completedOn);
    const completedDayCheckbox = await screen.findByRole('checkbox', {
      name: '取消完成待办 历史已完成'
    });
    expect(completedDayCheckbox).toBeChecked();
    expect(completedDayCheckbox).toBeEnabled();
    expect(
      screen.queryByText(`已于 ${formatShortDate(fixture.completedOn)} 完成`)
    ).not.toBeInTheDocument();
    expect(screen.queryByText('顺延')).not.toBeInTheDocument();

    // 回到晚于完成日的今天：该待办不再显示
    await changeSelectedDate(fixture.today);
    expect(await screen.findByText('这一天还没有待办')).toBeInTheDocument();
    expect(
      screen.queryByRole('checkbox', { name: '完成待办 历史已完成' })
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('checkbox', { name: '取消完成待办 历史已完成' })
    ).not.toBeInTheDocument();
  });

  it('在完成日取消勾选会清除完成信息并按创建日顺延，回到今天仍可见', async () => {
    const user = userEvent.setup();
    const fixture = await seedCompletedHistoryTodo(harness);
    await renderTodoPage(user);
    expect(await screen.findByText('这一天还没有待办')).toBeInTheDocument();

    await changeSelectedDate(fixture.completedOn);
    const completedCheckbox = await screen.findByRole('checkbox', {
      name: '取消完成待办 历史已完成'
    });
    expect(completedCheckbox).toBeChecked();
    expect(completedCheckbox).toBeEnabled();

    fireEvent.click(completedCheckbox);

    const pendingCheckbox = await screen.findByRole('checkbox', { name: '完成待办 历史已完成' });
    expect(pendingCheckbox).not.toBeChecked();
    expect(pendingCheckbox).toBeEnabled();
    expect(
      screen.queryByText(`已于 ${formatShortDate(fixture.completedOn)} 完成`)
    ).not.toBeInTheDocument();
    expect(await screen.findByText('顺延')).toBeInTheDocument();

    const snapshot = await harness.api.getTodos();
    const updated = snapshot.items.find((item) => item.id === fixture.id);
    expect(updated).toBeDefined();
    expect(updated).toMatchObject({
      completed: false,
      completedOn: null,
      completedAt: null
    });

    await changeSelectedDate(fixture.today);
    const todayCheckbox = await screen.findByRole('checkbox', { name: '完成待办 历史已完成' });
    expect(todayCheckbox).not.toBeChecked();
    expect(todayCheckbox).toBeEnabled();
    expect(await screen.findByText('顺延')).toBeInTheDocument();
  });
});
