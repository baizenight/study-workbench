// @vitest-environment jsdom
import path from 'node:path';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../src/renderer/App';
import { addDays, todayKey } from '../../src/shared/todo';
import { createWorkbenchHarness, type WorkbenchHarness } from '../helpers/workbench-harness';
import { pathExists } from '../helpers/temp-dir';

type User = ReturnType<typeof userEvent.setup>;

function getSidebar(): HTMLElement {
  return screen.getByRole('complementary', { name: '侧边栏' });
}

async function renderHome(): Promise<ReturnType<typeof render>> {
  const view = render(<App />);
  expect(await screen.findByRole('heading', { level: 1, name: '主页' })).toBeInTheDocument();
  return view;
}

async function navigateToHome(user: User): Promise<void> {
  await user.click(within(getSidebar()).getByRole('link', { name: '主页' }));
  expect(await screen.findByRole('heading', { level: 1, name: '主页' })).toBeInTheDocument();
}

async function navigateToTodo(user: User): Promise<void> {
  await user.click(within(getSidebar()).getByRole('link', { name: '待办' }));
  expect(await screen.findByRole('heading', { level: 1, name: '待办' })).toBeInTheDocument();
}

async function openTodoFromHome(user: User): Promise<void> {
  const control =
    screen.queryByRole('link', { name: '打开待办' }) ?? screen.queryByRole('button', { name: '打开待办' });
  if (!control) {
    throw new Error('主页待办卡中未找到「打开待办」链接或按钮');
  }
  await user.click(control);
  expect(await screen.findByRole('heading', { level: 1, name: '待办' })).toBeInTheDocument();
}

async function addTodoOnTodoPage(user: User, title: string): Promise<void> {
  const input = screen.getByRole('textbox', { name: '新增待办' });
  await user.clear(input);
  await user.type(input, title);
  await user.click(screen.getByRole('button', { name: '添加' }));
  expect(await screen.findByRole('checkbox', { name: `完成待办 ${title}` })).toBeInTheDocument();
}

function getDateInput(): HTMLInputElement {
  return screen.getByLabelText('选择日期') as HTMLInputElement;
}

function expectNoSystemUi(): void {
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
}

let restoreNotificationStub: (() => void) | null = null;

function installNotificationStub(): {
  calls: unknown[][];
  requestPermission: ReturnType<typeof vi.fn>;
} {
  const calls: unknown[][] = [];
  const requestPermission = vi.fn(async () => 'granted');

  class NotificationStub {
    static permission = 'granted';
    static requestPermission = requestPermission;

    constructor(...args: unknown[]) {
      calls.push(args);
    }
  }

  const installedTargets = new Set<object>();
  const restorers: Array<() => void> = [];
  const install = (target: object): void => {
    if (installedTargets.has(target)) return;
    installedTargets.add(target);
    const previous = Object.getOwnPropertyDescriptor(target, 'Notification');
    Object.defineProperty(target, 'Notification', {
      configurable: true,
      writable: true,
      value: NotificationStub
    });
    restorers.push(() => {
      if (previous) {
        Object.defineProperty(target, 'Notification', previous);
      } else {
        Reflect.deleteProperty(target, 'Notification');
      }
    });
  };

  install(globalThis);
  install(window);

  restoreNotificationStub = () => {
    for (const restore of restorers.reverse()) {
      restore();
    }
    restoreNotificationStub = null;
  };

  return { calls, requestPermission };
}

