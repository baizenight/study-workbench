import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import {
  DEFAULT_SETTINGS,
  DEFAULT_WORKSPACE_NAME,
  isMode,
  isTheme,
  MODES,
  MAX_WORKSPACE_NAME_LENGTH,
  type Mode,
  type Settings,
  type Snapshot,
  type Theme,
  type Workspace
} from '../../shared/domain';

const DEFAULT_EXAM_WORKSPACE_NAME = DEFAULT_WORKSPACE_NAME;

const SETTINGS_FILE = 'settings.json';
const WORKSPACES_DIR = 'workspaces';
const WORKSPACE_META_FILE = 'workspace.json';
const DOSSIER_FILE = '学习档案.md';
const LIBRARY_DIR = 'library';
const LIBRARY_INDEX_FILE = 'INDEX.md';
const ARTIFACTS_DIR = 'artifacts';
const THREADS_DIR = 'threads';
const THREADS_FILE = 'threads.json';

const INITIAL_DOSSIER = '# 学习档案\n\n在这里记录你「学到哪了」。\n';
const INITIAL_LIBRARY_INDEX = '# 资料索引\n\n暂无资料。\n';
const INITIAL_THREADS = `${JSON.stringify({ threads: [] }, null, 2)}\n`;

const SAFE_WORKSPACE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;

export interface CreateWorkspaceInput {
  mode: Mode;
  name: string;
}

export interface RenameWorkspaceInput {
  id: string;
  name: string;
}

export interface DeleteWorkspaceInput {
  id: string;
}

export interface SelectWorkspaceInput {
  mode: Mode;
  id: string;
}

export interface SetActiveModeInput {
  mode: Mode;
}

export interface SetThemeInput {
  theme: Theme;
}

export interface WorkbenchStore {
  getSnapshot(): Promise<Snapshot>;
  createWorkspace(input: CreateWorkspaceInput): Promise<Snapshot>;
  renameWorkspace(input: RenameWorkspaceInput): Promise<Snapshot>;
  deleteWorkspace(input: DeleteWorkspaceInput): Promise<Snapshot>;
  selectWorkspace(input: SelectWorkspaceInput): Promise<Snapshot>;
  setActiveMode(input: SetActiveModeInput): Promise<Snapshot>;
  setTheme(input: SetThemeInput): Promise<Snapshot>;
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
  const fallback: Settings = {
    theme: DEFAULT_SETTINGS.theme,
    activeMode: DEFAULT_SETTINGS.activeMode,
    selectedWorkspaceByMode: {}
  };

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
  if (typeof raw.name !== 'string') return undefined;
  const name = raw.name.trim();
  if (name.length === 0 || [...name].length > MAX_WORKSPACE_NAME_LENGTH) return undefined;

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
  private settings: Settings = {
    theme: DEFAULT_SETTINGS.theme,
    activeMode: DEFAULT_SETTINGS.activeMode,
    selectedWorkspaceByMode: {}
  };

  private workspaces: Workspace[] = [];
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

    let settingsChanged = false;

    if (!this.workspaces.some((workspace) => workspace.mode === 'exam')) {
      await this.createWorkspaceRecord('exam', DEFAULT_EXAM_WORKSPACE_NAME, true);
      settingsChanged = true;
    }

