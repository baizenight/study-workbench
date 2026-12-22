// @vitest-environment jsdom
import { StrictMode, type ReactNode } from 'react';
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TimerProvider, TIMER_HEARTBEAT_INTERVAL_MS, useTimerController } from '../../src/renderer/timer/TimerContext';
import type { WorkbenchApi } from '../../src/shared/contract';
import { createTimerSession } from '../../src/shared/timer-engine';
import { createDefaultTimerSettings, toLocalDateKey, type TimerMode } from '../../src/shared/timer';
import { createWorkbenchHarness, type WorkbenchHarness } from '../helpers/workbench-harness';

const TICK_MS = 250;
const MINUTE = 60_000;
const SECOND = 1_000;
/** 本地时间 2026-03-10 09:00:00，避免 UTC 偏移影响本地日期断言。 */
const BASE = new Date(2026, 2, 10, 9, 0, 0, 0).getTime();

/** 每个 IPC 落盘（mkdir + write + rename）需要若干个真实事件循环回合；用真实 setTimeout 冲洗。 */
const FLUSH_ROUNDS = 4;
const TICK_FLUSH_ROUNDS = 6;

let harness: WorkbenchHarness;
let nowMs = BASE;
let recordSequence = 0;
let noticeSequence = 0;
let chimeCalls = 0;
let chimeShouldThrow = false;
const mountedViews: Array<{ unmount: () => void }> = [];

function iso(ms: number): string {
  return new Date(ms).toISOString();
}

async function flushRounds(rounds = FLUSH_ROUNDS): Promise<void> {
  for (let round = 0; round < rounds; round += 1) {
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 0);
    });
  }
}

/** 在 act 内等待真实异步 IPC/文件 I/O 完成（假定时器只接管 setInterval，setTimeout 仍是真实的）。 */
async function settle(rounds = FLUSH_ROUNDS): Promise<void> {
  await act(async () => {
    await flushRounds(rounds);
  });
}

async function waitForState(predicate: () => boolean, message = '等待控制器状态超时'): Promise<void> {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (predicate()) {
      return;
    }
    await act(async () => {
      await flushRounds(2);
    });
  }
  throw new Error(message);
}

interface RenderOptions {
  /** 使用 provider 的默认 id 生成器与默认提示音（不注入 chime）。 */
  defaults?: boolean;
  /** 包一层 StrictMode。 */
  strict?: boolean;
}

function renderController(api: WorkbenchApi = harness.api, options: RenderOptions = {}) {
  const wrapper = function Wrapper({ children }: { children: ReactNode }) {
    const provider = options.defaults ? (
      <TimerProvider api={api} now={() => nowMs} tickMs={TICK_MS}>
        {children}
      </TimerProvider>
    ) : (
      <TimerProvider
        api={api}
        now={() => nowMs}
        createRecordId={() => {
          recordSequence += 1;
          return `rec_${recordSequence}`;
        }}
        createNoticeId={() => {
          noticeSequence += 1;
          return `notice_${noticeSequence}`;
        }}
        chime={() => {
          chimeCalls += 1;
          if (chimeShouldThrow) {
            throw new Error('audio unavailable');
          }
        }}
        tickMs={TICK_MS}
      >
        {children}
      </TimerProvider>
    );
    return options.strict ? <StrictMode>{provider}</StrictMode> : provider;
  };

  const view = renderHook(() => useTimerController(), { wrapper });
  mountedViews.push(view);
  return view;
}

async function mountReady(api: WorkbenchApi = harness.api, options: RenderOptions = {}) {
  const view = renderController(api, options);
  await waitForState(() => view.result.current.ready, '计时控制器未进入 ready 状态');
  return view;
}

function unmountView(view: { unmount: () => void }): void {
  const index = mountedViews.indexOf(view);
  if (index >= 0) {
    mountedViews.splice(index, 1);
  }
  view.unmount();
}

async function runAction(action: () => Promise<void>): Promise<void> {
  await act(async () => {
    await action();
  });
}

async function expectActionRejects(action: () => Promise<unknown>, message: string): Promise<Error> {
  let caught: unknown;
  await act(async () => {
    try {
      await action();
    } catch (error) {
      caught = error;
    }
  });
  expect(caught).toBeInstanceOf(Error);
  const error = caught as Error;
  expect(error.message).toContain(message);
  return error;
}

/** 让假时钟前进一个 tick，并冲洗由该 tick 触发的会话推进/落盘/提示。 */
async function advanceTick(times = 1): Promise<void> {
  for (let index = 0; index < times; index += 1) {
    await act(async () => {
      vi.advanceTimersByTime(TICK_MS);
      await flushRounds(TICK_FLUSH_ROUNDS);
    });
  }
}

/** 包裹真实 harness API：捕获关窗事件监听器并记录 confirmAppClose 调用。 */
function createCloseAwareApi(base: WorkbenchApi = harness.api, overrides: Partial<WorkbenchApi> = {}) {
  const listeners = new Set<() => void>();
  let unsubscribeCalls = 0;
  const onAppCloseRequest = vi.fn((listener: () => void) => {
    listeners.add(listener);
    return () => {
      unsubscribeCalls += 1;
      listeners.delete(listener);
    };
  });
  const confirmAppClose = vi.fn((): Promise<void> => Promise.resolve());
  const api: WorkbenchApi = {
    ...base,
    ...overrides,
    onAppCloseRequest,
    confirmAppClose
  };
  return {
    api,
    onAppCloseRequest,
    confirmAppClose,
    listeners,
    getUnsubscribeCalls: () => unsubscribeCalls,
    requestClose: (): void => {
      for (const listener of [...listeners]) {
        listener();
      }
    }
  };
}

beforeEach(async () => {
  // 只接管 setInterval/clearInterval，让 setTimeout 保持真实以冲洗真实文件 I/O。
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  harness = await createWorkbenchHarness();
  nowMs = BASE;
  recordSequence = 0;
  noticeSequence = 0;
  chimeCalls = 0;
  chimeShouldThrow = false;
  mountedViews.length = 0;
});

afterEach(async () => {
  for (const view of mountedViews.splice(0)) {
    try {
      view.unmount();
    } catch {
      // 可能已被 RTL 自动清理卸载
    }
  }
  await flushRounds(2);
  vi.useRealTimers();
  await harness.dispose();
});

describe('计时控制器：加载与科目表', () => {
  it('挂载后加载快照；未选科目不能开始；首个新增科目自动选中并持久化', async () => {
    const { result } = await mountReady();

    expect(result.current.ready).toBe(true);
    expect(result.current.loadError).toBeNull();
    expect(result.current.subjects).toEqual([]);
    expect(result.current.records).toEqual([]);
    expect(result.current.settings).toEqual(createDefaultTimerSettings());
    expect(result.current.activeSession).toBeNull();
    expect(result.current.status).toBe('idle');
    expect(result.current.mode).toBe('stopwatch');
    expect(result.current.selectedSubjectId).toBeNull();
    expect(result.current.phase).toBeNull();
    expect(result.current.round).toBe(0);
    expect(result.current.displaySeconds).toBe(0);
    expect(result.current.displayClock).toBe('00:00');
    expect(result.current.canStart).toBe(false);
    expect(result.current.canChangeMode).toBe(true);
    expect(result.current.actionError).toBeNull();
    expect(result.current.notice).toBeNull();
    expect(vi.getTimerCount()).toBe(0);

    await expectActionRejects(() => result.current.start(), '请先选择学习科目');
    expect(result.current.actionError).toBe('请先选择学习科目');
    expect(result.current.activeSession).toBeNull();
    expect((await harness.api.getTimerSnapshot()).activeSession).toBeNull();

    act(() => {
      result.current.clearActionError();
    });
    expect(result.current.actionError).toBeNull();

    await runAction(() => result.current.addSubject('数学'));
    expect(result.current.subjects).toHaveLength(1);
    const math = result.current.subjects[0]!;
    expect(math.name).toBe('数学');
    expect(result.current.selectedSubjectId).toBe(math.id);
    expect(result.current.canStart).toBe(true);
    expect(result.current.actionError).toBeNull();

    const persisted = await harness.api.getTimerSnapshot();
    expect(persisted.subjects.map((subject) => subject.name)).toEqual(['数学']);
    expect(persisted.settings.selectedSubjectId).toBe(math.id);

    // 已有选中科目时，再新增科目保持原选择
    await runAction(() => result.current.addSubject('英语'));
    expect(result.current.subjects.map((subject) => subject.name)).toEqual(['数学', '英语']);
    expect(result.current.selectedSubjectId).toBe(math.id);
    expect((await harness.api.getTimerSnapshot()).settings.selectedSubjectId).toBe(math.id);
  });

  it('科目重命名/删除更新全局状态；科目操作失败不写入也不清空 actionError', async () => {
    const { result } = await mountReady();
    await runAction(() => result.current.addSubject('数学'));
    await runAction(() => result.current.addSubject('英语'));
    const math = result.current.subjects[0]!;
    const english = result.current.subjects[1]!;

    await runAction(() => result.current.selectSubject(english.id));
    expect(result.current.selectedSubjectId).toBe(english.id);

    await runAction(() => result.current.renameSubject(math.id, '高数'));
    expect(result.current.subjects.map((subject) => subject.name)).toEqual(['高数', '英语']);
    expect((await harness.api.getTimerSnapshot()).subjects.map((subject) => subject.name)).toEqual(['高数', '英语']);

    // 先制造一条计时操作错误，验证科目 CRUD 失败不会覆盖、成功也不会清空 actionError
    await expectActionRejects(() => result.current.setMode('bogus' as TimerMode), '计时模式无效');
    expect(result.current.actionError).toBe('计时模式无效');

    await expectActionRejects(() => result.current.addSubject('   '), '科目名称不能为空');
    expect(result.current.actionError).toBe('计时模式无效');
    await expectActionRejects(() => result.current.addSubject('高数'), '已存在同名科目');
    await expectActionRejects(() => result.current.renameSubject(math.id, '英语'), '已存在同名科目');
    expect(result.current.actionError).toBe('计时模式无效');
    expect(result.current.subjects.map((subject) => subject.name)).toEqual(['高数', '英语']);

    // 删除未被选中的科目：选中项保持
    await runAction(() => result.current.deleteSubject(math.id));
    expect(result.current.subjects.map((subject) => subject.name)).toEqual(['英语']);
    expect(result.current.selectedSubjectId).toBe(english.id);
    expect(result.current.actionError).toBe('计时模式无效');

    // 删除当前选中的科目：选择被清空，不能开始
    await runAction(() => result.current.deleteSubject(english.id));
    expect(result.current.subjects).toEqual([]);
    expect(result.current.selectedSubjectId).toBeNull();
    expect(result.current.canStart).toBe(false);
    expect(result.current.actionError).toBe('计时模式无效');
    expect((await harness.api.getTimerSnapshot()).settings.selectedSubjectId).toBeNull();

    // 无选中科目时新增科目会自动选中
    await runAction(() => result.current.addSubject('物理'));
    const physics = result.current.subjects[0]!;
    expect(physics.name).toBe('物理');
    expect(result.current.selectedSubjectId).toBe(physics.id);
    expect(result.current.canStart).toBe(true);
  });
});

