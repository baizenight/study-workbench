import { describe, expect, it } from 'vitest';
import {
  MAX_TODO_TITLE_LENGTH,
  TODO_DATA_VERSION,
  addDays,
  formatDateLabel,
  formatShortDate,
  isDateKey,
  normalizeTodoTitle,
  parseDateKey,
  summarizeTodoDay,
  todayKey,
  todosForDate,
  type DateKey,
  type TodoDayEntry,
  type TodoItem
} from '../../src/shared/todo';

function makeTodo(overrides: Partial<TodoItem> & Pick<TodoItem, 'id'>): TodoItem {
  const createdOn = overrides.createdOn ?? '2026-03-10';
  return {
    title: `待办 ${overrides.id}`,
    createdOn,
    createdAt: `${createdOn}T08:00:00`,
    completed: false,
    completedOn: null,
    completedAt: null,
    updatedAt: `${createdOn}T08:00:00`,
    ...overrides
  };
}

function completeOn(todo: TodoItem, date: DateKey): TodoItem {
  return {
    ...todo,
    completed: true,
    completedOn: date,
    completedAt: `${date}T12:00:00`,
    updatedAt: `${date}T12:00:00`
  };
}

function uncomplete(todo: TodoItem): TodoItem {
  return {
    ...todo,
    completed: false,
    completedOn: null,
    completedAt: null,
    updatedAt: '2026-03-12T09:00:00'
  };
}

function entryFor(entries: readonly TodoDayEntry[], id: string): TodoDayEntry {
  const entry = entries.find((candidate) => candidate.todo.id === id);
  if (!entry) {
    throw new Error(`未找到待办 ${id}`);
  }
  return entry;
}