describe('待办：全局数据、跨日顺延与持久化', () => {
  let harness: WorkbenchHarness;

  beforeEach(async () => {
    harness = await createWorkbenchHarness();
    window.workbench = harness.api;
    window.location.hash = '';
  });

  afterEach(async () => {
    const restoreNotification = restoreNotificationStub;
    restoreNotificationStub = null;
    restoreNotification?.();
    vi.restoreAllMocks();
    window.location.hash = '';
    Reflect.deleteProperty(window, 'workbench');
    await harness.dispose();
  });

  it('待办页支持空输入校验、新增、编辑、勾选/取消勾选、删除，重启后数据保留', async () => {
    const user = userEvent.setup();
    const view = await renderHome();
    await navigateToTodo(user);
    expect(await screen.findByText('这一天还没有待办')).toBeInTheDocument();
    expect(screen.getByText('0/0 完成')).toBeInTheDocument();

    // 空输入不新增并给出错误提示
    await user.click(screen.getByRole('button', { name: '添加' }));
    const emptyError = await screen.findByRole('alert');
    expect(emptyError).toHaveTextContent(/不能为空|请输入/);
    expect(screen.getByText('0/0 完成')).toBeInTheDocument();
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();

    // 新增两条
    await addTodoOnTodoPage(user, '复习高数');
    await addTodoOnTodoPage(user, '背单词');
    expect(await screen.findByText('0/2 完成')).toBeInTheDocument();

    // 编辑：先取消不保存，再保存新标题
    await user.click(screen.getByRole('button', { name: '编辑待办 复习高数' }));
    const cancelInput = await screen.findByRole('textbox', { name: '编辑待办内容' });
    expect(cancelInput).toHaveValue('复习高数');
    await user.clear(cancelInput);
    await user.type(cancelInput, '临时标题');
    await user.click(screen.getByRole('button', { name: '取消' }));
    expect(await screen.findByRole('checkbox', { name: '完成待办 复习高数' })).toBeInTheDocument();
    expect(screen.queryByRole('checkbox', { name: '完成待办 临时标题' })).not.toBeInTheDocument();
    expect(screen.queryByRole('textbox', { name: '编辑待办内容' })).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: '编辑待办 复习高数' }));
    const editInput = await screen.findByRole('textbox', { name: '编辑待办内容' });
    expect(editInput).toHaveValue('复习高数');
    await user.clear(editInput);
    await user.type(editInput, '复习线性代数');
    await user.click(screen.getByRole('button', { name: '保存' }));
    expect(await screen.findByRole('checkbox', { name: '完成待办 复习线性代数' })).toBeInTheDocument();
    expect(screen.queryByRole('checkbox', { name: '完成待办 复习高数' })).not.toBeInTheDocument();

    // 勾选完成
    await user.click(screen.getByRole('checkbox', { name: '完成待办 背单词' }));
    expect(await screen.findByRole('checkbox', { name: '取消完成待办 背单词' })).toBeChecked();
    expect(await screen.findByText('1/2 完成')).toBeInTheDocument();

    // 取消勾选
    await user.click(screen.getByRole('checkbox', { name: '取消完成待办 背单词' }));
    expect(await screen.findByRole('checkbox', { name: '完成待办 背单词' })).not.toBeChecked();
    expect(await screen.findByText('0/2 完成')).toBeInTheDocument();

    // 再次勾选，留作重启后验证完成状态
    await user.click(screen.getByRole('checkbox', { name: '完成待办 背单词' }));
    expect(await screen.findByRole('checkbox', { name: '取消完成待办 背单词' })).toBeChecked();
    expect(await screen.findByText('1/2 完成')).toBeInTheDocument();

    // 删除一条（无确认弹窗）
    await user.click(screen.getByRole('button', { name: '删除待办 复习线性代数' }));
    await waitFor(() =>
      expect(screen.queryByRole('checkbox', { name: /复习线性代数/ })).not.toBeInTheDocument()
    );
    expect(screen.queryByText('复习线性代数')).not.toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(await screen.findByText('1/1 完成')).toBeInTheDocument();
    expect(await pathExists(path.join(harness.dataRoot, 'todos.json'))).toBe(true);

    // 重启后剩余待办及完成状态仍在
    view.unmount();
    await harness.restart();
    window.location.hash = '';
    await renderHome();
    await navigateToTodo(user);

    const persisted = await screen.findByRole('checkbox', { name: '取消完成待办 背单词' });
    expect(persisted).toBeChecked();
    expect(await screen.findByText('1/1 完成')).toBeInTheDocument();
    expect(screen.queryByRole('checkbox', { name: /复习线性代数/ })).not.toBeInTheDocument();
    expect(screen.queryByText('复习线性代数')).not.toBeInTheDocument();
  });

  it('按天展示并让未完成待办跨日顺延（含连续多天），按查看日记录完成状态且可切换日期', async () => {
    const user = userEvent.setup();
    const today = todayKey(new Date());
    const tomorrow = addDays(today, 1);
    const dayAfter = addDays(today, 2);
    const yesterday = addDays(today, -1);

    await renderHome();
    await navigateToTodo(user);
    expect(await screen.findByText('这一天还没有待办')).toBeInTheDocument();
    expect(getDateInput().value).toBe(today);

    await addTodoOnTodoPage(user, '整理错题');
    expect(screen.getByRole('checkbox', { name: '完成待办 整理错题' })).not.toBeChecked();
    expect(await screen.findByText('0/1 完成')).toBeInTheDocument();
    expect(screen.queryByText('顺延')).not.toBeInTheDocument();

    // 后一天：未完成项仍可见且带顺延标识
    await user.click(screen.getByRole('button', { name: '后一天' }));
    await waitFor(() => expect(getDateInput().value).toBe(tomorrow));
    expect(screen.getByRole('checkbox', { name: '完成待办 整理错题' })).not.toBeChecked();
    expect(await screen.findByText('顺延')).toBeInTheDocument();
    expect(screen.getByText('0/1 完成')).toBeInTheDocument();

    // 连续第二天：仍可见且保留顺延标识
    await user.click(screen.getByRole('button', { name: '后一天' }));
    await waitFor(() => expect(getDateInput().value).toBe(dayAfter));
    expect(screen.getByRole('checkbox', { name: '完成待办 整理错题' })).not.toBeChecked();
    expect(screen.getByText('顺延')).toBeInTheDocument();
    expect(screen.getByText('0/1 完成')).toBeInTheDocument();

    // 在连续第二天勾选完成：勾上且顺延标识消失
    await user.click(screen.getByRole('checkbox', { name: '完成待办 整理错题' }));
    expect(await screen.findByRole('checkbox', { name: '取消完成待办 整理错题' })).toBeChecked();
    await waitFor(() => expect(screen.queryByText('顺延')).not.toBeInTheDocument());
    expect(await screen.findByText('1/1 完成')).toBeInTheDocument();

    // 回到今天：当天视角仍可见、未完成且不顺延
    await user.click(screen.getByRole('button', { name: '回到今天' }));
    await waitFor(() => expect(getDateInput().value).toBe(today));
    expect(await screen.findByRole('checkbox', { name: '完成待办 整理错题' })).not.toBeChecked();
    expect(screen.queryByText('顺延')).not.toBeInTheDocument();
    expect(await screen.findByText('0/1 完成')).toBeInTheDocument();

    // 前一天：昨天为空态
    await user.click(screen.getByRole('button', { name: '前一天' }));
    await waitFor(() => expect(getDateInput().value).toBe(yesterday));
    expect(await screen.findByText('这一天还没有待办')).toBeInTheDocument();
    expect(screen.getByText('0/0 完成')).toBeInTheDocument();
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();

    // 日期输入框切到完成当天：已勾选且无顺延
    fireEvent.change(getDateInput(), { target: { value: dayAfter } });
    await waitFor(() => expect(getDateInput().value).toBe(dayAfter));
    expect(await screen.findByRole('checkbox', { name: '取消完成待办 整理错题' })).toBeChecked();
    expect(screen.queryByText('顺延')).not.toBeInTheDocument();
    expect(screen.getByText('1/1 完成')).toBeInTheDocument();

    // 日期输入框再切到昨天：空态
    fireEvent.change(getDateInput(), { target: { value: yesterday } });
    await waitFor(() => expect(getDateInput().value).toBe(yesterday));
    expect(await screen.findByText('这一天还没有待办')).toBeInTheDocument();
  });

  it('主页待办卡与待办页共用同一份数据', async () => {
    const user = userEvent.setup();
    await renderHome();
    expect(screen.getByText('你好，今天想学什么？')).toBeInTheDocument();
    expect(await screen.findByText('今天还没有待办')).toBeInTheDocument();
    expect(screen.getByText('0/0 完成')).toBeInTheDocument();

    // 主页快速添加一条
    await user.click(screen.getByRole('button', { name: '快速添加待办' }));
    const quickInput = await screen.findByRole('textbox', { name: '快速添加待办内容' });
    await user.type(quickInput, '背单词');
    await user.click(screen.getByRole('button', { name: '添加' }));
    expect(await screen.findByRole('checkbox', { name: '完成待办 背单词' })).not.toBeChecked();
    expect(await screen.findByText('0/1 完成')).toBeInTheDocument();
    expect(screen.queryByText('今天还没有待办')).not.toBeInTheDocument();

    // 打开待办页看到同一条
    await openTodoFromHome(user);
    expect(await screen.findByRole('checkbox', { name: '完成待办 背单词' })).not.toBeChecked();
    expect(screen.getByText('0/1 完成')).toBeInTheDocument();

    // 在待办页勾选完成
    await user.click(screen.getByRole('checkbox', { name: '完成待办 背单词' }));
    expect(await screen.findByRole('checkbox', { name: '取消完成待办 背单词' })).toBeChecked();
    expect(await screen.findByText('1/1 完成')).toBeInTheDocument();

    // 回主页：卡片中已勾选且进度一致
    await navigateToHome(user);
    expect(await screen.findByRole('checkbox', { name: '取消完成待办 背单词' })).toBeChecked();
    expect(await screen.findByText('1/1 完成')).toBeInTheDocument();

    // 在主页取消勾选
    await user.click(screen.getByRole('checkbox', { name: '取消完成待办 背单词' }));
    expect(await screen.findByRole('checkbox', { name: '完成待办 背单词' })).not.toBeChecked();
    expect(await screen.findByText('0/1 完成')).toBeInTheDocument();

    // 回待办页状态一致
    await navigateToTodo(user);
    expect(await screen.findByRole('checkbox', { name: '完成待办 背单词' })).not.toBeChecked();
    expect(await screen.findByText('0/1 完成')).toBeInTheDocument();
  });

  it('待办数据跨模式与跨工作区全局共享', async () => {
    const user = userEvent.setup();
    await renderHome();
    await navigateToTodo(user);
    expect(await screen.findByText('这一天还没有待办')).toBeInTheDocument();
    await addTodoOnTodoPage(user, '全局待办');
    expect(await screen.findByText('0/1 完成')).toBeInTheDocument();

    const modeSelect = (): HTMLSelectElement =>
      within(getSidebar()).getByRole('combobox', { name: '切换模式' }) as HTMLSelectElement;

    // 切到探索模式：待办页仍显示同一条
    await user.selectOptions(modeSelect(), 'exploration');
    await waitFor(() => expect(modeSelect()).toHaveValue('exploration'));
    expect(screen.getByRole('heading', { level: 1, name: '待办' })).toBeInTheDocument();
    expect(await screen.findByRole('checkbox', { name: '完成待办 全局待办' })).not.toBeChecked();
    expect(screen.getByText('0/1 完成')).toBeInTheDocument();

    // 新建探索工作区后仍一致
    await user.click(within(getSidebar()).getByRole('button', { name: '新建工作区' }));
    await user.type(within(getSidebar()).getByRole('textbox', { name: '新建工作区名称' }), '探索新工作区');
    await user.click(within(getSidebar()).getByRole('button', { name: '创建' }));
    expect(await screen.findByRole('heading', { level: 1, name: '探索新工作区' })).toBeInTheDocument();
    expect(screen.getByText('探索模式 · 即将上线')).toBeInTheDocument();

    await navigateToTodo(user);
    expect(await screen.findByRole('checkbox', { name: '完成待办 全局待办' })).not.toBeChecked();
    expect(await screen.findByText('0/1 完成')).toBeInTheDocument();

    // 切回备考模式仍一致
    await user.selectOptions(modeSelect(), 'exam');
    await waitFor(() => expect(modeSelect()).toHaveValue('exam'));
    expect(screen.getByRole('heading', { level: 1, name: '待办' })).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: '完成待办 全局待办' })).not.toBeChecked();
    expect(screen.getByText('0/1 完成')).toBeInTheDocument();
  });

  it('待办的正常流程不触发系统弹窗、通知或定时提醒', async () => {
    const user = userEvent.setup();
    const today = todayKey(new Date());
    const alertSpy = vi.spyOn(window, 'alert').mockImplementation(() => undefined);
    const confirmSpy = vi.spyOn(window, 'confirm').mockImplementation(() => false);
    const promptSpy = vi.spyOn(window, 'prompt').mockImplementation(() => null);
    const intervalSpy = vi.spyOn(window, 'setInterval');
    const notification = installNotificationStub();

    await renderHome();
    await navigateToTodo(user);
    expect(await screen.findByText('这一天还没有待办')).toBeInTheDocument();

    // 添加
    await addTodoOnTodoPage(user, '专注学习');
    expectNoSystemUi();

    // 勾选完成
    await user.click(screen.getByRole('checkbox', { name: '完成待办 专注学习' }));
    expect(await screen.findByRole('checkbox', { name: '取消完成待办 专注学习' })).toBeChecked();
    expectNoSystemUi();

    // 编辑
    await user.click(screen.getByRole('button', { name: '编辑待办 专注学习' }));
    const editInput = await screen.findByRole('textbox', { name: '编辑待办内容' });
    await user.clear(editInput);
    await user.type(editInput, '专注学习两小时');
    await user.click(screen.getByRole('button', { name: '保存' }));
    expect(await screen.findByRole('checkbox', { name: '取消完成待办 专注学习两小时' })).toBeChecked();
    expectNoSystemUi();

    // 换日期（后一天、回到今天）
    await user.click(screen.getByRole('button', { name: '后一天' }));
    await waitFor(() => expect(getDateInput().value).toBe(addDays(today, 1)));
    expect(await screen.findByText('这一天还没有待办')).toBeInTheDocument();
    expectNoSystemUi();

    await user.click(screen.getByRole('button', { name: '回到今天' }));
    await waitFor(() => expect(getDateInput().value).toBe(today));
    expect(await screen.findByRole('checkbox', { name: '取消完成待办 专注学习两小时' })).toBeChecked();
    expectNoSystemUi();

    // 删除（无需确认，立即消失）
    await user.click(screen.getByRole('button', { name: '删除待办 专注学习两小时' }));
    await waitFor(() =>
      expect(
        screen.queryByRole('checkbox', { name: '取消完成待办 专注学习两小时' })
      ).not.toBeInTheDocument()
    );
    expect(await screen.findByText('这一天还没有待办')).toBeInTheDocument();
    expectNoSystemUi();

    expect(alertSpy).not.toHaveBeenCalled();
    expect(confirmSpy).not.toHaveBeenCalled();
    expect(promptSpy).not.toHaveBeenCalled();
    expect(notification.calls).toHaveLength(0);
    expect(notification.requestPermission).not.toHaveBeenCalled();
    // Testing Library 的 waitFor/findBy 会用 setInterval 轮询检查假定时器，这里排除它自身注册的轮询。
    const appIntervalCalls = intervalSpy.mock.calls.filter(([handler]) => {
      const handlerName = typeof handler === 'function' ? handler.name : handler;
      return handlerName !== 'checkRealTimersCallback';
    });
    expect(appIntervalCalls).toHaveLength(0);
  });
});