describe('计时控制器：正计时', () => {
  it('开始/暂停/继续/结束：暂停时间不计入有效时长，结束后落盘完整记录', async () => {
    const { result } = await mountReady();
    await runAction(() => result.current.addSubject('数学'));
    const subjectId = result.current.selectedSubjectId!;
    nowMs = BASE;

    await runAction(() => result.current.start());
    expect(result.current.status).toBe('running');
    expect(result.current.mode).toBe('stopwatch');
    expect(result.current.activeSession?.startedAt).toBe(iso(BASE));
    expect(result.current.activeSession?.runAnchorMs).toBe(BASE);
    expect(result.current.canChangeMode).toBe(false);
    expect(result.current.canStart).toBe(false);
    expect(vi.getTimerCount()).toBe(1);

    nowMs = BASE + 65 * SECOND;
    await advanceTick();
    expect(result.current.displaySeconds).toBe(65);
    expect(result.current.displayClock).toBe('01:05');
    expect(result.current.status).toBe('running');
    expect((await harness.api.getTimerSnapshot()).records).toHaveLength(0);

    await runAction(() => result.current.pause());
    expect(result.current.status).toBe('paused');
    expect(result.current.activeSession?.accumulatedMs).toBe(65_000);
    expect(result.current.activeSession?.runAnchorMs).toBeNull();
    expect(result.current.displaySeconds).toBe(65);
    expect(result.current.displayClock).toBe('01:05');
    expect(vi.getTimerCount()).toBe(0);

    // 暂停期间时间流逝 30 秒，不计入有效时长
    nowMs = BASE + 95 * SECOND;
    await advanceTick();
    expect(result.current.status).toBe('paused');
    expect(result.current.displaySeconds).toBe(65);

    await runAction(() => result.current.resume());
    expect(result.current.status).toBe('running');
    expect(result.current.activeSession?.accumulatedMs).toBe(65_000);
    expect(result.current.activeSession?.runAnchorMs).toBe(BASE + 95 * SECOND);
    expect(vi.getTimerCount()).toBe(1);
    await advanceTick();
    expect(result.current.displaySeconds).toBe(65);

    nowMs = BASE + 99_600;
    await advanceTick();
    expect(result.current.displaySeconds).toBe(69);
    expect(result.current.displayClock).toBe('01:09');

    await runAction(() => result.current.end());
    expect(result.current.status).toBe('idle');
    expect(result.current.activeSession).toBeNull();
    expect(result.current.notice).toBeNull();
    expect(result.current.actionError).toBeNull();
    expect(vi.getTimerCount()).toBe(0);
    expect(result.current.displaySeconds).toBe(0);
    expect(result.current.displayClock).toBe('00:00');
    expect(result.current.records).toHaveLength(1);
    expect(result.current.records[0]).toEqual({
      id: 'rec_1',
      subjectId,
      subjectName: '数学',
      mode: 'stopwatch',
      startedAt: iso(BASE),
      endedAt: iso(BASE + 99_600),
      effectiveSeconds: 69,
      date: toLocalDateKey(BASE)
    });

    const persisted = await harness.api.getTimerSnapshot();
    expect(persisted.activeSession).toBeNull();
    expect(persisted.records).toEqual(result.current.records);
  });

  it('toggle 依次开始/暂停/继续；非法状态操作被拒绝并写入 actionError', async () => {
    const { result } = await mountReady();
    nowMs = BASE;

    await expectActionRejects(() => result.current.pause(), '当前没有正在进行的计时');
    expect(result.current.actionError).toBe('当前没有正在进行的计时');
    await expectActionRejects(() => result.current.resume(), '计时未暂停');
    expect(result.current.actionError).toBe('计时未暂停');
    await expectActionRejects(() => result.current.end(), '当前没有进行中的计时');
    expect(result.current.actionError).toBe('当前没有进行中的计时');
    await expectActionRejects(() => result.current.toggle(), '请先选择学习科目');
    expect(result.current.actionError).toBe('请先选择学习科目');

    await runAction(() => result.current.addSubject('数学'));
    expect(result.current.actionError).toBe('请先选择学习科目');

    await runAction(() => result.current.toggle());
    expect(result.current.status).toBe('running');
    expect(result.current.actionError).toBeNull();

    await expectActionRejects(() => result.current.start(), '已有进行中的计时');
    expect(result.current.status).toBe('running');
    expect(result.current.actionError).toBe('已有进行中的计时，无法重复开始');
    await expectActionRejects(() => result.current.resume(), '计时未暂停');
    expect(result.current.status).toBe('running');

    nowMs = BASE + 10 * SECOND;
    await advanceTick();
    await runAction(() => result.current.toggle());
    expect(result.current.status).toBe('paused');
    expect(result.current.activeSession?.accumulatedMs).toBe(10_000);
    await expectActionRejects(() => result.current.pause(), '计时已暂停');
    expect(result.current.status).toBe('paused');

    nowMs = BASE + 25 * SECOND;
    await runAction(() => result.current.toggle());
    expect(result.current.status).toBe('running');
    expect(result.current.activeSession?.runAnchorMs).toBe(BASE + 25 * SECOND);

    nowMs = BASE + 30 * SECOND;
    await advanceTick();
    expect(result.current.displaySeconds).toBe(15);

    await runAction(() => result.current.end());
    expect(result.current.status).toBe('idle');
    expect(result.current.actionError).toBeNull();
    expect(result.current.notice).toBeNull();
    const persisted = await harness.api.getTimerSnapshot();
    expect(persisted.records).toHaveLength(1);
    expect(persisted.records[0]).toMatchObject({
      mode: 'stopwatch',
      effectiveSeconds: 15,
      startedAt: iso(BASE),
      endedAt: iso(BASE + 30 * SECOND)
    });
  });
});

