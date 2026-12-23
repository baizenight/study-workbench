import { promises as fs } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { WorkspaceFileService } from '../../src/main/backend/workspace-files';
import { registerWorkspaceFilesIpc } from '../../src/main/backend/workspace-files-ipc';
import { IPC_CHANNELS } from '../../src/shared/contract';
import type { WorkspaceFileContent, WorkspaceFilesChangedEvent, WorkspaceFilesScopeRequest, WorkspaceFilesSnapshot } from '../../src/shared/workspace-files';
import { createFakeIpcMain } from '../helpers/fake-ipc';
import { createTempDir, pathExists, removeTempDir } from '../helpers/temp-dir';
import { createWorkbenchHarness, type WorkbenchHarness } from '../helpers/workbench-harness';

const EXAM = 'exam' as const;
const utf8 = (text: string): Uint8Array => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array): string => new TextDecoder().decode(bytes);
const delay = (ms: number): Promise<void> => new Promise((resolve) => { setTimeout(resolve, ms); });
const hasPath = (event: WorkspaceFilesChangedEvent, filePath: string): boolean => event.snapshot.files.some((file) => file.path === filePath);
const entryOf = (event: WorkspaceFilesChangedEvent, filePath: string) => event.snapshot.files.find((file) => file.path === filePath);
const isInternalPath = (filePath: string): boolean =>
  filePath === 'workspace.json' || filePath.startsWith('threads/') || filePath === 'library/library.json' || filePath === 'library/other.md';

const harnesses: WorkbenchHarness[] = [];
const tempDirs: string[] = [];
afterEach(async () => {
  for (const harness of harnesses.splice(0).reverse()) await harness.dispose().catch(() => undefined);
  for (const dir of tempDirs.splice(0).reverse()) await removeTempDir(dir).catch(() => undefined);
});

async function waitFor<T>(check: () => T | undefined, label: string, timeoutMs = 6000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = check();
    if (value !== undefined) return value;
    if (Date.now() >= deadline) throw new Error(`等待超时：${label}`);
    await delay(20);
  }
}

const waitForEvent = (events: readonly WorkspaceFilesChangedEvent[], from: number, label: string, predicate: (event: WorkspaceFilesChangedEvent) => boolean): Promise<WorkspaceFilesChangedEvent> =>
  waitFor(() => events.slice(from).find(predicate), label);

async function expectQuiet(events: readonly WorkspaceFilesChangedEvent[], mark: number, ms = 300): Promise<void> {
  await delay(ms);
  expect(events.slice(mark)).toEqual([]);
}

async function createHarness(): Promise<{ harness: WorkbenchHarness; workspaceId: string }> {
  let count = 0;
  const harness = await createWorkbenchHarness(undefined, { makeId: () => `ws-${(count += 1)}` });
  harnesses.push(harness);
  const snapshot = await harness.api.getSnapshot();
  return { harness, workspaceId: snapshot.workspaces.find((workspace) => workspace.mode === EXAM)!.id };
}

async function createExamWorkspace(harness: WorkbenchHarness, name: string): Promise<string> {
  const snapshot = await harness.api.createWorkspace({ mode: EXAM, name });
  return snapshot.workspaces.find((workspace) => workspace.mode === EXAM && workspace.name === name)!.id;
}

const examScope = (workspaceId: string): WorkspaceFilesScopeRequest => ({ mode: EXAM, workspaceId });
const workspaceRoot = (harness: WorkbenchHarness, workspaceId: string): string => path.join(harness.dataRoot, 'workspaces', EXAM, workspaceId);

async function writeWorkspaceFile(root: string, relativePath: string, content: string | Uint8Array): Promise<void> {
  const target = path.join(root, ...relativePath.split('/'));
  await fs.mkdir(path.dirname(target), { recursive: true });
  await fs.writeFile(target, content);
}