describe('todosForDate 跨日顺延规则', () => {
  it('当天创建的未完成待办在当天可见且不带顺延标识', () => {
    const todo = makeTodo({ id: 'same-day-pending', createdOn: '2026-03-10' });

    const entries = todosForDate([todo], '2026-03-10');

    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      todo,
      completedOnDay: false,
      rolledOver: false,
      rolledOverFrom: null
    });
  });

  it('当天创建并当天完成的待办在当天显示已完成且不带顺延标识', () => {
    const todo = completeOn(makeTodo({ id: 'same-day-done', createdOn: '2026-03-10' }), '2026-03-10');

    const entries = todosForDate([todo], '2026-03-10');

    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      todo,
      completedOnDay: true,
      rolledOver: false,
      rolledOverFrom: null
    });
  });

  it('未完成待办在次日可见并保留创建日作为顺延来源', () => {
    const todo = makeTodo({ id: 'carry-next-day', createdOn: '2026-03-10' });

    const entries = todosForDate([todo], '2026-03-11');

    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      todo,
      completedOnDay: false,
      rolledOver: true,
      rolledOverFrom: '2026-03-10'
    });
  });

  it('连续多天（跨月）未完成时每个后续日期均可见并保留顺延标识', () => {
    const todo = makeTodo({ id: 'multi-day', createdOn: '2026-01-31' });
    const viewingDates = ['2026-02-01', '2026-02-02', '2026-02-03', '2026-02-04', '2026-03-01'];

    for (const date of viewingDates) {
      const entries = todosForDate([todo], date);
      expect(entries, `查看日 ${date}`).toHaveLength(1);
      expect(entries[0]).toMatchObject({
        todo,
        completedOnDay: false,
        rolledOver: true,
        rolledOverFrom: '2026-01-31'
      });
    }
  });

  it('次日完成后：完成当天显示已完成且顺延标识消失，更晚日期不再出现，创建日视角仍可见', () => {
    const done = completeOn(makeTodo({ id: 'done-next-day', createdOn: '2026-03-10' }), '2026-03-11');

    const onCreationDay = todosForDate([done], '2026-03-10');
    expect(onCreationDay).toHaveLength(1);
    expect(onCreationDay[0]).toMatchObject({
      completedOnDay: false,
      rolledOver: false,
      rolledOverFrom: null
    });

    const onDoneDay = todosForDate([done], '2026-03-11');
    expect(onDoneDay).toHaveLength(1);
    expect(onDoneDay[0]).toMatchObject({
      completedOnDay: true,
      rolledOver: false,
      rolledOverFrom: null
    });

    expect(todosForDate([done], '2026-03-12')).toEqual([]);
    expect(todosForDate([done], '2026-04-01')).toEqual([]);
  });

  it('更晚某天完成后：之前几天仍按顺延未完成展示，完成当天消除标识，之后不再出现', () => {
    const done = completeOn(makeTodo({ id: 'done-later-day', createdOn: '2026-03-10' }), '2026-03-13');

    const onCreationDay = todosForDate([done], '2026-03-10');
    expect(onCreationDay).toHaveLength(1);
    expect(onCreationDay[0]).toMatchObject({
      completedOnDay: false,
      rolledOver: false,
      rolledOverFrom: null
    });

    for (const date of ['2026-03-11', '2026-03-12']) {
      const entries = todosForDate([done], date);
      expect(entries, `查看日 ${date}`).toHaveLength(1);
      expect(entries[0]).toMatchObject({
        todo: done,
        completedOnDay: false,
        rolledOver: true,
        rolledOverFrom: '2026-03-10'
      });
    }

    const onDoneDay = todosForDate([done], '2026-03-13');
    expect(onDoneDay).toHaveLength(1);
    expect(onDoneDay[0]).toMatchObject({
      todo: done,
      completedOnDay: true,
      rolledOver: false,
      rolledOverFrom: null
    });

    expect(todosForDate([done], '2026-03-14')).toEqual([]);
  });

  it('创建日当天完成的项目在次日及之后都不再出现', () => {
    const done = completeOn(makeTodo({ id: 'created-and-done', createdOn: '2026-03-10' }), '2026-03-10');

    expect(todosForDate([done], '2026-03-10')).toHaveLength(1);
    expect(todosForDate([done], '2026-03-11')).toEqual([]);
    expect(todosForDate([done], '2026-03-20')).toEqual([]);
  });

  it('更早创建且在查看日之前已完成的项目不会出现在查看日，也不影响其它待办', () => {
    const doneBefore = completeOn(makeTodo({ id: 'done-before', createdOn: '2026-03-09' }), '2026-03-11');
    const pending = makeTodo({ id: 'still-pending', createdOn: '2026-03-12' });

    const entries = todosForDate([doneBefore, pending], '2026-03-12');

    expect(entries.map((entry) => entry.todo.id)).toEqual(['still-pending']);
    expect(todosForDate([doneBefore], '2026-03-13')).toEqual([]);
  });

  it('取消勾选后恢复为未完成并在后续日期再次顺延', () => {
    const created = makeTodo({ id: 'uncheck-again', createdOn: '2026-03-10' });
    const wasDone = completeOn(created, '2026-03-11');
    const unchecked = uncomplete(wasDone);

    const onCreationDay = todosForDate([unchecked], '2026-03-10');
    expect(onCreationDay).toHaveLength(1);
    expect(onCreationDay[0]).toMatchObject({
      completedOnDay: false,
      rolledOver: false,
      rolledOverFrom: null
    });

    for (const date of ['2026-03-11', '2026-03-12', '2026-03-13']) {
      const entries = todosForDate([unchecked], date);
      expect(entries, `查看日 ${date}`).toHaveLength(1);
      expect(entries[0]).toMatchObject({
        todo: unchecked,
        completedOnDay: false,
        rolledOver: true,
        rolledOverFrom: '2026-03-10'
      });
    }
  });

  it('取消勾选后再次顺延的项目在重新完成当天消除顺延标识', () => {
    const unchecked = uncomplete(
      completeOn(makeTodo({ id: 'recomplete', createdOn: '2026-03-10' }), '2026-03-11')
    );
    const recompleted = completeOn(unchecked, '2026-03-13');

    for (const date of ['2026-03-11', '2026-03-12']) {
      expect(todosForDate([recompleted], date)[0]).toMatchObject({
        completedOnDay: false,
        rolledOver: true,
        rolledOverFrom: '2026-03-10'
      });
    }

    const onRecompletedDay = todosForDate([recompleted], '2026-03-13');
    expect(onRecompletedDay).toHaveLength(1);
    expect(onRecompletedDay[0]).toMatchObject({
      completedOnDay: true,
      rolledOver: false,
      rolledOverFrom: null
    });
    expect(todosForDate([recompleted], '2026-03-14')).toEqual([]);
  });

  it('未来创建的项目不会提前出现在较早日期', () => {
    const future = makeTodo({ id: 'future', createdOn: '2026-03-12' });

    expect(todosForDate([future], '2026-03-10')).toEqual([]);
    expect(todosForDate([future], '2026-03-11')).toEqual([]);

    const onCreationDay = todosForDate([future], '2026-03-12');
    expect(onCreationDay).toHaveLength(1);
    expect(onCreationDay[0]).toMatchObject({
      todo: future,
      completedOnDay: false,
      rolledOver: false,
      rolledOverFrom: null
    });
  });

  it('查看未来日期时：更早创建的未完成项继续顺延，未来创建的项不出现', () => {
    const olderPending = makeTodo({ id: 'older-pending', createdOn: '2026-03-10' });
    const futurePending = makeTodo({ id: 'future-pending', createdOn: '2026-03-20' });

    const beforeFuture = todosForDate([olderPending, futurePending], '2026-03-15');
    expect(beforeFuture.map((entry) => entry.todo.id)).toEqual(['older-pending']);
    expect(beforeFuture[0]).toMatchObject({
      completedOnDay: false,
      rolledOver: true,
      rolledOverFrom: '2026-03-10'
    });

    const onFutureCreationDay = todosForDate([olderPending, futurePending], '2026-03-20');
    expect(onFutureCreationDay.map((entry) => entry.todo.id)).toEqual(['older-pending', 'future-pending']);
    expect(entryFor(onFutureCreationDay, 'older-pending')).toMatchObject({
      completedOnDay: false,
      rolledOver: true,
      rolledOverFrom: '2026-03-10'
    });
    expect(entryFor(onFutureCreationDay, 'future-pending')).toMatchObject({
      completedOnDay: false,
      rolledOver: false,
      rolledOverFrom: null
    });

    const farFuture = todosForDate([olderPending, futurePending], '2027-01-01');
    expect(entryFor(farFuture, 'older-pending')).toMatchObject({
      rolledOver: true,
      rolledOverFrom: '2026-03-10'
    });
    expect(entryFor(farFuture, 'future-pending')).toMatchObject({
      rolledOver: true,
      rolledOverFrom: '2026-03-20'
    });
  });

  it('查看日早于完成日的历史视角中，待办仍按未完成顺延展示', () => {
    const doneLater = completeOn(makeTodo({ id: 'history', createdOn: '2026-03-10' }), '2026-03-15');

    const entries = todosForDate([doneLater], '2026-03-12');

    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      todo: doneLater,
      completedOnDay: false,
      rolledOver: true,
      rolledOverFrom: '2026-03-10'
    });
  });

  it('非法日期抛出“日期无效”', () => {
    expect(() => todosForDate([], '2026-02-30')).toThrow('日期无效');
    expect(() => todosForDate([], '2025-02-29')).toThrow('日期无效');
    expect(() => todosForDate([], '2026-13-01')).toThrow('日期无效');
    expect(() => todosForDate([], 'not-a-date')).toThrow('日期无效');
  });
});