describe('计时控制器：倒计时', () => {
  it('设置时长与校验；到点提示并响铃、按边界写入完整记录；超时跳跃与提前结束', async () => {
    const { result } = await mountReady();
    await runAction(() => result.current.addSubject('英语'));
    const subjectId = result.current.selectedSubjectId!;

    await expectActionRejects(() => result.current.setCountdownMinutes(0), '倒计时时长必须在 1–600 分钟之间');
    expect(result.current.actionError).toBe('倒计时时长必须在 1–600 分钟之间');
    await expectActionRejects(() => result.current.setCountdownMinutes(1.5), '倒计时时长必须是整数分钟');
    expect((await harness.api.getTimerSnapshot()).settings.countdownMinutes).toBe(25);

    await runAction(() => result.current.setMode('countdown'));
    expect(result.current.mode).toBe('countdown');
    expect(result.current.phase).toBeNull();
    expect(result.current.round).toBe(0);
    expect(result.current.displaySeconds).toBe(25 * 60);
    expect(result.current.displayClock).toBe('25:00');

    await runAction(() => result.current.setCountdownMinutes(1));
    expect(result.current.actionError).toBeNull();
    expect(result.current.settings.countdownMinutes).toBe(1);
    expect(result.current.displaySeconds).toBe(60);
    expect(result.current.displayClock).toBe('01:00');
    expect((await harness.api.getTimerSnapshot()).settings.countdownMinutes).toBe(1);

    const t0 = BASE;
    nowMs = t0;
    await runAction(() => result.current.start());
    expect(result.current.status).toBe('running');
    expect(result.current.mode).toBe('countdown');
    expect(result.current.displaySeconds).toBe(60);
    expect(result.current.activeSession?.countdownMs).toBe(60_000);

    nowMs = t0 + 59_999;
    await advanceTick();
    expect(result.current.displaySeconds).toBe(1);
    expect(result.current.displayClock).toBe('00:01');
    expect(result.current.status).toBe('running');
    expect(result.current.records).toEqual([]);
    expect(chimeCalls).toBe(0);

    nowMs = t0 + 60 * SECOND;
    await advanceTick();
    expect(result.current.status).toBe('idle');
    expect(result.current.activeSession).toBeNull();
    expect(result.current.notice).toEqual({
      id: 'notice_1',
      kind: 'countdown-finished',
      title: '倒计时结束',
      message: '本次倒计时结束，已记录学习时长。'
    });
    expect(chimeCalls).toBe(1);
    expect(vi.getTimerCount()).toBe(0);
    expect(result.current.records).toHaveLength(1);
    expect(result.current.records[0]).toEqual({
      id: 'rec_1',
      subjectId,
      subjectName: '英语',
      mode: 'countdown',
      startedAt: iso(t0),
      endedAt: iso(t0 + 60 * SECOND),
      effectiveSeconds: 60,
      date: toLocalDateKey(t0)
    });
    // 空闲后表盘恢复为配置时长
    expect(result.current.displaySeconds).toBe(60);
    expect(result.current.displayClock).toBe('01:00');

    const persistedAfterFinish = await harness.api.getTimerSnapshot();
    expect(persistedAfterFinish.activeSession).toBeNull();
    expect(persistedAfterFinish.records).toHaveLength(1);
    expect(persistedAfterFinish.records[0]).toMatchObject({
      effectiveSeconds: 60,
      endedAt: iso(t0 + 60 * SECOND)
    });

    act(() => {
      result.current.dismissNotice();
    });
    expect(result.current.notice).toBeNull();

    // 远超边界的时间跳跃：结束时刻仍为精确边界，而非 tick 时刻
    await runAction(() => result.current.setCountdownMinutes(2));
    const secondStart = t0 + 10 * MINUTE;
    nowMs = secondStart;
    await runAction(() => result.current.start());
    nowMs = secondStart + 7 * MINUTE;
    await advanceTick();
    expect(result.current.status).toBe('idle');
    expect(result.current.notice?.kind).toBe('countdown-finished');
    expect(chimeCalls).toBe(2);
    const persistedAfterJump = await harness.api.getTimerSnapshot();
    expect(persistedAfterJump.records).toHaveLength(2);
    expect(persistedAfterJump.records.find((record) => record.id === 'rec_2')).toMatchObject({
      mode: 'countdown',
      effectiveSeconds: 120,
      startedAt: iso(secondStart),
      endedAt: iso(secondStart + 2 * MINUTE),
      date: toLocalDateKey(secondStart)
    });

    // 手动提前结束：记录实际已过秒数，不产生新提示
    act(() => {
      result.current.dismissNotice();
    });
    await runAction(() => result.current.setCountdownMinutes(5));
    const thirdStart = t0 + 20 * MINUTE;
    nowMs = thirdStart;
    await runAction(() => result.current.start());
    nowMs = thirdStart + 65_400;
    await runAction(() => result.current.end());
    expect(result.current.status).toBe('idle');
    expect(result.current.notice).toBeNull();
    expect(chimeCalls).toBe(2);
    const persistedAfterManual = await harness.api.getTimerSnapshot();
    expect(persistedAfterManual.records).toHaveLength(3);
    expect(persistedAfterManual.records.find((record) => record.id === 'rec_3')).toMatchObject({
      mode: 'countdown',
      effectiveSeconds: 65,
      startedAt: iso(thirdStart),
      endedAt: iso(thirdStart + 65_400)
    });
  });
});

describe('计时控制器：番茄钟', () => {
  it('专注/休息自动轮转、提示与响铃、暂停不计时、按阶段写记录', async () => {
    const { result } = await mountReady();
    await runAction(() => result.current.addSubject('数学'));
    const subjectId = result.current.selectedSubjectId!;

    await expectActionRejects(() => result.current.setPomodoroConfig(0, 5), '专注时长必须在 1–600 分钟之间');
    expect(result.current.actionError).toBe('专注时长必须在 1–600 分钟之间');
    await expectActionRejects(() => result.current.setPomodoroConfig(25, 601), '休息时长必须在 1–600 分钟之间');
    expect(result.current.actionError).toBe('休息时长必须在 1–600 分钟之间');

    await runAction(() => result.current.setPomodoroConfig(1, 1));
    expect(result.current.actionError).toBeNull();
    expect(result.current.settings.pomodoroFocusMinutes).toBe(1);
    expect(result.current.settings.pomodoroRestMinutes).toBe(1);

    await runAction(() => result.current.setMode('pomodoro'));
    expect(result.current.mode).toBe('pomodoro');
    expect(result.current.phase).toBe('focus');
    expect(result.current.round).toBe(1);
    expect(result.current.displaySeconds).toBe(60);
    expect(result.current.displayClock).toBe('01:00');
    expect((await harness.api.getTimerSnapshot()).settings).toMatchObject({
      mode: 'pomodoro',
      pomodoroFocusMinutes: 1,
      pomodoroRestMinutes: 1
    });

    const t0 = BASE;
    nowMs = t0;
    await runAction(() => result.current.start());
    expect(result.current.status).toBe('running');
    expect(result.current.mode).toBe('pomodoro');
    expect(result.current.phase).toBe('focus');
    expect(result.current.round).toBe(1);
    expect(result.current.displaySeconds).toBe(60);
    expect(result.current.activeSession?.pomodoroFocusMs).toBe(60_000);
    expect(result.current.activeSession?.pomodoroRestMs).toBe(60_000);

    nowMs = t0 + 30 * SECOND;
    await advanceTick();
    expect(result.current.displaySeconds).toBe(30);
    expect(result.current.phase).toBe('focus');

    // 专注结束 → 切换到休息
    nowMs = t0 + 60 * SECOND;
    await advanceTick();
    expect(result.current.status).toBe('running');
    expect(result.current.phase).toBe('rest');
    expect(result.current.round).toBe(1);
    expect(result.current.displaySeconds).toBe(60);
    expect(result.current.notice).toEqual({
      id: 'notice_1',
      kind: 'pomodoro-focus-finished',
      title: '专注结束',
      message: '专注完成，休息 1 分钟。'
    });
    expect(chimeCalls).toBe(1);
    expect(result.current.records).toHaveLength(1);
    expect(result.current.records[0]).toMatchObject({
      id: 'rec_1',
      subjectId,
      subjectName: '数学',
      mode: 'pomodoro',
      startedAt: iso(t0),
      endedAt: iso(t0 + 60 * SECOND),
      effectiveSeconds: 60,
      date: toLocalDateKey(t0)
    });

    nowMs = t0 + 90 * SECOND;
    await advanceTick();
    expect(result.current.phase).toBe('rest');
    expect(result.current.displaySeconds).toBe(30);

    // 休息结束 → 第 2 轮专注，不产生记录
    nowMs = t0 + 120 * SECOND;
    await advanceTick();
    expect(result.current.phase).toBe('focus');
    expect(result.current.round).toBe(2);
    expect(result.current.displaySeconds).toBe(60);
    expect(result.current.notice).toEqual({
      id: 'notice_2',
      kind: 'pomodoro-rest-finished',
      title: '休息结束',
      message: '休息结束，开始第 2 轮专注。'
    });
    expect(chimeCalls).toBe(2);
    expect(result.current.records).toHaveLength(1);
    expect(result.current.activeSession?.runAnchorMs).toBe(t0 + 120 * SECOND);
    expect(result.current.activeSession?.phaseStartedAt).toBe(iso(t0 + 120 * SECOND));

    // 第 2 轮专注：运行 10 秒后暂停，暂停 100 秒不计时
    nowMs = t0 + 130 * SECOND;
    await advanceTick();
    expect(result.current.displaySeconds).toBe(50);
    await runAction(() => result.current.pause());
    expect(result.current.status).toBe('paused');
    expect(result.current.activeSession?.accumulatedMs).toBe(10_000);
    expect(result.current.displaySeconds).toBe(50);

    nowMs = t0 + 230 * SECOND;
    await advanceTick();
    expect(result.current.status).toBe('paused');
    expect(result.current.displaySeconds).toBe(50);
    expect(result.current.records).toHaveLength(1);

    await runAction(() => result.current.resume());
    expect(result.current.status).toBe('running');
    expect(result.current.activeSession?.runAnchorMs).toBe(t0 + 230 * SECOND);
    expect(result.current.activeSession?.accumulatedMs).toBe(10_000);

    // 继续后 50 秒到达精确边界：t0+230s + (60s - 10s) = t0+280s
    nowMs = t0 + 280 * SECOND;
    await advanceTick();
    expect(result.current.status).toBe('running');
    expect(result.current.phase).toBe('rest');
    expect(result.current.round).toBe(2);
    expect(result.current.notice?.kind).toBe('pomodoro-focus-finished');
    expect(result.current.notice?.message).toBe('专注完成，休息 1 分钟。');
    expect(chimeCalls).toBe(3);
    expect(result.current.records).toHaveLength(2);
    expect(result.current.records.find((record) => record.id === 'rec_2')).toMatchObject({
      mode: 'pomodoro',
      startedAt: iso(t0 + 120 * SECOND),
      endedAt: iso(t0 + 280 * SECOND),
      effectiveSeconds: 60
    });

    // 休息阶段手动结束：不写记录、不产生新提示
    act(() => {
      result.current.dismissNotice();
    });
    nowMs = t0 + 295 * SECOND;
    await advanceTick();
    await runAction(() => result.current.end());
    expect(result.current.status).toBe('idle');
    expect(result.current.activeSession).toBeNull();
    expect(result.current.notice).toBeNull();
    expect(result.current.records).toHaveLength(2);
    expect((await harness.api.getTimerSnapshot()).records).toHaveLength(2);

    // 新会话：专注 12.5 秒后手动结束，写入部分专注记录
    const secondSessionStart = t0 + 320 * SECOND;
    nowMs = secondSessionStart;
    await runAction(() => result.current.start());
    expect(result.current.phase).toBe('focus');
    expect(result.current.round).toBe(1);
    nowMs = secondSessionStart + 12_500;
    await advanceTick();
    expect(result.current.displaySeconds).toBe(48);
    await runAction(() => result.current.end());
    expect(result.current.status).toBe('idle');
    expect(result.current.notice).toBeNull();
    const persistedAfterPartial = await harness.api.getTimerSnapshot();
    expect(persistedAfterPartial.records).toHaveLength(3);
    expect(persistedAfterPartial.records.find((record) => record.id === 'rec_3')).toMatchObject({
      mode: 'pomodoro',
      startedAt: iso(secondSessionStart),
      endedAt: iso(secondSessionStart + 12_500),
      effectiveSeconds: 12
    });

    // 专注不足 1 秒手动结束：不写记录
    const immediateStart = secondSessionStart + MINUTE;
    nowMs = immediateStart;
    await runAction(() => result.current.start());
    nowMs = immediateStart + 500;
    await runAction(() => result.current.end());
    expect(result.current.status).toBe('idle');
    expect((await harness.api.getTimerSnapshot()).records).toHaveLength(3);
  });
});

