import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import {
  createDefaultProfile,
  createDefaultSettings,
  DEFAULT_WORKSPACE_NAME,
  isMode,
  isTheme,
  MAX_AVATAR_BYTES,
  MAX_WORKSPACE_NAME_LENGTH,
  MODEL_CAPABILITIES,
  MODES,
  type ConnectionTestResult,
  type LocalProfile,
  type Mode,
  type ModelCapability,
  type ModelConfig,
  type Settings,
  type Snapshot,
  type Workspace
} from '../../shared/domain';
import type {
  LibraryDigestContent,
  LibraryImportResult,
  LibraryIndexContent,
  LibrarySnapshot,
  LibrarySourceContent
} from '../../shared/library';
import {
  MAX_API_KEY_LENGTH,
  normalizeBaseUrl,
  requireProviderTemplate,
  type ProviderTemplateId
} from '../../shared/providers';
import {
  CONTROL_CHARS_PATTERN,
  normalizeModelConfigName,
  normalizeModelName,
  normalizeNickname
} from '../../shared/validation';
import {
  KeyringCredentialStore,
  modelApiKeyAccount,
  type CredentialStore
} from './credentials';
import {
  createProviderAdapter,
  type ProviderAdapter,
  type ProviderCallConfig
} from './provider-adapter';
import {
  isDateKey,
  normalizeTodoTitle,
  todayKey,
  TODO_DATA_VERSION,
  type DateKey,
  type TodoItem,
  type TodoSnapshot
} from '../../shared/todo';
import type { DigestPipelineOptions, DigestProcessorRegistry } from './digest';
import { createProviderDigestModelClient } from './digest/model-client';
import {
  createModelDigestProcessors,
  withPdfOcrFallback,
  type ModelDigestRuntimeOptions,
  type ResolvedDigestModel
} from './digest/model-processors';
import {
  SerialQueue,
  isRecord,
  readBytesFileIfExists,
  readJsonIfPossible,
  sanitizeBackupStamp,
  writeJsonAtomic,
  writeTextAtomic,
  writeTextIfMissing,
  writeUniqueBackup
} from './fs-store';
import { FileLibrary, type LibraryFileHooks } from './library-store';
import { AgentRuntimeError, type AgentRuntimeModelConfig } from './agent-runtime';

const SETTINGS_FILE = 'settings.json';
const TODOS_FILE = 'todos.json';
const WORKSPACES_DIR = 'workspaces';
const WORKSPACE_META_FILE = 'workspace.json';
const DOSSIER_FILE = '学习档案.md';
const LIBRARY_DIR = 'library';
const ARTIFACTS_DIR = 'artifacts';
const THREADS_DIR = 'threads';
const THREADS_FILE = 'threads.json';
const PROFILE_FILE = 'profile.json';
const PROFILE_DIR = 'profile';
const MODELS_FILE = 'models.json';

const INITIAL_DOSSIER = '# 学习档案\n\n在这里记录你「学到哪了」。\n';
const INITIAL_THREADS = `${JSON.stringify({ threads: [] }, null, 2)}\n`;

const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;

type AvatarFileName = 'avatar.png' | 'avatar.jpg' | 'avatar.webp' | 'avatar.gif';
type AvatarMimeType = 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif';

interface AvatarMeta {
  fileName: AvatarFileName;
  mimeType: AvatarMimeType;
}

interface ProfileRecord {
  nickname: string;
  avatar: AvatarMeta | null;
}

interface ModelsRecord {
  defaultModelConfigId: string | null;
  configs: ModelConfig[];
}

const AVATAR_BY_FILE_NAME: ReadonlyMap<string, AvatarMimeType> = new Map<string, AvatarMimeType>([
  ['avatar.png', 'image/png'],
  ['avatar.jpg', 'image/jpeg'],
  ['avatar.webp', 'image/webp'],
  ['avatar.gif', 'image/gif']
]);

const AVATAR_BY_MIME_TYPE: ReadonlyMap<AvatarMimeType, AvatarFileName> = new Map<
  AvatarMimeType,
  AvatarFileName
>([
  ['image/png', 'avatar.png'],
  ['image/jpeg', 'avatar.jpg'],
  ['image/webp', 'avatar.webp'],
  ['image/gif', 'avatar.gif']
]);

const AVATAR_DATA_URL_PATTERN = /^data:image\/(png|jpeg|webp|gif);base64,([A-Za-z0-9+/]+={0,2})$/;
const AVATAR_MIME_BY_SUBTYPE: Readonly<Record<string, AvatarMimeType>> = {
  png: 'image/png',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif'
};

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] as const;
const JPEG_SIGNATURE = [0xff, 0xd8, 0xff] as const;

export interface WorkbenchStore {
  getSnapshot(): Promise<Snapshot>;
  createWorkspace(input: unknown): Promise<Snapshot>;
  renameWorkspace(input: unknown): Promise<Snapshot>;
  deleteWorkspace(input: unknown): Promise<Snapshot>;
  selectWorkspace(input: unknown): Promise<Snapshot>;
  setActiveMode(input: unknown): Promise<Snapshot>;
  setTheme(input: unknown): Promise<Snapshot>;
  getProfileAvatar(): Promise<string | null>;
  updateProfile(input: unknown): Promise<Snapshot>;
  setProfileAvatar(input: unknown): Promise<Snapshot>;
  createModelConfig(input: unknown): Promise<Snapshot>;
  updateModelConfig(input: unknown): Promise<Snapshot>;
  deleteModelConfig(input: unknown): Promise<Snapshot>;
  setDefaultModel(input: unknown): Promise<Snapshot>;
  testModelConnection(input: unknown): Promise<ConnectionTestResult>;
  /** 主进程对话运行时解析所选模型与 BYOK 凭据；返回的 API Key 不得进入快照、日志或错误消息。 */
  resolveChatModel(modelConfigId: string | null): Promise<AgentRuntimeModelConfig>;
  getTodos(): Promise<TodoSnapshot>;
  createTodo(input: unknown): Promise<TodoSnapshot>;
  updateTodo(input: unknown): Promise<TodoSnapshot>;
  setTodoCompleted(input: unknown): Promise<TodoSnapshot>;
  deleteTodo(input: unknown): Promise<TodoSnapshot>;
  getLibrary(input: unknown): Promise<LibrarySnapshot>;
  importLibraryFiles(input: unknown): Promise<LibraryImportResult>;
  renameLibraryEntry(input: unknown): Promise<LibrarySnapshot>;
  deleteLibraryEntry(input: unknown): Promise<LibrarySnapshot>;
  retryLibraryDigest(input: unknown): Promise<LibrarySnapshot>;
  readLibrarySource(input: unknown): Promise<LibrarySourceContent>;
  readLibraryDigest(input: unknown): Promise<LibraryDigestContent>;
  readLibraryIndex(input: unknown): Promise<LibraryIndexContent>;
  /** 仅主进程系统集成使用：返回通过校验的资料库内绝对路径。 */
  resolveLibrarySourcePath(input: unknown): Promise<string>;
  /** 仅主进程文件预览服务使用：校验工作区归属后返回该工作区目录绝对路径。 */
  resolveWorkspaceRoot(input: unknown): Promise<string>;
  /** 关闭存储并中止/等待在途消化任务，供应用退出与测试清理使用。 */
  dispose(): Promise<void>;
}

