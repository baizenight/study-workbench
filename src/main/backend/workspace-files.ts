import { watch as fsWatch, type FSWatcher } from 'node:fs';
import type { Mode } from '../../shared/domain';
import type { MarkdownEditorFile } from '../../shared/markdown-editor';
import {
  WORKSPACE_FILE_MAX_PREVIEW_BYTES,
  workspaceFileKindForPath,
  workspaceFileMimeTypeForPath,
  workspaceFileTooLargeMessage,
  type WorkspaceFileContent,
  type WorkspaceFilesChangedEvent,
  type WorkspaceFilesScopeRequest,
  type WorkspaceFilesSnapshot
} from '../../shared/workspace-files';
import { isRecord } from './fs-store';
import { SafeStoreFs, lstatIfExists } from './safe-fs';
import {
  ERRORS,
  parseScope,
  parseWorkspaceFilePath,
  publicErrorMessage,
  sameScope,
  toPublicError
} from './workspace-file-paths';
import {
  createMarkdownDocument,
  readMarkdownDocument,
  saveMarkdownDocument,
  toMarkdownEditorError
} from './workspace-markdown';
import {
  assertWorkspaceRoot,
  fingerprintWorkspaceFiles,
  listWorkspaceFiles
} from './workspace-file-scan';

export interface WorkspaceFileServiceOptions {
  /** 每次扫描/读取前由主进程存储校验工作区归属并返回真实根目录；渲染进程不能直接提供路径。 */
  resolveWorkspaceRoot: (scope: WorkspaceFilesScopeRequest) => Promise<string> | string;
  debounceMs?: number;
  pollIntervalMs?: number;
  onWarning?: (message: string) => void;
}

const DEFAULT_DEBOUNCE_MS = 120;
const DEFAULT_POLL_INTERVAL_MS = 1000;

interface ActiveWatch {
  scope: WorkspaceFilesScopeRequest;
  watcher: FSWatcher | null;
  pollTimer: ReturnType<typeof setInterval> | null;
  debounceTimer: ReturnType<typeof setTimeout> | null;
  scanning: boolean;
  pendingScan: boolean;
  initializing: boolean;
  closed: boolean;
  fingerprint: string | null;
}

interface PendingWatch {
  scope: WorkspaceFilesScopeRequest;
  token: number;
}

function unrefIfPossible(target: { unref?: () => unknown }): void {
  if (typeof target.unref === 'function') target.unref();
}

/**
 * 右侧栏工作区文件服务：按作用域解析工作区根目录，仅列出/读取受控文件；
 * 同一时刻只监听一个工作区根目录，变化经防抖与指纹去重后推送最新快照。
 */
export class WorkspaceFileService {
  private readonly resolveWorkspaceRoot: WorkspaceFileServiceOptions['resolveWorkspaceRoot'];
  private readonly debounceMs: number;
  private readonly pollIntervalMs: number;
  private readonly onWarning?: (message: string) => void;
  private eventSink: ((event: WorkspaceFilesChangedEvent) => void) | null = null;
  private active: ActiveWatch | null = null;
  private pendingWatch: PendingWatch | null = null;
  private watchToken = 0;
  private disposed = false;

  constructor(options: WorkspaceFileServiceOptions) {
    this.resolveWorkspaceRoot = options.resolveWorkspaceRoot;
    this.debounceMs = options.debounceMs ?? DEFAULT_DEBOUNCE_MS;
    this.pollIntervalMs = options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
    this.onWarning = options.onWarning;
  }

  setEventSink(sink: ((event: WorkspaceFilesChangedEvent) => void) | null): void {
    this.eventSink = sink;
  }

  async getSnapshot(input: unknown): Promise<WorkspaceFilesSnapshot> {
    this.assertNotDisposed();
    try {
      const scope = parseScope(input);
      const root = await this.resolveRoot(scope, ERRORS.accessFailed);
      return await this.buildSnapshot(scope, root);
    } catch (error) {
      throw toPublicError(error, ERRORS.accessFailed);
    }
  }

  async readFile(input: unknown): Promise<WorkspaceFileContent> {
    this.assertNotDisposed();
    try {
      if (!isRecord(input)) throw new Error(ERRORS.invalidInput);
      const scope = parseScope(input);
      const segments = parseWorkspaceFilePath(input.path);
      const root = await this.resolveRoot(scope, ERRORS.readFailed);
      const safeFs = this.createSafeFs(root);
      const relativePath = segments.join('/');
      const target = await safeFs.resolveSafePath(...segments);
      const stat = await lstatIfExists(target);
      if (!stat) throw new Error(ERRORS.missingFile);
      if (stat.isSymbolicLink()) throw new Error(ERRORS.symlink);
      if (!stat.isFile()) throw new Error(ERRORS.invalidPath);
      if (stat.size > WORKSPACE_FILE_MAX_PREVIEW_BYTES) {
        throw new Error(workspaceFileTooLargeMessage(stat.size));
      }
      const bytes = await safeFs.readFileBytes(segments, {
        maxBytes: WORKSPACE_FILE_MAX_PREVIEW_BYTES,
        missingError: ERRORS.missingFile,
        invalidPathError: ERRORS.invalidPath,
        tooLargeError: workspaceFileTooLargeMessage(stat.size)
      });
      const kind = workspaceFileKindForPath(relativePath);
      return {
        path: relativePath,
        name: segments[segments.length - 1]!,
        kind,
        mimeType: workspaceFileMimeTypeForPath(relativePath, kind),
        bytes
      };
    } catch (error) {
      throw toPublicError(error, ERRORS.readFailed);
    }
  }