describe('计时控制器：设置与并发队列', () => {
  it('空闲时可切换模式/时长/科目；运行中锁定并报错，结束后恢复可改', async () => {
    const { result } = await mountReady();
    await runAction(() => result.current.addSubject('数学'));
    await runAction(() => result.current.addSubject('英语'));
    const math = result.current.subjects[0]!;
    const english = result.current.subjects[1]!;

    await expectActionRejects(() => result.current.setMode('invalid' as TimerMode), '计时模式无效');
    expect(result.current.actionError).toBe('计时模式无效');
    await expectActionRejects(() => result.current.selectSubject('missing-id'), '科目不存在');
    expect(result.current.actionError).toBe('科目不存在');

    await runAction(() => result.current.selectSubject(english.id));
    expect(result.current.actionError).toBeNull();
    expect(result.current.selectedSubjectId).toBe(english.id);
    await runAction(() => result.current.setMode('pomodoro'));
    expect(result.current.mode).toBe('pomodoro');
    expect(result.current.phase).toBe('focus');
    expect(result.current.round).toBe(1);
    expect(result.current.displaySeconds).toBe(25 * 60);
    expect(result.current.displayClock).toBe('25:00');

    nowMs = BASE;
    await runAction(() => result.current.start());
    expect(result.current.status).toBe('running');
    expect(result.current.canChangeMode).toBe(false);
    expect(result.current.canStart).toBe(false);

    await expectActionRejects(() => result.current.setMode('countdown'), '计时进行中，无法切换模式');
    expect(result.current.actionError).toBe('计时进行中，无法切换模式');
    await expectActionRejects(() => result.current.setCountdownMinutes(10), '计时进行中，无法修改时长设置');
    expect(result.current.actionError).toBe('计时进行中，无法修改时长设置');
    await expectActionRejects(() => result.current.setPomodoroConfig(10, 2), '计时进行中，无法修改时长设置');
    expect(result.current.actionError).toBe('计时进行中，无法修改时长设置');
    await expectActionRejects(() => result.current.selectSubject(math.id), '计时进行中，无法更换科目');
    expect(result.current.actionError).toBe('计时进行中，无法更换科目');

    const locked = await harness.api.getTimerSnapshot();
    expect(locked.settings).toMatchObject({
      mode: 'pomodoro',
      countdownMinutes: 25,
      pomodoroFocusMinutes: 25,
      pomodoroRestMinutes: 5,
      selectedSubjectId: english.id
    });
    expect(locked.activeSession?.mode).toBe('pomodoro');

    await runAction(() => result.current.end());
    expect(result.current.status).toBe('idle');
    expect(result.current.actionError).toBeNull();
    expect(result.current.canChangeMode).toBe(true);

    await runAction(() => result.current.setMode('countdown'));
    await runAction(() => result.current.setCountdownMinutes(10));
    await runAction(() => result.current.setPomodoroConfig(10, 2));
    await runAction(() => result.current.selectSubject(math.id));
    expect(result.current.mode).toBe('countdown');
    expect(result.current.phase).toBeNull();
    expect(result.current.round).toBe(0);
    expect(result.current.displaySeconds).toBe(10 * 60);
    expect(result.current.displayClock).toBe('10:00');
    expect(result.current.selectedSubjectId).toBe(math.id);
    expect((await harness.api.getTimerSnapshot()).settings).toMatchObject({
      mode: 'countdown',
      countdownMinutes: 10,
      pomodoroFocusMinutes: 10,
      pomodoroRestMinutes: 2,
      selectedSubjectId: math.id
    });

    await runAction(() => result.current.selectSubject(null));
    expect(result.current.selectedSubjectId).toBeNull();
    expect(result.current.canStart).toBe(false);
    expect((await harness.api.getTimerSnapshot()).settings.selectedSubjectId).toBeNull();
  });

  it('删除正在计时科目的请求被拒绝且不写入 actionError；删除其它科目可用', async () => {
    const { result } = await mountReady();
    await runAction(() => result.current.addSubject('数学'));
    await runAction(() => result.current.addSubject('英语'));
    const math = result.current.subjects[0]!;
    const english = result.current.subjects[1]!;
    await runAction(() => result.current.selectSubject(math.id));
    nowMs = BASE;
    await runAction(() => result.current.start());
    expect(result.current.status).toBe('running');
    expect(result.current.actionError).toBeNull();

    await expectActionRejects(() => result.current.deleteSubject(math.id), '该科目正在计时中，无法删除');
    expect(result.current.actionError).toBeNull();
    expect(result.current.subjects.map((subject) => subject.name)).toEqual(['数学', '英语']);

    await runAction(() => result.current.deleteSubject(english.id));
    expect(result.current.subjects.map((subject) => subject.name)).toEqual(['数学']);
    expect(result.current.selectedSubjectId).toBe(math.id);
    expect(result.current.activeSession?.subjectId).toBe(math.id);
    expect(result.current.actionError).toBeNull();

    nowMs = BASE + 30 * SECOND;
    await advanceTick();
    await runAction(() => result.current.end());
    expect(result.current.status).toBe('idle');
    expect(result.current.records).toHaveLength(1);
    expect(result.current.records[0]).toMatchObject({
      subjectId: math.id,
      subjectName: '数学',
      effectiveSeconds: 30
    });

    await runAction(() => result.current.deleteSubject(math.id));
    expect(result.current.subjects).toEqual([]);
    expect(result.current.selectedSubjectId).toBeNull();
    expect(result.current.records).toHaveLength(1);
  });

  it('快速并发发起的设置操作按调用顺序串行执行；单个失败不毒化队列', async () => {
    const { result } = await mountReady();
    await runAction(() => result.current.addSubject('数学'));

    await act(async () => {
      const first = result.current.setMode('countdown');
      const second = result.current.setCountdownMinutes(7);
      const third = result.current.setPomodoroConfig(12, 3);
      await Promise.all([first, second, third]);
    });
    expect(result.current.settings).toMatchObject({
      mode: 'countdown',
      countdownMinutes: 7,
      pomodoroFocusMinutes: 12,
      pomodoroRestMinutes: 3
    });
    expect((await harness.api.getTimerSnapshot()).settings).toMatchObject({
      mode: 'countdown',
      countdownMinutes: 7,
      pomodoroFocusMinutes: 12,
      pomodoroRestMinutes: 3
    });

    let failedMessage = '';
    await act(async () => {
      const failing = result.current.setCountdownMinutes(0).catch((error: unknown) => {
        failedMessage = error instanceof Error ? error.message : String(error);
      });
      const succeeding = result.current.setCountdownMinutes(9);
      await Promise.all([failing, succeeding]);
    });
    expect(failedMessage).toContain('倒计时时长必须在 1–600 分钟之间');
    expect(result.current.settings.countdownMinutes).toBe(9);
    expect(result.current.actionError).toBeNull();
    expect((await harness.api.getTimerSnapshot()).settings.countdownMinutes).toBe(9);
  });
});

