import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import {
  BUILTIN_PRESET_ID_SET,
  DEFAULT_PRESET_ID,
  DEFAULT_PINNED_PRESET_IDS,
  buildUniqueCopyName,
  buildUniqueImportedName,
  cloneOutputConstraints,
  clonePreset,
  clonePresetSnapshot,
  createDefaultBuiltinPresets,
  isSafePresetId,
  normalizePresetDraft,
  parsePresetImport,
  serializePresetExport,
  type Preset,
  type PresetDraft,
  type PresetExportFile,
  type PresetSnapshot
} from '../../shared/presets';
import {
  buildRestoredBuiltin,
  normalizeLoadedPresetState,
  parseImportPresetInput,
  parsePinnedPresetsInput,
  parsePresetState,
  requirePresetIdInput,
  type PresetState
} from './preset-domain';
import {
  SerialQueue,
  readJsonFile,
  sanitizeBackupStamp,
  writeJsonAtomic,
  writeUniqueBackup,
  type AtomicWriteHooks
} from './fs-store';

export interface OpenPresetStoreOptions {
  dataRoot: string;
  makeId?: () => string;
  now?: () => string;
  onWarning?: (warning: string) => void;
  /** 写入前故障注入钩子（测试用）；不改变事务顺序：写盘成功后才发布内存状态。 */
  hooks?: AtomicWriteHooks;
}

export interface PresetStore {
  getSnapshot(): Promise<PresetSnapshot>;
  createPreset(input: unknown): Promise<PresetSnapshot>;
  updatePreset(input: unknown): Promise<PresetSnapshot>;
  copyPreset(input: unknown): Promise<PresetSnapshot>;
  deletePreset(input: unknown): Promise<PresetSnapshot>;
  restorePreset(input: unknown): Promise<PresetSnapshot>;
  setPinnedPresets(input: unknown): Promise<PresetSnapshot>;
  importPreset(input: unknown): Promise<PresetSnapshot>;
  exportPreset(input: unknown): Promise<PresetExportFile>;
  /** 按标识读取预设；不存在时返回 null（对话切换校验用）。 */
  getPreset(id: string): Promise<Preset | null>;
  dispose(): Promise<void>;
}

function stateDocument(state: PresetState): {
  version: 1;
  presets: Preset[];
  pinnedPresetIds: string[];
} {
  return {
    version: 1,
    presets: state.presets,
    pinnedPresetIds: state.pinnedPresetIds
  };
}

async function writeStateFile(
  filePath: string,
  state: PresetState,
  hooks: AtomicWriteHooks = {}
): Promise<void> {
  await writeJsonAtomic(filePath, stateDocument(state), hooks);
}

class FilePresetStore implements PresetStore {
  private readonly filePath: string;
  private readonly makeId: () => string;
  private readonly now: () => string;
  private readonly writeHooks: AtomicWriteHooks;
  private readonly queue = new SerialQueue();
  private disposed = false;
  private disposePromise: Promise<void> | null = null;
  private state: PresetState;

  constructor(
    filePath: string,
    state: PresetState,
    options: { makeId: () => string; now: () => string; hooks?: AtomicWriteHooks }
  ) {
    this.filePath = filePath;
    this.state = state;
    this.makeId = options.makeId;
    this.now = options.now;
    this.writeHooks = options.hooks ?? {};
  }

  getSnapshot(): Promise<PresetSnapshot> {
    return this.enqueue(() => clonePresetSnapshot(this.state));
  }

  createPreset(input: unknown): Promise<PresetSnapshot> {
    return this.enqueue(async () => {
      const draft = normalizePresetDraft(input);
      const timestamp = this.now();
      const preset: Preset = {
        ...draft,
        id: this.generateCustomId(),
        builtin: false,
        createdAt: timestamp,
        updatedAt: timestamp
      };
      return this.commit({ ...this.state, presets: [...this.state.presets, preset] });
    });
  }

