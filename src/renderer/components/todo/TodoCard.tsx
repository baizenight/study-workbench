import { useState, type FormEvent } from 'react';
import { normalizeTodoTitle, summarizeTodoDay, todosForDate } from '../../../shared/todo';
import { getUserFacingErrorMessage } from '../../error-message';
import { ROUTES, navigate } from '../../router';
import { useTodos } from '../../todo/TodoProvider';
import { Icon } from '../Icon';
import { TodoList } from './TodoList';

function goToTodoPage(event: { preventDefault(): void }): void {
  event.preventDefault();
  navigate(ROUTES.todo);
}

export function TodoCard(): React.JSX.Element {
  const { todos, today, loading, error, reload, createTodo, updateTodo, setTodoCompleted, deleteTodo } =
    useTodos();
  const [adding, setAdding] = useState(false);
  const [draft, setDraft] = useState('');
  const [addError, setAddError] = useState<string | null>(null);

  const entries = todosForDate(todos, today);
  const summary = summarizeTodoDay(todos, today);

  const handleQuickAdd = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    setAddError(null);

    let title: string;
    try {
      title = normalizeTodoTitle(draft);
    } catch (validationError) {
      setAddError(getUserFacingErrorMessage(validationError, '待办内容不能为空'));
      return;
    }

    try {
      await createTodo(title, today);
      setDraft('');
      setAdding(false);
    } catch (submitError) {
      setAddError(getUserFacingErrorMessage(submitError, '无法添加待办'));
    }
  };

  return (
    <section className="home-card todo-card" aria-labelledby="todo-card-title">
      <header className="todo-card-header">
        <h2 id="todo-card-title" className="todo-card-title">
          <a href={`#${ROUTES.todo}`} onClick={goToTodoPage}>
            待办
          </a>
        </h2>
        <span className="todo-progress">{`${summary.completed}/${summary.total} 完成`}</span>
        <button
          type="button"
          className="icon-button todo-card-add-toggle"
          aria-label="快速添加待办"
          aria-expanded={adding}
          onClick={() => {
            setAdding((current) => !current);
            setAddError(null);
          }}
        >
          <Icon name="plus" size={16} />
        </button>
      </header>

      {adding ? (
        <form className="todo-card-quick-add" onSubmit={(event) => void handleQuickAdd(event)}>
          <input
            className="text-input"
            aria-label="快速添加待办内容"
            placeholder="添加今日待办…"
            value={draft}
            autoFocus
            onChange={(event) => setDraft(event.target.value)}
          />
          <button type="submit" className="button button-primary button-small">
            添加
          </button>
        </form>
      ) : null}
      {addError ? (
        <p className="form-error" role="alert">
          {addError}
        </p>
      ) : null}

      {loading ? (
        <p className="todo-loading" role="status">
          正在载入待办…
        </p>
      ) : error ? (
        <div className="todo-card-error" role="alert">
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
        <TodoList
          entries={entries}
          date={today}
          variant="card"
          emptyText="今天还没有待办"
          onToggle={(id, completed, date) => setTodoCompleted(id, completed, date)}
          onUpdate={(id, title) => updateTodo(id, title)}
          onDelete={(id) => deleteTodo(id)}
        />
      )}

      <footer className="todo-card-footer">
        <a href={`#${ROUTES.todo}`} className="todo-card-footer-link" onClick={goToTodoPage}>
          打开待办
        </a>
      </footer>
    </section>
  );
}