describe('计时控制器：重载恢复（不自动补写）', () => {
  it('重载时运行中的倒计时恢复为暂停在最后保存时刻，不自动继续、不补写', async () => {
    const first = await mountReady();
    await runAction(() => first.result.current.addSubject('数学'));
    await runAction(() => first.result.current.setMode('countdown'));
    await runAction(() => first.result.current.setCountdownMinutes(1));
    const t0 = BASE;
    nowMs = t0;
    await runAction(() => first.result.current.start());
    expect(first.result.current.status).toBe('running');
    expect(first.result.current.displaySeconds).toBe(60);

    await settle();
    unmountView(first);
    await settle();

    chimeCalls = 0;
    nowMs = t0 + 20 * SECOND;
    const second = await mountReady();
    const controller = second.result.current;
    expect(controller.ready).toBe(true);
    expect(controller.status).toBe('paused');
    expect(controller.mode).toBe('countdown');
    expect(controller.activeSession).toMatchObject({
      status: 'paused',
      runAnchorMs: null,
      accumulatedMs: 0,
      startedAt: iso(t0)
    });
    expect(controller.displaySeconds).toBe(60);
    expect(controller.displayClock).toBe('01:00');
    expect(controller.records).toEqual([]);
    expect(controller.notice).toBeNull();
    expect(chimeCalls).toBe(0);
    expect(vi.getTimerCount()).toBe(0);

    const persisted = await harness.api.getTimerSnapshot();
    expect(persisted.activeSession).toMatchObject({ status: 'paused', runAnchorMs: null, accumulatedMs: 0 });
    expect(persisted.records).toEqual([]);

    // 只有用户手动继续后才重新开始计时（剩余完整 60s）
    await runAction(() => controller.resume());
    expect(second.result.current.status).toBe('running');
    expect(second.result.current.activeSession?.runAnchorMs).toBe(t0 + 20 * SECOND);
    nowMs = t0 + 80 * SECOND;
    await advanceTick();
    expect(second.result.current.status).toBe('idle');
    expect(second.result.current.records).toHaveLength(1);
    expect(second.result.current.records[0]).toMatchObject({
      mode: 'countdown',
      startedAt: iso(t0),
      endedAt: iso(t0 + 80 * SECOND),
      effectiveSeconds: 60
    });
    expect(chimeCalls).toBe(1);
    expect(second.result.current.notice?.kind).toBe('countdown-finished');
  });

  it('重载时倒计时已在关闭期间过期：不补写/不提示/不响铃，暂停保留最后进度的剩余时长', async () => {
    const first = await mountReady();
    await runAction(() => first.result.current.addSubject('数学'));
    await runAction(() => first.result.current.setMode('countdown'));
    await runAction(() => first.result.current.setCountdownMinutes(1));
    const t0 = BASE;
    nowMs = t0;
    await runAction(() => first.result.current.start());

    // 运行到 20s 时心跳把最后活跃时间落盘（此时剩余 40s，尚未到点）
    nowMs = t0 + 20 * SECOND;
    await advanceTick();
    const beforeUnmount = await harness.api.getTimerSnapshot();
    expect(beforeUnmount.activeSession).toMatchObject({
      status: 'running',
      lastActiveAtMs: t0 + 20 * SECOND
    });
    expect(beforeUnmount.records).toEqual([]);
    await settle();
    unmountView(first);
    await settle();

    chimeCalls = 0;
    nowMs = t0 + 90 * SECOND; // 已远超 1 分钟截止时刻
    const second = await mountReady();
    const controller = second.result.current;
    expect(controller.status).toBe('paused');
    expect(controller.activeSession).toMatchObject({
      status: 'paused',
      runAnchorMs: null,
      accumulatedMs: 20_000
    });
    expect(controller.displaySeconds).toBe(40);
    expect(controller.displayClock).toBe('00:40');
    expect(controller.records).toEqual([]);
    expect(controller.notice).toBeNull();
    expect(chimeCalls).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
    const persisted = await harness.api.getTimerSnapshot();
    expect(persisted.activeSession).toMatchObject({
      status: 'paused',
      runAnchorMs: null,
      accumulatedMs: 20_000
    });
    expect(persisted.records).toEqual([]);
  });

  it('重载时番茄钟已跨过多阶段：不轮转/不补写，暂停在原阶段与最后进度', async () => {
    const first = await mountReady();
    await runAction(() => first.result.current.addSubject('数学'));
    await runAction(() => first.result.current.setPomodoroConfig(1, 1));
    await runAction(() => first.result.current.setMode('pomodoro'));
    const t0 = BASE;
    nowMs = t0;
    await runAction(() => first.result.current.start());
    expect(first.result.current.phase).toBe('focus');
    expect(first.result.current.round).toBe(1);

    // 专注 20s 时心跳落盘
    nowMs = t0 + 20 * SECOND;
    await advanceTick();
    await settle();
    unmountView(first);
    await settle();

    chimeCalls = 0;
    // 150s 时本应完成 专注1(60s)、休息1(120s) 并处于第 2 轮专注中段
    nowMs = t0 + 150 * SECOND;
    const second = await mountReady();
    const controller = second.result.current;
    expect(controller.status).toBe('paused');
    expect(controller.phase).toBe('focus');
    expect(controller.round).toBe(1);
    expect(controller.activeSession).toMatchObject({
      status: 'paused',
      phase: 'focus',
      round: 1,
      runAnchorMs: null,
      accumulatedMs: 20_000,
      phaseStartedAt: iso(t0)
    });
    expect(controller.displaySeconds).toBe(40);
    expect(controller.records).toEqual([]);
    expect(controller.notice).toBeNull();
    expect(chimeCalls).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
    const persisted = await harness.api.getTimerSnapshot();
    expect(persisted.activeSession).toMatchObject({
      status: 'paused',
      phase: 'focus',
      round: 1,
      accumulatedMs: 20_000
    });
    expect(persisted.records).toEqual([]);
  });

  it('StrictMode 双调用挂载效果下，恢复暂停会话只持久化一次且不补写/不响铃', async () => {
    const first = await mountReady();
    await runAction(() => first.result.current.addSubject('数学'));
    await runAction(() => first.result.current.setMode('countdown'));
    await runAction(() => first.result.current.setCountdownMinutes(1));
    const t0 = BASE;
    nowMs = t0;
    await runAction(() => first.result.current.start());
    await settle();
    unmountView(first);
    await settle();

    chimeCalls = 0;
    nowMs = t0 + 120 * SECOND;
    const saveTimerSession = vi.fn((input: Parameters<WorkbenchApi['saveTimerSession']>[0]) =>
      harness.api.saveTimerSession(input)
    );
    const strictApi: WorkbenchApi = { ...harness.api, saveTimerSession };
    const strict = await mountReady(strictApi, { strict: true });
    const controller = strict.result.current;
    expect(controller.status).toBe('paused');
    expect(controller.activeSession).toMatchObject({ status: 'paused', runAnchorMs: null, accumulatedMs: 0 });
    expect(controller.records).toEqual([]);
    expect(controller.notice).toBeNull();
    expect(chimeCalls).toBe(0);
    expect(noticeSequence).toBe(0);
    expect(saveTimerSession).toHaveBeenCalledTimes(1);
    expect((await harness.api.getTimerSnapshot()).activeSession).toMatchObject({ status: 'paused' });
    expect((await harness.api.getTimerSnapshot()).records).toEqual([]);
  });

  it('加载到后端返回的原始 running 会话：按 lastActiveAtMs 恢复为 paused 并持久化', async () => {
    const added = await harness.api.addSubject({ name: '数学' });
    const subject = added.subjects[0]!;
    const settingsSnapshot = await harness.api.updateTimerSettings({
      mode: 'countdown',
      countdownMinutes: 1,
      selectedSubjectId: subject.id
    });
    const t0 = BASE;
    const baseSession = createTimerSession({
      mode: 'countdown',
      subject,
      settings: settingsSnapshot.settings,
      nowMs: t0
    });
    const running = { ...baseSession, lastActiveAtMs: t0 + 12 * SECOND };
    const getTimerSnapshot = vi.fn(async () => ({
      ...(await harness.api.getTimerSnapshot()),
      activeSession: running
    }));
    const api: WorkbenchApi = { ...harness.api, getTimerSnapshot };

    chimeCalls = 0;
    nowMs = t0 + 90 * SECOND;
    const { result } = await mountReady(api);
    expect(result.current.ready).toBe(true);
    expect(result.current.status).toBe('paused');
    expect(result.current.activeSession).toMatchObject({
      status: 'paused',
      runAnchorMs: null,
      accumulatedMs: 12_000,
      lastActiveAtMs: t0 + 12 * SECOND
    });
    expect(result.current.displaySeconds).toBe(48);
    expect(result.current.displayClock).toBe('00:48');
    expect(result.current.records).toEqual([]);
    expect(result.current.notice).toBeNull();
    expect(chimeCalls).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
    expect(getTimerSnapshot).toHaveBeenCalled();

    const persisted = await harness.api.getTimerSnapshot();
    expect(persisted.activeSession).toMatchObject({
      status: 'paused',
      runAnchorMs: null,
      accumulatedMs: 12_000
    });
    expect(persisted.records).toEqual([]);
  });

  it('加载恢复为 paused 后落盘失败：仍以暂停态展示并提示保存失败，不自动补写', async () => {
    const added = await harness.api.addSubject({ name: '数学' });
    const subject = added.subjects[0]!;
    const settingsSnapshot = await harness.api.updateTimerSettings({
      mode: 'countdown',
      countdownMinutes: 1,
      selectedSubjectId: subject.id
    });
    const t0 = BASE;
    const baseSession = createTimerSession({
      mode: 'countdown',
      subject,
      settings: settingsSnapshot.settings,
      nowMs: t0
    });
    const running = { ...baseSession, lastActiveAtMs: t0 + 12 * SECOND };
    const getTimerSnapshot = vi.fn(async () => ({
      ...(await harness.api.getTimerSnapshot()),
      activeSession: running
    }));
    const saveTimerSession = vi.fn(async () => {
      throw new Error('磁盘写入失败');
    });
    const api: WorkbenchApi = { ...harness.api, getTimerSnapshot, saveTimerSession };

    chimeCalls = 0;
    nowMs = t0 + 90 * SECOND;
    const { result } = await mountReady(api);
    expect(result.current.ready).toBe(true);
    expect(result.current.actionError).toBe('磁盘写入失败');
    expect(result.current.status).toBe('paused');
    expect(result.current.activeSession).toMatchObject({
      status: 'paused',
      runAnchorMs: null,
      accumulatedMs: 12_000,
      lastActiveAtMs: t0 + 12 * SECOND
    });
    expect(result.current.displaySeconds).toBe(48);
    expect(result.current.records).toEqual([]);
    expect(result.current.notice).toBeNull();
    expect(chimeCalls).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
    expect(saveTimerSession).toHaveBeenCalledTimes(1);
  });

  it('运行中心跳定期持久化最后活跃时间；异常退出重开后恢复为暂停且只计到心跳时刻、不补写', async () => {
    const first = await mountReady();
    await runAction(() => first.result.current.addSubject('数学'));
    const t0 = BASE;
    nowMs = t0;
    await runAction(() => first.result.current.start());
    expect(first.result.current.status).toBe('running');
    expect(TIMER_HEARTBEAT_INTERVAL_MS).toBe(15_000);

    // 16s 时 tick：超过心跳间隔，持久化 lastActiveAtMs；不产生记录/提示/响铃
    nowMs = t0 + TIMER_HEARTBEAT_INTERVAL_MS + SECOND;
    await advanceTick();
    const afterHeartbeat = await harness.api.getTimerSnapshot();
    expect(afterHeartbeat.activeSession).toMatchObject({
      status: 'running',
      runAnchorMs: t0,
      accumulatedMs: 0,
      lastActiveAtMs: t0 + 16 * SECOND
    });
    expect(afterHeartbeat.records).toEqual([]);
    expect(first.result.current.notice).toBeNull();
    expect(chimeCalls).toBe(0);

    await settle();
    unmountView(first);
    await settle();

    // 模拟异常退出后的重开：磁盘存储重新载入（不触发任何补写）
    await harness.restart();
    nowMs = t0 + 10 * MINUTE;
    const second = await mountReady();
    const controller = second.result.current;
    expect(controller.status).toBe('paused');
    expect(controller.activeSession).toMatchObject({
      status: 'paused',
      runAnchorMs: null,
      accumulatedMs: 16_000
    });
    expect(controller.displaySeconds).toBe(16);
    expect(controller.displayClock).toBe('00:16');
    expect(controller.records).toEqual([]);
    expect(controller.notice).toBeNull();
    expect(chimeCalls).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
    const persisted = await harness.api.getTimerSnapshot();
    expect(persisted.activeSession).toMatchObject({
      status: 'paused',
      runAnchorMs: null,
      accumulatedMs: 16_000
    });
    expect(persisted.records).toEqual([]);
  });

  it('默认 id 生成器（rec_/notice_ 前缀）与默认响铃在 jsdom 下不抛错', async () => {
    const { result } = await mountReady(harness.api, { defaults: true });
    await runAction(() => result.current.addSubject('数学'));
    await runAction(() => result.current.setMode('countdown'));
    await runAction(() => result.current.setCountdownMinutes(1));
    const t0 = BASE;
    nowMs = t0;
    await runAction(() => result.current.start());
    nowMs = t0 + 60 * SECOND;
    await advanceTick();

    expect(result.current.status).toBe('idle');
    expect(result.current.notice?.kind).toBe('countdown-finished');
    expect(result.current.notice?.id.startsWith('notice_')).toBe(true);
    expect(result.current.records[0]?.id.startsWith('rec_')).toBe(true);
    expect(result.current.records[0]?.id.length).toBeGreaterThan(10);
  });

  it('响铃抛错不影响提示与记录落盘', async () => {
    chimeShouldThrow = true;
    const { result } = await mountReady();
    await runAction(() => result.current.addSubject('数学'));
    await runAction(() => result.current.setMode('countdown'));
    await runAction(() => result.current.setCountdownMinutes(1));
    const t0 = BASE;
    nowMs = t0;
    await runAction(() => result.current.start());
    nowMs = t0 + 60 * SECOND;
    await advanceTick();

    expect(chimeCalls).toBe(1);
    expect(result.current.notice?.kind).toBe('countdown-finished');
    expect(result.current.status).toBe('idle');
    expect((await harness.api.getTimerSnapshot()).records).toHaveLength(1);
  });
});

