/**
 * 待办（To-do）领域规则：全局共享的每日任务清单，未完成项按天顺延，不主动提醒。
 *
 * 本文件保持纯函数（不依赖 Node 或 DOM），供主进程存储与渲染层共用，
 * 保证「哪些待办属于某一天」「是否带顺延标识」的口径完全一致。
 */

export const MAX_TODO_TITLE_LENGTH = 120;
export const TODO_DATA_VERSION = 1;

/** 本地日历日期，格式固定为 YYYY-MM-DD。 */
export type DateKey = string;

export interface TodoItem {
  id: string;
  title: string;
  /** 创建当天的本地日期；这是待办归属的起始日。 */
  createdOn: DateKey;
  createdAt: string;
  /** 当前是否已完成（取消勾选后清除完成信息）。 */
  completed: boolean;
  /** 完成当天的本地日期；未完成时为 null。 */
  completedOn: DateKey | null;
  completedAt: string | null;
  updatedAt: string;
}

export interface TodoSnapshot {
  items: TodoItem[];
}

/** 某个日期视图中展示的一条待办。 */
export interface TodoDayEntry {
  todo: TodoItem;
  /** 按所查看日期计算的状态：完成日 <= 查看日才算已完成。 */
  completedOnDay: boolean;
  /** 查看日早于实际完成日（已完成于之后某天）时为 true；此视角下不可勾选。 */
  completedLater: boolean;
  /** 创建日早于查看日、且查看日当天仍未完成（或当天之后才完成）时为 true。 */
  rolledOver: boolean;
  /** 顺延时来自哪一天（即 createdOn）；未顺延为 null。 */
  rolledOverFrom: DateKey | null;
}

export interface TodoDaySummary {
  date: DateKey;
  entries: TodoDayEntry[];
  total: number;
  completed: number;
  pending: number;
}

const DATE_KEY_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;
const WEEKDAY_LABELS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'] as const;

function pad2(value: number): string {
  return String(value).padStart(2, '0');
}

/** 把 Date 按本地时区格式化为 YYYY-MM-DD。 */
export function formatDateKey(date: Date): DateKey {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

export function isDateKey(value: unknown): value is DateKey {
  if (typeof value !== 'string') return false;
  const match = DATE_KEY_PATTERN.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(year, month - 1, day);
  return date.getFullYear() === year && date.getMonth() === month - 1 && date.getDate() === day;
}

export function parseDateKey(dateKey: DateKey): Date {
  if (!isDateKey(dateKey)) {
    throw new Error('日期无效');
  }
  const match = DATE_KEY_PATTERN.exec(dateKey)!;
  return new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
}

/** 按本地日历加减天数，跨月/跨年自动进位。 */
export function addDays(dateKey: DateKey, delta: number): DateKey {
  const date = parseDateKey(dateKey);
  date.setDate(date.getDate() + delta);
  return formatDateKey(date);
}

/** 取某个时刻（默认当前时间）的本地日期。 */
export function todayKey(now: Date | string = new Date()): DateKey {
  const date = typeof now === 'string' ? new Date(now) : now;
  if (Number.isNaN(date.getTime())) {
    throw new Error('时间无效');
  }
  return formatDateKey(date);
}

/** 校验并规范化待办内容（去除首尾空白）。 */
export function normalizeTodoTitle(value: unknown): string {
  if (typeof value !== 'string') {
    throw new Error('待办内容必须是文本');
  }
  const title = value.trim();
  if (title.length === 0) {
    throw new Error('待办内容不能为空');
  }
  if ([...title].length > MAX_TODO_TITLE_LENGTH) {
    throw new Error(`待办内容不能超过 ${MAX_TODO_TITLE_LENGTH} 个字符`);
  }
  if (CONTROL_CHARS.test(title)) {
    throw new Error('待办内容不能包含控制字符');
  }
  return title;
}

function compareTodoOrder(left: TodoItem, right: TodoItem): number {
  if (left.createdOn !== right.createdOn) return left.createdOn < right.createdOn ? -1 : 1;
  if (left.createdAt !== right.createdAt) return left.createdAt < right.createdAt ? -1 : 1;
  return left.id < right.id ? -1 : left.id > right.id ? 1 : 0;
}

/**
 * 计算某一天的待办视图（按天分组展示的核心规则）：
 * - 查看日当天及之前创建的待办才可能出现；未来创建的不会提前出现。
 * - 在查看日之前已经完成的待办不再出现。
 * - 更早创建、在查看日仍未完成（或之后才完成）的待办顺延到查看日，带 rolledOver 标识；
 *   连续多天未完成时，在中间每一个查看日都可见且带顺延标识。
 * - 若恰好在查看日完成，则显示为已完成且顺延标识消失。
 */
export function todosForDate(todos: readonly TodoItem[], date: DateKey): TodoDayEntry[] {
  if (!isDateKey(date)) {
    throw new Error('日期无效');
  }

  const entries: TodoDayEntry[] = [];
  for (const todo of todos) {
    if (!isDateKey(todo.createdOn)) continue;
    if (todo.createdOn > date) continue;

    const completedOn = todo.completed && isDateKey(todo.completedOn) ? todo.completedOn : null;
    if (completedOn !== null && completedOn < date) continue;

    const completedOnDay = completedOn !== null && completedOn <= date;
    const completedLater = completedOn !== null && completedOn > date;
    const rolledOver = todo.createdOn < date && !completedOnDay;
    entries.push({
      todo,
      completedOnDay,
      completedLater,
      rolledOver,
      rolledOverFrom: rolledOver ? todo.createdOn : null
    });
  }

  entries.sort((left, right) => compareTodoOrder(left.todo, right.todo));
  return entries;
}

export function summarizeTodoDay(todos: readonly TodoItem[], date: DateKey): TodoDaySummary {
  const entries = todosForDate(todos, date);
  const completed = entries.filter((entry) => entry.completedOnDay).length;
  return {
    date,
    entries,
    total: entries.length,
    completed,
    pending: entries.length - completed
  };
}

/**
 * 生成日期标题：相对参考日（通常是今天）显示 今天/明天/昨天，跨年时带年份。
 */
export function formatDateLabel(date: DateKey, referenceDate?: DateKey): string {
  const parsed = parseDateKey(date);
  const weekday = WEEKDAY_LABELS[parsed.getDay()] ?? '';
  const monthDay = `${parsed.getMonth() + 1}月${parsed.getDate()}日`;
  const withWeekday = `${monthDay} ${weekday}`;

  if (referenceDate && isDateKey(referenceDate)) {
    if (date === referenceDate) return `今天 · ${withWeekday}`;
    if (date === addDays(referenceDate, 1)) return `明天 · ${withWeekday}`;
    if (date === addDays(referenceDate, -1)) return `昨天 · ${withWeekday}`;
    if (date.slice(0, 4) !== referenceDate.slice(0, 4)) {
      return `${parsed.getFullYear()}年${withWeekday}`;
    }
  }

  return withWeekday;
}

/** 简短日期文本（用于顺延来源提示），例如 `12月20日`。 */
export function formatShortDate(date: DateKey): string {
  const parsed = parseDateKey(date);
  return `${parsed.getMonth() + 1}月${parsed.getDate()}日`;
}