  updatePreset(input: unknown): Promise<PresetSnapshot> {
    return this.enqueue(async () => {
      const id = requirePresetIdInput(input);
      const draft = normalizePresetDraft(input);
      const index = this.findPresetIndex(id);
      if (index === -1) throw new Error('预设不存在');
      const existing = this.state.presets[index]!;
      const updated: Preset = {
        id: existing.id,
        ...draft,
        builtin: existing.builtin,
        createdAt: existing.createdAt,
        updatedAt: this.now()
      };
      const presets = [...this.state.presets];
      presets[index] = updated;
      return this.commit({ ...this.state, presets });
    });
  }

  copyPreset(input: unknown): Promise<PresetSnapshot> {
    return this.enqueue(async () => {
      const id = requirePresetIdInput(input);
      const source = this.findPreset(id);
      if (!source) throw new Error('预设不存在');
      const timestamp = this.now();
      const draft: PresetDraft = {
        name: buildUniqueCopyName(
          source.name,
          this.state.presets.map((preset) => preset.name)
        ),
        description: source.description,
        icon: source.icon,
        prompt: source.prompt,
        tools: [...source.tools],
        outputConstraints: cloneOutputConstraints(source.outputConstraints),
        defaultModelConfigId: source.defaultModelConfigId
      };
      const copy: Preset = {
        ...draft,
        id: this.generateCustomId(),
        builtin: false,
        createdAt: timestamp,
        updatedAt: timestamp
      };
      return this.commit({ ...this.state, presets: [...this.state.presets, copy] });
    });
  }

  deletePreset(input: unknown): Promise<PresetSnapshot> {
    return this.enqueue(async () => {
      const id = requirePresetIdInput(input);
      const index = this.findPresetIndex(id);
      if (index === -1) throw new Error('预设不存在');
      const target = this.state.presets[index]!;
      if (target.builtin) throw new Error('内置预设不可删除');
      const presets = this.state.presets.filter((preset) => preset.id !== id);
      let pinnedPresetIds = this.state.pinnedPresetIds.filter((presetId) => presetId !== id);
      if (pinnedPresetIds.length === 0) {
        pinnedPresetIds = [...DEFAULT_PINNED_PRESET_IDS];
      }
      return this.commit({ presets, pinnedPresetIds });
    });
  }

  restorePreset(input: unknown): Promise<PresetSnapshot> {
    return this.enqueue(async () => {
      const id = requirePresetIdInput(input);
      const index = this.findPresetIndex(id);
      if (index === -1) throw new Error('预设不存在');
      if (!BUILTIN_PRESET_ID_SET.has(id)) {
        throw new Error('仅内置预设可恢复默认');
      }
      const timestamp = this.now();
      const defaults = createDefaultBuiltinPresets(timestamp);
      const defaultPreset = defaults.find((preset) => preset.id === id)!;
      const restored = buildRestoredBuiltin(
        this.state.presets[index]!,
        defaultPreset,
        timestamp
      );
      const presets = [...this.state.presets];
      presets[index] = restored;
      return this.commit({ ...this.state, presets });
    });
  }

  setPinnedPresets(input: unknown): Promise<PresetSnapshot> {
    return this.enqueue(async () => {
      const pinnedPresetIds = parsePinnedPresetsInput(input);
      const existingIds = new Set(this.state.presets.map((preset) => preset.id));
      for (const id of pinnedPresetIds) {
        if (!existingIds.has(id)) throw new Error('置顶预设不存在');
      }
      return this.commit({ ...this.state, pinnedPresetIds });
    });
  }

  importPreset(input: unknown): Promise<PresetSnapshot> {
    return this.enqueue(async () => {
      const { content } = parseImportPresetInput(input);
      const draft = parsePresetImport(content);
      const existingNames = this.state.presets.map((preset) => preset.name);
      const name = buildUniqueImportedName(draft.name, existingNames);
      const timestamp = this.now();
      const imported: Preset = {
        ...draft,
        name,
        id: this.generateCustomId(),
        builtin: false,
        createdAt: timestamp,
        updatedAt: timestamp
      };
      return this.commit({ ...this.state, presets: [...this.state.presets, imported] });
    });
  }

  exportPreset(input: unknown): Promise<PresetExportFile> {
    return this.enqueue(() => {
      const id = requirePresetIdInput(input);
      const preset = this.findPreset(id);
      if (!preset) throw new Error('预设不存在');
      return serializePresetExport(preset);
    });
  }