describe('todosForDate 排序', () => {
  it('按 createdOn、createdAt、id 升序稳定排序且不修改输入数组', () => {
    const todos = [
      makeTodo({ id: 'b', createdOn: '2026-03-10', createdAt: '2026-03-10T09:00:00' }),
      makeTodo({ id: 'later', createdOn: '2026-03-11', createdAt: '2026-03-11T07:00:00' }),
      makeTodo({ id: 'a', createdOn: '2026-03-10', createdAt: '2026-03-10T09:00:00' }),
      makeTodo({ id: 'early', createdOn: '2026-03-08', createdAt: '2026-03-08T23:00:00' }),
      makeTodo({ id: 'c', createdOn: '2026-03-10', createdAt: '2026-03-10T08:00:00' })
    ];
    const originalOrder = todos.map((todo) => todo.id);
    const expectedOrder = ['early', 'c', 'a', 'b', 'later'];

    const entries = todosForDate(todos, '2026-03-12');

    expect(entries.map((entry) => entry.todo.id)).toEqual(expectedOrder);
    expect(todos.map((todo) => todo.id)).toEqual(originalOrder);
    expect(todosForDate(todos, '2026-03-12').map((entry) => entry.todo.id)).toEqual(expectedOrder);
  });

  it('同一天混合已完成与未完成项时仍保持稳定顺序', () => {
    const todos = [
      completeOn(makeTodo({ id: 'z-done', createdOn: '2026-03-10', createdAt: '2026-03-10T10:00:00' }), '2026-03-11'),
      makeTodo({ id: 'a-pending', createdOn: '2026-03-10', createdAt: '2026-03-10T09:00:00' }),
      makeTodo({ id: 'm-pending', createdOn: '2026-03-10', createdAt: '2026-03-10T10:00:00' })
    ];

    const entries = todosForDate(todos, '2026-03-11');

    expect(entries.map((entry) => entry.todo.id)).toEqual(['a-pending', 'm-pending', 'z-done']);
  });
});

