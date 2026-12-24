import { promises as fs } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WorkspaceFileService } from '../../src/main/backend/workspace-files';
import { registerWorkspaceFilesIpc } from '../../src/main/backend/workspace-files-ipc';
import { IPC_CHANNELS } from '../../src/shared/contract';
import {
  WORKSPACE_FILE_MAX_PREVIEW_BYTES,
  workspaceFileMimeTypeForPath,
  workspaceFileTooLargeMessage,
  type WorkspaceFileContent,
  type WorkspaceFilesChangedEvent,
  type WorkspaceFilesScopeRequest,
  type WorkspaceFilesSnapshot
} from '../../src/shared/workspace-files';
import { createFakeIpcMain } from '../helpers/fake-ipc';
import { createTempDir, removeTempDir } from '../helpers/temp-dir';

const EXAM: WorkspaceFilesScopeRequest = { mode: 'exam', workspaceId: 'ws-1' };
const EXPLORATION_B: WorkspaceFilesScopeRequest = { mode: 'exploration', workspaceId: 'ws-b' };
const FILE_CHANNELS = [
  IPC_CHANNELS.getWorkspaceFiles,
  IPC_CHANNELS.readWorkspaceFile,
  IPC_CHANNELS.watchWorkspaceFiles,
  IPC_CHANNELS.unwatchWorkspaceFiles,
  IPC_CHANNELS.readMarkdownFile,
  IPC_CHANNELS.createMarkdownFile,
  IPC_CHANNELS.saveMarkdownFile
] as const;
const utf8 = (text: string): Uint8Array => new TextEncoder().encode(text);
const scopeKey = (scope: WorkspaceFilesScopeRequest): string => `${scope.mode}:${scope.workspaceId}`;
const delay = (ms: number): Promise<void> => new Promise((resolve) => { setTimeout(resolve, ms); });

type Resolver = (scope: WorkspaceFilesScopeRequest) => Promise<string> | string;
const tempDirs: string[] = [];
const services: WorkspaceFileService[] = [];

afterEach(async () => {
  vi.restoreAllMocks();
  for (const service of services.splice(0).reverse()) await service.dispose().catch(() => undefined);
  for (const dir of tempDirs.splice(0).reverse()) await removeTempDir(dir).catch(() => undefined);
});

async function makeTempDir(): Promise<string> {
  const dir = await createTempDir('workspace-files-test-');
  tempDirs.push(dir);
  return dir;
}

async function makeWorkspaceScope(scope: WorkspaceFilesScopeRequest = EXAM): Promise<{ root: string; roots: Map<string, string> }> {
  const root = await makeTempDir();
  return { root, roots: new Map([[scopeKey(scope), root]]) };
}

async function writeWorkspaceFile(root: string, relativePath: string, content: string | Uint8Array): Promise<string> {
  const target = path.join(root, ...relativePath.split('/'));
  await fs.mkdir(path.dirname(target), { recursive: true });
  await fs.writeFile(target, content);
  return target;
}

function makeService(
  roots: Map<string, string>,
  options: {
    debounceMs?: number;
    pollIntervalMs?: number;
    onWarning?: (message: string) => void;
    resolveWorkspaceRoot?: Resolver;
  } = {}
): WorkspaceFileService {
  const resolver: Resolver =
    options.resolveWorkspaceRoot ??
    ((scope) => {
      const root = roots.get(scopeKey(scope));
      if (!root) throw new Error('工作区不存在');
      return root;
    });
  const service = new WorkspaceFileService({
    resolveWorkspaceRoot: resolver,
    debounceMs: options.debounceMs ?? 30,
    pollIntervalMs: options.pollIntervalMs ?? 50,
    ...(options.onWarning ? { onWarning: options.onWarning } : {})
  });
  services.push(service);
  return service;
}

interface EventRecorder {
  events: WorkspaceFilesChangedEvent[];
  sink: (event: WorkspaceFilesChangedEvent) => void;
  mark(): number;
  waitFor(predicate: (event: WorkspaceFilesChangedEvent) => boolean, fromIndex?: number, timeout?: number): Promise<WorkspaceFilesChangedEvent>;
}

function createEventRecorder(): EventRecorder {
  const events: WorkspaceFilesChangedEvent[] = [];
  return {
    events,
    sink: (event) => events.push(event),
    mark: () => events.length,
    waitFor: async (predicate, fromIndex = 0, timeout = 4000) => {
      const deadline = Date.now() + timeout;
      for (;;) {
        const found = events.slice(fromIndex).find(predicate);
        if (found) return found;
        if (Date.now() >= deadline) {
          throw new Error(`等待工作区文件变化事件超时（已收到 ${events.length - fromIndex} 个）`);
        }
        await delay(25);
      }
    }
  };
}

async function expectNoEvents(recorder: EventRecorder, mark: number, ms = 250): Promise<void> {
  await delay(ms);
  expect(recorder.events.length).toBe(mark);
}


async function createSymlink(target: string, linkPath: string, kind: 'dir' | 'file'): Promise<void> {
  const type = process.platform === 'win32' ? 'junction' : kind;
  await fs.symlink(target, linkPath, type);
}