  getPreset(id: string): Promise<Preset | null> {
    return this.enqueue(() => {
      const found = this.findPreset(id);
      return found ? clonePreset(found) : null;
    });
  }

  dispose(): Promise<void> {
    this.disposed = true;
    this.disposePromise ??= this.queue.drain();
    return this.disposePromise;
  }

  private enqueue<T>(operation: () => Promise<T> | T): Promise<T> {
    if (this.disposed) {
      return Promise.reject(new Error('预设存储已关闭'));
    }
    return this.queue.enqueue(async () => operation());
  }

  private async commit(next: PresetState): Promise<PresetSnapshot> {
    await writeStateFile(this.filePath, next, this.writeHooks);
    this.state = next;
    return clonePresetSnapshot(next);
  }

  private findPreset(id: string): Preset | undefined {
    return this.state.presets.find((preset) => preset.id === id);
  }

  private findPresetIndex(id: string): number {
    return this.state.presets.findIndex((preset) => preset.id === id);
  }

  private generateCustomId(): string {
    for (let attempt = 0; attempt < 1000; attempt += 1) {
      const raw = this.makeId();
      const suffix = attempt === 0 ? '' : `-${attempt + 1}`;
      const sanitized = String(raw).replace(/[^A-Za-z0-9._-]/g, '-');
      const candidate = `preset-${sanitized || 'custom'}${suffix}`.slice(0, 128);
      if (
        isSafePresetId(candidate) &&
        !BUILTIN_PRESET_ID_SET.has(candidate) &&
        !this.findPreset(candidate)
      ) {
        return candidate;
      }
    }
    throw new Error('无法生成唯一的预设标识');
  }
}

async function recoverCorruptFile(
  filePath: string,
  options: {
    now: () => string;
    onWarning?: (warning: string) => void;
    hooks?: AtomicWriteHooks;
  }
): Promise<PresetState> {
  const defaults = createDefaultState(options.now());
  try {
    const raw = await fs.readFile(filePath);
    const backupPath = await writeUniqueBackup({
      basePath: `${filePath}.bak-${sanitizeBackupStamp(options.now())}`,
      data: raw,
      startIndex: 0,
      maxAttempts: 1000,
      conflictError: '无法生成唯一的预设备份文件'
    });
    options.onWarning?.(
      `预设数据文件已损坏或格式无效，已将原始内容备份到 ${backupPath} 并重置为默认预设`
    );
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      throw error;
    }
  }
  await writeStateFile(filePath, defaults, options.hooks);
  return defaults;
}

function createDefaultState(timestamp: string): PresetState {
  return {
    presets: createDefaultBuiltinPresets(timestamp),
    pinnedPresetIds: [...DEFAULT_PINNED_PRESET_IDS]
  };
}

export async function openPresetStore(options: OpenPresetStoreOptions): Promise<PresetStore> {
  if (typeof options.dataRoot !== 'string' || options.dataRoot.trim().length === 0) {
    throw new Error('预设数据目录无效');
  }
  const dataRoot = path.resolve(options.dataRoot);
  const filePath = path.join(dataRoot, 'presets.json');
  const now = options.now ?? (() => new Date().toISOString());
  const makeId = options.makeId ?? randomUUID;
  const hooks = options.hooks ?? {};

  const readResult = await readJsonFile(filePath);
  let state: PresetState;
  if (readResult.status === 'missing') {
    state = createDefaultState(now());
    await writeStateFile(filePath, state, hooks);
  } else if (readResult.status === 'invalid') {
    state = await recoverCorruptFile(filePath, {
      now,
      hooks,
      ...(options.onWarning ? { onWarning: options.onWarning } : {})
    });
  } else {
    const parsed = parsePresetState(readResult.value);
    if (!parsed) {
      state = await recoverCorruptFile(filePath, {
        now,
        hooks,
        ...(options.onWarning ? { onWarning: options.onWarning } : {})
      });
    } else {
      const normalized = normalizeLoadedPresetState(parsed, now());
      state = normalized.state;
      if (normalized.changed) {
        await writeStateFile(filePath, state, hooks);
      }
    }
  }
  return new FilePresetStore(filePath, state, { makeId, now, hooks });
}