  async readMarkdownFile(input: unknown): Promise<MarkdownEditorFile> {
    this.assertNotDisposed();
    try {
      if (!isRecord(input)) throw new Error(ERRORS.invalidInput);
      const scope = parseScope(input);
      const root = await this.resolveRoot(scope, ERRORS.readFailed);
      const safeFs = this.createSafeFs(root);
      return await readMarkdownDocument(scope, input, safeFs);
    } catch (error) {
      throw toMarkdownEditorError(error, ERRORS.readFailed);
    }
  }

  async createMarkdownFile(input: unknown): Promise<MarkdownEditorFile> {
    this.assertNotDisposed();
    try {
      if (!isRecord(input)) throw new Error(ERRORS.invalidInput);
      const scope = parseScope(input);
      const root = await this.resolveRoot(scope, ERRORS.accessFailed);
      const safeFs = this.createSafeFs(root);
      const created = await createMarkdownDocument(scope, input, safeFs);
      this.requestRescanForScope(scope);
      return created;
    } catch (error) {
      throw toMarkdownEditorError(error, ERRORS.writeFailed);
    }
  }

  async saveMarkdownFile(input: unknown): Promise<MarkdownEditorFile> {
    this.assertNotDisposed();
    try {
      if (!isRecord(input)) throw new Error(ERRORS.invalidInput);
      const scope = parseScope(input);
      const root = await this.resolveRoot(scope, ERRORS.writeFailed);
      const safeFs = this.createSafeFs(root);
      const saved = await saveMarkdownDocument(scope, input, safeFs);
      this.requestRescanForScope(scope);
      return saved;
    } catch (error) {
      throw toMarkdownEditorError(error, ERRORS.writeFailed);
    }
  }

  async watch(input: unknown): Promise<WorkspaceFilesSnapshot> {
    this.assertNotDisposed();
    let token: number | null = null;
    try {
      const scope = parseScope(input);
      token = ++this.watchToken;
      this.pendingWatch = { scope, token };
      // 新的监听意图一开始就停掉旧监听，避免切换窗口期继续收到旧作用域事件。
      this.stopActive();
      const root = await this.resolveRoot(scope, ERRORS.accessFailed);
      if (this.disposed || this.pendingWatch?.token !== token) {
        return await this.buildSnapshot(scope, root);
      }
      const active = this.createActiveWatch(scope);
      this.pendingWatch = null;
      this.active = active;
      this.startWatcher(active, root);
      try {
        const initial = await this.buildSnapshot(scope, root);
        if (this.isStale(active)) return initial;
        active.fingerprint = fingerprintWorkspaceFiles(initial.files);
        active.initializing = false;
        active.pendingScan = false;
        // 安装监听后补扫一次，覆盖初始扫描窗口期内的变化；指纹去重避免重复推送。
        this.scheduleRescan(active);
        return initial;
      } catch (error) {
        if (this.active === active) this.stopActive();
        throw error;
      }
    } catch (error) {
      if (token !== null && this.pendingWatch?.token === token) this.pendingWatch = null;
      throw toPublicError(error, ERRORS.accessFailed);
    }
  }

  async unwatch(input: unknown): Promise<void> {
    this.assertNotDisposed();
    try {
      this.cancelScope(parseScope(input));
    } catch (error) {
      throw toPublicError(error, ERRORS.accessFailed);
    }
  }

  releaseScope(mode: Mode, workspaceId: string): void {
    const pending = this.pendingWatch;
    if (pending && pending.scope.mode === mode && pending.scope.workspaceId === workspaceId) {
      this.pendingWatch = null;
    }
    const active = this.active;
    if (active && active.scope.mode === mode && active.scope.workspaceId === workspaceId) {
      this.stopActive();
    }
  }

  releaseAll(): void {
    this.pendingWatch = null;
    this.stopActive();
  }

  async dispose(): Promise<void> {
    this.disposed = true;
    this.releaseAll();
    this.eventSink = null;
  }

  private assertNotDisposed(): void {
    if (this.disposed) throw new Error(ERRORS.disposed);
  }

  private createSafeFs(root: string): SafeStoreFs {
    return new SafeStoreFs(root, {
      messages: { symlink: ERRORS.symlink, outOfBounds: ERRORS.outOfBounds }
    });
  }

  private async resolveRoot(scope: WorkspaceFilesScopeRequest, fallback: string): Promise<string> {
    try {
      const root = await this.resolveWorkspaceRoot(scope);
      if (typeof root !== 'string' || root.length === 0) throw new Error(ERRORS.rootMissing);
      await assertWorkspaceRoot(root);
      return root;
    } catch (error) {
      throw toPublicError(error, fallback);
    }
  }

