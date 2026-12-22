import { useState, type FormEvent } from 'react';
import type { DateKey } from '../../shared/todo';
import {
  addDays,
  formatDateLabel,
  isDateKey,
  normalizeTodoTitle,
  summarizeTodoDay,
  todosForDate
} from '../../shared/todo';
import { PageShell } from '../components/PageShell';
import { TodoList } from '../components/todo/TodoList';
import { getUserFacingErrorMessage } from '../error-message';
import { useTodos } from '../todo/TodoProvider';

export function TodoPage(): React.JSX.Element {
  const { todos, today, loading, error, reload, createTodo, updateTodo, setTodoCompleted, deleteTodo } =
    useTodos();
  const [manualDate, setManualDate] = useState<DateKey | null>(null);
  const selectedDate = manualDate ?? today;
  const [draft, setDraft] = useState('');
  const [createError, setCreateError] = useState<string | null>(null);

  const entries = todosForDate(todos, selectedDate);
  const summary = summarizeTodoDay(todos, selectedDate);

  const handleCreate = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    setCreateError(null);

    let title: string;
    try {
      title = normalizeTodoTitle(draft);
    } catch (validationError) {
      setCreateError(getUserFacingErrorMessage(validationError, '待办内容不能为空'));
      return;
    }

    try {
      await createTodo(title, selectedDate);
      setDraft('');
    } catch (submitError) {
      setCreateError(getUserFacingErrorMessage(submitError, '无法添加待办'));
    }
  };

  return (
    <PageShell title="待办">
      <div className="todo-page">
        <div className="todo-toolbar">
          <div className="todo-date-nav">
            <button
              type="button"
              className="button button-ghost button-small"
              onClick={() => setManualDate(addDays(selectedDate, -1))}
            >
              前一天
            </button>
            <input
              type="date"
              className="text-input todo-date-input"
              aria-label="选择日期"
              value={selectedDate}
              onChange={(event) => {
                const next = event.target.value;
                if (isDateKey(next)) setManualDate(next);
              }}
            />
            <button
              type="button"
              className="button button-ghost button-small"
              onClick={() => setManualDate(addDays(selectedDate, 1))}
            >
              后一天
            </button>
            <button
              type="button"
              className="button button-ghost button-small"
              onClick={() => setManualDate(null)}
            >
              回到今天
            </button>
          </div>
        </div>

        <div className="todo-day-header">
          <h2 className="todo-day-title">{formatDateLabel(selectedDate, today)}</h2>
          {!loading && !error ? (
            <span className="todo-progress">{`${summary.completed}/${summary.total} 完成`}</span>
          ) : null}
        </div>

        {loading ? (
          <p className="todo-loading" role="status">
            正在载入待办…
          </p>
        ) : error ? (
          <div className="todo-error" role="alert">
            <p className="form-error">{error}</p>
            <button
              type="button"
              className="button button-ghost button-small"
              onClick={() => void reload()}
            >
              重试
            </button>
          </div>
        ) : (
          <>
            <form className="todo-add-form" onSubmit={(event) => void handleCreate(event)}>
              <input
                className="text-input todo-add-input"
                aria-label="新增待办"
                placeholder="添加一条待办…"
                value={draft}
                onChange={(event) => setDraft(event.target.value)}
              />
              <button type="submit" className="button button-primary">
                添加
              </button>
            </form>
            {createError ? (
              <p className="form-error" role="alert">
                {createError}
              </p>
            ) : null}
            <TodoList
              entries={entries}
              date={selectedDate}
              variant="page"
              emptyText="这一天还没有待办"
              onToggle={(id, completed, date) => setTodoCompleted(id, completed, date)}
              onUpdate={(id, title) => updateTodo(id, title)}
              onDelete={(id) => deleteTodo(id)}
            />
          </>
        )}
      </div>
    </PageShell>
  );
}
