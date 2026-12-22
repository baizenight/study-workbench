import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import {
  createDefaultSettings,
  DEFAULT_WORKSPACE_NAME,
  isMode,
  isTheme,
  MODES,
  MAX_WORKSPACE_NAME_LENGTH,
  type Mode,
  type Settings,
  type Snapshot,
  type Workspace
} from '../../shared/domain';
import {
  isDateKey,
  normalizeTodoTitle,
  todayKey,
  TODO_DATA_VERSION,
  type DateKey,
  type TodoItem,
  type TodoSnapshot
} from '../../shared/todo';

const SETTINGS_FILE = 'settings.json';
const TODOS_FILE = 'todos.json';
const WORKSPACES_DIR = 'workspaces';
const WORKSPACE_META_FILE = 'workspace.json';
const DOSSIER_FILE = '学习档案.md';
const LIBRARY_DIR = 'library';
const LIBRARY_INDEX_FILE = 'INDEX.md';
const ARTIFACTS_DIR = 'artifacts';
const THREADS_DIR = 'threads';
const THREADS_FILE = 'threads.json';

const INITIAL_DOSSIER = '# 学习档案\n\n在这里记录你「学到哪了」。\n';
const INITIAL_LIBRARY_INDEX = '# 索引文件\n\n暂无资料。\n';
const INITIAL_THREADS = `${JSON.stringify({ threads: [] }, null, 2)}\n`;

const SAFE_WORKSPACE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;

export interface WorkbenchStore {
  getSnapshot(): Promise<Snapshot>;
  createWorkspace(input: unknown): Promise<Snapshot>;
  renameWorkspace(input: unknown): Promise<Snapshot>;
  deleteWorkspace(input: unknown): Promise<Snapshot>;
  selectWorkspace(input: unknown): Promise<Snapshot>;
  setActiveMode(input: unknown): Promise<Snapshot>;
  setTheme(input: unknown): Promise<Snapshot>;
  getTodos(): Promise<TodoSnapshot>;
  createTodo(input: unknown): Promise<TodoSnapshot>;
  updateTodo(input: unknown): Promise<TodoSnapshot>;
  setTodoCompleted(input: unknown): Promise<TodoSnapshot>;
  deleteTodo(input: unknown): Promise<TodoSnapshot>;
}

