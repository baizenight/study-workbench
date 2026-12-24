import { promises as fs, type Stats } from 'node:fs';
import path from 'node:path';
import {
  artifactFileNameFor,
  artifactTitleFromFileName,
  isArtifactKind,
  isSafeArtifactFileName,
  kindFromArtifactFileName,
  MAX_ARTIFACT_FILE_BYTES,
  MAX_ARTIFACT_TITLE_LENGTH,
  sanitizeArtifactBaseName,
  type ArtifactContent,
  type ArtifactKind,
  type ArtifactSnapshot,
  type ArtifactSummary,
  type SaveArtifactResult
} from '../../shared/artifacts';
import type { ChatScope } from '../../shared/chat';
import { isMode, type Mode } from '../../shared/domain';
import { validateDrawingSource } from '../../shared/drawings';
import { SerialQueue } from './fs-store';
import { lstatIfExists, SafeStoreFs } from './safe-fs';
import { validateSvgForStorage } from './svg-safety';

const WORKSPACES_DIR = 'workspaces';
const ARTIFACTS_DIR = 'artifacts';
const SAFE_WORKSPACE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const MAX_COLLISION_INDEX = 999;
const SYMLINK_MESSAGE = '产物路径不能经过符号链接或重解析点';
const OUT_OF_BOUNDS_MESSAGE = '文件路径超出当前工作区产物目录范围';

export interface SaveArtifactInput {
  title: string;
  kind: ArtifactKind;
  content: string;
}

export interface ArtifactWorkspaceResolver {
  (mode: Mode, workspaceId: string): boolean | Promise<boolean>;
}

export interface ArtifactServiceOptions {
  dataRoot: string;
  resolveWorkspace: ArtifactWorkspaceResolver;
}

/** 供 Agent 工具使用的最小产物写入端口。 */
export interface ArtifactStore {
  save(scope: ChatScope, input: SaveArtifactInput): Promise<SaveArtifactResult>;
}

interface ScopeContext {
  scope: ChatScope;
  workspaceDir: string;
  safeFs: SafeStoreFs;
}

interface ResolvedArtifactFile {
  fileName: string;
  kind: ArtifactKind;
  targetPath: string;
  stat: Stats;
}

interface NormalizedSaveInput {
  title: string;
  kind: ArtifactKind;
  content: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseScope(scope: unknown): ChatScope {
  if (!isRecord(scope)) throw new Error('参数无效');
  if (!isMode(scope.mode)) throw new Error('工作区模式无效');
  if (
    typeof scope.workspaceId !== 'string' ||
    !SAFE_WORKSPACE_ID.test(scope.workspaceId) ||
    scope.workspaceId.includes('..')
  ) {
    throw new Error('工作区不存在或已被删除');
  }
  return { mode: scope.mode, workspaceId: scope.workspaceId };
}

function parseFileName(value: unknown): { fileName: string; kind: ArtifactKind } {
  if (typeof value !== 'string' || !isSafeArtifactFileName(value)) {
    throw new Error('产物文件名不合法');
  }
  const kind = kindFromArtifactFileName(value);
  if (!kind) throw new Error('产物文件名不合法');
  return { fileName: value, kind };
}

function sortArtifacts(artifacts: ArtifactSummary[]): void {
  artifacts.sort((left, right) => {
    if (left.updatedAt !== right.updatedAt) {
      return left.updatedAt < right.updatedAt ? 1 : -1;
    }
    return left.fileName.localeCompare(right.fileName);
  });
}

function normalizeSaveInput(input: unknown): NormalizedSaveInput {
  if (!isRecord(input)) throw new Error('参数无效');
  const { title, kind, content } = input;
  if (!isArtifactKind(kind)) throw new Error('产物类型无效');
  if (typeof title !== 'string' || title.trim().length === 0) {
    throw new Error('产物标题不能为空');
  }
  if (title.trim().length > MAX_ARTIFACT_TITLE_LENGTH) {
    throw new Error(`产物标题不能超过 ${MAX_ARTIFACT_TITLE_LENGTH} 个字符`);
  }
  if (typeof content !== 'string' || content.trim().length === 0) {
    throw new Error('产物内容不能为空');
  }
  if (Buffer.byteLength(content, 'utf8') > MAX_ARTIFACT_FILE_BYTES) {
    throw new Error('产物文件内容过大');
  }
  let canonicalContent = content;
  if (kind !== 'markdown') {
    canonicalContent = validateDrawingSource(kind, content);
    if (kind === 'svg') {
      canonicalContent = validateSvgForStorage(canonicalContent);
    }
    if (Buffer.byteLength(canonicalContent, 'utf8') > MAX_ARTIFACT_FILE_BYTES) {
      throw new Error('产物文件内容过大');
    }
  }
  return { title, kind, content: canonicalContent };
}

/**
 * 工作区产物文件服务：
 * - 路径始终由主进程按 mode / workspaceId / fileName 拼装并用 SafeStoreFs 校验；
 * - 绝不接受渲染进程传入的任意路径；文件名严格限制为 `<安全基础名>.<类型扩展名>`；
 * - 列表只暴露普通文件，符号链接/重解析点与越界路径一律拒绝。
 */
export class ArtifactService implements ArtifactStore {
  private readonly dataRoot: string;
  private readonly resolveWorkspace: ArtifactWorkspaceResolver;
  private readonly saveQueue = new SerialQueue();
  private disposed = false;
  private disposePromise: Promise<void> | null = null;