describe('计时控制器：暂停与到点边界竞态', () => {
  it('倒计时刚到点（未 tick）时点暂停：按自然完成提交记录、提示并响铃，不留 00:00 暂停会话', async () => {
    const { result } = await mountReady();
    await runAction(() => result.current.addSubject('数学'));
    const subjectId = result.current.selectedSubjectId!;
    await runAction(() => result.current.setMode('countdown'));
    await runAction(() => result.current.setCountdownMinutes(1));
    const t0 = BASE;
    nowMs = t0;
    await runAction(() => result.current.start());

    // 不触发 tick，直接把时钟拨到精确边界并点暂停
    nowMs = t0 + 60 * SECOND;
    await runAction(() => result.current.pause());

    expect(result.current.status).toBe('idle');
    expect(result.current.activeSession).toBeNull();
    expect(result.current.actionError).toBeNull();
    expect(result.current.displayClock).toBe('01:00');
    expect(result.current.notice).toEqual({
      id: 'notice_1',
      kind: 'countdown-finished',
      title: '倒计时结束',
      message: '本次倒计时结束，已记录学习时长。'
    });
    expect(chimeCalls).toBe(1);
    expect(result.current.records).toHaveLength(1);
    expect(result.current.records[0]).toEqual({
      id: 'rec_1',
      subjectId,
      subjectName: '数学',
      mode: 'countdown',
      startedAt: iso(t0),
      endedAt: iso(t0 + 60 * SECOND),
      effectiveSeconds: 60,
      date: toLocalDateKey(t0)
    });
    expect(vi.getTimerCount()).toBe(0);
    const persisted = await harness.api.getTimerSnapshot();
    expect(persisted.activeSession).toBeNull();
    expect(persisted.records).toHaveLength(1);
    expect(persisted.records[0]).toMatchObject({
      mode: 'countdown',
      effectiveSeconds: 60,
      endedAt: iso(t0 + 60 * SECOND)
    });
  });

  it('倒计时超过边界 50ms 后点暂停：同样按完成处理，结束时刻取精确边界', async () => {
    const { result } = await mountReady();
    await runAction(() => result.current.addSubject('数学'));
    await runAction(() => result.current.setMode('countdown'));
    await runAction(() => result.current.setCountdownMinutes(1));
    const t0 = BASE;
    nowMs = t0;
    await runAction(() => result.current.start());

    nowMs = t0 + 60_050;
    await runAction(() => result.current.pause());

    expect(result.current.status).toBe('idle');
    expect(result.current.activeSession).toBeNull();
    expect(result.current.actionError).toBeNull();
    expect(result.current.notice).toEqual({
      id: 'notice_1',
      kind: 'countdown-finished',
      title: '倒计时结束',
      message: '本次倒计时结束，已记录学习时长。'
    });
    expect(chimeCalls).toBe(1);
    expect(result.current.records).toHaveLength(1);
    expect(result.current.records[0]).toMatchObject({
      mode: 'countdown',
      startedAt: iso(t0),
      endedAt: iso(t0 + 60 * SECOND),
      effectiveSeconds: 60
    });
    const persisted = await harness.api.getTimerSnapshot();
    expect(persisted.activeSession).toBeNull();
    expect(persisted.records).toHaveLength(1);
  });

  it('番茄钟专注刚到点（未 tick）时点暂停：提交专注记录、暂停在休息阶段并提示响铃', async () => {
    const { result } = await mountReady();
    await runAction(() => result.current.addSubject('数学'));
    const subjectId = result.current.selectedSubjectId!;
    await runAction(() => result.current.setPomodoroConfig(1, 1));
    await runAction(() => result.current.setMode('pomodoro'));
    const t0 = BASE;
    nowMs = t0;
    await runAction(() => result.current.start());

    nowMs = t0 + 60 * SECOND;
    await runAction(() => result.current.pause());

    expect(result.current.status).toBe('paused');
    expect(result.current.phase).toBe('rest');
    expect(result.current.round).toBe(1);
    expect(result.current.activeSession).toMatchObject({
      status: 'paused',
      phase: 'rest',
      round: 1,
      runAnchorMs: null,
      accumulatedMs: 0,
      phaseStartedAt: iso(t0 + 60 * SECOND),
      lastActiveAtMs: t0 + 60 * SECOND
    });
    expect(result.current.displaySeconds).toBe(60);
    expect(result.current.notice).toEqual({
      id: 'notice_1',
      kind: 'pomodoro-focus-finished',
      title: '专注结束',
      message: '专注完成，休息 1 分钟。'
    });
    expect(chimeCalls).toBe(1);
    expect(result.current.records).toHaveLength(1);
    expect(result.current.records[0]).toEqual({
      id: 'rec_1',
      subjectId,
      subjectName: '数学',
      mode: 'pomodoro',
      startedAt: iso(t0),
      endedAt: iso(t0 + 60 * SECOND),
      effectiveSeconds: 60,
      date: toLocalDateKey(t0)
    });
    expect(vi.getTimerCount()).toBe(0);
    const persisted = await harness.api.getTimerSnapshot();
    expect(persisted.activeSession).toMatchObject({
      status: 'paused',
      phase: 'rest',
      round: 1,
      accumulatedMs: 0,
      runAnchorMs: null
    });
    expect(persisted.records).toHaveLength(1);
  });

  it('番茄钟休息到点（未 tick）时点暂停：不写休息记录、暂停在第 2 轮专注并提示休息结束', async () => {
    const { result } = await mountReady();
    await runAction(() => result.current.addSubject('数学'));
    await runAction(() => result.current.setPomodoroConfig(1, 1));
    await runAction(() => result.current.setMode('pomodoro'));
    const t0 = BASE;
    nowMs = t0;
    await runAction(() => result.current.start());

    // 先正常让专注到点进入休息
    nowMs = t0 + 60 * SECOND;
    await advanceTick();
    expect(result.current.phase).toBe('rest');
    expect(result.current.status).toBe('running');
    expect(result.current.records).toHaveLength(1);
    act(() => {
      result.current.dismissNotice();
    });
    chimeCalls = 0;

    // 休息已在 t0+120s 到点但尚未 tick：点暂停应按推进后的专注第 2 轮暂停并提示
    nowMs = t0 + 120 * SECOND;
    await runAction(() => result.current.pause());

    expect(result.current.status).toBe('paused');
    expect(result.current.phase).toBe('focus');
    expect(result.current.round).toBe(2);
    expect(result.current.activeSession).toMatchObject({
      status: 'paused',
      phase: 'focus',
      round: 2,
      runAnchorMs: null,
      accumulatedMs: 0,
      phaseStartedAt: iso(t0 + 120 * SECOND),
      lastActiveAtMs: t0 + 120 * SECOND
    });
    expect(result.current.displaySeconds).toBe(60);
    expect(result.current.notice).toEqual({
      id: 'notice_2',
      kind: 'pomodoro-rest-finished',
      title: '休息结束',
      message: '休息结束，开始第 2 轮专注。'
    });
    expect(chimeCalls).toBe(1);
    expect(result.current.records).toHaveLength(1);
    expect(vi.getTimerCount()).toBe(0);
    const persisted = await harness.api.getTimerSnapshot();
    expect(persisted.activeSession).toMatchObject({
      status: 'paused',
      phase: 'focus',
      round: 2,
      accumulatedMs: 0,
      runAnchorMs: null
    });
    expect(persisted.records).toHaveLength(1);
  });
  it('番茄钟跨越多阶段大跳跃：一次 tick 合并为一条提示与一次响铃，记录按阶段保留', async () => {
    const { result } = await mountReady();
    await runAction(() => result.current.setPomodoroConfig(1, 1));
    await runAction(() => result.current.setMode('pomodoro'));
    await runAction(() => result.current.addSubject('数学'));
    const t0 = BASE;
    nowMs = t0;
    await runAction(() => result.current.start());
    noticeSequence = 0;
    chimeCalls = 0;

    // 5 个阶段连续到期（专注/休息/专注/休息/专注），未分段 tick：只合并提示一次、响铃一次。
    nowMs = t0 + 310 * SECOND;
    await advanceTick();

    expect(result.current.activeSession).toMatchObject({ status: 'running', phase: 'rest', round: 3 });
    expect(result.current.records).toHaveLength(3);
    expect(noticeSequence).toBe(1);
    expect(chimeCalls).toBe(1);
    expect(result.current.notice).toEqual({
      id: 'notice_1',
      kind: 'pomodoro-focus-finished',
      title: '专注结束',
      message: '专注完成，休息 1 分钟。'
    });
    const persisted = await harness.api.getTimerSnapshot();
    expect(persisted.records).toHaveLength(3);
    expect(persisted.records.every((record) => record.effectiveSeconds === 60)).toBe(true);
  });
});

