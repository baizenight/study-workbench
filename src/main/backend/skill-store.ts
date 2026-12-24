import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import {
  BUILTIN_SKILL_ID_SET,
  buildUniqueImportedSkillName,
  cloneSkill,
  cloneSkillSnapshot,
  createDefaultBuiltinSkills,
  isSafeSkillId,
  normalizeSkillDraft,
  parseSkillImport,
  serializeSkillExport,
  type Skill,
  type SkillExportFile,
  type SkillSnapshot
} from '../../shared/skills';
import {
  buildRestoredBuiltinSkill,
  normalizeLoadedSkillState,
  parseImportSkillInput,
  parseSkillState,
  requireSkillIdInput,
  type SkillState
} from './skill-domain';
import {
  SerialQueue,
  readJsonFile,
  sanitizeBackupStamp,
  writeJsonAtomic,
  writeUniqueBackup,
  type AtomicWriteHooks
} from './fs-store';

export interface OpenSkillStoreOptions {
  dataRoot: string;
  makeId?: () => string;
  now?: () => string;
  onWarning?: (warning: string) => void;
  /** 写入前故障注入钩子（测试用）；不改变事务顺序：写盘成功后才发布内存状态。 */
  hooks?: AtomicWriteHooks;
}

export interface SkillStore {
  getSnapshot(): Promise<SkillSnapshot>;
  createSkill(input: unknown): Promise<SkillSnapshot>;
  updateSkill(input: unknown): Promise<SkillSnapshot>;
  deleteSkill(input: unknown): Promise<SkillSnapshot>;
  restoreSkill(input: unknown): Promise<SkillSnapshot>;
  importSkill(input: unknown): Promise<SkillSnapshot>;
  exportSkill(input: unknown): Promise<SkillExportFile>;
  /** 按标识读取技巧；不存在时返回 null（对话运行时校验用）。 */
  getSkill(id: string): Promise<Skill | null>;
  dispose(): Promise<void>;
}

function stateDocument(state: SkillState): { version: 1; skills: Skill[] } {
  return { version: 1, skills: state.skills };
}

async function writeStateFile(
  filePath: string,
  state: SkillState,
  hooks: AtomicWriteHooks = {}
): Promise<void> {
  await writeJsonAtomic(filePath, stateDocument(state), hooks);
}

class FileSkillStore implements SkillStore {
  private readonly filePath: string;
  private readonly makeId: () => string;
  private readonly now: () => string;
  private readonly writeHooks: AtomicWriteHooks;
  private readonly queue = new SerialQueue();
  private disposed = false;
  private disposePromise: Promise<void> | null = null;
  private state: SkillState;

  constructor(
    filePath: string,
    state: SkillState,
    options: { makeId: () => string; now: () => string; hooks?: AtomicWriteHooks }
  ) {
    this.filePath = filePath;
    this.state = state;
    this.makeId = options.makeId;
    this.now = options.now;
    this.writeHooks = options.hooks ?? {};
  }

  getSnapshot(): Promise<SkillSnapshot> {
    return this.enqueue(() => cloneSkillSnapshot(this.state));
  }

  createSkill(input: unknown): Promise<SkillSnapshot> {
    return this.enqueue(async () => {
      const draft = normalizeSkillDraft(input);
      const timestamp = this.now();
      const skill: Skill = {
        ...draft,
        id: this.generateCustomId(),
        builtin: false,
        createdAt: timestamp,
        updatedAt: timestamp
      };
      return this.commit({ skills: [...this.state.skills, skill] });
    });
  }

  updateSkill(input: unknown): Promise<SkillSnapshot> {
    return this.enqueue(async () => {
      const id = requireSkillIdInput(input);
      const draft = normalizeSkillDraft(input);
      const index = this.findSkillIndex(id);
      if (index === -1) throw new Error('技巧不存在');
      const existing = this.state.skills[index]!;
      const updated: Skill = {
        id: existing.id,
        ...draft,
        builtin: existing.builtin,
        createdAt: existing.createdAt,
        updatedAt: this.now()
      };
      const skills = [...this.state.skills];
      skills[index] = updated;
      return this.commit({ skills });
    });
  }

  deleteSkill(input: unknown): Promise<SkillSnapshot> {
    return this.enqueue(async () => {
      const id = requireSkillIdInput(input);
      const index = this.findSkillIndex(id);
      if (index === -1) throw new Error('技巧不存在');
      const target = this.state.skills[index]!;
      if (target.builtin) throw new Error('内置技巧不可删除');
      const skills = this.state.skills.filter((skill) => skill.id !== id);
      return this.commit({ skills });
    });
  }

  restoreSkill(input: unknown): Promise<SkillSnapshot> {
    return this.enqueue(async () => {
      const id = requireSkillIdInput(input);
      const index = this.findSkillIndex(id);
      if (index === -1) throw new Error('技巧不存在');
      if (!BUILTIN_SKILL_ID_SET.has(id)) {
        throw new Error('仅内置技巧可恢复默认');
      }
      const timestamp = this.now();
      const defaults = createDefaultBuiltinSkills(timestamp);
      const defaultSkill = defaults.find((skill) => skill.id === id)!;
      const restored = buildRestoredBuiltinSkill(
        this.state.skills[index]!,
        defaultSkill,
        timestamp
      );
      const skills = [...this.state.skills];
      skills[index] = restored;
      return this.commit({ skills });
    });
  }