  constructor(options: ArtifactServiceOptions) {
    this.dataRoot = path.resolve(options.dataRoot);
    this.resolveWorkspace = options.resolveWorkspace;
  }

  dispose(): Promise<void> {
    this.disposed = true;
    this.disposePromise ??= this.saveQueue.drain();
    return this.disposePromise;
  }

  private assertOpen(): void {
    if (this.disposed) throw new Error('产物服务已关闭');
  }

  private async createContext(scope: ChatScope): Promise<ScopeContext> {
    this.assertOpen();
    const parsed = parseScope(scope);
    const allowed = await this.resolveWorkspace(parsed.mode, parsed.workspaceId);
    if (!allowed) {
      throw new Error('工作区不存在或已被删除');
    }
    const workspaceDir = path.join(
      this.dataRoot,
      WORKSPACES_DIR,
      parsed.mode,
      parsed.workspaceId
    );
    const safeFs = new SafeStoreFs(workspaceDir, {
      messages: {
        symlink: SYMLINK_MESSAGE,
        outOfBounds: OUT_OF_BOUNDS_MESSAGE
      }
    });
    return { scope: parsed, workspaceDir: safeFs.rootDir, safeFs };
  }

  private async prepareArtifactsDir(context: ScopeContext): Promise<string> {
    await context.safeFs.ensureRootSafe();
    return context.safeFs.ensureSafeChildDir(ARTIFACTS_DIR);
  }

  private async listFromDir(
    context: ScopeContext,
    artifactsDir: string
  ): Promise<ArtifactSnapshot> {
    const entries = await fs.readdir(artifactsDir, { withFileTypes: true });
    const artifacts: ArtifactSummary[] = [];
    for (const entry of entries) {
      if (!entry.isFile() || entry.isSymbolicLink()) continue;
      if (!isSafeArtifactFileName(entry.name)) continue;
      const kind = kindFromArtifactFileName(entry.name);
      if (!kind) continue;
      const summary = await this.summarizeFile(context, artifactsDir, entry.name, kind);
      if (summary) artifacts.push(summary);
    }
    sortArtifacts(artifacts);
    return { artifacts };
  }

  private async summarizeFile(
    context: ScopeContext,
    artifactsDir: string,
    fileName: string,
    kind: ArtifactKind
  ): Promise<ArtifactSummary | null> {
    try {
      const lexicalPath = path.join(artifactsDir, fileName);
      const linkStat = await lstatIfExists(lexicalPath);
      if (!linkStat || linkStat.isSymbolicLink() || !linkStat.isFile()) return null;
      const safePath = await context.safeFs.resolveSafePath(ARTIFACTS_DIR, fileName);
      const stat = await fs.stat(safePath);
      if (!stat.isFile()) return null;
      return {
        fileName,
        title: artifactTitleFromFileName(fileName),
        kind,
        sizeBytes: stat.size,
        updatedAt: stat.mtime.toISOString()
      };
    } catch {
      // 列表对并发删除、不可读或异常条目保持容错，不因单条损坏阻断其余产物。
      return null;
    }
  }

  async list(scope: ChatScope): Promise<ArtifactSnapshot> {
    this.assertOpen();
    const context = await this.createContext(scope);
    this.assertOpen();
    const artifactsDir = await this.prepareArtifactsDir(context);
    this.assertOpen();
    return this.listFromDir(context, artifactsDir);
  }

  save(scope: ChatScope, input: unknown): Promise<SaveArtifactResult> {
    if (this.disposed) {
      return Promise.reject(new Error('产物服务已关闭'));
    }
    return this.saveQueue.enqueue(() => this.saveUnlocked(scope, input));
  }