describe('计时控制器：关闭握手', () => {
  it('收到关窗请求：运行中的正计时按退出时刻暂停落盘并确认；重开不补算关闭期间', async () => {
    const close = createCloseAwareApi();
    const first = await mountReady(close.api);
    await runAction(() => first.result.current.addSubject('数学'));
    const subjectId = first.result.current.selectedSubjectId!;
    const t0 = BASE;
    nowMs = t0;
    await runAction(() => first.result.current.start());
    expect(first.result.current.status).toBe('running');

    nowMs = t0 + 5 * SECOND;
    await advanceTick();
    expect(first.result.current.displaySeconds).toBe(5);
    expect(close.confirmAppClose).not.toHaveBeenCalled();

    nowMs = t0 + 7 * SECOND;
    await act(async () => {
      close.requestClose();
      await flushRounds(TICK_FLUSH_ROUNDS);
    });
    await waitForState(() => close.confirmAppClose.mock.calls.length === 1, '关窗握手未确认');
    await settle();
    expect(close.confirmAppClose).toHaveBeenCalledTimes(1);
    expect(first.result.current.status).toBe('paused');
    expect(first.result.current.activeSession).toMatchObject({
      status: 'paused',
      runAnchorMs: null,
      accumulatedMs: 7_000,
      lastActiveAtMs: t0 + 7 * SECOND
    });
    expect(first.result.current.displaySeconds).toBe(7);
    expect(first.result.current.displayClock).toBe('00:07');
    expect(first.result.current.records).toEqual([]);
    expect(first.result.current.notice).toBeNull();
    expect(chimeCalls).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
    const persisted = await harness.api.getTimerSnapshot();
    expect(persisted.activeSession).toMatchObject({
      subjectId,
      status: 'paused',
      runAnchorMs: null,
      accumulatedMs: 7_000
    });
    expect(persisted.records).toEqual([]);

    unmountView(first);
    await settle();
    chimeCalls = 0;
    nowMs = t0 + 7 * SECOND + 10 * MINUTE;
    const second = await mountReady(close.api);
    const controller = second.result.current;
    expect(controller.status).toBe('paused');
    expect(controller.activeSession).toMatchObject({
      status: 'paused',
      runAnchorMs: null,
      accumulatedMs: 7_000
    });
    expect(controller.displaySeconds).toBe(7);
    expect(controller.records).toEqual([]);
    expect(controller.notice).toBeNull();
    expect(chimeCalls).toBe(0);
    expect(close.confirmAppClose).toHaveBeenCalledTimes(1);
    const persistedAfterReopen = await harness.api.getTimerSnapshot();
    expect(persistedAfterReopen.activeSession).toMatchObject({ status: 'paused', accumulatedMs: 7_000 });
    expect(persistedAfterReopen.records).toEqual([]);
  });

  it('空闲时收到关窗请求：不写盘并立即确认关闭', async () => {
    const saveTimerSession = vi.fn((input: Parameters<WorkbenchApi['saveTimerSession']>[0]) =>
      harness.api.saveTimerSession(input)
    );
    const commitTimerRecords = vi.fn((input: Parameters<WorkbenchApi['commitTimerRecords']>[0]) =>
      harness.api.commitTimerRecords(input)
    );
    const close = createCloseAwareApi(harness.api, { saveTimerSession, commitTimerRecords });
    const view = await mountReady(close.api);
    await act(async () => {
      close.requestClose();
      await flushRounds();
    });
    await waitForState(() => close.confirmAppClose.mock.calls.length === 1, '空闲关窗未确认');
    expect(close.confirmAppClose).toHaveBeenCalledTimes(1);
    expect(saveTimerSession).not.toHaveBeenCalled();
    expect(commitTimerRecords).not.toHaveBeenCalled();
    expect(view.result.current.status).toBe('idle');
    expect((await harness.api.getTimerSnapshot()).activeSession).toBeNull();
  });

  it('已暂停时收到关窗请求：不重复写盘，仍确认关闭', async () => {
    const saveTimerSession = vi.fn((input: Parameters<WorkbenchApi['saveTimerSession']>[0]) =>
      harness.api.saveTimerSession(input)
    );
    const commitTimerRecords = vi.fn((input: Parameters<WorkbenchApi['commitTimerRecords']>[0]) =>
      harness.api.commitTimerRecords(input)
    );
    const close = createCloseAwareApi(harness.api, { saveTimerSession, commitTimerRecords });
    const view = await mountReady(close.api);
    await runAction(() => view.result.current.addSubject('数学'));
    const t0 = BASE;
    nowMs = t0;
    await runAction(() => view.result.current.start());
    nowMs = t0 + 5 * SECOND;
    await runAction(() => view.result.current.pause());
    expect(view.result.current.status).toBe('paused');
    saveTimerSession.mockClear();
    commitTimerRecords.mockClear();

    await act(async () => {
      close.requestClose();
      await flushRounds();
    });
    await waitForState(() => close.confirmAppClose.mock.calls.length === 1, '暂停状态关窗未确认');
    expect(close.confirmAppClose).toHaveBeenCalledTimes(1);
    expect(saveTimerSession).not.toHaveBeenCalled();
    expect(commitTimerRecords).not.toHaveBeenCalled();
    expect(view.result.current.status).toBe('paused');
    expect(view.result.current.activeSession?.accumulatedMs).toBe(5_000);
    expect((await harness.api.getTimerSnapshot()).activeSession).toMatchObject({
      status: 'paused',
      accumulatedMs: 5_000
    });
  });

  it('倒计时已过截止时刻时收到关窗请求：按完成处理（记录、提示、响铃）并确认关闭', async () => {
    const close = createCloseAwareApi();
    const view = await mountReady(close.api);
    await runAction(() => view.result.current.addSubject('数学'));
    const subjectId = view.result.current.selectedSubjectId!;
    await runAction(() => view.result.current.setMode('countdown'));
    await runAction(() => view.result.current.setCountdownMinutes(1));
    const t0 = BASE;
    nowMs = t0;
    await runAction(() => view.result.current.start());
    expect(view.result.current.status).toBe('running');

    nowMs = t0 + 90 * SECOND;
    await act(async () => {
      close.requestClose();
      await flushRounds(TICK_FLUSH_ROUNDS);
    });
    await waitForState(() => close.confirmAppClose.mock.calls.length === 1, '倒计时关窗未确认');
    await settle();
    const controller = view.result.current;
    expect(controller.status).toBe('idle');
    expect(controller.activeSession).toBeNull();
    expect(controller.notice).toEqual({
      id: 'notice_1',
      kind: 'countdown-finished',
      title: '倒计时结束',
      message: '本次倒计时结束，已记录学习时长。'
    });
    expect(chimeCalls).toBe(1);
    expect(controller.records).toHaveLength(1);
    expect(controller.records[0]).toEqual({
      id: 'rec_1',
      subjectId,
      subjectName: '数学',
      mode: 'countdown',
      startedAt: iso(t0),
      endedAt: iso(t0 + 60 * SECOND),
      effectiveSeconds: 60,
      date: toLocalDateKey(t0)
    });
    expect(controller.actionError).toBeNull();
    expect(vi.getTimerCount()).toBe(0);
    const persisted = await harness.api.getTimerSnapshot();
    expect(persisted.activeSession).toBeNull();
    expect(persisted.records).toHaveLength(1);
  });

  it('番茄钟专注阶段在退出前已到点：提交专注记录、暂停在休息阶段并提示响铃后确认关闭', async () => {
    const close = createCloseAwareApi();
    const view = await mountReady(close.api);
    await runAction(() => view.result.current.addSubject('数学'));
    await runAction(() => view.result.current.setPomodoroConfig(1, 1));
    await runAction(() => view.result.current.setMode('pomodoro'));
    const t0 = BASE;
    nowMs = t0;
    await runAction(() => view.result.current.start());
    expect(view.result.current.status).toBe('running');

    nowMs = t0 + 70 * SECOND;
    await act(async () => {
      close.requestClose();
      await flushRounds(TICK_FLUSH_ROUNDS);
    });
    await waitForState(() => close.confirmAppClose.mock.calls.length === 1, '番茄钟关窗未确认');
    await settle();
    const controller = view.result.current;
    expect(controller.status).toBe('paused');
    expect(controller.phase).toBe('rest');
    expect(controller.round).toBe(1);
    expect(controller.activeSession).toMatchObject({
      status: 'paused',
      phase: 'rest',
      round: 1,
      runAnchorMs: null,
      accumulatedMs: 10_000,
      phaseStartedAt: iso(t0 + 60 * SECOND),
      lastActiveAtMs: t0 + 70 * SECOND
    });
    expect(controller.displaySeconds).toBe(50);
    expect(controller.notice).toEqual({
      id: 'notice_1',
      kind: 'pomodoro-focus-finished',
      title: '专注结束',
      message: '专注完成，休息 1 分钟。'
    });
    expect(chimeCalls).toBe(1);
    expect(controller.records).toHaveLength(1);
    expect(controller.records[0]).toMatchObject({
      mode: 'pomodoro',
      startedAt: iso(t0),
      endedAt: iso(t0 + 60 * SECOND),
      effectiveSeconds: 60
    });
    const persisted = await harness.api.getTimerSnapshot();
    expect(persisted.activeSession).toMatchObject({
      status: 'paused',
      phase: 'rest',
      accumulatedMs: 10_000
    });
    expect(persisted.records).toHaveLength(1);
  });

  it('关窗暂停落盘失败：不得确认关闭并设置 actionError，交由主进程超时兜底；后续 tick 不再写盘', async () => {
    let shouldFail = false;
    const saveTimerSession = vi.fn(async (input: Parameters<WorkbenchApi['saveTimerSession']>[0]) => {
      if (shouldFail) {
        throw new Error('磁盘写入失败');
      }
      return harness.api.saveTimerSession(input);
    });
    const close = createCloseAwareApi(harness.api, { saveTimerSession });
    const view = await mountReady(close.api);
    await runAction(() => view.result.current.addSubject('数学'));
    const t0 = BASE;
    nowMs = t0;
    await runAction(() => view.result.current.start());
    saveTimerSession.mockClear();
    shouldFail = true;

    nowMs = t0 + 7 * SECOND;
    await act(async () => {
      close.requestClose();
      await flushRounds();
    });
    await waitForState(
      () => view.result.current.actionError === '磁盘写入失败',
      '落盘失败后未设置 actionError'
    );
    await settle(2);
    expect(close.confirmAppClose).not.toHaveBeenCalled();
    expect(saveTimerSession).toHaveBeenCalledTimes(1);
    // 关窗流程已置 closing：后续 tick 不再推进/写盘；存储仍残留 running，等主进程 1.5s 超时兜底暂停。
    await advanceTick(2);
    expect(saveTimerSession).toHaveBeenCalledTimes(1);
    const persisted = await harness.api.getTimerSnapshot();
    expect(persisted.activeSession).toMatchObject({ status: 'running' });
  });

  it('卸载时取消关窗事件订阅', async () => {
    const close = createCloseAwareApi();
    const view = await mountReady(close.api);
    expect(close.onAppCloseRequest).toHaveBeenCalledTimes(1);
    expect(close.listeners.size).toBe(1);
    expect(close.getUnsubscribeCalls()).toBe(0);

    unmountView(view);
    await settle(2);
    expect(close.getUnsubscribeCalls()).toBe(1);
    expect(close.listeners.size).toBe(0);
    expect(close.confirmAppClose).not.toHaveBeenCalled();
  });
});