async function trySymlink(target: string, linkPath: string, kind: 'dir' | 'file'): Promise<boolean> {
  try {
    await fs.symlink(target, linkPath, process.platform === 'win32' && kind === 'dir' ? 'junction' : kind);
    return true;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'EPERM' || code === 'EACCES' || code === 'ENOSYS') return false;
    throw error;
  }
}

function subscribeEvents(harness: WorkbenchHarness): { events: WorkspaceFilesChangedEvent[]; stop: () => void } {
  const events: WorkspaceFilesChangedEvent[] = [];
  return { events, stop: harness.api.onWorkspaceFilesChanged((event) => events.push(event)) };
}

describe('右侧栏工作区文件：后端集成', () => {
  it('应用外新增、修改、重命名、删除与内部文件写入只推送受控快照', async () => {
    const { harness, workspaceId } = await createHarness();
    const root = workspaceRoot(harness, workspaceId);
    await fs.mkdir(path.join(root, 'library', 'sources', 'e1'), { recursive: true });
    await fs.mkdir(path.join(root, 'library', 'digested'), { recursive: true });
    const { events, stop } = subscribeEvents(harness);
    try {
      const initial = await harness.api.watchWorkspaceFiles(examScope(workspaceId));
      expect(initial).toMatchObject({ mode: EXAM, workspaceId });
      expect(initial.files.map((file) => file.path)).toContain('学习档案.md');
      expect(events).toEqual([]);
      await delay(50);

      let mark = events.length;
      await writeWorkspaceFile(root, 'artifacts/notes.md', '# 笔记 v1');
      const added = await waitForEvent(events, mark, '新增 artifacts/notes.md', (e) => hasPath(e, 'artifacts/notes.md'));
      expect(added).toMatchObject({ mode: EXAM, workspaceId, snapshot: { mode: EXAM, workspaceId } });
      expect(entryOf(added, 'artifacts/notes.md')).toMatchObject({
        name: 'notes.md', group: 'artifact', kind: 'markdown', size: utf8('# 笔记 v1').byteLength
      });
      mark = events.length;
      await writeWorkspaceFile(root, 'library/sources/e1/lecture.pdf', '%PDF-1.4');
      const sourceEvent = await waitForEvent(events, mark, '新增资料库源文件', (e) => hasPath(e, 'library/sources/e1/lecture.pdf'));
      expect(entryOf(sourceEvent, 'library/sources/e1/lecture.pdf')).toMatchObject({ group: 'library-source', kind: 'pdf' });

      mark = events.length;
      await writeWorkspaceFile(root, 'library/digested/e1.md', '# 消化产物');
      const digestEvent = await waitForEvent(events, mark, '新增消化产物', (e) => hasPath(e, 'library/digested/e1.md'));
      expect(entryOf(digestEvent, 'library/digested/e1.md')).toMatchObject({ group: 'library-digest', kind: 'markdown' });

      mark = events.length;
      const modifiedBody = '# 笔记 v2：更长的修改内容';
      await writeWorkspaceFile(root, 'artifacts/notes.md', modifiedBody);
      const modified = await waitForEvent(events, mark, '修改 artifacts/notes.md',
        (e) => entryOf(e, 'artifacts/notes.md')?.size === utf8(modifiedBody).byteLength);
      expect(entryOf(modified, 'artifacts/notes.md')?.size).toBe(utf8(modifiedBody).byteLength);

      mark = events.length;
      await fs.rename(path.join(root, 'artifacts', 'notes.md'), path.join(root, 'artifacts', 'renamed.md'));
      const renamed = await waitForEvent(events, mark, '重命名产物文件',
        (e) => hasPath(e, 'artifacts/renamed.md') && !hasPath(e, 'artifacts/notes.md'));
      expect(entryOf(renamed, 'artifacts/renamed.md')).toMatchObject({ name: 'renamed.md', group: 'artifact', kind: 'markdown' });

      mark = events.length;
      await fs.rm(path.join(root, 'artifacts', 'renamed.md'));
      const removed = await waitForEvent(events, mark, '删除产物文件', (e) => !hasPath(e, 'artifacts/renamed.md'));
      expect(hasPath(removed, 'library/digested/e1.md')).toBe(true);

      for (const relativePath of ['workspace.json', 'threads/threads.json', 'library/library.json']) {
        const filePath = path.join(root, ...relativePath.split('/'));
        if (await pathExists(filePath)) await fs.writeFile(filePath, `${await fs.readFile(filePath, 'utf8')}\n`);
      }
      await writeWorkspaceFile(root, 'threads/stray.json', '{}');
      await writeWorkspaceFile(root, 'library/other.md', '# 非索引');
      mark = events.length;
      const dossierBody = '# 学习档案\n\n更新后的目标：线性代数与概率论\n';
      await writeWorkspaceFile(root, '学习档案.md', dossierBody);
      const dossierEvent = await waitForEvent(events, mark, '修改学习档案.md',
        (e) => entryOf(e, '学习档案.md')?.size === utf8(dossierBody).byteLength && entryOf(e, '学习档案.md')?.group === 'dossier');
      expect(hasPath(dossierEvent, 'library/sources/e1/lecture.pdf')).toBe(true);
      expect(events.every((event) => event.snapshot.files.every((file) => !isInternalPath(file.path)))).toBe(true);
      expect(events.every((event) => event.mode === EXAM && event.workspaceId === workspaceId &&
        event.snapshot.mode === EXAM && event.snapshot.workspaceId === workspaceId)).toBe(true);
    } finally {
      stop();
    }
  }, 25_000);

  it('readWorkspaceFile 返回受控文件的原始字节、类型与 MIME', async () => {
    const { harness, workspaceId } = await createHarness();
    const root = workspaceRoot(harness, workspaceId);
    const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0xff]);
    const cases = [
      { path: '学习档案.md', kind: 'markdown', mimeType: 'text/markdown', body: '# 学习档案\n\n当前目标\n' },
      { path: 'artifacts/plan.html', kind: 'html', mimeType: 'text/html', body: '<!doctype html><html><body><h1>计划</h1></body></html>' },
      { path: 'artifacts/chart.png', kind: 'image', mimeType: 'image/png', body: pngBytes },
      { path: 'library/sources/e1/lecture.txt', kind: 'text', mimeType: 'text/plain', body: '资料原文' },
      { path: 'library/digested/e1.md', kind: 'markdown', mimeType: 'text/markdown', body: '# 消化笔记\n' },
      { path: 'library/INDEX.md', kind: 'markdown', mimeType: 'text/markdown', body: '# 资料库索引\n' }
    ] as const;
    for (const item of cases) await writeWorkspaceFile(root, item.path, item.body);
    for (const item of cases) {
      const content = await harness.api.readWorkspaceFile({ mode: EXAM, workspaceId, path: item.path });
      const expected = typeof item.body === 'string' ? utf8(item.body) : item.body;
      expect(content).toMatchObject({ path: item.path, name: item.path.split('/').at(-1), kind: item.kind, mimeType: item.mimeType });
      expect(content.bytes).toBeInstanceOf(Uint8Array);
      expect(content.bytes).toEqual(expected);
    }
    const html = await harness.api.readWorkspaceFile({ mode: EXAM, workspaceId, path: 'artifacts/plan.html' });
    expect(decode(html.bytes)).toContain('<h1>计划</h1>');
  });

  it('拒绝路径逃逸、内部文件、符号链接逃逸与跨工作区读取', async () => {
    const { harness, workspaceId: workspaceA } = await createHarness();
    const workspaceB = await createExamWorkspace(harness, '第二工作区');
    const rootA = workspaceRoot(harness, workspaceA);
    const rootB = workspaceRoot(harness, workspaceB);
    await writeWorkspaceFile(rootA, 'artifacts/a.md', '# A 文件');
    await writeWorkspaceFile(rootB, 'artifacts/b.md', '# B 文件');
    const outside = await createTempDir('workspace-files-outside-');
    tempDirs.push(outside);
    await writeWorkspaceFile(outside, 'secret.md', '# 越界机密');

    const invalidPaths = [
      '../other/file', 'artifacts/../../x', 'artifacts/../workspace.json', 'artifacts\\a.md',
      '..\\secret.md', '/etc/passwd', 'C:/Windows/win.ini', path.join(rootA, 'artifacts', 'a.md'),
      'artifacts/a.md\u0000', '', 'workspace.json', 'threads/threads.json', 'library/library.json',
      'library/other.md', 'artifacts', 'library/sources'
    ];
    for (const badPath of invalidPaths) {
      await expect(harness.api.readWorkspaceFile({ mode: EXAM, workspaceId: workspaceA, path: badPath }))
        .rejects.toThrow(/文件路径无效|文件路径不在工作区可预览范围内/);
    }

    await expect(harness.api.readWorkspaceFile({ mode: EXAM, workspaceId: workspaceB, path: 'artifacts/a.md' }))
      .rejects.toThrow('文件不存在');
    const ownB = await harness.api.readWorkspaceFile({ mode: EXAM, workspaceId: workspaceB, path: 'artifacts/b.md' });
    expect(decode(ownB.bytes)).toBe('# B 文件');

    const filesA = (await harness.api.getWorkspaceFiles(examScope(workspaceA))).files.map((file) => file.path);
    const filesB = (await harness.api.getWorkspaceFiles(examScope(workspaceB))).files.map((file) => file.path);
    expect(filesA).toContain('artifacts/a.md');
    expect(filesA).not.toContain('artifacts/b.md');
    expect(filesB).toContain('artifacts/b.md');
    expect(filesB).not.toContain('artifacts/a.md');
    await expect(harness.api.getWorkspaceFiles({ mode: 'exploration', workspaceId: workspaceA }))
      .rejects.toThrow('工作区不存在');

    const linkedDir = await trySymlink(outside, path.join(rootA, 'artifacts', 'linked'), 'dir');
    const linkedFile = await trySymlink(path.join(outside, 'secret.md'), path.join(rootA, 'artifacts', 'secret.md'), 'file');
    if (linkedDir || linkedFile) {
      const snapshot = await harness.api.getWorkspaceFiles(examScope(workspaceA));
      expect(snapshot.files.some((file) => file.path.includes('linked') || file.path.includes('secret.md'))).toBe(false);
      const symlinkError = '工作区文件路径不能经过符号链接或重解析点';
      if (linkedDir) {
        await expect(harness.api.readWorkspaceFile({ mode: EXAM, workspaceId: workspaceA, path: 'artifacts/linked/secret.md' }))
          .rejects.toThrow(symlinkError);
      }
      if (linkedFile) {
        await expect(harness.api.readWorkspaceFile({ mode: EXAM, workspaceId: workspaceA, path: 'artifacts/secret.md' }))
          .rejects.toThrow(symlinkError);
      }
    }
  }, 25_000);

  it('监听生命周期：切换作用域替换旧监听，unwatch/删除/重启/销毁释放且不泄漏', async () => {
    const { harness, workspaceId: workspaceA } = await createHarness();
    const workspaceB = await createExamWorkspace(harness, '第二工作区');
    const rootA = workspaceRoot(harness, workspaceA);
    const rootB = workspaceRoot(harness, workspaceB);
    const scopeA = examScope(workspaceA);
    const scopeB = examScope(workspaceB);
    await writeWorkspaceFile(rootA, 'artifacts/a.md', '# A');
    await writeWorkspaceFile(rootB, 'artifacts/b.md', '# B');
    const first = subscribeEvents(harness);
    let second: ReturnType<typeof subscribeEvents> | null = null;
    try {
      const initialA = await harness.api.watchWorkspaceFiles(scopeA);
      expect(initialA.files.map((file) => file.path)).toContain('artifacts/a.md');
      expect(initialA.files.map((file) => file.path)).not.toContain('artifacts/b.md');
      await delay(50);

      let mark = first.events.length;
      await writeWorkspaceFile(rootA, 'artifacts/a2.md', '# A2');
      const eventA = await waitForEvent(first.events, mark, '监听 A 收到新增文件',
        (e) => e.workspaceId === workspaceA && hasPath(e, 'artifacts/a2.md'));
      expect(eventA).toMatchObject({ mode: EXAM, workspaceId: workspaceA, snapshot: { mode: EXAM, workspaceId: workspaceA } });
      expect(hasPath(eventA, 'artifacts/b.md')).toBe(false);
      const initialB = await harness.api.watchWorkspaceFiles(scopeB);
      expect(initialB.files.map((file) => file.path)).toContain('artifacts/b.md');
      expect(initialB.files.map((file) => file.path)).not.toContain('artifacts/a2.md');
      mark = first.events.length;
      await writeWorkspaceFile(rootA, 'artifacts/a3.md', '# A3');
      await expectQuiet(first.events, mark);
      await writeWorkspaceFile(rootB, 'artifacts/b2.md', '# B2');
      const eventB = await waitForEvent(first.events, mark, '监听 B 收到新增文件',
        (e) => e.workspaceId === workspaceB && hasPath(e, 'artifacts/b2.md'));
      expect(hasPath(eventB, 'artifacts/a.md') || hasPath(eventB, 'artifacts/a3.md')).toBe(false);
      await delay(150);
      expect(first.events.slice(mark).every((event) => event.mode === EXAM && event.workspaceId === workspaceB)).toBe(true);
      mark = first.events.length;
      await harness.api.unwatchWorkspaceFiles(scopeA);
      await writeWorkspaceFile(rootB, 'artifacts/b3.md', '# B3');
      await waitForEvent(first.events, mark, '非活动作用域 unwatch 不影响 B',
        (e) => e.workspaceId === workspaceB && hasPath(e, 'artifacts/b3.md'));

      await harness.api.unwatchWorkspaceFiles(scopeB);
      mark = first.events.length;
      await writeWorkspaceFile(rootB, 'artifacts/b4.md', '# B4');
      await expectQuiet(first.events, mark);

      await harness.api.watchWorkspaceFiles(scopeA);
      mark = first.events.length;
      const afterDelete = await harness.api.deleteWorkspace({ mode: EXAM, id: workspaceA });
      expect(afterDelete.workspaces.some((workspace) => workspace.id === workspaceA)).toBe(false);
      await expectQuiet(first.events, mark);
      await expect(harness.api.unwatchWorkspaceFiles(scopeA)).resolves.toBeUndefined();
      await expect(harness.api.watchWorkspaceFiles(scopeA)).rejects.toThrow('工作区不存在');
      await harness.api.watchWorkspaceFiles(scopeB);
      await delay(50);
      mark = first.events.length;
      await writeWorkspaceFile(rootB, 'artifacts/b5.md', '# B5');
      await waitForEvent(first.events, mark, '删除 A 后 B 监听仍正常',
        (e) => e.workspaceId === workspaceB && hasPath(e, 'artifacts/b5.md'));
      await harness.restart();
      second = subscribeEvents(harness);
      await writeWorkspaceFile(rootB, 'artifacts/b6.md', '# B6');
      await expectQuiet(second.events, 0);
      const restartedSnapshot = await harness.api.watchWorkspaceFiles(scopeB);
      expect(restartedSnapshot.files.map((file) => file.path)).toContain('artifacts/b6.md');
      await delay(50);
      mark = second.events.length;
      await writeWorkspaceFile(rootB, 'artifacts/b7.md', '# B7');
      await waitForEvent(second.events, mark, 'restart 后重新监听 B',
        (e) => e.workspaceId === workspaceB && hasPath(e, 'artifacts/b7.md'));

      const index = harnesses.indexOf(harness);
      if (index >= 0) harnesses.splice(index, 1);
      await expect(harness.dispose()).resolves.toBeUndefined();
      await expect(harness.api.getWorkspaceFiles(scopeB)).rejects.toThrow('工作区文件服务已关闭');
      await expect(harness.api.watchWorkspaceFiles(scopeB)).rejects.toThrow('工作区文件服务已关闭');
    } finally {
      first.stop();
      second?.stop();
    }
  }, 25_000);
});