describe('summarizeTodoDay', () => {
  it('total/completed/pending 与 completedOnDay 口径一致', () => {
    const todos = [
      makeTodo({ id: 'carry', createdOn: '2026-03-10' }),
      completeOn(makeTodo({ id: 'today-done', createdOn: '2026-03-11' }), '2026-03-11'),
      makeTodo({ id: 'today-pending', createdOn: '2026-03-11' }),
      completeOn(makeTodo({ id: 'done-later', createdOn: '2026-03-10' }), '2026-03-12'),
      completeOn(makeTodo({ id: 'done-before', createdOn: '2026-03-09' }), '2026-03-10')
    ];

    const summary = summarizeTodoDay(todos, '2026-03-11');

    expect(summary.date).toBe('2026-03-11');
    expect(summary.entries.map((entry) => entry.todo.id)).toEqual([
      'carry',
      'done-later',
      'today-done',
      'today-pending'
    ]);
    expect(summary.total).toBe(4);
    expect(summary.completed).toBe(1);
    expect(summary.pending).toBe(3);
    expect(summary.entries.filter((entry) => entry.completedOnDay)).toHaveLength(summary.completed);
    expect(summary.entries.filter((entry) => !entry.completedOnDay)).toHaveLength(summary.pending);

    const nextDay = summarizeTodoDay(todos, '2026-03-12');
    expect(nextDay.total).toBe(3);
    expect(nextDay.completed).toBe(1);
    expect(nextDay.pending).toBe(2);
    expect(nextDay.entries.map((entry) => entry.todo.id)).toEqual(['carry', 'done-later', 'today-pending']);
    expect(entryFor(nextDay.entries, 'done-later')).toMatchObject({
      completedOnDay: true,
      rolledOver: false,
      rolledOverFrom: null
    });
    expect(entryFor(nextDay.entries, 'carry')).toMatchObject({
      completedOnDay: false,
      rolledOver: true,
      rolledOverFrom: '2026-03-10'
    });
    expect(entryFor(nextDay.entries, 'today-pending')).toMatchObject({
      completedOnDay: false,
      rolledOver: true,
      rolledOverFrom: '2026-03-11'
    });
  });

  it('完成日晚于查看日的历史视角中计为未完成，完成当天才计为已完成', () => {
    const todo = completeOn(makeTodo({ id: 'history-summary', createdOn: '2026-03-10' }), '2026-03-12');

    const onCreationDay = summarizeTodoDay([todo], '2026-03-10');
    expect(onCreationDay).toMatchObject({
      date: '2026-03-10',
      total: 1,
      completed: 0,
      pending: 1
    });
    expect(onCreationDay.entries[0]).toMatchObject({
      completedOnDay: false,
      rolledOver: false,
      rolledOverFrom: null
    });

    const beforeDone = summarizeTodoDay([todo], '2026-03-11');
    expect(beforeDone).toMatchObject({
      date: '2026-03-11',
      total: 1,
      completed: 0,
      pending: 1
    });
    expect(beforeDone.entries[0]).toMatchObject({
      completedOnDay: false,
      rolledOver: true,
      rolledOverFrom: '2026-03-10'
    });

    const onDoneDay = summarizeTodoDay([todo], '2026-03-12');
    expect(onDoneDay).toMatchObject({
      date: '2026-03-12',
      total: 1,
      completed: 1,
      pending: 0
    });
    expect(onDoneDay.entries[0]).toMatchObject({
      completedOnDay: true,
      rolledOver: false,
      rolledOverFrom: null
    });

    const afterDone = summarizeTodoDay([todo], '2026-03-13');
    expect(afterDone).toEqual({
      date: '2026-03-13',
      entries: [],
      total: 0,
      completed: 0,
      pending: 0
    });
  });

  it('空列表摘要为零且保留查看日期', () => {
    expect(summarizeTodoDay([], '2026-03-10')).toEqual({
      date: '2026-03-10',
      entries: [],
      total: 0,
      completed: 0,
      pending: 0
    });
  });

  it('非法日期抛出“日期无效”', () => {
    expect(() => summarizeTodoDay([], '2026-02-30')).toThrow('日期无效');
  });
});