    for (const mode of MODES) {
      const selected = this.settings.selectedWorkspaceByMode[mode];
      const candidates = this.workspaces.filter((workspace) => workspace.mode === mode);

      if (selected !== undefined && !candidates.some((workspace) => workspace.id === selected)) {
        delete this.settings.selectedWorkspaceByMode[mode];
        settingsChanged = true;
      }

      if (this.settings.selectedWorkspaceByMode[mode] === undefined && candidates.length > 0) {
        this.settings.selectedWorkspaceByMode[mode] = candidates[0]!.id;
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

  createWorkspace(input: CreateWorkspaceInput): Promise<Snapshot> {
    return this.enqueue(async () => {
      if (!isRecord(input)) throw new Error('参数无效');
      if (!isMode(input.mode)) throw new Error('工作区模式无效');
      const name = normalizeWorkspaceName(input.name);
      await this.createWorkspaceRecord(input.mode, name, true);
      await this.persistSettings();
      return this.snapshot();
    });
  }

  renameWorkspace(input: RenameWorkspaceInput): Promise<Snapshot> {
    return this.enqueue(async () => {
      if (!isRecord(input)) throw new Error('参数无效');
      const workspace = this.findWorkspace(input.id);
      const name = normalizeWorkspaceName(input.name);
      workspace.name = name;
      workspace.updatedAt = this.now();
      await writeJsonAtomic(this.workspaceMetaPath(workspace), workspace);
      return this.snapshot();
    });
  }

  deleteWorkspace(input: DeleteWorkspaceInput): Promise<Snapshot> {
    return this.enqueue(async () => {
      if (!isRecord(input)) throw new Error('参数无效');
      const workspace = this.findWorkspace(input.id);
      const workspaceDir = this.workspaceDir(workspace.mode, workspace.id);
      await fs.rm(workspaceDir, { recursive: true, force: true });
      this.workspaces = this.workspaces.filter((candidate) => candidate.id !== workspace.id);

      const selected = this.settings.selectedWorkspaceByMode[workspace.mode];
      if (selected === workspace.id) {
        delete this.settings.selectedWorkspaceByMode[workspace.mode];
      }

      if (this.settings.selectedWorkspaceByMode[workspace.mode] === undefined) {
        const replacement = this.workspaces.find((candidate) => candidate.mode === workspace.mode);
        if (replacement) {
          this.settings.selectedWorkspaceByMode[workspace.mode] = replacement.id;
        }
      }

      if (workspace.mode === 'exam' && !this.workspaces.some((candidate) => candidate.mode === 'exam')) {
        await this.createWorkspaceRecord('exam', DEFAULT_EXAM_WORKSPACE_NAME, true);
      }

      await this.persistSettings();
      return this.snapshot();
    });
  }

  selectWorkspace(input: SelectWorkspaceInput): Promise<Snapshot> {
    return this.enqueue(async () => {
      if (!isRecord(input)) throw new Error('参数无效');
      if (!isMode(input.mode)) throw new Error('工作区模式无效');
      const workspace = this.findWorkspace(input.id);
      if (workspace.mode !== input.mode) throw new Error('工作区不存在');
      this.settings.selectedWorkspaceByMode[input.mode] = workspace.id;
      await this.persistSettings();
      return this.snapshot();
    });
  }

  setActiveMode(input: SetActiveModeInput): Promise<Snapshot> {
    return this.enqueue(async () => {
      if (!isRecord(input)) throw new Error('参数无效');
      if (!isMode(input.mode)) throw new Error('工作区模式无效');
      this.settings.activeMode = input.mode;
      await this.persistSettings();
      return this.snapshot();
    });
  }

  setTheme(input: SetThemeInput): Promise<Snapshot> {
    return this.enqueue(async () => {
      if (!isRecord(input)) throw new Error('参数无效');
      if (!isTheme(input.theme)) throw new Error('主题无效');
      this.settings.theme = input.theme;
      await this.persistSettings();
      return this.snapshot();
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

  private async createWorkspaceRecord(mode: Mode, name: string, select: boolean): Promise<Workspace> {
    const id = await this.allocateWorkspaceId();
    const timestamp = this.now();
    const workspace: Workspace = { id, name, mode, createdAt: timestamp, updatedAt: timestamp };
    const workspaceDir = this.workspaceDir(mode, id);
    await fs.mkdir(workspaceDir, { recursive: true });
    await ensureWorkspaceLayout(workspaceDir);
    await writeJsonAtomic(path.join(workspaceDir, WORKSPACE_META_FILE), workspace);

    this.workspaces.push(workspace);
    this.workspaces.sort(compareWorkspaces);
    if (select) {
      this.settings.selectedWorkspaceByMode[mode] = id;
    }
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

  private findWorkspace(id: unknown): Workspace {
    if (typeof id !== 'string' || id.length === 0) {
      throw new Error('工作区不存在');
    }
    const workspace = this.workspaces.find((candidate) => candidate.id === id);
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
