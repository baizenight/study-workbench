import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode
} from 'react';
import type { DateKey, TodoItem } from '../../shared/todo';
import { todayKey } from '../../shared/todo';
import { getUserFacingErrorMessage } from '../error-message';

export interface TodoContextValue {
  todos: TodoItem[];
  today: DateKey;
  loading: boolean;
  error: string | null;
  reload(): Promise<void>;
  createTodo(title: string, date?: DateKey): Promise<void>;
  updateTodo(id: string, title: string): Promise<void>;
  setTodoCompleted(id: string, completed: boolean, date?: DateKey): Promise<void>;
  deleteTodo(id: string): Promise<void>;
}

const TodoContext = createContext<TodoContextValue | null>(null);

function millisecondsUntilNextLocalMidnight(now: Date): number {
  const nextMidnight = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 0, 0, 0, 0);
  return Math.max(1, nextMidnight.getTime() - now.getTime());
}

export function TodoProvider({ children }: { children: ReactNode }): React.JSX.Element {
  const [todos, setTodos] = useState<TodoItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [today, setToday] = useState<DateKey>(() => todayKey(new Date()));

  const reload = useCallback(async (): Promise<void> => {
    setLoading(true);
    setError(null);
    try {
      const snapshot = await window.workbench.getTodos();
      setTodos(snapshot.items);
    } catch (loadError) {
      setError(getUserFacingErrorMessage(loadError, '无法载入待办'));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void reload();
  }, [reload]);

  useEffect(() => {
    let timerId: number | undefined;

    const scheduleNextMidnight = (): void => {
      const now = new Date();
      timerId = window.setTimeout(() => {
        setToday(todayKey(new Date()));
        scheduleNextMidnight();
      }, millisecondsUntilNextLocalMidnight(now));
    };

    setToday((current) => {
      const actual = todayKey(new Date());
      return current === actual ? current : actual;
    });
    scheduleNextMidnight();

    return () => {
      if (timerId !== undefined) {
        window.clearTimeout(timerId);
      }
    };
  }, []);

  const createTodo = useCallback(async (title: string, date?: DateKey): Promise<void> => {
    const snapshot = await window.workbench.createTodo(date === undefined ? { title } : { title, date });
    setTodos(snapshot.items);
  }, []);

  const updateTodo = useCallback(async (id: string, title: string): Promise<void> => {
    const snapshot = await window.workbench.updateTodo({ id, title });
    setTodos(snapshot.items);
  }, []);

  const setTodoCompleted = useCallback(
    async (id: string, completed: boolean, date?: DateKey): Promise<void> => {
      const snapshot = await window.workbench.setTodoCompleted(
        date === undefined ? { id, completed } : { id, completed, date }
      );
      setTodos(snapshot.items);
    },
    []
  );

  const deleteTodo = useCallback(async (id: string): Promise<void> => {
    const snapshot = await window.workbench.deleteTodo({ id });
    setTodos(snapshot.items);
  }, []);

  const value = useMemo<TodoContextValue>(
    () => ({
      todos,
      today,
      loading,
      error,
      reload,
      createTodo,
      updateTodo,
      setTodoCompleted,
      deleteTodo
    }),
    [todos, today, loading, error, reload, createTodo, updateTodo, setTodoCompleted, deleteTodo]
  );

  return <TodoContext.Provider value={value}>{children}</TodoContext.Provider>;
}

export function useTodos(): TodoContextValue {
  const context = useContext(TodoContext);
  if (!context) {
    throw new Error('useTodos 必须在 TodoProvider 内使用');
  }
  return context;
}