export interface OpenWorkbenchStoreOptions {
  dataRoot: string;
  makeId?: () => string;
  now?: () => string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function normalizeWorkspaceName(value: unknown): string {
  if (typeof value !== 'string') {
    throw new Error('工作区名称必须是文本');
  }
  const name = value.trim();
  if (name.length === 0) {
    throw new Error('工作区名称不能为空');
  }
  if ([...name].length > MAX_WORKSPACE_NAME_LENGTH) {
    throw new Error(`工作区名称不能超过 ${MAX_WORKSPACE_NAME_LENGTH} 个字符`);
  }
  if (CONTROL_CHARS.test(name)) {
    throw new Error('工作区名称不能包含控制字符');
  }
  return name;
}

function normalizeSettings(raw: unknown): { settings: Settings; needsWrite: boolean } {
  const fallback = createDefaultSettings();

  if (!isRecord(raw)) {
    return { settings: fallback, needsWrite: true };
  }

  const settings: Settings = {
    theme: isTheme(raw.theme) ? raw.theme : fallback.theme,
    activeMode: isMode(raw.activeMode) ? raw.activeMode : fallback.activeMode,
    selectedWorkspaceByMode: {}
  };

  if (isRecord(raw.selectedWorkspaceByMode)) {
    for (const mode of MODES) {
      const selected = raw.selectedWorkspaceByMode[mode];
      if (typeof selected === 'string' && selected.length > 0) {
        settings.selectedWorkspaceByMode[mode] = selected;
      }
    }
  }

  return {
    settings,
    needsWrite: JSON.stringify(raw) !== JSON.stringify(settings)
  };
}

function parseWorkspaceMeta(
  raw: unknown,
  folderName: string,
  mode: Mode,
  fallbackTimestamp: string
): Workspace | undefined {
  if (!isRecord(raw)) return undefined;
  if (raw.id !== folderName) return undefined;
  if (raw.mode !== mode) return undefined;

  let name: string;
  try {
    name = normalizeWorkspaceName(raw.name);
  } catch {
    return undefined;
  }

  const createdAt = typeof raw.createdAt === 'string' && raw.createdAt.length > 0 ? raw.createdAt : fallbackTimestamp;
  const updatedAt = typeof raw.updatedAt === 'string' && raw.updatedAt.length > 0 ? raw.updatedAt : createdAt;

  return { id: folderName, name, mode, createdAt, updatedAt };
}

function compareWorkspaces(left: Workspace, right: Workspace): number {
  const modeDiff = MODES.indexOf(left.mode) - MODES.indexOf(right.mode);
  if (modeDiff !== 0) return modeDiff;
  if (left.createdAt !== right.createdAt) return left.createdAt < right.createdAt ? -1 : 1;
  return left.id < right.id ? -1 : left.id > right.id ? 1 : 0;
}

function parseStoredTodoItem(raw: unknown): TodoItem | undefined {
  if (!isRecord(raw)) return undefined;
  if (typeof raw.id !== 'string' || raw.id.length === 0) return undefined;

  let title: string;
  try {
    title = normalizeTodoTitle(raw.title);
  } catch {
    return undefined;
  }

  const createdOn = raw.createdOn;
  if (!isDateKey(createdOn)) return undefined;
  if (typeof raw.createdAt !== 'string' || raw.createdAt.length === 0) return undefined;
  if (typeof raw.updatedAt !== 'string' || raw.updatedAt.length === 0) return undefined;
  if (typeof raw.completed !== 'boolean') return undefined;

  let completedOn: DateKey | null = null;
  let completedAt: string | null = null;
  if (raw.completed) {
    if (!isDateKey(raw.completedOn)) return undefined;
    if (raw.completedOn < createdOn) return undefined;
    if (typeof raw.completedAt !== 'string' || raw.completedAt.length === 0) return undefined;
    completedOn = raw.completedOn;
    completedAt = raw.completedAt;
  } else if (raw.completedOn !== null || raw.completedAt !== null) {
    return undefined;
  }

  return {
    id: raw.id,
    title,
    createdOn,
    createdAt: raw.createdAt,
    completed: raw.completed,
    completedOn,
    completedAt,
    updatedAt: raw.updatedAt
  };
}

function normalizeTodoData(raw: unknown): { items: TodoItem[]; needsWrite: boolean } {
  if (!isRecord(raw) || raw.version !== TODO_DATA_VERSION || !Array.isArray(raw.items)) {
    return { items: [], needsWrite: true };
  }

  const items: TodoItem[] = [];
  const seenIds = new Set<string>();
  for (const entry of raw.items) {
    const item = parseStoredTodoItem(entry);
    if (!item || seenIds.has(item.id)) continue;
    seenIds.add(item.id);
    items.push(item);
  }

  const normalized = { version: TODO_DATA_VERSION, items };
  return {
    items,
    needsWrite: JSON.stringify(raw) !== JSON.stringify(normalized)
  };
}

async function readJsonIfPossible(file: string): Promise<unknown | undefined> {
  try {
    const raw = await fs.readFile(file, 'utf8');
    return JSON.parse(raw) as unknown;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || error instanceof SyntaxError) {
      return undefined;
    }
    throw error;
  }
}

async function writeTextAtomic(file: string, content: string): Promise<void> {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const tempFile = `${file}.${process.pid}.tmp`;
  await fs.writeFile(tempFile, content, 'utf8');
  await fs.rename(tempFile, file);
}

async function writeJsonAtomic(file: string, value: unknown): Promise<void> {
  await writeTextAtomic(file, `${JSON.stringify(value, null, 2)}\n`);
}

function sanitizeBackupTimestamp(timestamp: string): string {
  const sanitized = timestamp.replace(/[^0-9A-Za-z]+/g, '-').replace(/^-+|-+$/g, '');
  return sanitized.length > 0 ? sanitized : 'unknown';
}