describe('日期工具', () => {
  describe('addDays', () => {
    it('基本加减与跨月进位', () => {
      expect(addDays('2026-03-10', 0)).toBe('2026-03-10');
      expect(addDays('2026-03-10', 1)).toBe('2026-03-11');
      expect(addDays('2026-03-10', -1)).toBe('2026-03-09');
      expect(addDays('2026-01-31', 1)).toBe('2026-02-01');
      expect(addDays('2026-03-31', 1)).toBe('2026-04-01');
      expect(addDays('2026-04-30', 1)).toBe('2026-05-01');
      expect(addDays('2026-05-01', -1)).toBe('2026-04-30');
      expect(addDays('2026-12-01', -1)).toBe('2026-11-30');
    });

    it('跨年进位与退位', () => {
      expect(addDays('2025-12-31', 1)).toBe('2026-01-01');
      expect(addDays('2026-01-01', -1)).toBe('2025-12-31');
      expect(addDays('2024-12-31', 1)).toBe('2025-01-01');
      expect(addDays('2025-01-01', -1)).toBe('2024-12-31');
    });

    it('闰年与平年（含整百年）正确进位', () => {
      expect(addDays('2024-02-28', 1)).toBe('2024-02-29');
      expect(addDays('2024-02-29', 1)).toBe('2024-03-01');
      expect(addDays('2024-03-01', -1)).toBe('2024-02-29');
      expect(addDays('2024-03-01', -2)).toBe('2024-02-28');
      expect(addDays('2025-02-28', 1)).toBe('2025-03-01');
      expect(addDays('2025-03-01', -1)).toBe('2025-02-28');
      expect(addDays('2000-02-28', 1)).toBe('2000-02-29');
      expect(addDays('2100-02-28', 1)).toBe('2100-03-01');
      expect(addDays('1900-02-28', 1)).toBe('1900-03-01');
    });

    it('较大跨度的正负天数', () => {
      expect(addDays('2026-01-15', 45)).toBe('2026-03-01');
      expect(addDays('2026-03-01', -60)).toBe('2025-12-31');
      expect(addDays('2026-03-10', 365)).toBe('2027-03-10');
      expect(addDays('2027-03-10', -365)).toBe('2026-03-10');
    });

    it('非法日期抛出“日期无效”', () => {
      expect(() => addDays('2026-02-30', 1)).toThrow('日期无效');
      expect(() => addDays('not-a-date', 1)).toThrow('日期无效');
    });
  });

  describe('isDateKey', () => {
    it('接受合法的 YYYY-MM-DD 日期', () => {
      for (const value of ['2026-03-10', '2024-02-29', '2025-02-28', '2026-01-01', '2026-12-31', '2000-02-29']) {
        expect(isDateKey(value), value).toBe(true);
      }
    });

    it('拒绝不存在的日历日期', () => {
      for (const value of [
        '2026-02-30',
        '2025-02-29',
        '2100-02-29',
        '2026-04-31',
        '2026-13-01',
        '2026-00-10',
        '2026-01-00',
        '2026-01-32'
      ]) {
        expect(isDateKey(value), value).toBe(false);
      }
    });

    it('拒绝非法格式字符串', () => {
      for (const value of [
        '2026-3-10',
        '2026-03-1',
        '2026/03/10',
        ' 2026-03-10 ',
        '2026-03-10T00:00:00',
        '20260310',
        ''
      ]) {
        expect(isDateKey(value), value).toBe(false);
      }
    });

    it('拒绝非字符串输入', () => {
      for (const value of [null, undefined, 20260310, true, new Date(), {}, []]) {
        expect(isDateKey(value)).toBe(false);
      }
    });
  });

  describe('parseDateKey', () => {
    it('解析为本地日历日期', () => {
      const parsed = parseDateKey('2026-03-10');

      expect(parsed.getFullYear()).toBe(2026);
      expect(parsed.getMonth()).toBe(2);
      expect(parsed.getDate()).toBe(10);
      expect(parsed.getHours()).toBe(0);
      expect(parsed.getMinutes()).toBe(0);
    });

    it('非法日期抛出“日期无效”', () => {
      expect(() => parseDateKey('2026-02-30')).toThrow('日期无效');
    });
  });

  describe('todayKey', () => {
    it('从本地时间字符串取本地日期，接近午夜也不偏移', () => {
      expect(todayKey('2026-03-05T23:30:00')).toBe('2026-03-05');
      expect(todayKey('2026-03-05T00:05:00')).toBe('2026-03-05');
      expect(todayKey('2025-12-31T23:59:59')).toBe('2025-12-31');
      expect(todayKey('2026-01-01T00:00:00')).toBe('2026-01-01');
    });

    it('从本地 Date 对象取本地日期并补齐月份和日期', () => {
      expect(todayKey(new Date(2026, 2, 5, 23, 59))).toBe('2026-03-05');
      expect(todayKey(new Date(2026, 0, 5, 0, 0))).toBe('2026-01-05');
      expect(todayKey(new Date(2026, 11, 31, 12, 0))).toBe('2026-12-31');
    });

    it('无效时间抛出“时间无效”', () => {
      expect(() => todayKey('not-a-date')).toThrow('时间无效');
      expect(() => todayKey(new Date('invalid'))).toThrow('时间无效');
    });
  });

  describe('formatDateLabel', () => {
    it('按参考日显示今天、明天、昨天', () => {
      expect(formatDateLabel('2026-03-10', '2026-03-10')).toBe('今天 · 3月10日 周二');
      expect(formatDateLabel('2026-03-11', '2026-03-10')).toBe('明天 · 3月11日 周三');
      expect(formatDateLabel('2026-03-09', '2026-03-10')).toBe('昨天 · 3月9日 周一');
    });

    it('同年非相邻日期只显示月日和星期', () => {
      expect(formatDateLabel('2026-03-20', '2026-03-10')).toBe('3月20日 周五');
      expect(formatDateLabel('2026-03-08', '2026-03-10')).toBe('3月8日 周日');
    });

    it('跨年时带年份', () => {
      expect(formatDateLabel('2025-12-20', '2026-01-05')).toBe('2025年12月20日 周六');
      expect(formatDateLabel('2026-01-02', '2025-12-20')).toBe('2026年1月2日 周五');
    });

    it('跨年相邻日期优先显示相对日期', () => {
      expect(formatDateLabel('2026-01-01', '2025-12-31')).toBe('明天 · 1月1日 周四');
      expect(formatDateLabel('2025-12-31', '2026-01-01')).toBe('昨天 · 12月31日 周三');
    });

    it('未提供参考日时仅显示月日和星期', () => {
      expect(formatDateLabel('2026-03-10')).toBe('3月10日 周二');
      expect(formatDateLabel('2025-12-20')).toBe('12月20日 周六');
    });

    it('非法日期抛出“日期无效”', () => {
      expect(() => formatDateLabel('2026-02-30')).toThrow('日期无效');
      expect(() => formatDateLabel('2026-02-30', '2026-02-28')).toThrow('日期无效');
    });
  });

  describe('formatShortDate', () => {
    it('输出不补零的月日文本', () => {
      expect(formatShortDate('2026-01-05')).toBe('1月5日');
      expect(formatShortDate('2026-03-10')).toBe('3月10日');
      expect(formatShortDate('2026-09-09')).toBe('9月9日');
      expect(formatShortDate('2026-12-31')).toBe('12月31日');
    });

    it('非法日期抛出“日期无效”', () => {
      expect(() => formatShortDate('2026-02-30')).toThrow('日期无效');
    });
  });
});