  importSkill(input: unknown): Promise<SkillSnapshot> {
    return this.enqueue(async () => {
      const { content } = parseImportSkillInput(input);
      const draft = parseSkillImport(content);
      const existingNames = this.state.skills.map((skill) => skill.name);
      const name = buildUniqueImportedSkillName(draft.name, existingNames);
      const timestamp = this.now();
      const imported: Skill = {
        ...draft,
        name,
        id: this.generateCustomId(),
        builtin: false,
        createdAt: timestamp,
        updatedAt: timestamp
      };
      return this.commit({ skills: [...this.state.skills, imported] });
    });
  }

  exportSkill(input: unknown): Promise<SkillExportFile> {
    return this.enqueue(() => {
      const id = requireSkillIdInput(input);
      const skill = this.findSkill(id);
      if (!skill) throw new Error('技巧不存在');
      return serializeSkillExport(skill);
    });
  }

  getSkill(id: string): Promise<Skill | null> {
    return this.enqueue(() => {
      const found = this.findSkill(id);
      return found ? cloneSkill(found) : null;
    });
  }

  dispose(): Promise<void> {
    this.disposed = true;
    this.disposePromise ??= this.queue.drain();
    return this.disposePromise;
  }

  private enqueue<T>(operation: () => Promise<T> | T): Promise<T> {
    if (this.disposed) {
      return Promise.reject(new Error('技巧存储已关闭'));
    }
    return this.queue.enqueue(async () => operation());
  }

  private async commit(next: SkillState): Promise<SkillSnapshot> {
    await writeStateFile(this.filePath, next, this.writeHooks);
    this.state = next;
    return cloneSkillSnapshot(next);
  }

  private findSkill(id: string): Skill | undefined {
    return this.state.skills.find((skill) => skill.id === id);
  }

  private findSkillIndex(id: string): number {
    return this.state.skills.findIndex((skill) => skill.id === id);
  }

  private generateCustomId(): string {
    for (let attempt = 0; attempt < 1000; attempt += 1) {
      const raw = this.makeId();
      const suffix = attempt === 0 ? '' : `-${attempt + 1}`;
      const sanitized = String(raw).replace(/[^A-Za-z0-9._-]/g, '-');
      const candidate = `skill-${sanitized || 'custom'}${suffix}`.slice(0, 128);
      if (
        isSafeSkillId(candidate) &&
        !BUILTIN_SKILL_ID_SET.has(candidate) &&
        !this.findSkill(candidate)
      ) {
        return candidate;
      }
    }
    throw new Error('无法生成唯一的技巧标识');
  }
}

async function recoverCorruptFile(
  filePath: string,
  options: {
    now: () => string;
    onWarning?: (warning: string) => void;
    hooks?: AtomicWriteHooks;
  }
): Promise<SkillState> {
  const defaults = createDefaultState(options.now());
  try {
    const raw = await fs.readFile(filePath);
    const backupPath = await writeUniqueBackup({
      basePath: `${filePath}.bak-${sanitizeBackupStamp(options.now())}`,
      data: raw,
      startIndex: 0,
      maxAttempts: 1000,
      conflictError: '无法生成唯一的技巧备份文件'
    });
    options.onWarning?.(
      `技巧数据文件已损坏或格式无效，已将原始内容备份到 ${backupPath} 并重置为默认技巧`
    );
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      throw error;
    }
  }
  await writeStateFile(filePath, defaults, options.hooks);
  return defaults;
}

function createDefaultState(timestamp: string): SkillState {
  return { skills: createDefaultBuiltinSkills(timestamp) };
}

export async function openSkillStore(options: OpenSkillStoreOptions): Promise<SkillStore> {
  if (typeof options.dataRoot !== 'string' || options.dataRoot.trim().length === 0) {
    throw new Error('技巧数据目录无效');
  }
  const dataRoot = path.resolve(options.dataRoot);
  const filePath = path.join(dataRoot, 'skills.json');
  const now = options.now ?? (() => new Date().toISOString());
  const makeId = options.makeId ?? randomUUID;
  const hooks = options.hooks ?? {};

  const readResult = await readJsonFile(filePath);
  let state: SkillState;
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
    const parsed = parseSkillState(readResult.value);
    if (!parsed) {
      state = await recoverCorruptFile(filePath, {
        now,
        hooks,
        ...(options.onWarning ? { onWarning: options.onWarning } : {})
      });
    } else {
      const normalized = normalizeLoadedSkillState(parsed, now());
      state = normalized.state;
      if (normalized.changed) {
        await writeStateFile(filePath, state, hooks);
      }
    }
  }
  return new FileSkillStore(filePath, state, { makeId, now, hooks });
}