describe('工作区文件服务：列表与读取', () => {
  it('只列出受控分类文件，隐藏内部文件、临时文件与符号链接', async () => {
    const { root, roots } = await makeWorkspaceScope();
    const outside = await makeTempDir();
    const files: Array<[string, string | Uint8Array]> = [
      ['学习档案.md', '# 档案\n'], ['学习档案.md.tmp', 'tmp'], ['.hidden.md', 'hidden'],
      ['artifacts/audio.mp3', 'mp3'], ['artifacts/data.bin', new Uint8Array([1, 2, 3])],
      ['artifacts/images/chart.png', new Uint8Array([0x89, 0x50, 0x4e, 0x47])],
      ['artifacts/lecture.pdf', '%PDF-1.4'], ['artifacts/nested/report.html', '<h1>报告</h1>'],
      ['artifacts/notes.md', '# 笔记\n'], ['artifacts/readme.txt', 'text'],
      ['artifacts/ignore.tmp', 'tmp'], ['artifacts/.secret.md', 'secret'],
      ['library/sources/e1/lecture.pdf', '%PDF-src'],
      ['library/sources/e1/assets/summary.txt', 'src-txt'],
      ['library/digested/e1.md', '# 消化'], ['library/INDEX.md', '# 索引'],
      ['workspace.json', '{}'], ['threads/t1.json', '{}'], ['library/library.json', '{}'],
      ['library/other.md', '# 非索引'], ['library/.trash/old.md', '# 旧']
    ];
    for (const [relativePath, content] of files) {
      await writeWorkspaceFile(root, relativePath, content);
    }
    await writeWorkspaceFile(outside, 'leak.md', '# 越界');
    await createSymlink(outside, path.join(root, 'artifacts', 'linked'), 'dir');

    const snapshot = await makeService(roots).getSnapshot(EXAM);

    expect(snapshot.mode).toBe('exam');
    expect(snapshot.workspaceId).toBe('ws-1');
    expect(snapshot.files.map((entry) => [entry.path, entry.group])).toEqual([
      ['学习档案.md', 'dossier'], ['artifacts/audio.mp3', 'artifact'], ['artifacts/data.bin', 'artifact'],
      ['artifacts/images/chart.png', 'artifact'], ['artifacts/lecture.pdf', 'artifact'],
      ['artifacts/nested/report.html', 'artifact'], ['artifacts/notes.md', 'artifact'],
      ['artifacts/readme.txt', 'artifact'],
      ['library/sources/e1/assets/summary.txt', 'library-source'],
      ['library/sources/e1/lecture.pdf', 'library-source'],
      ['library/digested/e1.md', 'library-digest'], ['library/INDEX.md', 'library-index']
    ]);
    expect(snapshot.files.some((entry) => entry.path.includes('linked'))).toBe(false);
    expect(snapshot.files.every((entry) => !entry.path.includes('\\'))).toBe(true);
    expect(Object.fromEntries(snapshot.files.map((entry) => [entry.path, entry.kind]))).toMatchObject({
      '学习档案.md': 'markdown', 'artifacts/audio.mp3': 'audio', 'artifacts/data.bin': 'unsupported',
      'artifacts/images/chart.png': 'image', 'artifacts/lecture.pdf': 'pdf',
      'artifacts/nested/report.html': 'html', 'artifacts/notes.md': 'markdown',
      'artifacts/readme.txt': 'text', 'library/digested/e1.md': 'markdown',
      'library/INDEX.md': 'markdown'
    });

    const notes = snapshot.files.find((entry) => entry.path === 'artifacts/notes.md')!;
    const notesStat = await fs.stat(path.join(root, 'artifacts', 'notes.md'));
    expect(notes).toMatchObject({
      name: 'notes.md',
      size: Buffer.byteLength('# 笔记\n'),
      modifiedAt: notesStat.mtime.toISOString()
    });
    expect(Number.isNaN(Date.parse(notes.modifiedAt))).toBe(false);
  });

  it('readFile 返回受控路径的原始字节、名称、类型与 MIME', async () => {
    const { root, roots } = await makeWorkspaceScope();
    const mediaMime = (filePath: string, kind: 'image' | 'audio' | 'video' | 'pdf' | 'unsupported') =>
      workspaceFileMimeTypeForPath(filePath, kind);
    const cases = [
      { path: '学习档案.md', kind: 'markdown', mimeType: 'text/markdown', content: '# 档案\n' },
      { path: 'artifacts/page.html', kind: 'html', mimeType: 'text/html', content: '<h1>页</h1>' },
      { path: 'artifacts/readme.txt', kind: 'text', mimeType: 'text/plain', content: 'hello' },
      { path: 'artifacts/chart.png', kind: 'image', mimeType: mediaMime('artifacts/chart.png', 'image'), content: new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x00, 0xff]) },
      { path: 'artifacts/song.mp3', kind: 'audio', mimeType: mediaMime('artifacts/song.mp3', 'audio'), content: 'mp3' },
      { path: 'artifacts/demo.mp4', kind: 'video', mimeType: mediaMime('artifacts/demo.mp4', 'video'), content: 'mp4' },
      { path: 'artifacts/paper.pdf', kind: 'pdf', mimeType: mediaMime('artifacts/paper.pdf', 'pdf'), content: '%PDF-1.4' },
      { path: 'artifacts/data.bin', kind: 'unsupported', mimeType: mediaMime('artifacts/data.bin', 'unsupported'), content: new Uint8Array([0, 1, 2]) },
      { path: 'library/sources/e1/lecture.pdf', kind: 'pdf', mimeType: mediaMime('library/sources/e1/lecture.pdf', 'pdf'), content: '%PDF-src' },
      { path: 'library/digested/e1.md', kind: 'markdown', mimeType: 'text/markdown', content: '# 消化' },
      { path: 'library/INDEX.md', kind: 'markdown', mimeType: 'text/markdown', content: '# 索引' }
    ] as const;

    for (const item of cases) await writeWorkspaceFile(root, item.path, item.content);
    const service = makeService(roots);
    for (const item of cases) {
      const content = await service.readFile({ ...EXAM, path: item.path });
      expect(content.path).toBe(item.path);
      expect(content.name).toBe(item.path.split('/').at(-1));
      expect(content.kind).toBe(item.kind);
      expect(content.mimeType).toBe(item.mimeType);
      expect(content.bytes).toBeInstanceOf(Uint8Array);
      const expected = typeof item.content === 'string' ? utf8(item.content) : item.content;
      expect(content.bytes).toEqual(expected);
    }
  });

  it('readFile 拒绝非法结构路径、未授权位置、目录与缺失文件', async () => {
    const { root, roots } = await makeWorkspaceScope();
    await writeWorkspaceFile(root, 'artifacts/notes.md', '# 笔记');
    await writeWorkspaceFile(root, 'workspace.json', '{}');
    await writeWorkspaceFile(root, 'threads/t1.json', '{}');
    await writeWorkspaceFile(root, 'library/library.json', '{}');
    await writeWorkspaceFile(root, 'library/other.md', '# 非索引');
    await writeWorkspaceFile(root, 'library/sources/e1/lecture.pdf', '%PDF');
    await fs.mkdir(path.join(root, 'artifacts', 'dir'), { recursive: true });
    const service = makeService(roots);

    const invalidPaths = [
      '', 'artifacts\\notes.md', '/artifacts/notes.md', 'C:/artifacts/notes.md',
      '\\\\server\\share\\x', '//server/share/x', '\\\\?\\C:\\x',
      'artifacts//notes.md', 'artifacts/./notes.md', 'artifacts/../workspace.json',
      'artifacts/notes.md\u0000', 'artifacts/notes.tmp', 'artifacts/.hidden.md',
      'library/.trash/old.md'
    ];
    for (const invalidPath of invalidPaths) {
      await expect(service.readFile({ ...EXAM, path: invalidPath })).rejects.toThrow('文件路径无效');
    }
    await expect(service.readFile({ ...EXAM, path: 42 })).rejects.toThrow('文件路径无效');

    const disallowedPaths = [
      'workspace.json', 'threads/t1.json', 'library/library.json', 'library/other.md',
      'library/sources', 'artifacts', 'other/notes.md'
    ];
    for (const disallowed of disallowedPaths) {
      await expect(service.readFile({ ...EXAM, path: disallowed })).rejects.toThrow(
        '文件路径不在工作区可预览范围内'
      );
    }
    await expect(service.readFile({ ...EXAM, path: 'artifacts/missing.md' })).rejects.toThrow('文件不存在');
    await expect(service.readFile({ ...EXAM, path: 'artifacts/dir' })).rejects.toThrow('文件路径无效');
  });

  it('拒绝符号链接 / 联接点路径，并拒绝以符号链接为根目录', async () => {
    const { root, roots } = await makeWorkspaceScope();
    const outside = await makeTempDir();
    await writeWorkspaceFile(root, 'artifacts/ok.md', 'ok');
    await writeWorkspaceFile(outside, 'secret.md', 'secret');
    await createSymlink(outside, path.join(root, 'artifacts', 'linked'), 'dir');
    const service = makeService(roots);
    const symlinkError = '工作区文件路径不能经过符号链接或重解析点';

    const snapshot = await service.getSnapshot(EXAM);
    expect(snapshot.files.map((entry) => entry.path)).toEqual(['artifacts/ok.md']);
    await expect(service.readFile({ ...EXAM, path: 'artifacts/linked/secret.md' })).rejects.toThrow(symlinkError);

    await createSymlink(
      path.join(outside, 'secret.md'),
      path.join(root, 'artifacts', 'linked-file.md'),
      'file'
    );
    await expect(service.readFile({ ...EXAM, path: 'artifacts/linked-file.md' })).rejects.toThrow(symlinkError);

    const linkedRoot = path.join(await makeTempDir(), 'root-link');
    await createSymlink(root, linkedRoot, 'dir');
    const linkedService = makeService(new Map([[scopeKey(EXAM), linkedRoot]]));
    await expect(linkedService.getSnapshot(EXAM)).rejects.toThrow(symlinkError);
    await expect(linkedService.readFile({ ...EXAM, path: 'artifacts/ok.md' })).rejects.toThrow(symlinkError);
  });

  it('读取超过预览上限的文件时拒绝并提示大小', async () => {
    const { root, roots } = await makeWorkspaceScope();
    await writeWorkspaceFile(root, 'artifacts/small.md', 'ok');
    const handle = await fs.open(path.join(root, 'artifacts', 'big.bin'), 'w');
    try {
      await handle.truncate(WORKSPACE_FILE_MAX_PREVIEW_BYTES + 1);
    } finally {
      await handle.close();
    }
    const service = makeService(roots);
    await expect(service.readFile({ ...EXAM, path: 'artifacts/big.bin' })).rejects.toThrow(
      workspaceFileTooLargeMessage(WORKSPACE_FILE_MAX_PREVIEW_BYTES + 1)
    );
  });

  it('校验作用域参数，并每次按作用域重新解析工作区根目录', async () => {
    const { root } = await makeWorkspaceScope();
    await writeWorkspaceFile(root, 'artifacts/a.md', 'a');
    const resolver = vi.fn((scope: WorkspaceFilesScopeRequest) => {
      if (scope.mode !== 'exam' || scope.workspaceId !== 'ws-1') throw new Error('工作区不存在');
      return root;
    });
    const service = makeService(new Map(), { resolveWorkspaceRoot: resolver });

    await expect(service.getSnapshot(null)).rejects.toThrow('参数无效');
    await expect(service.getSnapshot({ mode: 'bad', workspaceId: 'ws-1' })).rejects.toThrow('工作区模式无效');
    await expect(service.getSnapshot({ mode: 'exam', workspaceId: '' })).rejects.toThrow('工作区不存在');
    await expect(service.getSnapshot({ mode: 'exam', workspaceId: 'missing' })).rejects.toThrow('工作区不存在');
    expect(resolver.mock.calls.map(([scope]) => scope)).toEqual([{ mode: 'exam', workspaceId: 'missing' }]);

    await service.getSnapshot(EXAM);
    await service.readFile({ ...EXAM, path: 'artifacts/a.md' });
    await service.watch(EXAM);
    expect(resolver.mock.calls.map(([scope]) => scope)).toEqual([
      { mode: 'exam', workspaceId: 'missing' }, EXAM, EXAM, EXAM
    ]);
  });

  it('缺失工作区根目录时拒绝读取与监听', async () => {
    const root = await makeTempDir();
    const missingRoot = path.join(root, 'not-created');
    const service = makeService(new Map([[scopeKey(EXAM), missingRoot]]));
    await expect(service.getSnapshot(EXAM)).rejects.toThrow('工作区目录不存在');
    await expect(service.readFile({ ...EXAM, path: 'artifacts/a.md' })).rejects.toThrow('工作区目录不存在');
    await expect(service.watch(EXAM)).rejects.toThrow('工作区目录不存在');
    await expect(fs.access(missingRoot)).rejects.toBeTruthy();
  });

  it('对外错误脱敏：原始路径错误转为固定领域错误，已知领域错误保持原样', async () => {
    const rawMessage = "EACCES: permission denied, open 'C:\\secret\\path'";
    const rawError = Object.assign(new Error(rawMessage), { code: 'EACCES' });
    const rawService = makeService(new Map(), {
      resolveWorkspaceRoot: () => {
        throw rawError;
      }
    });
    const failingCalls: Array<[() => Promise<unknown>, string]> = [
      [() => rawService.getSnapshot(EXAM), '无法访问工作区文件'],
      [() => rawService.watch(EXAM), '无法访问工作区文件'],
      [() => rawService.readFile({ ...EXAM, path: 'artifacts/a.md' }), '无法读取文件']
    ];
    for (const [call, expected] of failingCalls) {
      const error = await call().then(
        () => {
          throw new Error('预期调用失败');
        },
        (caught: unknown) => caught as Error
      );
      expect(error).toBeInstanceOf(Error);
      expect(error.message).toBe(expected);
      expect(error.message).not.toContain('secret');
      expect(error.message).not.toContain('C:\\');
    }

    for (const domainMessage of ['工作区不存在', '工作区模式无效', '参数无效']) {
      const domainService = makeService(new Map(), {
        resolveWorkspaceRoot: () => {
          throw new Error(domainMessage);
        }
      });
      await expect(domainService.getSnapshot(EXAM)).rejects.toThrow(domainMessage);
    }

    const { root, roots } = await makeWorkspaceScope();
    await writeWorkspaceFile(root, 'artifacts/note.md', 'note');
    const service = makeService(roots);

    vi.spyOn(fs, 'lstat').mockRejectedValueOnce(Object.assign(new Error(rawMessage), { code: 'EACCES' }));
    await expect(service.getSnapshot(EXAM)).rejects.toThrow('无法访问工作区文件');
    vi.restoreAllMocks();

    vi.spyOn(fs, 'readdir').mockRejectedValueOnce(Object.assign(new Error(rawMessage), { code: 'EACCES' }));
    await expect(service.getSnapshot(EXAM)).rejects.toThrow('无法访问工作区文件');
    vi.restoreAllMocks();

    for (const code of ['ENOENT', 'ENOTDIR']) {
      vi.spyOn(fs, 'readdir').mockRejectedValueOnce(Object.assign(new Error(rawMessage), { code }));
      const snapshot = await service.getSnapshot(EXAM);
      expect(snapshot.files).toEqual([]);
      vi.restoreAllMocks();
    }

    vi.spyOn(fs, 'readFile').mockRejectedValueOnce(Object.assign(new Error(rawMessage), { code: 'EACCES' }));
    await expect(service.readFile({ ...EXAM, path: 'artifacts/note.md' })).rejects.toThrow('无法读取文件');
    vi.restoreAllMocks();
  });
});