describe('normalizeTodoTitle', () => {
  it('去除首尾空白并保留内部文本', () => {
    expect(normalizeTodoTitle('  背单词  ')).toBe('背单词');
    expect(normalizeTodoTitle('\t\n 复习高数 \r\n')).toBe('复习高数');
    expect(normalizeTodoTitle('　全角空格　')).toBe('全角空格');
    expect(normalizeTodoTitle('复习 高数')).toBe('复习 高数');
  });

  it('空内容抛出“待办内容不能为空”', () => {
    expect(() => normalizeTodoTitle('')).toThrow('待办内容不能为空');
    expect(() => normalizeTodoTitle('   ')).toThrow('待办内容不能为空');
    expect(() => normalizeTodoTitle('\t\n')).toThrow('待办内容不能为空');
  });

  it('恰好 120 个字符通过，超过 120 个字符报错', () => {
    const ascii120 = 'a'.repeat(120);

    expect(normalizeTodoTitle(ascii120)).toBe(ascii120);
    expect(normalizeTodoTitle(`  ${ascii120}  `)).toBe(ascii120);
    expect(() => normalizeTodoTitle('a'.repeat(121))).toThrow('待办内容不能超过 120 个字符');
  });

  it('emoji 按字符（码点）计数而非 UTF-16 长度', () => {
    const emoji120 = '😀'.repeat(120);

    expect(emoji120.length).toBe(240);
    expect(normalizeTodoTitle(emoji120)).toBe(emoji120);
    expect(normalizeTodoTitle(`${'😀'.repeat(60)}${'a'.repeat(60)}`)).toBe(`${'😀'.repeat(60)}${'a'.repeat(60)}`);
    expect(() => normalizeTodoTitle('😀'.repeat(121))).toThrow('待办内容不能超过 120 个字符');
  });

  it('拒绝包含控制字符的内容', () => {
    for (const value of [
      '第一行\n第二行',
      '第一行\r第二行',
      '前\t后',
      '空\u0000字符',
      '控制\u001f字符',
      '删除\u007f字符'
    ]) {
      expect(() => normalizeTodoTitle(value), JSON.stringify(value)).toThrow('待办内容不能包含控制字符');
    }
  });

  it('拒绝非字符串输入', () => {
    for (const value of [null, undefined, 123, true, {}, [], new String('合法')]) {
      expect(() => normalizeTodoTitle(value)).toThrow('待办内容必须是文本');
    }
  });

  it('导出常量符合约定', () => {
    expect(MAX_TODO_TITLE_LENGTH).toBe(120);
    expect(TODO_DATA_VERSION).toBe(1);
  });
});