  private async buildSnapshot(
    scope: WorkspaceFilesScopeRequest,
    root: string
  ): Promise<WorkspaceFilesSnapshot> {
    const files = await listWorkspaceFiles(root);
    return { mode: scope.mode, workspaceId: scope.workspaceId, files };
  }

  private cancelScope(scope: WorkspaceFilesScopeRequest): void {
    if (this.pendingWatch && sameScope(this.pendingWatch.scope, scope)) {
      this.pendingWatch = null;
    }
    const active = this.active;
    if (active && sameScope(active.scope, scope)) {
      this.stopActive();
    }
  }

  private createActiveWatch(scope: WorkspaceFilesScopeRequest): ActiveWatch {
    return {
      scope,
      watcher: null,
      pollTimer: null,
      debounceTimer: null,
      scanning: false,
      pendingScan: false,
      initializing: true,
      closed: false,
      fingerprint: null
    };
  }

  private stopActive(): void {
    const active = this.active;
    if (!active) return;
    this.active = null;
    active.closed = true;
    if (active.debounceTimer !== null) clearTimeout(active.debounceTimer);
    active.debounceTimer = null;
    if (active.pollTimer !== null) clearInterval(active.pollTimer);
    active.pollTimer = null;
    const watcher = active.watcher;
    active.watcher = null;
    if (watcher) {
      try {
        watcher.close();
      } catch {
        // 关闭已失效的 watcher 不应阻断替换流程。
      }
    }
  }

  private startWatcher(active: ActiveWatch, root: string): void {
    try {
      const watcher = fsWatch(root, { recursive: true }, () => {
        this.scheduleRescan(active);
      });
      watcher.on('error', (error) => {
        this.handleWatcherError(active, error);
      });
      unrefIfPossible(watcher);
      active.watcher = watcher;
    } catch (error) {
      this.warn(`工作区文件监听不可用，已回退为轮询：${publicErrorMessage(error, ERRORS.accessFailed)}`);
      this.startPolling(active);
    }
  }

  private handleWatcherError(active: ActiveWatch, error: unknown): void {
    if (this.isStale(active)) return;
    this.warn(`工作区文件监听异常，已回退为轮询：${publicErrorMessage(error, ERRORS.accessFailed)}`);
    const watcher = active.watcher;
    active.watcher = null;
    if (watcher) {
      try {
        watcher.close();
      } catch {
        // 忽略关闭异常，继续启动轮询兜底。
      }
    }
    this.startPolling(active);
  }

  private startPolling(active: ActiveWatch): void {
    if (this.isStale(active) || active.pollTimer !== null) return;
    const timer = setInterval(() => {
      this.scheduleRescan(active);
    }, this.pollIntervalMs);
    unrefIfPossible(timer);
    active.pollTimer = timer;
  }

  private scheduleRescan(active: ActiveWatch): void {
    if (this.isStale(active)) return;
    if (active.debounceTimer !== null) clearTimeout(active.debounceTimer);
    const timer = setTimeout(() => {
      active.debounceTimer = null;
      void this.runRescan(active);
    }, this.debounceMs);
    unrefIfPossible(timer);
    active.debounceTimer = timer;
  }

  private async runRescan(active: ActiveWatch): Promise<void> {
    if (this.isStale(active)) return;
    if (active.initializing || active.scanning) {
      active.pendingScan = true;
      return;
    }
    active.scanning = true;
    try {
      const root = await this.resolveRoot(active.scope, ERRORS.accessFailed);
      const snapshot = await this.buildSnapshot(active.scope, root);
      if (this.isStale(active)) return;
      const fingerprint = fingerprintWorkspaceFiles(snapshot.files);
      if (fingerprint === active.fingerprint) return;
      active.fingerprint = fingerprint;
      this.emitEvent({
        mode: active.scope.mode,
        workspaceId: active.scope.workspaceId,
        snapshot
      });
    } catch (error) {
      if (!this.isStale(active)) {
        this.warn(
          `刷新工作区文件列表失败：${publicErrorMessage(error, ERRORS.accessFailed)}`
        );
      }
    } finally {
      active.scanning = false;
      if (active.pendingScan) {
        active.pendingScan = false;
        if (!this.isStale(active)) this.scheduleRescan(active);
      }
    }
  }

  private requestRescanForScope(scope: WorkspaceFilesScopeRequest): void {
    const active = this.active;
    if (active && sameScope(active.scope, scope)) this.scheduleRescan(active);
  }

  private isStale(active: ActiveWatch): boolean {
    return active.closed || this.active !== active || this.disposed;
  }

  private emitEvent(event: WorkspaceFilesChangedEvent): void {
    const sink = this.eventSink;
    if (!sink) return;
    try {
      sink(event);
    } catch (error) {
      this.warn(
        `工作区文件变化事件订阅回调异常：${publicErrorMessage(error, ERRORS.accessFailed)}`
      );
    }
  }

  private warn(message: string): void {
    try {
      this.onWarning?.(message);
    } catch {
      // 警告回调属于外部注入，失败不得影响监听与扫描。
    }
  }
}