describe('工作区文件 IPC 契约', () => {
  it('仅注册七个固定通道并拒绝不受信任发送者（含子帧）的请求', async () => {
    const root = await createTempDir('workspace-files-ipc-');
    tempDirs.push(root);
    await writeWorkspaceFile(root, 'artifacts/ipc.md', '# ipc');
    const service = new WorkspaceFileService({
      resolveWorkspaceRoot: () => root, debounceMs: 30, pollIntervalMs: 120
    });
    try {
      const { ipcMain, invoke, channels } = createFakeIpcMain();
      const trustedEvent = { senderFrame: { url: 'file:///app/index.html', parent: null } };
      const childFrame = { senderFrame: { url: 'file:///app/index.html', parent: { url: 'file:///app/index.html' } } };
      registerWorkspaceFilesIpc(ipcMain, service, {
        isTrustedSender: (event) => event === trustedEvent, sendEvent: () => undefined
      });
      expect([...channels].sort()).toEqual([
        IPC_CHANNELS.getWorkspaceFiles,
        IPC_CHANNELS.readWorkspaceFile,
        IPC_CHANNELS.watchWorkspaceFiles,
        IPC_CHANNELS.unwatchWorkspaceFiles,
        IPC_CHANNELS.readMarkdownFile,
        IPC_CHANNELS.createMarkdownFile,
        IPC_CHANNELS.saveMarkdownFile
      ].sort());

      const scopeRequest = { mode: EXAM, workspaceId: 'ws-1' };
      const requests: Array<[string, unknown]> = [
        [IPC_CHANNELS.getWorkspaceFiles, scopeRequest],
        [IPC_CHANNELS.readWorkspaceFile, { ...scopeRequest, path: 'artifacts/ipc.md' }],
        [IPC_CHANNELS.watchWorkspaceFiles, scopeRequest],
        [IPC_CHANNELS.unwatchWorkspaceFiles, scopeRequest],
        [IPC_CHANNELS.readMarkdownFile, { ...scopeRequest, path: 'artifacts/ipc.md' }],
        [IPC_CHANNELS.createMarkdownFile, { ...scopeRequest, path: 'artifacts/new.md', content: '# new' }],
        [IPC_CHANNELS.saveMarkdownFile, {
          ...scopeRequest,
          path: 'artifacts/ipc.md',
          content: '# updated',
          expectedRevision: 'rev'
        }]
      ];
      for (const [channel, payload] of requests) {
        await expect(invoke(channel, payload, childFrame)).rejects.toThrow('拒绝来自不受信任来源的请求');
      }

      const snapshot = (await invoke(IPC_CHANNELS.getWorkspaceFiles, scopeRequest, trustedEvent)) as WorkspaceFilesSnapshot;
      expect(snapshot.files.map((file) => file.path)).toEqual(['artifacts/ipc.md']);
      const content = (await invoke(
        IPC_CHANNELS.readWorkspaceFile, { ...scopeRequest, path: 'artifacts/ipc.md' }, trustedEvent
      )) as WorkspaceFileContent;
      expect(decode(content.bytes)).toBe('# ipc');
    } finally {
      await service.dispose();
    }
  });
});
