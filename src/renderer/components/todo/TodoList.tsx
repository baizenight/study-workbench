import { useState, type FormEvent } from 'react';
import type { DateKey, TodoDayEntry } from '../../../shared/todo';
import { formatShortDate, normalizeTodoTitle } from '../../../shared/todo';
import { getUserFacingErrorMessage } from '../../error-message';
import { Icon } from '../Icon';

export interface TodoListProps {
  entries: TodoDayEntry[];
  date: DateKey;
  onToggle: (id: string, completed: boolean, date: DateKey) => void | Promise<void>;
  onUpdate: (id: string, title: string) => void | Promise<void>;
  onDelete: (id: string) => void | Promise<void>;
  variant?: 'page' | 'card';
  emptyText?: string;
}

interface TodoListItemProps {
  entry: TodoDayEntry;
  date: DateKey;
  variant: 'page' | 'card';
  onToggle: TodoListProps['onToggle'];
  onUpdate: TodoListProps['onUpdate'];
  onDelete: TodoListProps['onDelete'];
}

function TodoListItem({
  entry,
  date,
  variant,
  onToggle,
  onUpdate,
  onDelete
}: TodoListItemProps): React.JSX.Element {
  const { todo, completedOnDay, completedLater, rolledOver, rolledOverFrom } = entry;
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(todo.title);
  const [editError, setEditError] = useState<string | null>(null);
  const [rowError, setRowError] = useState<string | null>(null);

  const handleToggle = async (nextCompleted: boolean): Promise<void> => {
    setRowError(null);
    try {
      await onToggle(todo.id, nextCompleted, date);
    } catch (toggleError) {
      setRowError(getUserFacingErrorMessage(toggleError, '无法更新待办'));
    }
  };

  const handleDelete = async (): Promise<void> => {
    setRowError(null);
    try {
      await onDelete(todo.id);
    } catch (deleteError) {
      setRowError(getUserFacingErrorMessage(deleteError, '无法删除待办'));
    }
  };

  const startEdit = (): void => {
    setDraft(todo.title);
    setEditError(null);
    setRowError(null);
    setEditing(true);
  };

  const cancelEdit = (): void => {
    setDraft(todo.title);
    setEditError(null);
    setEditing(false);
  };

  const handleSave = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    setEditError(null);

    let title: string;
    try {
      title = normalizeTodoTitle(draft);
    } catch (validationError) {
      setEditError(getUserFacingErrorMessage(validationError, '待办内容无效'));
      return;
    }

    try {
      await onUpdate(todo.id, title);
      setEditing(false);
    } catch (updateError) {
      setEditError(getUserFacingErrorMessage(updateError, '无法保存待办'));
    }
  };

  const rolledOverTitle =
    rolledOver && rolledOverFrom ? `顺延自 ${formatShortDate(rolledOverFrom)}` : undefined;

  return (
    <li
      className={`todo-item${completedOnDay ? ' todo-item-completed' : ''}${
        variant === 'card' ? ' todo-item-card' : ''
      }`}
    >
      <input
        type="checkbox"
        className="todo-checkbox"
        checked={completedOnDay}
        disabled={completedLater}
        aria-label={completedOnDay ? `取消完成待办 ${todo.title}` : `完成待办 ${todo.title}`}
        onChange={() => void handleToggle(!completedOnDay)}
      />

      {variant === 'page' && editing ? (
        <form className="todo-edit-form" onSubmit={(event) => void handleSave(event)}>
          <input
            className="text-input todo-edit-input"
            aria-label="编辑待办内容"
            value={draft}
            autoFocus
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Escape') cancelEdit();
            }}
          />
          <div className="todo-edit-actions">
            <button type="submit" className="button button-primary button-small">
              保存
            </button>
            <button type="button" className="button button-ghost button-small" onClick={cancelEdit}>
              取消
            </button>
          </div>
          {editError ? (
            <p className="form-error todo-item-error" role="alert">
              {editError}
            </p>
          ) : null}
        </form>
      ) : (
        <>
          <span className="todo-title">{todo.title}</span>
          {rolledOver ? (
            <span className="badge todo-rollover-badge" title={rolledOverTitle}>
              顺延
            </span>
          ) : null}
          {completedLater && todo.completedOn ? (
            <span className="badge todo-completion-notice">
              已于 {formatShortDate(todo.completedOn)} 完成
            </span>
          ) : null}
          {variant === 'page' ? (
            <div className="todo-item-actions">
              <button
                type="button"
                className="icon-button todo-action-button"
                aria-label={`编辑待办 ${todo.title}`}
                onClick={startEdit}
              >
                <Icon name="pencil" size={16} />
              </button>
              <button
                type="button"
                className="icon-button icon-button-danger todo-action-button"
                aria-label={`删除待办 ${todo.title}`}
                onClick={() => void handleDelete()}
              >
                <Icon name="trash" size={16} />
              </button>
            </div>
          ) : null}
        </>
      )}

      {rowError ? (
        <p className="form-error todo-item-error" role="alert">
          {rowError}
        </p>
      ) : null}
    </li>
  );
}

export function TodoList({
  entries,
  date,
  onToggle,
  onUpdate,
  onDelete,
  variant = 'page',
  emptyText
}: TodoListProps): React.JSX.Element {
  if (entries.length === 0) {
    return <p className="todo-empty">{emptyText ?? '暂无待办'}</p>;
  }

  return (
    <ul className={`todo-list todo-list-${variant}`}>
      {entries.map((entry) => (
        <TodoListItem
          key={entry.todo.id}
          entry={entry}
          date={date}
          variant={variant}
          onToggle={onToggle}
          onUpdate={onUpdate}
          onDelete={onDelete}
        />
      ))}
    </ul>
  );
}