  private async saveUnlocked(scope: ChatScope, input: unknown): Promise<SaveArtifactResult> {
    this.assertOpen();
    const context = await this.createContext(scope);
    this.assertOpen();
    const normalized = normalizeSaveInput(input);
    this.assertOpen();
    const artifactsDir = await this.prepareArtifactsDir(context);
    this.assertOpen();
    const baseName = sanitizeArtifactBaseName(normalized.title);

    let fileName: string | null = null;
    let targetPath: string | null = null;
    for (let index = 1; index <= MAX_COLLISION_INDEX; index += 1) {
      const candidate = artifactFileNameFor(normalized.kind, baseName, index);
      if (!isSafeArtifactFileName(candidate)) continue;
      const existing = await lstatIfExists(path.join(artifactsDir, candidate));
      if (existing !== undefined) continue;
      const resolved = await context.safeFs.resolveSafePath(ARTIFACTS_DIR, candidate);
      if (await lstatIfExists(resolved)) continue;
      fileName = candidate;
      targetPath = resolved;
      break;
    }
    if (!fileName || !targetPath) {
      throw new Error('同名产物文件过多，无法保存');
    }

    this.assertOpen();
    await context.safeFs.writeText(targetPath, normalized.content, 'write-artifact');
    this.assertOpen();
    const stat = await fs.stat(targetPath);
    const artifact: ArtifactSummary = {
      fileName,
      title: artifactTitleFromFileName(fileName),
      kind: normalized.kind,
      sizeBytes: Buffer.byteLength(normalized.content, 'utf8'),
      updatedAt: stat.mtime.toISOString()
    };
    const snapshot = await this.listFromDir(context, artifactsDir);
    return { artifact, snapshot };
  }

  private async resolveFile(context: ScopeContext, rawFileName: unknown): Promise<ResolvedArtifactFile> {
    const { fileName, kind } = parseFileName(rawFileName);
    await context.safeFs.ensureRootSafe();
    const artifactsStat = await lstatIfExists(path.join(context.workspaceDir, ARTIFACTS_DIR));
    if (!artifactsStat) throw new Error('产物文件不存在');
    if (artifactsStat.isSymbolicLink() || !artifactsStat.isDirectory()) {
      throw new Error(SYMLINK_MESSAGE);
    }
    const targetPath = await context.safeFs.resolveSafePath(ARTIFACTS_DIR, fileName);
    const stat = await lstatIfExists(targetPath);
    if (!stat) throw new Error('产物文件不存在');
    if (stat.isSymbolicLink()) throw new Error(SYMLINK_MESSAGE);
    if (!stat.isFile()) throw new Error('产物文件不存在');
    return { fileName, kind, targetPath, stat };
  }

  async read(scope: ChatScope, fileName: string): Promise<ArtifactContent> {
    this.assertOpen();
    const context = await this.createContext(scope);
    const resolved = await this.resolveFile(context, fileName);
    if (resolved.stat.size > MAX_ARTIFACT_FILE_BYTES) {
      throw new Error('产物文件过大');
    }
    const data = await fs.readFile(resolved.targetPath);
    if (data.byteLength > MAX_ARTIFACT_FILE_BYTES) {
      throw new Error('产物文件过大');
    }
    const artifact: ArtifactSummary = {
      fileName: resolved.fileName,
      title: artifactTitleFromFileName(resolved.fileName),
      kind: resolved.kind,
      sizeBytes: data.byteLength,
      updatedAt: resolved.stat.mtime.toISOString()
    };
    const content = data.toString('utf8');
    if (resolved.kind === 'svg') {
      validateSvgForStorage(content);
    }
    return { artifact, content };
  }

  async resolveExistingPath(scope: ChatScope, fileName: string): Promise<string> {
    this.assertOpen();
    const context = await this.createContext(scope);
    const resolved = await this.resolveFile(context, fileName);
    if (resolved.kind === 'svg') {
      if (resolved.stat.size > MAX_ARTIFACT_FILE_BYTES) {
        throw new Error('产物文件过大');
      }
      const data = await fs.readFile(resolved.targetPath);
      if (data.byteLength > MAX_ARTIFACT_FILE_BYTES) {
        throw new Error('产物文件过大');
      }
      validateSvgForStorage(data.toString('utf8'));
    }
    return resolved.targetPath;
  }

  async exportTo(scope: ChatScope, fileName: string, destinationPath: string): Promise<void> {
    this.assertOpen();
    const context = await this.createContext(scope);
    const resolved = await this.resolveFile(context, fileName);
    if (
      typeof destinationPath !== 'string' ||
      destinationPath.trim().length === 0 ||
      !path.isAbsolute(destinationPath)
    ) {
      throw new Error('导出路径不合法');
    }
    if (resolved.stat.size > MAX_ARTIFACT_FILE_BYTES) {
      throw new Error('产物文件过大');
    }
    const data = await fs.readFile(resolved.targetPath);
    if (data.byteLength > MAX_ARTIFACT_FILE_BYTES) {
      throw new Error('产物文件过大');
    }
    if (resolved.kind === 'svg') {
      validateSvgForStorage(data.toString('utf8'));
    }
    try {
      await fs.writeFile(destinationPath, data);
    } catch {
      throw new Error('导出产物文件失败');
    }
  }
}