async function writeUniqueTodoBackup(todosPath: string, content: Buffer, timestamp: string): Promise<string> {
  const base = `${todosPath}.bak-${sanitizeBackupTimestamp(timestamp)}`;
  for (let attempt = 0; attempt < 1000; attempt += 1) {
    const candidate = attempt === 0 ? base : `${base}-${attempt}`;
    try {
      await fs.writeFile(candidate, content, { flag: 'wx' });
      return candidate;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') continue;
      throw error;
    }
  }
  throw new Error('无法生成唯一的待办备份文件');
}

async function writeTextIfMissing(file: string, content: string): Promise<void> {
  await fs.mkdir(path.dirname(file), { recursive: true });
  try {
    await fs.writeFile(file, content, { encoding: 'utf8', flag: 'wx' });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') {
      throw error;
    }
  }
}

async function ensureWorkspaceLayout(workspaceDir: string): Promise<void> {
  await fs.mkdir(path.join(workspaceDir, LIBRARY_DIR), { recursive: true });
  await fs.mkdir(path.join(workspaceDir, ARTIFACTS_DIR), { recursive: true });
  await fs.mkdir(path.join(workspaceDir, THREADS_DIR), { recursive: true });
  await writeTextIfMissing(path.join(workspaceDir, DOSSIER_FILE), INITIAL_DOSSIER);
  await writeTextIfMissing(path.join(workspaceDir, LIBRARY_DIR, LIBRARY_INDEX_FILE), INITIAL_LIBRARY_INDEX);
  await writeTextIfMissing(path.join(workspaceDir, THREADS_DIR, THREADS_FILE), INITIAL_THREADS);
}

class FileWorkbenchStore implements WorkbenchStore {
  private settings: Settings = createDefaultSettings();