describe('计时控制器：错误处理', () => {
  it('加载失败设置 loadError 且未 ready；reload 清空错误并重新加载', async () => {
    const getTimerSnapshot = vi
      .fn<WorkbenchApi['getTimerSnapshot']>()
      .mockRejectedValueOnce(new Error('磁盘暂时不可用'))
      .mockImplementation(() => harness.api.getTimerSnapshot());
    const flakyApi: WorkbenchApi = { ...harness.api, getTimerSnapshot };
    const view = renderController(flakyApi);

    await waitForState(() => view.result.current.loadError !== null, '未出现加载错误');
    expect(view.result.current.ready).toBe(false);
    expect(view.result.current.loadError).toBe('磁盘暂时不可用');

    await act(async () => {
      await view.result.current.reload();
    });
    expect(view.result.current.ready).toBe(true);
    expect(view.result.current.loadError).toBeNull();
    expect(view.result.current.subjects).toEqual([]);
    expect(view.result.current.settings).toEqual(createDefaultTimerSettings());
    expect(getTimerSnapshot).toHaveBeenCalledTimes(2);
  });

  it('加载失败且错误无消息时使用中文兜底文案', async () => {
    const failingApi: WorkbenchApi = {
      ...harness.api,
      getTimerSnapshot: () => Promise.reject(new Error(''))
    };
    const view = renderController(failingApi);

    await waitForState(() => view.result.current.loadError !== null, '未出现加载错误');
    expect(view.result.current.loadError).toBe('计时数据加载失败');
    expect(view.result.current.ready).toBe(false);
  });

  it('tick 落盘失败设置 actionError 且队列保持健康，下次 tick 重试成功', async () => {
    const commitTimerRecords = vi
      .fn<WorkbenchApi['commitTimerRecords']>()
      .mockRejectedValueOnce(new Error('磁盘写入失败'))
      .mockImplementation((input) => harness.api.commitTimerRecords(input));
    const flakyApi: WorkbenchApi = { ...harness.api, commitTimerRecords };
    const { result } = await mountReady(flakyApi);
    await runAction(() => result.current.addSubject('数学'));
    await runAction(() => result.current.setMode('countdown'));
    await runAction(() => result.current.setCountdownMinutes(1));
    const t0 = BASE;
    nowMs = t0;
    await runAction(() => result.current.start());

    nowMs = t0 + 60 * SECOND;
    await advanceTick();
    expect(result.current.actionError).toBe('磁盘写入失败');
    expect(result.current.status).toBe('running');
    expect(result.current.notice).toBeNull();
    expect(chimeCalls).toBe(0);
    expect((await harness.api.getTimerSnapshot()).records).toHaveLength(0);

    // 队列未被毒化：再次 tick 重试成功
    await advanceTick();
    expect(result.current.status).toBe('idle');
    expect(result.current.notice?.kind).toBe('countdown-finished');
    expect(chimeCalls).toBe(1);
    expect((await harness.api.getTimerSnapshot()).records).toHaveLength(1);
    expect(commitTimerRecords).toHaveBeenCalledTimes(2);

    act(() => {
      result.current.clearActionError();
    });
    expect(result.current.actionError).toBeNull();
  });

  it('useTimerController 在 TimerProvider 外使用时抛出明确错误', () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      expect(() => renderHook(() => useTimerController())).toThrow(
        'useTimerController 必须在 TimerProvider 内使用'
      );
    } finally {
      consoleError.mockRestore();
    }
  });
});