describe('工作区文件监听', () => {
  it('挂起的 watch(B) 不受其他作用域 unwatch/releaseScope 取消', async () => {
    const rootA = await makeTempDir();
    const rootB = await makeTempDir();
    const roots = new Map([[scopeKey(EXAM), rootA], [scopeKey(EXPLORATION_B), rootB]]);
    await writeWorkspaceFile(rootA, 'artifacts/a.md', 'a');
    await writeWorkspaceFile(rootB, 'artifacts/b.md', 'b');

    let releaseRoot!: (root: string) => void;
    const pendingRoot = new Promise<string>((resolve) => {
      releaseRoot = resolve;
    });
    let deferred = false;
    const resolver: Resolver = (scope) => {
      const root = roots.get(scopeKey(scope));
      if (!root) throw new Error('工作区不存在');
      if (scopeKey(scope) === scopeKey(EXPLORATION_B) && !deferred) {
        deferred = true;
        return pendingRoot;
      }
      return root;
    };
    const service = makeService(new Map(), { debounceMs: 20, resolveWorkspaceRoot: resolver });
    const recorder = createEventRecorder();
    service.setEventSink(recorder.sink);

    const watchPromise = service.watch(EXPLORATION_B);
    const deadline = Date.now() + 2000;
    while (!deferred) {
      if (Date.now() >= deadline) throw new Error('等待延迟根目录解析超时');
      await delay(5);
    }
    await service.unwatch(EXAM);
    service.releaseScope('exam', 'ws-1');
    service.releaseScope('exploration', 'ws-other');
    releaseRoot(rootB);
    const initial = await watchPromise;
    expect(initial.files.map((entry) => entry.path)).toEqual(['artifacts/b.md']);

    const mark = recorder.mark();
    await writeWorkspaceFile(rootB, 'artifacts/b2.md', 'b2');
    const changed = await recorder.waitFor(
      (event) =>
        event.workspaceId === 'ws-b' &&
        event.snapshot.files.some((entry) => entry.path === 'artifacts/b2.md'),
      mark
    );
    expect(changed.snapshot.files.map((entry) => entry.path)).toEqual([
      'artifacts/b.md',
      'artifacts/b2.md'
    ]);
  }, 15000);

  it('挂起的 watch(B) 被同作用域 unwatch 取消安装', async () => {
    const rootB = await makeTempDir();
    await writeWorkspaceFile(rootB, 'artifacts/b.md', 'b');
    let releaseRoot!: (root: string) => void;
    const pendingRoot = new Promise<string>((resolve) => {
      releaseRoot = resolve;
    });
    let deferred = false;
    const resolver: Resolver = () => {
      if (!deferred) {
        deferred = true;
        return pendingRoot;
      }
      return rootB;
    };
    const service = makeService(new Map(), { debounceMs: 20, resolveWorkspaceRoot: resolver });
    const recorder = createEventRecorder();
    service.setEventSink(recorder.sink);

    const watchPromise = service.watch(EXPLORATION_B);
    const deadline = Date.now() + 2000;
    while (!deferred) {
      if (Date.now() >= deadline) throw new Error('等待延迟根目录解析超时');
      await delay(5);
    }
    await service.unwatch(EXPLORATION_B);
    releaseRoot(rootB);
    const initial = await watchPromise;
    expect(initial.files.map((entry) => entry.path)).toEqual(['artifacts/b.md']);

    const mark = recorder.mark();
    await writeWorkspaceFile(rootB, 'artifacts/b2.md', 'b2');
    await expectNoEvents(recorder, mark);
  }, 15000);

  it('新的 watch 意图开始时立即停止旧监听', async () => {
    const rootA = await makeTempDir();
    const rootB = await makeTempDir();
    const roots = new Map([[scopeKey(EXAM), rootA], [scopeKey(EXPLORATION_B), rootB]]);
    await writeWorkspaceFile(rootA, 'artifacts/a.md', 'a');
    await writeWorkspaceFile(rootB, 'artifacts/b.md', 'b');
    let releaseRoot!: (root: string) => void;
    const pendingRoot = new Promise<string>((resolve) => {
      releaseRoot = resolve;
    });
    let deferred = false;
    const resolver: Resolver = (scope) => {
      if (scopeKey(scope) === scopeKey(EXPLORATION_B) && !deferred) {
        deferred = true;
        return pendingRoot;
      }
      return roots.get(scopeKey(scope)) ?? rootA;
    };
    const service = makeService(new Map(), { debounceMs: 20, resolveWorkspaceRoot: resolver });
    const recorder = createEventRecorder();
    service.setEventSink(recorder.sink);
    await service.watch(EXAM);
    await delay(60);

    const mark = recorder.mark();
    const watchPromise = service.watch(EXPLORATION_B);
    const deadline = Date.now() + 2000;
    while (!deferred) {
      if (Date.now() >= deadline) throw new Error('等待延迟根目录解析超时');
      await delay(5);
    }
    await writeWorkspaceFile(rootA, 'artifacts/a2.md', 'a2');
    await expectNoEvents(recorder, mark);
    releaseRoot(rootB);
    await watchPromise;

    const markB = recorder.mark();
    await writeWorkspaceFile(rootB, 'artifacts/b2.md', 'b2');
    await recorder.waitFor(
      (event) =>
        event.workspaceId === 'ws-b' &&
        event.snapshot.files.some((entry) => entry.path === 'artifacts/b2.md'),
      markB
    );
  }, 15000);

  it('初始扫描期间发生的文件变化会在监听安装后补发事件', async () => {
    const { root, roots } = await makeWorkspaceScope();
    await writeWorkspaceFile(root, 'artifacts/a.md', 'a');
    const service = makeService(roots, { debounceMs: 20 });
    const recorder = createEventRecorder();
    service.setEventSink(recorder.sink);

    const artifactsDir = path.join(root, 'artifacts');
    const originalReaddir = fs.readdir;
    let releaseScan!: () => void;
    const scanGate = new Promise<void>((resolve) => {
      releaseScan = resolve;
    });
    let gated = false;
    const readdirSpy = vi.spyOn(fs, 'readdir').mockImplementation(async (...args: any[]) => {
      const result = await (originalReaddir as any).apply(fs, args);
      if (!gated && String(args[0]) === artifactsDir) {
        gated = true;
        await scanGate;
      }
      return result;
    });
    try {
      const watchPromise = service.watch(EXAM);
      const deadline = Date.now() + 2000;
      while (!gated) {
        if (Date.now() >= deadline) throw new Error('等待初始扫描暂停超时');
        await delay(5);
      }
      await writeWorkspaceFile(root, 'artifacts/during.md', 'during');
      await delay(60);
      releaseScan();
      const initial = await watchPromise;
      expect(initial.files.map((entry) => entry.path)).toEqual(['artifacts/a.md']);
      const event = await recorder.waitFor((candidate) =>
        candidate.snapshot.files.some((entry) => entry.path === 'artifacts/during.md')
      );
      expect(event.snapshot.files.map((entry) => entry.path)).toEqual([
        'artifacts/a.md',
        'artifacts/during.md'
      ]);
    } finally {
      releaseScan();
      readdirSpy.mockRestore();
    }
  }, 15000);

  it('安装后补扫与指纹去重不会重复推送未变化快照', async () => {
    const { root, roots } = await makeWorkspaceScope();
    await writeWorkspaceFile(root, 'artifacts/a.md', 'a');
    await writeWorkspaceFile(root, 'workspace.json', '{}');
    const service = makeService(roots, { debounceMs: 20, pollIntervalMs: 40 });
    const recorder = createEventRecorder();
    service.setEventSink(recorder.sink);

    const initial = await service.watch(EXAM);
    expect(initial.files.map((entry) => entry.path)).toEqual(['artifacts/a.md']);
    await delay(180);
    expect(recorder.events).toEqual([]);

    await fs.writeFile(path.join(root, 'workspace.json'), '{"updated":true}');
    await delay(150);
    expect(recorder.events).toEqual([]);

    const mark = recorder.mark();
    await writeWorkspaceFile(root, 'artifacts/b.md', 'b');
    const event = await recorder.waitFor(
      (candidate) => candidate.snapshot.files.some((entry) => entry.path === 'artifacts/b.md'),
      mark
    );
    expect(event.snapshot.files.map((entry) => entry.path)).toEqual([
      'artifacts/a.md',
      'artifacts/b.md'
    ]);
    await delay(180);
    expect(recorder.events.length).toBe(mark + 1);
  }, 15000);

  it('onWarning 回调抛错不阻断监听与事件刷新', async () => {
    const { root, roots } = await makeWorkspaceScope();
    await writeWorkspaceFile(root, 'artifacts/a.md', 'a');
    const service = makeService(roots, {
      debounceMs: 20,
      onWarning: () => {
        throw new Error('warning boom');
      }
    });
    service.setEventSink(() => {
      throw new Error('sink boom');
    });
    await service.watch(EXAM);
    await writeWorkspaceFile(root, 'artifacts/x.md', 'x');
    await delay(120);
    const recorder = createEventRecorder();
    service.setEventSink(recorder.sink);
    const mark = recorder.mark();
    await writeWorkspaceFile(root, 'artifacts/y.md', 'y');
    const event = await recorder.waitFor(
      (candidate) => candidate.snapshot.files.some((entry) => entry.path === 'artifacts/y.md'),
      mark
    );
    expect(event.snapshot.files.some((entry) => entry.path === 'artifacts/x.md')).toBe(true);
  }, 15000);

  it('外部新增、修改、重命名、删除文件后经事件推送最新快照', async () => {
    const { root, roots } = await makeWorkspaceScope();
    await writeWorkspaceFile(root, 'artifacts/notes.md', 'v1');
    const service = makeService(roots, { debounceMs: 30 });
    const recorder = createEventRecorder();
    service.setEventSink(recorder.sink);

    const initial = await service.watch(EXAM);
    expect(initial.files.map((entry) => entry.path)).toEqual(['artifacts/notes.md']);
    expect(recorder.events).toEqual([]);

    let mark = recorder.mark();
    await writeWorkspaceFile(root, 'artifacts/new.md', 'new');
    const added = await recorder.waitFor(
      (event) => event.snapshot.files.some((entry) => entry.path === 'artifacts/new.md'),
      mark
    );
    expect(added).toMatchObject({ mode: 'exam', workspaceId: 'ws-1' });
    expect(added.snapshot).toMatchObject({ mode: 'exam', workspaceId: 'ws-1' });

    mark = recorder.mark();
    const newPath = path.join(root, 'artifacts', 'new.md');
    const renamedPath = path.join(root, 'artifacts', 'renamed.md');
    await fs.rename(newPath, renamedPath);
    const renamed = await recorder.waitFor(
      (event) =>
        event.snapshot.files.some((entry) => entry.path === 'artifacts/renamed.md') &&
        !event.snapshot.files.some((entry) => entry.path === 'artifacts/new.md'),
      mark
    );
    expect(renamed.snapshot.files.map((entry) => entry.path)).toEqual([
      'artifacts/notes.md',
      'artifacts/renamed.md'
    ]);

    mark = recorder.mark();
    await writeWorkspaceFile(root, 'artifacts/notes.md', 'version-two-longer');
    const modifiedSize = Buffer.byteLength('version-two-longer');
    const modified = await recorder.waitFor(
      (event) =>
        event.snapshot.files.some(
          (entry) => entry.path === 'artifacts/notes.md' && entry.size === modifiedSize
        ),
      mark
    );
    expect(modified.snapshot.files.find((entry) => entry.path === 'artifacts/notes.md')?.size).toBe(modifiedSize);

    mark = recorder.mark();
    await fs.rm(renamedPath);
    const removed = await recorder.waitFor(
      (event) => !event.snapshot.files.some((entry) => entry.path === 'artifacts/renamed.md'),
      mark
    );
    expect(removed.snapshot.files.map((entry) => entry.path)).toEqual(['artifacts/notes.md']);
  }, 15000);

  it('切换监听范围会关闭旧监听，unwatch 与 releaseScope 只停止匹配的监听', async () => {
    const rootA = await makeTempDir();
    const rootB = await makeTempDir();
    const roots = new Map([[scopeKey(EXAM), rootA], [scopeKey(EXPLORATION_B), rootB]]);
    await writeWorkspaceFile(rootA, 'artifacts/a.md', 'a');
    await writeWorkspaceFile(rootB, 'artifacts/b.md', 'b');
    const service = makeService(roots, { debounceMs: 30 });
    const recorder = createEventRecorder();
    service.setEventSink(recorder.sink);

    const initialA = await service.watch(EXAM);
    expect(initialA.files.map((entry) => entry.path)).toEqual(['artifacts/a.md']);
    let mark = recorder.mark();
    await writeWorkspaceFile(rootA, 'artifacts/a2.md', 'a2');
    await recorder.waitFor(
      (event) => event.workspaceId === 'ws-1' && event.snapshot.files.some((e) => e.path === 'artifacts/a2.md'),
      mark
    );

    const initialB = await service.watch(EXPLORATION_B);
    expect(initialB).toMatchObject({ mode: 'exploration', workspaceId: 'ws-b' });
    expect(initialB.files.map((entry) => entry.path)).toEqual(['artifacts/b.md']);
    mark = recorder.mark();
    await writeWorkspaceFile(rootA, 'artifacts/a3.md', 'a3');
    await delay(250);
    await writeWorkspaceFile(rootB, 'artifacts/b2.md', 'b2');
    await recorder.waitFor(
      (event) => event.workspaceId === 'ws-b' && event.snapshot.files.some((e) => e.path === 'artifacts/b2.md'),
      mark
    );
    await delay(50);
    expect(
      recorder.events.slice(mark).every((event) => event.mode === 'exploration' && event.workspaceId === 'ws-b')
    ).toBe(true);
    expect(recorder.events.slice(mark).some((event) => event.workspaceId === 'ws-1')).toBe(false);

    await service.unwatch(EXAM);
    mark = recorder.mark();
    await writeWorkspaceFile(rootB, 'artifacts/b3.md', 'b3');
    await recorder.waitFor(
      (event) => event.workspaceId === 'ws-b' && event.snapshot.files.some((e) => e.path === 'artifacts/b3.md'),
      mark
    );

    await service.unwatch(EXPLORATION_B);
    mark = recorder.mark();
    await writeWorkspaceFile(rootB, 'artifacts/b4.md', 'b4');
    await expectNoEvents(recorder, mark);

    await service.watch(EXAM);
    service.releaseScope('exploration', 'ws-1');
    mark = recorder.mark();
    await writeWorkspaceFile(rootA, 'artifacts/a4.md', 'a4');
    await recorder.waitFor(
      (event) => event.workspaceId === 'ws-1' && event.snapshot.files.some((e) => e.path === 'artifacts/a4.md'),
      mark
    );
    service.releaseScope('exam', 'ws-1');
    mark = recorder.mark();
    await writeWorkspaceFile(rootA, 'artifacts/a5.md', 'a5');
    await expectNoEvents(recorder, mark);
  }, 15000);

  it('releaseAll 停止监听且可重新监听；dispose 清理监听、事件出口并拒绝后续操作', async () => {
    const { root, roots } = await makeWorkspaceScope();
    await writeWorkspaceFile(root, 'artifacts/a.md', 'a');
    const service = makeService(roots, { debounceMs: 30 });
    const recorder = createEventRecorder();
    service.setEventSink(recorder.sink);

    await expect(service.watch({ mode: 'bad', workspaceId: 'ws-1' })).rejects.toThrow('工作区模式无效');
    await expect(service.unwatch(null)).rejects.toThrow('参数无效');
    expect(recorder.events).toEqual([]);

    await service.watch(EXAM);
    service.releaseAll();
    let mark = recorder.mark();
    await writeWorkspaceFile(root, 'artifacts/b.md', 'b');
    await expectNoEvents(recorder, mark);

    await service.watch(EXAM);
    mark = recorder.mark();
    await writeWorkspaceFile(root, 'artifacts/c.md', 'c');
    await recorder.waitFor(
      (event) => event.snapshot.files.some((entry) => entry.path === 'artifacts/c.md'),
      mark
    );

    await service.dispose();
    await service.dispose();
    const afterDispose = recorder.mark();
    await writeWorkspaceFile(root, 'artifacts/d.md', 'd');
    await expectNoEvents(recorder, afterDispose);
    await expect(service.getSnapshot(EXAM)).rejects.toThrow('工作区文件服务已关闭');
    await expect(service.readFile({ ...EXAM, path: 'artifacts/a.md' })).rejects.toThrow('工作区文件服务已关闭');
    await expect(service.watch(EXAM)).rejects.toThrow('工作区文件服务已关闭');
    await expect(service.unwatch(EXAM)).rejects.toThrow('工作区文件服务已关闭');
  }, 15000);
});