  private workspaces: Workspace[] = [];
  private todos: TodoItem[] = [];
  private queue: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly dataRoot: string,
    private readonly makeId: () => string,
    private readonly now: () => string
  ) {}

  async init(): Promise<void> {
    await fs.mkdir(this.dataRoot, { recursive: true });
    await this.loadSettings();
    await this.scanWorkspaces();
    await this.loadTodos();

    let settingsChanged = false;

    if (!this.workspaces.some((workspace) => workspace.mode === 'exam')) {
      await this.createWorkspaceRecord('exam', DEFAULT_WORKSPACE_NAME, true);
      settingsChanged = true;
    }

    for (const mode of MODES) {
      if (this.reconcileSelection(mode)) {
        settingsChanged = true;
      }
    }

    if (settingsChanged) {
      await this.persistSettings();
    }
  }

  getSnapshot(): Promise<Snapshot> {
    return this.enqueue(async () => this.snapshot());
  }

  createWorkspace(input: unknown): Promise<Snapshot> {
    return this.enqueue(async () => {
      if (!isRecord(input)) throw new Error('参数无效');
      if (!isMode(input.mode)) throw new Error('工作区模式无效');
      const name = normalizeWorkspaceName(input.name);
      await this.createWorkspaceRecord(input.mode, name, true);
      await this.persistSettings();
      return this.snapshot();
    });
  }

  renameWorkspace(input: unknown): Promise<Snapshot> {
    return this.enqueue(async () => {
      if (!isRecord(input)) throw new Error('参数无效');
      if (!isMode(input.mode)) throw new Error('工作区模式无效');
      const workspace = this.findWorkspace(input.id, input.mode);
      const name = normalizeWorkspaceName(input.name);
      workspace.name = name;
      workspace.updatedAt = this.now();
      await writeJsonAtomic(this.workspaceMetaPath(workspace), workspace);
      return this.snapshot();
    });
  }

  deleteWorkspace(input: unknown): Promise<Snapshot> {
    return this.enqueue(async () => {
      if (!isRecord(input)) throw new Error('参数无效');
      if (!isMode(input.mode)) throw new Error('工作区模式无效');
      const workspace = this.findWorkspace(input.id, input.mode);
      const workspaceDir = this.workspaceDir(workspace.mode, workspace.id);
      await fs.rm(workspaceDir, { recursive: true, force: true });
      this.workspaces = this.workspaces.filter(
        (candidate) => candidate.mode !== workspace.mode || candidate.id !== workspace.id
      );
      this.reconcileSelection(workspace.mode);

      if (workspace.mode === 'exam' && !this.workspaces.some((candidate) => candidate.mode === 'exam')) {
        await this.createWorkspaceRecord('exam', DEFAULT_WORKSPACE_NAME, true);
      }

      await this.persistSettings();
      return this.snapshot();
    });
  }

  selectWorkspace(input: unknown): Promise<Snapshot> {
    return this.enqueue(async () => {
      if (!isRecord(input)) throw new Error('参数无效');
      if (!isMode(input.mode)) throw new Error('工作区模式无效');
      const workspace = this.findWorkspace(input.id, input.mode);
      this.settings.selectedWorkspaceByMode[input.mode] = workspace.id;
      await this.persistSettings();
      return this.snapshot();
    });
  }

  setActiveMode(input: unknown): Promise<Snapshot> {
    return this.enqueue(async () => {
      if (!isRecord(input)) throw new Error('参数无效');
      if (!isMode(input.mode)) throw new Error('工作区模式无效');
      this.settings.activeMode = input.mode;
      await this.persistSettings();
      return this.snapshot();
    });
  }

  setTheme(input: unknown): Promise<Snapshot> {
    return this.enqueue(async () => {
      if (!isRecord(input)) throw new Error('参数无效');
      if (!isTheme(input.theme)) throw new Error('主题无效');
      this.settings.theme = input.theme;
      await this.persistSettings();
      return this.snapshot();
    });
  }

  getTodos(): Promise<TodoSnapshot> {
    return this.enqueue(async () => this.todoSnapshot());
  }

  createTodo(input: unknown): Promise<TodoSnapshot> {
    return this.enqueue(async () => {
      if (!isRecord(input)) throw new Error('参数无效');
      const title = normalizeTodoTitle(input.title);
      let requestedDate: DateKey | undefined;
      if (input.date !== undefined) {
        if (!isDateKey(input.date)) throw new Error('日期无效');
        requestedDate = input.date;
      }
      const id = this.allocateTodoId();
      const timestamp = this.now();
      const item: TodoItem = {
        id,
        title,
        createdOn: requestedDate ?? todayKey(timestamp),
        createdAt: timestamp,
        completed: false,
        completedOn: null,
        completedAt: null,
        updatedAt: timestamp
      };
      const nextTodos = [...this.todos, item];
      await this.persistTodos(nextTodos);
      this.todos = nextTodos;
      return this.todoSnapshot();
    });
  }

  updateTodo(input: unknown): Promise<TodoSnapshot> {
    return this.enqueue(async () => {
      if (!isRecord(input)) throw new Error('参数无效');
      const todo = this.findTodo(input.id);
      const title = normalizeTodoTitle(input.title);
      const timestamp = this.now();
      const nextTodos = this.todos.map((candidate) =>
        candidate.id === todo.id ? { ...candidate, title, updatedAt: timestamp } : candidate
      );
      await this.persistTodos(nextTodos);
      this.todos = nextTodos;
      return this.todoSnapshot();
    });
  }

  setTodoCompleted(input: unknown): Promise<TodoSnapshot> {
    return this.enqueue(async () => {
      if (!isRecord(input)) throw new Error('参数无效');
      const todo = this.findTodo(input.id);
      if (typeof input.completed !== 'boolean') throw new Error('完成状态无效');
      if (input.date !== undefined && !isDateKey(input.date)) throw new Error('日期无效');

      if (input.completed) {
        const timestamp = this.now();
        const completionDate = input.date ?? todayKey(timestamp);
        if (todo.completed) {
          if (todo.completedOn !== null && completionDate < todo.completedOn) {
            throw new Error(`完成日不能早于当前完成日（${todo.completedOn}）`);
          }
          return this.todoSnapshot();
        }
        if (completionDate < todo.createdOn) {
          throw new Error(`完成日不能早于创建日（${todo.createdOn}）`);
        }
        const nextTodo: TodoItem = {
          ...todo,
          completed: true,
          completedOn: completionDate,
          completedAt: timestamp,
          updatedAt: timestamp
        };
        const nextTodos = this.todos.map((candidate) => (candidate.id === todo.id ? nextTodo : candidate));
        await this.persistTodos(nextTodos);
        this.todos = nextTodos;
      } else if (todo.completed) {
        const nextTodo: TodoItem = {
          ...todo,
          completed: false,
          completedOn: null,
          completedAt: null,
          updatedAt: this.now()
        };
        const nextTodos = this.todos.map((candidate) => (candidate.id === todo.id ? nextTodo : candidate));
        await this.persistTodos(nextTodos);
        this.todos = nextTodos;
      }

      return this.todoSnapshot();
    });
  }

  deleteTodo(input: unknown): Promise<TodoSnapshot> {
    return this.enqueue(async () => {
      if (!isRecord(input)) throw new Error('参数无效');
      const todo = this.findTodo(input.id);
      const nextTodos = this.todos.filter((candidate) => candidate.id !== todo.id);
      await this.persistTodos(nextTodos);
      this.todos = nextTodos;
      return this.todoSnapshot();
    });
  }

  private enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.queue.then(operation, operation);
    this.queue = result.then(
      () => undefined,
      () => undefined
    );
    return result;
  }

  private snapshot(): Snapshot {
    return {
      settings: {
        theme: this.settings.theme,
        activeMode: this.settings.activeMode,
        selectedWorkspaceByMode: { ...this.settings.selectedWorkspaceByMode }
      },
      workspaces: this.workspaces.map((workspace) => ({ ...workspace }))
    };
  }

  private todoSnapshot(): TodoSnapshot {
    return { items: this.todos.map((todo) => ({ ...todo })) };
  }

  private async loadTodos(): Promise<void> {
    const todosPath = path.join(this.dataRoot, TODOS_FILE);
    let rawBuffer: Buffer | null = null;
    try {
      rawBuffer = await fs.readFile(todosPath);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        throw error;
      }
    }

    if (rawBuffer === null) {
      const emptyItems: TodoItem[] = [];
      await this.persistTodos(emptyItems);
      this.todos = emptyItems;
      return;
    }

    let parsed: unknown;
    let parsedOk = true;
    try {
      parsed = JSON.parse(rawBuffer.toString('utf8')) as unknown;
    } catch {
      parsedOk = false;
    }

    const { items, needsWrite } = parsedOk
      ? normalizeTodoData(parsed)
      : { items: [] as TodoItem[], needsWrite: true };

    if (needsWrite) {
      await writeUniqueTodoBackup(todosPath, rawBuffer, this.now());
      await this.persistTodos(items);
    }
    this.todos = items;
  }

  private async persistTodos(items: readonly TodoItem[]): Promise<void> {
    await writeJsonAtomic(path.join(this.dataRoot, TODOS_FILE), {
      version: TODO_DATA_VERSION,
      items
    });
  }

  private allocateTodoId(): string {
    for (let attempt = 0; attempt < 10; attempt += 1) {
      const id = this.makeId();
      if (typeof id !== 'string' || id.trim().length === 0) {
        throw new Error('生成的待办标识无效');
      }
      if (!this.todos.some((todo) => todo.id === id)) return id;
    }
    throw new Error('无法生成唯一的待办标识');
  }

  private findTodo(id: unknown): TodoItem {
    if (typeof id !== 'string' || id.length === 0) {
      throw new Error('待办不存在');
    }
    const todo = this.todos.find((candidate) => candidate.id === id);
    if (!todo) {
      throw new Error('待办不存在');
    }
    return todo;
  }

  private async loadSettings(): Promise<void> {
    const settingsPath = path.join(this.dataRoot, SETTINGS_FILE);
    const raw = await readJsonIfPossible(settingsPath);
    const { settings, needsWrite } = normalizeSettings(raw);
    this.settings = settings;
    if (needsWrite) {
      await this.persistSettings();
    }
  }

  private async scanWorkspaces(): Promise<void> {
    const loaded: Workspace[] = [];
    const timestamp = this.now();

    for (const mode of MODES) {
      const modeDir = this.modeDir(mode);
      await fs.mkdir(modeDir, { recursive: true });
      const entries = await fs.readdir(modeDir, { withFileTypes: true });
      for (const entry of entries) {
        if (!entry.isDirectory()) continue;
        const workspaceDir = path.join(modeDir, entry.name);
        const raw = await readJsonIfPossible(path.join(workspaceDir, WORKSPACE_META_FILE));
        const workspace = parseWorkspaceMeta(raw, entry.name, mode, timestamp);
        if (!workspace) continue;
        await ensureWorkspaceLayout(workspaceDir);
        loaded.push(workspace);
      }
    }

    loaded.sort(compareWorkspaces);
    this.workspaces = loaded;
  }

  private reconcileSelection(mode: Mode): boolean {
    const selected = this.settings.selectedWorkspaceByMode[mode];
    const candidates = this.workspaces.filter((workspace) => workspace.mode === mode);
    let changed = false;

    if (selected !== undefined && !candidates.some((workspace) => workspace.id === selected)) {
      delete this.settings.selectedWorkspaceByMode[mode];
      changed = true;
    }

    if (this.settings.selectedWorkspaceByMode[mode] === undefined && candidates.length > 0) {
      this.settings.selectedWorkspaceByMode[mode] = candidates[0]!.id;
      changed = true;
    }

    return changed;
  }

  private async createWorkspaceRecord(mode: Mode, name: string, select: boolean): Promise<Workspace> {
    const workspace = await this.writeWorkspaceDirectory(mode, name);
    if (select) {
      this.settings.selectedWorkspaceByMode[mode] = workspace.id;
    }
    return workspace;
  }

  private async writeWorkspaceDirectory(mode: Mode, name: string): Promise<Workspace> {
    const id = await this.allocateWorkspaceId();
    const timestamp = this.now();
    const workspace: Workspace = { id, name, mode, createdAt: timestamp, updatedAt: timestamp };
    const workspaceDir = this.workspaceDir(mode, id);
    await fs.mkdir(workspaceDir, { recursive: true });
    await writeJsonAtomic(path.join(workspaceDir, WORKSPACE_META_FILE), workspace);
    await ensureWorkspaceLayout(workspaceDir);

    this.workspaces.push(workspace);
    this.workspaces.sort(compareWorkspaces);
    return workspace;
  }

  private async allocateWorkspaceId(): Promise<string> {
    for (let attempt = 0; attempt < 10; attempt += 1) {
      const id = this.makeId();
      if (typeof id !== 'string' || !SAFE_WORKSPACE_ID.test(id)) {
        throw new Error('生成的工作区标识无效');
      }
      if (this.workspaces.some((workspace) => workspace.id === id)) continue;
      let exists = false;
      for (const mode of MODES) {
        try {
          await fs.access(this.workspaceDir(mode, id));
          exists = true;
          break;
        } catch {
          // Not present in this mode directory.
        }
      }
      if (exists) continue;
      return id;
    }
    throw new Error('无法生成唯一的工作区标识');
  }

  private findWorkspace(id: unknown, mode: Mode): Workspace {
    if (typeof id !== 'string' || id.length === 0) {
      throw new Error('工作区不存在');
    }
    const workspace = this.workspaces.find((candidate) => candidate.id === id && candidate.mode === mode);
    if (!workspace) {
      throw new Error('工作区不存在');
    }
    return workspace;
  }

  private modeDir(mode: Mode): string {
    return path.join(this.dataRoot, WORKSPACES_DIR, mode);
  }

  private workspaceDir(mode: Mode, id: string): string {
    return path.join(this.modeDir(mode), id);
  }

  private workspaceMetaPath(workspace: Workspace): string {
    return path.join(this.workspaceDir(workspace.mode, workspace.id), WORKSPACE_META_FILE);
  }

  private async persistSettings(): Promise<void> {
    await writeJsonAtomic(path.join(this.dataRoot, SETTINGS_FILE), this.settings);
  }
}

export async function openWorkbenchStore(options: OpenWorkbenchStoreOptions): Promise<WorkbenchStore> {
  if (!options || typeof options.dataRoot !== 'string' || options.dataRoot.trim().length === 0) {
    throw new Error('数据目录无效');
  }
  const store = new FileWorkbenchStore(
    path.resolve(options.dataRoot),
    options.makeId ?? randomUUID,
    options.now ?? (() => new Date().toISOString())
  );
  await store.init();
  return store;
}
