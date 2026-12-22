import { describe, expect, it } from 'vitest';
import {
  summarizeTodoDay,
  todosForDate,
  type DateKey,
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

describe('TodoDayEntry.completedLater', () => {
  it('未来完成日：查看日早于完成日时 completedLater 为 true', () => {
    const doneLater = completeOn(makeTodo({ id: 'future-done', createdOn: '2026-03-10' }), '2026-03-15');

    const entries = todosForDate([doneLater], '2026-03-12');

    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      todo: doneLater,
      completedLater: true,
      completedOnDay: false,
      rolledOver: true,
      rolledOverFrom: '2026-03-10'
    });
  });

  it('未来完成日：查看日等于完成日时 completedLater 为 false', () => {
    const doneLater = completeOn(makeTodo({ id: 'future-done', createdOn: '2026-03-10' }), '2026-03-15');

    const entries = todosForDate([doneLater], '2026-03-15');

    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      todo: doneLater,
      completedLater: false,
      completedOnDay: true,
      rolledOver: false,
      rolledOverFrom: null
    });
  });

  it('未来完成日：查看日晚于完成日时不再出现', () => {
    const doneLater = completeOn(makeTodo({ id: 'future-done', createdOn: '2026-03-10' }), '2026-03-15');

    expect(todosForDate([doneLater], '2026-03-16')).toEqual([]);
  });

  it('完成日当天完成的待办 completedLater 为 false', () => {
    const sameDayDone = completeOn(makeTodo({ id: 'same-day-done', createdOn: '2026-03-10' }), '2026-03-10');

    const onCreationDay = todosForDate([sameDayDone], '2026-03-10');
    expect(onCreationDay).toHaveLength(1);
    expect(onCreationDay[0]).toMatchObject({
      todo: sameDayDone,
      completedLater: false,
      completedOnDay: true,
      rolledOver: false,
      rolledOverFrom: null
    });
  });

  it('当天创建当天完成：查看当天 completedLater 为 false', () => {
    const todayDone = completeOn(makeTodo({ id: 'today-done', createdOn: '2026-03-12' }), '2026-03-12');

    const entries = todosForDate([todayDone], '2026-03-12');

    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      todo: todayDone,
      completedLater: false,
      completedOnDay: true,
      rolledOver: false,
      rolledOverFrom: null
    });
  });

  it('未完成待办：查看日等于或晚于创建日时 completedLater 均为 false', () => {
    const pending = makeTodo({ id: 'still-pending', createdOn: '2026-03-10' });

    const onCreationDay = todosForDate([pending], '2026-03-10');
    expect(onCreationDay).toHaveLength(1);
    expect(onCreationDay[0]).toMatchObject({
      todo: pending,
      completedLater: false,
      completedOnDay: false,
      rolledOver: false,
      rolledOverFrom: null
    });

    for (const date of ['2026-03-11', '2026-03-12', '2026-03-20']) {
      const entries = todosForDate([pending], date);
      expect(entries, `查看日 ${date}`).toHaveLength(1);
      expect(entries[0]).toMatchObject({
        todo: pending,
        completedLater: false,
        completedOnDay: false,
        rolledOver: true,
        rolledOverFrom: '2026-03-10'
      });
    }
  });

  it('取消勾选后 completedLater 为 false 且 rolledOver 正确', () => {
    const wasDone = completeOn(makeTodo({ id: 'unchecked', createdOn: '2026-03-10' }), '2026-03-15');
    const unchecked = uncomplete(wasDone);

    const onCreationDay = todosForDate([unchecked], '2026-03-10');
    expect(onCreationDay).toHaveLength(1);
    expect(onCreationDay[0]).toMatchObject({
      todo: unchecked,
      completedLater: false,
      completedOnDay: false,
      rolledOver: false,
      rolledOverFrom: null
    });

    for (const date of ['2026-03-12', '2026-03-15', '2026-03-16']) {
      const entries = todosForDate([unchecked], date);
      expect(entries, `查看日 ${date}`).toHaveLength(1);
      expect(entries[0]).toMatchObject({
        todo: unchecked,
        completedLater: false,
        completedOnDay: false,
        rolledOver: true,
        rolledOverFrom: '2026-03-10'
      });
    }
  });

  it('summarizeTodoDay 在完成日晚于查看日时计为未完成且 entry.completedLater 为 true', () => {
    const doneLater = completeOn(makeTodo({ id: 'summary-later', createdOn: '2026-03-10' }), '2026-03-12');

    const beforeDone = summarizeTodoDay([doneLater], '2026-03-11');
    expect(beforeDone).toMatchObject({
      date: '2026-03-11',
      total: 1,
      completed: 0,
      pending: 1
    });
    expect(beforeDone.entries).toHaveLength(1);
    expect(beforeDone.entries[0]).toMatchObject({
      todo: doneLater,
      completedLater: true,
      completedOnDay: false,
      rolledOver: true,
      rolledOverFrom: '2026-03-10'
    });

    const onDoneDay = summarizeTodoDay([doneLater], '2026-03-12');
    expect(onDoneDay).toMatchObject({
      date: '2026-03-12',
      total: 1,
      completed: 1,
      pending: 0
    });
    expect(onDoneDay.entries[0]).toMatchObject({
      todo: doneLater,
      completedLater: false,
      completedOnDay: true,
      rolledOver: false,
      rolledOverFrom: null
    });
  });
});