describe('工作区文件 IPC', () => {
  it('只注册七个固定通道，拒绝不受信任来源，并转发读取请求', async () => {
    const { root, roots } = await makeWorkspaceScope();
    await writeWorkspaceFile(root, 'artifacts/note.md', '# note');
    const service = makeService(roots);
    const { ipcMain, channels, invoke } = createFakeIpcMain();
    const trustedEvent = { senderFrame: { url: 'file:///app/index.html', parent: null } };
    registerWorkspaceFilesIpc(ipcMain, service, {
      isTrustedSender: (event) => event === trustedEvent, sendEvent: () => undefined
    });

    expect(channels).toHaveLength(7);
    expect([...channels].sort()).toEqual([...FILE_CHANNELS].sort());
    for (const channel of FILE_CHANNELS) {
      await expect(invoke(channel, EXAM, { untrusted: true })).rejects.toThrow('拒绝来自不受信任来源的请求');
    }

    const snapshot = (await invoke(IPC_CHANNELS.getWorkspaceFiles, EXAM, trustedEvent)) as WorkspaceFilesSnapshot;
    expect(snapshot.files.map((entry) => entry.path)).toEqual(['artifacts/note.md']);
    const content = (await invoke(
      IPC_CHANNELS.readWorkspaceFile, { ...EXAM, path: 'artifacts/note.md' }, trustedEvent
    )) as WorkspaceFileContent;
    expect(content.kind).toBe('markdown');
    expect(new TextDecoder().decode(content.bytes)).toBe('# note');
  });

  it('把变化事件接到 sendEvent，unwatch 通道停止推送并返回 undefined', async () => {
    const { root, roots } = await makeWorkspaceScope();
    const service = makeService(roots, { debounceMs: 30 });
    const { ipcMain, invoke } = createFakeIpcMain();
    const sent: WorkspaceFilesChangedEvent[] = [];
    registerWorkspaceFilesIpc(ipcMain, service, {
      isTrustedSender: () => true,
      sendEvent: (event) => sent.push(event)
    });

    const initial = (await invoke(IPC_CHANNELS.watchWorkspaceFiles, EXAM)) as WorkspaceFilesSnapshot;
    expect(initial).toMatchObject({ mode: 'exam', workspaceId: 'ws-1', files: [] });
    await writeWorkspaceFile(root, 'artifacts/new.md', '# new');
    const deadline = Date.now() + 4000;
    while (sent.length === 0) {
      if (Date.now() >= deadline) throw new Error('等待 IPC 文件变化事件超时');
      await delay(25);
    }
    expect(sent[0]).toMatchObject({ mode: 'exam', workspaceId: 'ws-1' });
    expect(sent[0]!.snapshot.files.map((entry) => entry.path)).toContain('artifacts/new.md');

    await expect(invoke(IPC_CHANNELS.unwatchWorkspaceFiles, EXAM)).resolves.toBeUndefined();
    const count = sent.length;
    await writeWorkspaceFile(root, 'artifacts/after.md', '# after');
    await delay(250);
    expect(sent.length).toBe(count);
  }, 15000);

  it('未提供 sendEvent 时安全清空事件出口', async () => {
    const { root, roots } = await makeWorkspaceScope();
    await writeWorkspaceFile(root, 'artifacts/a.md', 'a');
    const service = makeService(roots);
    const { ipcMain, invoke } = createFakeIpcMain();
    registerWorkspaceFilesIpc(ipcMain, service, { isTrustedSender: () => true });
    const snapshot = (await invoke(IPC_CHANNELS.watchWorkspaceFiles, EXAM)) as WorkspaceFilesSnapshot;
    expect(snapshot.files.map((entry) => entry.path)).toEqual(['artifacts/a.md']);
  });
});