export interface OpenWorkbenchStoreOptions {
  dataRoot: string;
  makeId?: () => string;
  now?: () => string;
  credentialStore?: CredentialStore;
  providerAdapter?: ProviderAdapter;
  /** 资料库消化器按源文件类型注册；未注册的类型会被标记为失败，可重新消化。 */
  digestProcessors?: DigestProcessorRegistry;
  /**
   * 启用模型驱动消化（图片理解、音视频转写、扫描 PDF OCR）：
   * 缺省关闭；启用后使用默认模型配置与已保存的 BYOK 凭据，测试可注入 mock 客户端与媒体抽取器。
   */
  modelDigest?: ModelDigestRuntimeOptions;
  /** 资料库系统文件操作前钩子（测试故障注入用，生产不传）。 */
  libraryHooks?: LibraryFileHooks;
  /** 资料库消化管线并发/超时设置。 */
  digestOptions?: DigestPipelineOptions;
  /** 资料库数据修复/重置时的可读警告回调。 */
  onWarning?: (warning: string) => void;
  /** 删除工作区前回调（用于中止并清理该工作区的对话运行等跨模块联动）。 */
  beforeWorkspaceDelete?: (workspace: Pick<Workspace, 'id' | 'mode'>) => Promise<void> | void;
}


/** 返回 null 表示未提供（undefined/null/空白）。 */
function normalizeApiKey(value: unknown): string | null {
  if (value === undefined || value === null) {
    return null;
  }
  if (typeof value !== 'string') {
    throw new Error('API Key 必须是文本');
  }
  const key = value.trim();
  if (key.length === 0) {
    return null;
  }
  if (CONTROL_CHARS_PATTERN.test(key)) {
    throw new Error('API Key 不能包含控制字符');
  }
  if (key.length > MAX_API_KEY_LENGTH) {
    throw new Error(`API Key 不能超过 ${MAX_API_KEY_LENGTH} 个字符`);
  }
  return key;
}

function bufferStartsWith(data: Buffer, signature: readonly number[]): boolean {
  if (data.length < signature.length) return false;
  for (let index = 0; index < signature.length; index += 1) {
    if (data[index] !== signature[index]) return false;
  }
  return true;
}

function avatarBytesMatchMimeType(mimeType: AvatarMimeType, data: Buffer): boolean {
  switch (mimeType) {
    case 'image/png':
      return bufferStartsWith(data, PNG_SIGNATURE);
    case 'image/jpeg':
      return bufferStartsWith(data, JPEG_SIGNATURE);
    case 'image/gif': {
      const header = data.subarray(0, 6).toString('latin1');
      return header === 'GIF87a' || header === 'GIF89a';
    }
    case 'image/webp':
      return (
        data.length >= 12 &&
        data.subarray(0, 4).toString('latin1') === 'RIFF' &&
        data.subarray(8, 12).toString('latin1') === 'WEBP'
      );
  }
}

function parseAvatarMeta(value: unknown): AvatarMeta | null {
  if (!isRecord(value)) return null;
  const fileName = value.fileName;
  const mimeType = value.mimeType;
  if (typeof fileName !== 'string' || typeof mimeType !== 'string') return null;
  if (AVATAR_BY_FILE_NAME.get(fileName) !== mimeType) return null;
  return { fileName: fileName as AvatarFileName, mimeType: mimeType as AvatarMimeType };
}

function parseAvatarDataUrl(dataUrl: unknown): {
  fileName: AvatarFileName;
  mimeType: AvatarMimeType;
  bytes: Buffer;
} {
  if (typeof dataUrl !== 'string') {
    throw new Error('头像数据格式无效');
  }
  const match = AVATAR_DATA_URL_PATTERN.exec(dataUrl);
  if (!match) {
    throw new Error('头像仅支持 PNG、JPEG、WebP 或 GIF 格式的 data URL');
  }
  const mimeType = AVATAR_MIME_BY_SUBTYPE[match[1]!];
  if (!mimeType) {
    throw new Error('头像仅支持 PNG、JPEG、WebP 或 GIF 格式的 data URL');
  }
  const base64 = match[2]!;
  const maxBase64Length = Math.ceil(MAX_AVATAR_BYTES / 3) * 4;
  if (base64.length > maxBase64Length) {
    throw new Error('头像图片不能超过 1 MB');
  }
  const bytes = Buffer.from(base64, 'base64');
  if (bytes.length === 0) {
    throw new Error('头像图片不能为空');
  }
  if (bytes.length > MAX_AVATAR_BYTES) {
    throw new Error('头像图片不能超过 1 MB');
  }
  if (!avatarBytesMatchMimeType(mimeType, bytes)) {
    throw new Error('头像图片内容与声明的格式不符');
  }
  const fileName = AVATAR_BY_MIME_TYPE.get(mimeType);
  if (!fileName) {
    throw new Error('头像仅支持 PNG、JPEG、WebP 或 GIF 格式的 data URL');
  }
  return { fileName, mimeType, bytes };
}

async function readAvatarBytes(filePath: string, mimeType: AvatarMimeType): Promise<Buffer | null> {
  try {
    const stat = await fs.stat(filePath);
    if (!stat.isFile() || stat.size <= 0 || stat.size > MAX_AVATAR_BYTES) {
      return null;
    }
    const data = await fs.readFile(filePath);
    if (data.length === 0 || data.length > MAX_AVATAR_BYTES) {
      return null;
    }
    if (!avatarBytesMatchMimeType(mimeType, data)) {
      return null;
    }
    return data;
  } catch {
    return null;
  }
}

