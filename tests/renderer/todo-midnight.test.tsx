// @vitest-environment jsdom
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../src/renderer/App';
import { createWorkbenchHarness, type WorkbenchHarness } from '../helpers/workbench-harness';

const BEFORE_MIDNIGHT_DATE = '2026-12-22';
const AFTER_MIDNIGHT_DATE = '2026-12-23';
const MANUAL_DATE = '2026-12-21';
const TODO_TITLE = '过夜任务';

function getSidebar(): HTMLElement {
  return screen.getByRole('complementary', { name: '侧边栏' });
}

function getDateInput(): HTMLInputElement {
  return screen.getByLabelText('选择日期') as HTMLInputElement;
}

function getDayTitle(): HTMLElement {
  return within(screen.getByRole('main')).getByRole('heading', { level: 2 });
}

function getTodoCheckbox(): HTMLInputElement {
  return screen.getByRole('checkbox', { name: `完成待办 ${TODO_TITLE}` }) as HTMLInputElement;
}

async function flushReactWork(): Promise<void> {
  for (let i = 0; i < 5; i += 1) {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
  }
}

async function renderHome(): Promise<ReturnType<typeof render>> {
  const view = render(<App />);
  await flushReactWork();
  expect(screen.getByRole('heading', { level: 1, name: '主页' })).toBeInTheDocument();
  return view;
}

function navigateTo(label: '主页' | '待办'): void {
  fireEvent.click(within(getSidebar()).getByRole('link', { name: label }));
}

async function crossMidnight(): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(31_000);
  });
  await flushReactWork();
}

describe('待办：跨午夜自动翻日', () => {
  let harness: WorkbenchHarness;
  let view: ReturnType<typeof render> | null = null;

  beforeEach(async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 11, 22, 23, 59, 30));
    harness = await createWorkbenchHarness();
    window.workbench = harness.api;
    window.location.hash = '';
  });

  afterEach(async () => {
    view?.unmount();
    view = null;
    vi.useRealTimers();
    window.location.hash = '';
    Reflect.deleteProperty(window, 'workbench');
    await harness.dispose();
  });

  it('主页待办卡跨午夜自动出现顺延标识，且进入待办页后为新一天的一致视图', async () => {
    await harness.api.createTodo({ title: TODO_TITLE, date: BEFORE_MIDNIGHT_DATE });
    view = await renderHome();

    expect(getTodoCheckbox()).not.toBeChecked();
    expect(screen.queryByText('顺延')).not.toBeInTheDocument();

    await crossMidnight();

    // 无需重新渲染/重启，主页卡片自动更新到新的今天
    expect(getTodoCheckbox()).not.toBeChecked();
    expect(screen.queryByText('顺延')).toBeInTheDocument();

    navigateTo('待办');
    await flushReactWork();
    expect(screen.getByRole('heading', { level: 1, name: '待办' })).toBeInTheDocument();
    expect(getDateInput().value).toBe(AFTER_MIDNIGHT_DATE);
    expect(getDayTitle()).toHaveTextContent('今天');
    expect(getDayTitle()).toHaveTextContent('12月23日');
    expect(getTodoCheckbox()).not.toBeChecked();
    expect(screen.getByText('顺延')).toBeInTheDocument();
  });

  it('待办页默认视图在午夜自动切换到新一天并标记顺延', async () => {
    await harness.api.createTodo({ title: TODO_TITLE, date: BEFORE_MIDNIGHT_DATE });
    view = await renderHome();
    navigateTo('待办');
    await flushReactWork();

    expect(getDateInput().value).toBe(BEFORE_MIDNIGHT_DATE);
    expect(getDayTitle()).toHaveTextContent('今天');
    expect(getDayTitle()).toHaveTextContent('12月22日');
    expect(screen.queryByText('顺延')).not.toBeInTheDocument();

    await crossMidnight();

    expect(getDateInput().value).toBe(AFTER_MIDNIGHT_DATE);
    expect(getDayTitle()).toHaveTextContent('今天');
    expect(getDayTitle()).toHaveTextContent('12月23日');
    expect(getTodoCheckbox()).not.toBeChecked();
    expect(screen.getByText('顺延')).toBeInTheDocument();
  });

  it('手动选择其他日期跨午夜保持选择，「回到今天」跟随真正的新今天', async () => {
    await harness.api.createTodo({ title: TODO_TITLE, date: BEFORE_MIDNIGHT_DATE });
    view = await renderHome();
    navigateTo('待办');
    await flushReactWork();

    expect(getDateInput().value).toBe(BEFORE_MIDNIGHT_DATE);
    fireEvent.change(getDateInput(), { target: { value: MANUAL_DATE } });
    expect(getDateInput().value).toBe(MANUAL_DATE);

    await crossMidnight();

    // 用户手动选择过的日期保持不变
    expect(getDateInput().value).toBe(MANUAL_DATE);
    expect(getDayTitle()).not.toHaveTextContent('今天');

    fireEvent.click(screen.getByRole('button', { name: '回到今天' }));
    await flushReactWork();

    expect(getDateInput().value).toBe(AFTER_MIDNIGHT_DATE);
    expect(getDayTitle()).toHaveTextContent('今天');
    expect(getDayTitle()).toHaveTextContent('12月23日');
    expect(getTodoCheckbox()).not.toBeChecked();
    expect(screen.getByText('顺延')).toBeInTheDocument();

    navigateTo('主页');
    await flushReactWork();
    expect(getTodoCheckbox()).not.toBeChecked();
    expect(screen.getByText('顺延')).toBeInTheDocument();
  });
});