function normalizeModelCapabilities(value: unknown): ModelCapability[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new Error('模型能力配置无效');
  const seen = new Set<ModelCapability>();
  for (const item of value) {
    if (typeof item !== 'string' || !(MODEL_CAPABILITIES as readonly string[]).includes(item)) {
      throw new Error('模型能力配置无效');
    }
    seen.add(item as ModelCapability);
  }
  return MODEL_CAPABILITIES.filter((capability) => seen.has(capability));
}

function parseStoredModelCapabilities(raw: unknown): ModelCapability[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<ModelCapability>();
  for (const item of raw) {
    if (typeof item === 'string' && (MODEL_CAPABILITIES as readonly string[]).includes(item)) {
      seen.add(item as ModelCapability);
    }
  }
  return MODEL_CAPABILITIES.filter((capability) => seen.has(capability));
}

function parseStoredModelConfig(raw: unknown, fallbackTimestamp: string): ModelConfig | undefined {
  if (!isRecord(raw)) return undefined;
  const id = raw.id;
  if (typeof id !== 'string' || !SAFE_ID.test(id)) return undefined;

  let name: string;
  let templateId: ProviderTemplateId;
  let baseUrl: string;
  let model: string;
  try {
    name = normalizeModelConfigName(raw.name);
    templateId = requireProviderTemplate(raw.providerTemplateId).id;
    baseUrl = normalizeBaseUrl(raw.baseUrl);
    model = normalizeModelName(raw.model);
  } catch {
    return undefined;
  }

  if (typeof raw.hasApiKey !== 'boolean') return undefined;
  const createdAt =
    typeof raw.createdAt === 'string' && raw.createdAt.length > 0 ? raw.createdAt : fallbackTimestamp;
  const updatedAt =
    typeof raw.updatedAt === 'string' && raw.updatedAt.length > 0 ? raw.updatedAt : createdAt;

  return {
    id,
    name,
    providerTemplateId: templateId,
    baseUrl,
    model,
    hasApiKey: raw.hasApiKey,
    capabilities: parseStoredModelCapabilities(raw.capabilities),
    createdAt,
    updatedAt
  };
}

function toReadableCredentialError(error: unknown, secret: string | null, fallback: string): Error {
  if (error instanceof Error) {
    const message = error.message;
    const leaksSecret = secret !== null && secret.length > 0 && message.includes(secret);
    if (!leaksSecret && /[\u4e00-\u9fff]/.test(message)) {
      return error;
    }
  }
  return new Error(fallback);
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

async function writeUniqueTodoBackup(todosPath: string, content: Buffer, timestamp: string): Promise<string> {
  return writeUniqueBackup({
    basePath: `${todosPath}.bak-${sanitizeBackupStamp(timestamp)}`,
    data: content,
    startIndex: 0,
    maxAttempts: 1000,
    conflictError: '无法生成唯一的待办备份文件'
  });
}

async function ensureWorkspaceLayout(workspaceDir: string): Promise<void> {
  await fs.mkdir(path.join(workspaceDir, LIBRARY_DIR), { recursive: true });
  await fs.mkdir(path.join(workspaceDir, ARTIFACTS_DIR), { recursive: true });
  await fs.mkdir(path.join(workspaceDir, THREADS_DIR), { recursive: true });
  await writeTextIfMissing(path.join(workspaceDir, DOSSIER_FILE), INITIAL_DOSSIER);
  await writeTextIfMissing(path.join(workspaceDir, THREADS_DIR, THREADS_FILE), INITIAL_THREADS);
}

function libraryKey(mode: Mode, workspaceId: string): string {
  return `${mode}:${workspaceId}`;
}

class FileWorkbenchStore implements WorkbenchStore {
  private settings: Settings = createDefaultSettings();

  private workspaces: Workspace[] = [];
  private profile: ProfileRecord = { nickname: '', avatar: null };
  private modelConfigs: ModelConfig[] = [];
  private defaultModelConfigId: string | null = null;
  private todos: TodoItem[] = [];
  private readonly queue = new SerialQueue();
  private readonly libraries = new Map<string, FileLibrary>();
  private readonly effectiveDigestProcessors: DigestProcessorRegistry;
  private disposed = false;
  private disposePromise: Promise<void> | null = null;

  constructor(
    private readonly dataRoot: string,
    private readonly makeId: () => string,
    private readonly now: () => string,
    private readonly credentialStore: CredentialStore,
    private readonly providerAdapter: ProviderAdapter,
    private readonly digestProcessors: DigestProcessorRegistry,
    private readonly libraryHooks?: LibraryFileHooks,
    private readonly digestOptions?: DigestPipelineOptions,
    private readonly onWarning?: (warning: string) => void,
    modelDigest?: ModelDigestRuntimeOptions,
    private readonly beforeWorkspaceDelete?: (
      workspace: Pick<Workspace, 'id' | 'mode'>
    ) => Promise<void> | void
  ) {
    if (!modelDigest) {
      this.effectiveDigestProcessors = digestProcessors;
      return;
    }
    const modelProcessors = createModelDigestProcessors({
      resolveModel: (capability) => this.resolveDigestModel(capability),
      modelClient: modelDigest.modelClient ?? createProviderDigestModelClient(),
      mediaExtractor: modelDigest.mediaExtractor,
      workerPath: modelDigest.workerPath,
      resourceLimits: modelDigest.resourceLimits
    });
    // 显式注入的处理器优先；模型处理器仅补齐缺失类型，并为本地 PDF 叠加扫描件 OCR 回退。
    const additions: DigestProcessorRegistry = {
      image: digestProcessors.image ?? modelProcessors.image,
      audio: digestProcessors.audio ?? modelProcessors.audio,
      video: digestProcessors.video ?? modelProcessors.video,
      pdf: digestProcessors.pdf
        ? withPdfOcrFallback(digestProcessors.pdf, modelProcessors.pdf)
        : modelProcessors.pdf
    };
    this.effectiveDigestProcessors = { ...digestProcessors, ...additions };
  }

  async init(): Promise<void> {
    await fs.mkdir(this.dataRoot, { recursive: true });
    await this.loadSettings();
    await this.scanWorkspaces();
    await this.loadProfile();
    await this.loadModelConfigs();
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
      await this.beforeWorkspaceDelete?.({ id: workspace.id, mode: workspace.mode });
      const key = libraryKey(workspace.mode, workspace.id);
      const library = this.libraries.get(key);
      if (library) {
        await library.dispose();
        this.libraries.delete(key);
      }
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

  getLibrary(input: unknown): Promise<LibrarySnapshot> {
    return this.enqueue(async () => {
      const { library } = await this.resolveLibraryScope(input);
      return library.getSnapshot();
    });
  }

  importLibraryFiles(input: unknown): Promise<LibraryImportResult> {
    return this.enqueue(async () => {
      if (!isRecord(input)) throw new Error('参数无效');
      const { library } = await this.resolveLibraryScope(input);
      if (!Array.isArray(input.files)) throw new Error('导入文件参数无效');
      return library.importFiles(input.files);
    });
  }

  renameLibraryEntry(input: unknown): Promise<LibrarySnapshot> {
    return this.enqueue(async () => {
      if (!isRecord(input)) throw new Error('参数无效');
      const { library } = await this.resolveLibraryScope(input);
      return library.renameEntry(input.entryId, input.title);
    });
  }

  deleteLibraryEntry(input: unknown): Promise<LibrarySnapshot> {
    return this.enqueue(async () => {
      if (!isRecord(input)) throw new Error('参数无效');
      const { library } = await this.resolveLibraryScope(input);
      return library.deleteEntry(input.entryId);
    });
  }

  retryLibraryDigest(input: unknown): Promise<LibrarySnapshot> {
    return this.enqueue(async () => {
      if (!isRecord(input)) throw new Error('参数无效');
      const { library } = await this.resolveLibraryScope(input);
      return library.retryDigest(input.entryId);
    });
  }

  readLibrarySource(input: unknown): Promise<LibrarySourceContent> {
    return this.enqueue(async () => {
      if (!isRecord(input)) throw new Error('参数无效');
      const { library } = await this.resolveLibraryScope(input);
      return library.readSource(input.entryId);
    });
  }

  readLibraryDigest(input: unknown): Promise<LibraryDigestContent> {
    return this.enqueue(async () => {
      if (!isRecord(input)) throw new Error('参数无效');
      const { library } = await this.resolveLibraryScope(input);
      return library.readDigest(input.entryId);
    });
  }

  readLibraryIndex(input: unknown): Promise<LibraryIndexContent> {
    return this.enqueue(async () => {
      const { library } = await this.resolveLibraryScope(input);
      return library.readIndex();
    });
  }

  resolveLibrarySourcePath(input: unknown): Promise<string> {
    return this.enqueue(async () => {
      if (!isRecord(input)) throw new Error('参数无效');
      const { library } = await this.resolveLibraryScope(input);
      return library.getSourcePath(input.entryId);
    });
  }

  resolveWorkspaceRoot(input: unknown): Promise<string> {
    return this.enqueue(async () => {
      if (!isRecord(input)) throw new Error('参数无效');
      if (!isMode(input.mode)) throw new Error('工作区模式无效');
      const workspace = this.findWorkspace(input.workspaceId, input.mode);
      return this.workspaceDir(workspace.mode, workspace.id);
    });
  }

  private async resolveLibraryScope(input: unknown): Promise<{
    mode: Mode;
    workspace: Workspace;
    library: FileLibrary;
  }> {
    if (!isRecord(input)) throw new Error('参数无效');
    if (!isMode(input.mode)) throw new Error('工作区模式无效');
    const workspace = this.findWorkspace(input.workspaceId, input.mode);
    const library = await this.libraryFor(workspace);
    return { mode: input.mode, workspace, library };
  }

  private async libraryFor(workspace: Workspace): Promise<FileLibrary> {
    if (this.disposed) throw new Error('工作区存储已关闭，无法访问资料库');
    const key = libraryKey(workspace.mode, workspace.id);
    const existing = this.libraries.get(key);
    if (existing) return existing;
    const library = new FileLibrary({
      libraryDir: path.join(this.workspaceDir(workspace.mode, workspace.id), LIBRARY_DIR),
      workspaceId: workspace.id,
      makeId: this.makeId,
      now: this.now,
      processors: this.effectiveDigestProcessors,
      hooks: this.libraryHooks,
      digestOptions: this.digestOptions,
      onWarning: this.onWarning
    });
    await library.init();
    this.libraries.set(key, library);
    return library;
  }

  dispose(): Promise<void> {
    this.disposed = true;
    if (!this.disposePromise) {
      this.disposePromise = this.queue.enqueue(async () => {
        const libraries = [...this.libraries.values()];
        this.libraries.clear();
        await Promise.allSettled(libraries.map((library) => library.dispose()));
      });
    }
    return this.disposePromise;
  }

  getProfileAvatar(): Promise<string | null> {
    return this.enqueue(async () => {
      const meta = this.profile.avatar;
      if (!meta) return null;
      const bytes = await readAvatarBytes(this.avatarPath(meta.fileName), meta.mimeType);
      if (!bytes) return null;
      return `data:${meta.mimeType};base64,${bytes.toString('base64')}`;
    });
  }

  updateProfile(input: unknown): Promise<Snapshot> {
    return this.enqueue(async () => {
      if (!isRecord(input)) throw new Error('参数无效');
      const nickname = normalizeNickname(input.nickname);
      const nextRecord: ProfileRecord = { nickname, avatar: this.profile.avatar };
      await writeJsonAtomic(this.profilePath(), nextRecord);
      this.profile = nextRecord;
      return this.snapshot();
    });
  }

  setProfileAvatar(input: unknown): Promise<Snapshot> {
    return this.enqueue(async () => {
      if (!isRecord(input)) throw new Error('参数无效');
      const dataUrl = input.dataUrl;

      if (dataUrl === null) {
        const previous = this.profile.avatar;
        const nextRecord: ProfileRecord = { nickname: this.profile.nickname, avatar: null };
        // 先持久化元数据再删文件：写入失败时头像仍保持一致，不会出现“标记有头像但文件已丢”。
        await writeJsonAtomic(this.profilePath(), nextRecord);
        this.profile = nextRecord;
        if (previous) {
          try {
            await fs.rm(this.avatarPath(previous.fileName), { force: true });
          } catch {
            // 元数据已为无头像，残留文件由下面的清理再尝试一次。
          }
        }
        await this.removeAvatarFiles(null);
        return this.snapshot();
      }

      const parsed = parseAvatarDataUrl(dataUrl);
      const nextRecord: ProfileRecord = {
        nickname: this.profile.nickname,
        avatar: { fileName: parsed.fileName, mimeType: parsed.mimeType }
      };
      const targetPath = this.avatarPath(parsed.fileName);

      let backup: Buffer | null = null;
      if (this.profile.avatar?.fileName === parsed.fileName) {
        try {
          backup = await fs.readFile(targetPath);
        } catch {
          backup = null;
        }
      }

      await writeTextAtomic(targetPath, parsed.bytes);
      try {
        await writeJsonAtomic(this.profilePath(), nextRecord);
      } catch (error) {
        try {
          if (backup !== null) {
            await writeTextAtomic(targetPath, backup);
          } else {
            await fs.rm(targetPath, { force: true });
          }
        } catch {
          // Best-effort rollback; keep the original persistence error.
        }
        throw error;
      }

      this.profile = nextRecord;
      await this.removeAvatarFiles(parsed.fileName);
      return this.snapshot();
    });
  }

  createModelConfig(input: unknown): Promise<Snapshot> {
    return this.enqueue(async () => {
      if (!isRecord(input)) throw new Error('参数无效');
      const name = normalizeModelConfigName(input.name);
      const template = requireProviderTemplate(input.providerTemplateId);
      const baseUrl = normalizeBaseUrl(input.baseUrl);
      const model = normalizeModelName(input.model);
      const apiKey = normalizeApiKey(input.apiKey);
      const capabilities = normalizeModelCapabilities(input.capabilities);

      if (template.requiresApiKey && apiKey === null) {
        throw new Error('请填写 API Key');
      }

      const id = this.allocateModelConfigId();
      const timestamp = this.now();
      const config: ModelConfig = {
        id,
        name,
        providerTemplateId: template.id,
        baseUrl,
        model,
        hasApiKey: apiKey !== null,
        capabilities,
        createdAt: timestamp,
        updatedAt: timestamp
      };
      const nextConfigs = [...this.modelConfigs, config];
      const nextDefault = this.defaultModelConfigId ?? id;
      const account = modelApiKeyAccount(id);

      if (apiKey !== null) {
        await this.setCredential(account, apiKey);
      }

      try {
        await this.persistModelConfigs(nextConfigs, nextDefault);
      } catch (error) {
        if (apiKey !== null) {
          try {
            await this.credentialStore.deleteSecret(account);
          } catch {
            // Best-effort cleanup: the persistence error below is the actionable failure.
          }
        }
        throw error;
      }

      this.modelConfigs = nextConfigs;
      this.defaultModelConfigId = nextDefault;
      return this.snapshot();
    });
  }

  updateModelConfig(input: unknown): Promise<Snapshot> {
    return this.enqueue(async () => {
      if (!isRecord(input)) throw new Error('参数无效');
      const config = this.findModelConfig(input.id);
      const name = normalizeModelConfigName(input.name);
      const template = requireProviderTemplate(input.providerTemplateId);
      const baseUrl = normalizeBaseUrl(input.baseUrl);
      const model = normalizeModelName(input.model);
      const apiKey = normalizeApiKey(input.apiKey);
      const capabilities =
        input.capabilities === undefined
          ? config.capabilities ?? []
          : normalizeModelCapabilities(input.capabilities);
      if (input.clearApiKey !== undefined && typeof input.clearApiKey !== 'boolean') {
        throw new Error('参数无效');
      }
      const clearApiKey = input.clearApiKey === true;
      if (clearApiKey && apiKey !== null) {
        throw new Error('不能同时填写并清除 API Key');
      }

      const endpointChanged = config.providerTemplateId !== template.id || config.baseUrl !== baseUrl;
      let hasApiKey: boolean;
      let credentialAction: 'none' | 'set' | 'delete' = 'none';

      if (apiKey !== null) {
        hasApiKey = true;
        credentialAction = 'set';
      } else if (clearApiKey) {
        hasApiKey = false;
        credentialAction = 'delete';
      } else if (endpointChanged) {
        if (config.hasApiKey) {
          if (template.requiresApiKey) {
            // 旧 Key 只属于旧服务商/旧端点；端点变更后必须显式重新填写，绝不静默迁移。
            throw new Error('修改服务商或 Base URL 后，请重新填写 API Key');
          }
          // 新模板不需要 Key（如 Ollama/custom）：自动移除旧凭据，避免遗留或误用旧 Key。
          hasApiKey = false;
          credentialAction = 'delete';
        } else {
          hasApiKey = false;
        }
      } else {
        hasApiKey = config.hasApiKey;
      }

      if (!clearApiKey && template.requiresApiKey && !hasApiKey) {
        throw new Error('请填写 API Key');
      }

      const updated: ModelConfig = {
        id: config.id,
        name,
        providerTemplateId: template.id,
        baseUrl,
        model,
        hasApiKey,
        capabilities,
        createdAt: config.createdAt,
        updatedAt: this.now()
      };
      const nextConfigs = this.modelConfigs.map((candidate) =>
        candidate.id === updated.id ? updated : candidate
      );
      const account = modelApiKeyAccount(updated.id);

      let previousSecret: string | null = null;
      if (credentialAction === 'set' && apiKey !== null) {
        if (config.hasApiKey) {
          try {
            previousSecret = await this.credentialStore.getSecret(account);
          } catch (error) {
            // 无法读取旧 Key 时不要覆盖：否则后续持久化失败将无法回滚旧凭据。
            throw toReadableCredentialError(
              error,
              apiKey,
              '无法读取已保存的 API Key，请检查 Windows 凭据管理器是否可用'
            );
          }
        }
        await this.setCredential(account, apiKey);
      } else if (credentialAction === 'delete') {
        if (config.hasApiKey) {
          try {
            previousSecret = await this.credentialStore.getSecret(account);
          } catch (error) {
            throw toReadableCredentialError(
              error,
              null,
              '无法读取已保存的 API Key，请检查 Windows 凭据管理器是否可用'
            );
          }
        }
        try {
          await this.credentialStore.deleteSecret(account);
        } catch {
          throw new Error('无法删除已保存的 API Key，请检查 Windows 凭据管理器是否可用');
        }
      }

      try {
        await this.persistModelConfigs(nextConfigs, this.defaultModelConfigId);
      } catch (error) {
        if (credentialAction === 'set') {
          try {
            if (previousSecret !== null && previousSecret.length > 0) {
              await this.credentialStore.setSecret(account, previousSecret);
            } else {
              await this.credentialStore.deleteSecret(account);
            }
          } catch {
            // Best-effort rollback of the newly written secret.
          }
        } else if (credentialAction === 'delete' && previousSecret !== null && previousSecret.length > 0) {
          try {
            await this.credentialStore.setSecret(account, previousSecret);
          } catch {
            // Best-effort rollback of the removed secret.
          }
        }
        throw error;
      }

      this.modelConfigs = nextConfigs;
      return this.snapshot();
    });
  }

  deleteModelConfig(input: unknown): Promise<Snapshot> {
    return this.enqueue(async () => {
      if (!isRecord(input)) throw new Error('参数无效');
      const config = this.findModelConfig(input.id);
      const account = modelApiKeyAccount(config.id);
      let previousSecret: string | null = null;

      if (config.hasApiKey) {
        try {
          previousSecret = await this.credentialStore.getSecret(account);
        } catch (error) {
          throw toReadableCredentialError(
            error,
            null,
            '无法读取已保存的 API Key，请检查 Windows 凭据管理器是否可用'
          );
        }
        try {
          await this.credentialStore.deleteSecret(account);
        } catch {
          throw new Error('无法删除已保存的 API Key，请检查 Windows 凭据管理器是否可用');
        }
      } else {
        // 配置标记无 Key 时也尽力清理可能遗留的孤儿凭据，但不因凭据管理器不可用阻塞删除配置。
        try {
          await this.credentialStore.deleteSecret(account);
        } catch {
          // Best-effort orphan cleanup.
        }
      }

      const nextConfigs = this.modelConfigs.filter((candidate) => candidate.id !== config.id);
      let nextDefault = this.defaultModelConfigId;
      if (nextDefault === config.id) {
        nextDefault = nextConfigs[0]?.id ?? null;
      }

      try {
        await this.persistModelConfigs(nextConfigs, nextDefault);
      } catch (error) {
        if (config.hasApiKey && previousSecret !== null && previousSecret.length > 0) {
          try {
            await this.credentialStore.setSecret(account, previousSecret);
          } catch {
            // Best-effort rollback; keep the original persistence error.
          }
        }
        throw error;
      }
      this.modelConfigs = nextConfigs;
      this.defaultModelConfigId = nextDefault;
      return this.snapshot();
    });
  }

  setDefaultModel(input: unknown): Promise<Snapshot> {
    return this.enqueue(async () => {
      if (!isRecord(input)) throw new Error('参数无效');
      const config = this.findModelConfig(input.id);
      await this.persistModelConfigs(this.modelConfigs, config.id);
      this.defaultModelConfigId = config.id;
      return this.snapshot();
    });
  }

  async testModelConnection(input: unknown): Promise<ConnectionTestResult> {
    // 网络请求放在全局串行队列之外：队列只负责校验参数、读取已保存 Key 并复制调用配置，
    // 这样慢端点或超时（最长约 8 秒）不会阻塞主题切换、资料保存、配置 CRUD 等其它 IPC。
    const prepared = await this.prepareModelConnectionTest(input);
    if (prepared.kind === 'result') {
      return prepared.result;
    }

    const { call, apiKey } = prepared;
    let result: ConnectionTestResult;
    try {
      result = await this.providerAdapter.testConnection(call);
    } catch {
      return { ok: false, code: 'unknown', message: '连接测试失败，请稍后重试' };
    }

    if (
      !result ||
      typeof result !== 'object' ||
      typeof result.ok !== 'boolean' ||
      typeof result.message !== 'string'
    ) {
      return { ok: false, code: 'unknown', message: '连接测试失败，请稍后重试' };
    }

    if (apiKey !== null && apiKey.length > 0 && result.message.includes(apiKey)) {
      return { ok: false, code: 'unknown', message: '连接测试失败，请检查模型配置' };
    }

    return result;
  }

  private prepareModelConnectionTest(
    input: unknown
  ): Promise<
    | { kind: 'result'; result: ConnectionTestResult }
    | { kind: 'call'; call: ProviderCallConfig; apiKey: string | null }
  > {
    return this.enqueue(async () => {
      if (!isRecord(input)) throw new Error('参数无效');
      const template = requireProviderTemplate(input.providerTemplateId);
      const baseUrl = normalizeBaseUrl(input.baseUrl);
      const model = normalizeModelName(input.model);
      let apiKey = normalizeApiKey(input.apiKey);

      if (apiKey === null && typeof input.configId === 'string' && input.configId.length > 0) {
        const existing = this.modelConfigs.find((candidate) => candidate.id === input.configId);
        if (!existing) {
          throw new Error('模型配置不存在');
        }
        if (existing.hasApiKey) {
          // 已保存的 Key 只允许发往其绑定的服务商与端点；修改端点后必须显式重新填写 Key，
          // 避免测试连接通道被用来把凭据转发到任意 Base URL（纵深防御）。
          if (existing.providerTemplateId !== template.id || existing.baseUrl !== baseUrl) {
            throw new Error('修改服务商或 Base URL 后，请重新填写 API Key 再测试连接');
          }
          try {
            const saved = await this.credentialStore.getSecret(modelApiKeyAccount(existing.id));
            if (typeof saved !== 'string' || saved.length === 0) {
              return {
                kind: 'result',
                result: {
                  ok: false,
                  code: 'invalid-config',
                  message: '已保存的 API Key 不存在，请重新填写或清除后重试'
                }
              };
            }
            apiKey = saved;
          } catch {
            return {
              kind: 'result',
              result: {
                ok: false,
                code: 'unknown',
                message: '无法读取已保存的 API Key，请检查 Windows 凭据管理器是否可用'
              }
            };
          }
        }
      }

      if (template.requiresApiKey && apiKey === null) {
        throw new Error('请填写 API Key');
      }

      return {
        kind: 'call',
        call: {
          providerTemplateId: template.id,
          baseUrl,
          model,
          apiKey
        },
        apiKey
      };
    });
  }

  /**
   * 运行时解析对话所选模型配置（null 表示默认模型）与已保存 BYOK 凭据。
   * 在串行队列内完成配置与凭据读取；返回的 API Key 仅限主进程运行时使用，
   * 绝不写入快照、日志或错误消息。
   */
  resolveChatModel(modelConfigId: string | null): Promise<AgentRuntimeModelConfig> {
    return this.enqueue(async () => {
      let config: ModelConfig | undefined;
      if (modelConfigId !== null) {
        config = this.modelConfigs.find((candidate) => candidate.id === modelConfigId);
        if (!config) {
          throw new AgentRuntimeError(
            'model-config',
            '所选模型配置已失效，请在输入区重新选择模型后重试'
          );
        }
      } else {
        if (!this.defaultModelConfigId) {
          throw new AgentRuntimeError(
            'model-config',
            '尚未配置默认模型，请先在「个人 → 模型设置」中添加并配置默认模型'
          );
        }
        config = this.modelConfigs.find((candidate) => candidate.id === this.defaultModelConfigId);
        if (!config) {
          throw new AgentRuntimeError(
            'model-config',
            '默认模型配置已失效，请在「个人 → 模型设置」中重新选择默认模型'
          );
        }
      }

      let template: ReturnType<typeof requireProviderTemplate> | undefined;
      try {
        template = requireProviderTemplate(config.providerTemplateId);
      } catch {
        template = undefined;
      }
      if (!template || typeof template.requiresApiKey !== 'boolean') {
        throw new AgentRuntimeError(
          'model-config',
          '模型配置模板无效，请在「个人 → 模型设置」中重新选择服务商'
        );
      }

      let apiKey: string | null = null;
      if (config.hasApiKey) {
        let saved: string | null;
        try {
          saved = await this.credentialStore.getSecret(modelApiKeyAccount(config.id));
        } catch {
          throw new AgentRuntimeError(
            'model-config',
            `无法读取模型「${config.name}」的 API Key，请在「个人 → 模型设置」中重新填写 API Key，或检查 Windows 凭据管理器是否可用`
          );
        }
        const trimmed = typeof saved === 'string' ? saved.trim() : '';
        if (trimmed.length === 0) {
          throw new AgentRuntimeError(
            'model-config',
            `模型「${config.name}」的 API Key 缺失，请在「个人 → 模型设置」中重新填写 API Key`
          );
        }
        apiKey = trimmed;
      } else if (template.requiresApiKey) {
        throw new AgentRuntimeError(
          'model-config',
          `模型「${config.name}」尚未填写 API Key，请在「个人 → 模型设置」中填写 API Key`
        );
      }

      return {
        configId: config.id,
        name: config.name,
        providerTemplateId: config.providerTemplateId,
        baseUrl: config.baseUrl,
        model: config.model,
        apiKey,
        capabilities: config.capabilities ?? []
      };
    });
  }

  /**
   * 运行时解析默认模型配置、能力声明与已保存 BYOK 凭据：
   * 在串行队列内完成快照与凭据读取，模型网络请求在队列外由处理器执行，避免阻塞其它 IPC。
   * 已保存的 Key 只会发往配置绑定的模板与 Base URL；错误消息绝不包含 Key。
   */
  private resolveDigestModel(capability: ModelCapability): Promise<ResolvedDigestModel> {
    return this.enqueue(async () => {
      if (!this.defaultModelConfigId) {
        throw new Error('尚未配置默认模型，请先在「个人 → 模型设置」中添加并配置默认模型');
      }
      const config = this.modelConfigs.find((candidate) => candidate.id === this.defaultModelConfigId);
      if (!config) {
        throw new Error('默认模型配置已失效，请在「个人 → 模型设置」中重新选择默认模型');
      }
      const capabilities = config.capabilities ?? [];
      if (!capabilities.includes(capability)) {
        const label =
          capability === 'vision' ? '视觉理解（图片识别/扫描件 OCR）' : '音频转写（音频/视频）';
        throw new Error(
          `默认模型「${config.name}」未启用${label}能力，请在「个人 → 模型设置」中编辑该模型并勾选对应能力，或切换默认模型`
        );
      }
      const template = requireProviderTemplate(config.providerTemplateId);
      if (capability === 'audio' && template.protocol !== 'openai-compatible') {
        throw new Error(
          `默认模型「${config.name}」的服务协议不支持音频转写，请改用支持音频转写的 OpenAI 兼容模型`
        );
      }

      let apiKey: string | null = null;
      if (config.hasApiKey) {
        let saved: string | null = null;
        try {
          saved = await this.credentialStore.getSecret(modelApiKeyAccount(config.id));
        } catch (error) {
          throw toReadableCredentialError(
            error,
            null,
            `无法读取默认模型「${config.name}」的 API Key，请在「个人 → 模型设置」中重新填写 API Key，或检查 Windows 凭据管理器是否可用`
          );
        }
        if (typeof saved !== 'string' || saved.length === 0) {
          throw new Error(
            `默认模型「${config.name}」的 API Key 缺失，请在「个人 → 模型设置」中重新填写 API Key`
          );
        }
        apiKey = saved;
      } else if (template.requiresApiKey) {
        throw new Error(
          `默认模型「${config.name}」尚未填写 API Key，请在「个人 → 模型设置」中填写 API Key`
        );
      }

      return {
        capability,
        config: {
          providerTemplateId: config.providerTemplateId,
          baseUrl: config.baseUrl,
          model: config.model,
          apiKey
        }
      };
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
    if (this.disposed) {
      return Promise.reject(new Error('工作区存储已关闭，无法访问资料库'));
    }
    return this.queue.enqueue(operation);
  }

  private snapshot(): Snapshot {
    return {
      settings: {
        theme: this.settings.theme,
        activeMode: this.settings.activeMode,
        selectedWorkspaceByMode: { ...this.settings.selectedWorkspaceByMode }
      },
      workspaces: this.workspaces.map((workspace) => ({ ...workspace })),
      profile: this.profileSnapshot(),
      modelConfigs: this.modelConfigs.map((config) => ({ ...config })),
      defaultModelConfigId: this.defaultModelConfigId
    };
  }

  private profileSnapshot(): LocalProfile {
    const base = createDefaultProfile();
    return {
      ...base,
      nickname: this.profile.nickname,
      hasAvatar: this.profile.avatar !== null
    };
  }

  private todoSnapshot(): TodoSnapshot {
    return { items: this.todos.map((todo) => ({ ...todo })) };
  }

  private async loadTodos(): Promise<void> {
    const todosPath = path.join(this.dataRoot, TODOS_FILE);
    const rawBuffer = (await readBytesFileIfExists(todosPath)) ?? null;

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

  private async loadProfile(): Promise<void> {
    // 仅 ENOENT/SyntaxError 由 readJsonIfPossible 转为 undefined；其它 I/O 错误向上传播，
    // 让初始化失败而不是静默回退后覆盖真实的 profile.json。
    const raw = await readJsonIfPossible(this.profilePath());

    let nickname = '';
    let avatar: AvatarMeta | null = null;
    if (isRecord(raw)) {
      if (typeof raw.nickname === 'string') {
        try {
          nickname = normalizeNickname(raw.nickname);
        } catch {
          nickname = '';
        }
      }
      const meta = parseAvatarMeta(raw.avatar);
      if (meta) {
        const bytes = await readAvatarBytes(this.avatarPath(meta.fileName), meta.mimeType);
        if (bytes) {
          avatar = meta;
        }
      }
    }

    this.profile = { nickname, avatar };
  }

  private async loadModelConfigs(): Promise<void> {
    // 仅 ENOENT/SyntaxError 回退为空；其它 I/O 错误向上传播，避免后续写操作覆盖原文件。
    const raw = await readJsonIfPossible(this.modelsPath());

    const fallbackTimestamp = this.now();
    const configs: ModelConfig[] = [];
    const seen = new Set<string>();
    const discardedIds = new Set<string>();

    if (isRecord(raw) && Array.isArray(raw.configs)) {
      for (const entry of raw.configs) {
        const config = parseStoredModelConfig(entry, fallbackTimestamp);
        if (!config) {
          if (isRecord(entry) && typeof entry.id === 'string' && SAFE_ID.test(entry.id)) {
            discardedIds.add(entry.id);
          }
          continue;
        }
        if (seen.has(config.id)) continue;
        seen.add(config.id);
        configs.push(config);
      }
    }

    // 对确定被丢弃的合法配置 id 尽力清理孤儿凭据（保留的配置不清理）。
    for (const id of discardedIds) {
      if (seen.has(id)) continue;
      try {
        await this.credentialStore.deleteSecret(modelApiKeyAccount(id));
      } catch {
        // Best-effort cleanup; don't block app initialization on credential manager issues.
      }
    }

    // 与凭据存储实际状态对齐：磁盘标记有 Key 但凭据已丢失时显示为未设置，避免误导。
    for (const config of configs) {
      if (!config.hasApiKey) continue;
      try {
        const secret = await this.credentialStore.getSecret(modelApiKeyAccount(config.id));
        if (typeof secret !== 'string' || secret.length === 0) {
          config.hasApiKey = false;
        }
      } catch {
        // 凭据管理器暂不可用时保留磁盘标记；后续操作会给出可读的凭据错误。
      }
    }

    let defaultModelConfigId: string | null = null;
    if (isRecord(raw) && typeof raw.defaultModelConfigId === 'string' && seen.has(raw.defaultModelConfigId)) {
      defaultModelConfigId = raw.defaultModelConfigId;
    } else if (configs.length > 0) {
      defaultModelConfigId = configs[0]!.id;
    }

    this.modelConfigs = configs;
    this.defaultModelConfigId = defaultModelConfigId;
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
        await this.libraryFor(workspace);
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
    await this.libraryFor(workspace);

    this.workspaces.push(workspace);
    this.workspaces.sort(compareWorkspaces);
    return workspace;
  }

  private async allocateWorkspaceId(): Promise<string> {
    for (let attempt = 0; attempt < 10; attempt += 1) {
      const id = this.makeId();
      if (typeof id !== 'string' || !SAFE_ID.test(id)) {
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

  private allocateModelConfigId(): string {
    for (let attempt = 0; attempt < 10; attempt += 1) {
      const id = this.makeId();
      if (typeof id !== 'string' || !SAFE_ID.test(id)) {
        throw new Error('生成的模型配置标识无效');
      }
      if (this.modelConfigs.some((config) => config.id === id)) continue;
      return id;
    }
    throw new Error('无法生成唯一的模型配置标识');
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

  private findModelConfig(id: unknown): ModelConfig {
    if (typeof id !== 'string' || id.length === 0) {
      throw new Error('模型配置不存在');
    }
    const config = this.modelConfigs.find((candidate) => candidate.id === id);
    if (!config) {
      throw new Error('模型配置不存在');
    }
    return config;
  }

  private async setCredential(account: string, secret: string): Promise<void> {
    try {
      await this.credentialStore.setSecret(account, secret);
    } catch (error) {
      throw toReadableCredentialError(
        error,
        secret,
        '无法保存 API Key，请检查 Windows 凭据管理器是否可用'
      );
    }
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

  private profilePath(): string {
    return path.join(this.dataRoot, PROFILE_FILE);
  }

  private profileDir(): string {
    return path.join(this.dataRoot, PROFILE_DIR);
  }

  private avatarPath(fileName: AvatarFileName): string {
    return path.join(this.profileDir(), fileName);
  }

  private modelsPath(): string {
    return path.join(this.dataRoot, MODELS_FILE);
  }

  private async removeAvatarFiles(exceptFileName: AvatarFileName | null): Promise<void> {
    let entries;
    try {
      entries = await fs.readdir(this.profileDir(), { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (!entry.isFile()) continue;
      if (!AVATAR_BY_FILE_NAME.has(entry.name)) continue;
      if (exceptFileName !== null && entry.name === exceptFileName) continue;
      try {
        await fs.rm(path.join(this.profileDir(), entry.name), { force: true });
      } catch {
        // Best-effort cleanup of stale avatar files.
      }
    }
  }

  private async persistModelConfigs(configs: ModelConfig[], defaultModelConfigId: string | null): Promise<void> {
    const record: ModelsRecord = {
      defaultModelConfigId,
      configs: configs.map((config) => ({
        id: config.id,
        name: config.name,
        providerTemplateId: config.providerTemplateId,
        baseUrl: config.baseUrl,
        model: config.model,
        hasApiKey: config.hasApiKey,
        capabilities: config.capabilities ?? [],
        createdAt: config.createdAt,
        updatedAt: config.updatedAt
      }))
    };
    await writeJsonAtomic(this.modelsPath(), record);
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
    options.now ?? (() => new Date().toISOString()),
    options.credentialStore ?? new KeyringCredentialStore(),
    options.providerAdapter ?? createProviderAdapter(),
    options.digestProcessors ?? {},
    options.libraryHooks,
    options.digestOptions,
    options.onWarning,
    options.modelDigest,
    options.beforeWorkspaceDelete
  );
  await store.init();
  return store;
}
