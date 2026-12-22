import { promises as fs } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { DigestProcessor } from '../../src/main/backend/digest';
import { resolveLibraryPath } from '../../src/main/backend/library-store';
import { openWorkbenchStore, type WorkbenchStore } from '../../src/main/backend/workbench-store';
import { createWorkbenchHarness } from '../helpers/workbench-harness';
import { createTempDir, pathExists, removeTempDir } from '../helpers/temp-dir';
import type { LibraryScopeRequest } from '../../src/shared/contract';
import type { LibrarySnapshot } from '../../src/shared/library';

const utf8 = (text: string): Uint8Array => new TextEncoder().encode(text);

async function waitFor(
  check: () => boolean | Promise<boolean>,
  label = '条件',
  timeout = 3000
): Promise<void> {
  const startedAt = Date.now();
  while (Date.now() - startedAt < timeout) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`等待${label}超时`);
}

async function waitForNoDigesting(
  store: WorkbenchStore,
  scope: LibraryScopeRequest
): Promise<LibrarySnapshot> {
  let latest: LibrarySnapshot = await store.getLibrary(scope);
  await waitFor(async () => {
    latest = await store.getLibrary(scope);
    return latest.entries.every((entry) => entry.digest.status !== 'digesting');
  }, '消化结束');
  return latest;
}

function makeProcessor(
  overrides: Partial<DigestProcessor> = {},
  calls: Array<{ title: string; sourcePath: string; type: string }> = []
): DigestProcessor {
  return {
    digest: async (input) => {
      calls.push({ title: input.title, sourcePath: input.sourcePath, type: input.type });
      if (overrides.digest) return overrides.digest(input);
      return {
        markdown: `# ${input.title}\n\n来源：${input.fileName}\n\n## 要点\n\n- 已消化\n`,
        summary: '本地生成的简短说明',
        keywords: ['关键词一', '关键词二']
      };
    }
  };
}

function extractLinks(indexMarkdown: string): string[] {
  return Array.from(indexMarkdown.matchAll(/\]\(([^)]+)\)/g), (match) => match[1]!);
}

describe('资料库存储与文件操作', () => {
  let dataRoot: string;

  beforeEach(async () => {
    dataRoot = await createTempDir();
  });

  afterEach(async () => {
    await removeTempDir(dataRoot);
  });

  it('接收全部支持类型并原样保存源文件；未接入消化器时进入可重试的失败状态', async () => {
    const store = await openWorkbenchStore({ dataRoot });
    const snapshot = await store.getSnapshot();
    const workspace = snapshot.workspaces.find((item) => item.mode === 'exam')!;
    const scope: LibraryScopeRequest = { mode: 'exam', workspaceId: workspace.id };
    const libraryDir = path.join(dataRoot, 'workspaces', 'exam', workspace.id, 'library');

    const initialIndex = await store.readLibraryIndex(scope);
    expect(initialIndex.markdown).toContain('# 索引文件');
    expect(initialIndex.markdown).toContain('暂无资料。');

    const files = [
      { name: '讲义.pdf', bytes: utf8('pdf-bytes') },
      { name: '笔记.txt', bytes: utf8('txt-bytes') },
      { name: '总结.md', bytes: utf8('# md-bytes') },
      { name: '图示.png', bytes: new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x00, 0xff]) },
      { name: '课件.pptx', bytes: utf8('pptx-bytes') },
      { name: '听力.mp3', bytes: utf8('mp3-bytes') },
      { name: '演示.mp4', bytes: utf8('mp4-bytes') },
      { name: '脚本.exe', bytes: utf8('exe-bytes') },
      { name: '../逃逸.txt', bytes: utf8('escape') }
    ];

    const result = await store.importLibraryFiles({ ...scope, files });
    expect(result.importedIds).toHaveLength(7);
    expect(result.skipped).toHaveLength(2);
    expect(result.skipped.find((item) => item.name === '脚本.exe')?.reason).toContain('不支持');
    expect(result.skipped.find((item) => item.name.includes('逃逸'))?.reason).toContain('路径');
    expect(result.snapshot.entries).toHaveLength(7);
    expect(result.snapshot.entries.map((entry) => entry.type).sort()).toEqual(
      ['audio', 'image', 'md', 'pdf', 'pptx', 'txt', 'video'].sort()
    );
    expect(result.snapshot.entries.every((entry) => entry.digest.status === 'digesting')).toBe(true);

    const finished = await waitForNoDigesting(store, scope);
    for (const entry of finished.entries) {
      expect(entry.digest.status).toBe('failed');
      expect(entry.digest.error).toContain('尚未接入');
      expect(entry.digest.error).toContain('消化器');
      const sourcePath = path.join(libraryDir, 'sources', entry.id, entry.fileName);
      await expect(fs.stat(sourcePath)).resolves.toBeTruthy();
      const original = files.find((file) => file.name === entry.fileName)!;
      const saved = await fs.readFile(sourcePath);
      expect(new Uint8Array(saved)).toEqual(original.bytes);
      const content = await store.readLibrarySource({
        mode: 'exam',
        workspaceId: workspace.id,
        entryId: entry.id
      });
      expect(content.fileName).toBe(entry.fileName);
      expect(Array.from(content.bytes)).toEqual(Array.from(original.bytes));
      expect(content.mimeType).not.toBe('');
    }

    await expect(
      store.readLibraryDigest({
        mode: 'exam',
        workspaceId: workspace.id,
        entryId: result.importedIds[0]!
      })
    ).rejects.toThrow('消化失败，尚未生成消化产物');

    const manifest = JSON.parse(
      await fs.readFile(path.join(libraryDir, 'library.json'), 'utf8')
    ) as { version: number; entries: unknown[] };
    expect(manifest.version).toBe(1);
    expect(manifest.entries).toHaveLength(7);

    const index = await store.readLibraryIndex(scope);
    expect(index.markdown).toContain('标题');
    expect(index.markdown).toContain('导入日期');
    expect(index.markdown).toContain('简短说明');
    expect(index.markdown).toContain('关键词');
    expect(index.markdown).toContain('未生成');
    expect(index.markdown).not.toContain('脚本.exe');

    const retried = await store.retryLibraryDigest({
      mode: 'exam',
      workspaceId: workspace.id,
      entryId: result.importedIds[0]!
    });
    expect(
      retried.entries.find((entry) => entry.id === result.importedIds[0])?.digest.status
    ).toBe('digesting');
    const afterRetry = await waitForNoDigesting(store, scope);
    expect(afterRetry.entries.every((entry) => entry.digest.status === 'failed')).toBe(true);

    expect(await pathExists(path.join(dataRoot, 'workspaces', 'exam', '逃逸.txt'))).toBe(false);
  });

  it('注入消化器后自动完成消化，写入产物并更新 INDEX 的说明、关键词与有效链接', async () => {
    const calls: Array<{ title: string; sourcePath: string; type: string }> = [];
    const store = await openWorkbenchStore({
      dataRoot,
      digestProcessors: { txt: makeProcessor({}, calls) }
    });
    const workspace = (await store.getSnapshot()).workspaces[0]!;
    const scope: LibraryScopeRequest = { mode: 'exam', workspaceId: workspace.id };
    const libraryDir = path.join(dataRoot, 'workspaces', 'exam', workspace.id, 'library');
    const originalBytes = utf8('极限的定义：当 x 趋近于 a 时……');

    const result = await store.importLibraryFiles({
      ...scope,
      files: [{ name: '高数 笔记.txt', bytes: originalBytes }]
    });
    const entryId = result.importedIds[0]!;
    const finished = await waitForNoDigesting(store, scope);
    const entry = finished.entries.find((item) => item.id === entryId)!;

    expect(entry.digest.status).toBe('done');
    expect(entry.digest.summary).toBe('本地生成的简短说明');
    expect(entry.digest.keywords).toEqual(['关键词一', '关键词二']);
    expect(entry.digest.error).toBeUndefined();
    expect(calls).toHaveLength(1);
    expect(calls[0]!.sourcePath).toBe(path.join(libraryDir, 'sources', entryId, '高数 笔记.txt'));
    await expect(fs.stat(calls[0]!.sourcePath)).resolves.toBeTruthy();

    const digestPath = path.join(libraryDir, 'digested', `${entryId}.md`);
    const digestText = await fs.readFile(digestPath, 'utf8');
    expect(digestText).toBe(`# 高数 笔记\n\n来源：高数 笔记.txt\n\n## 要点\n\n- 已消化\n`);
    const digestContent = await store.readLibraryDigest({
      mode: 'exam',
      workspaceId: workspace.id,
      entryId
    });
    expect(digestContent.markdown).toBe(digestText);

    const sourceContent = await store.readLibrarySource({
      mode: 'exam',
      workspaceId: workspace.id,
      entryId
    });
    expect(Array.from(sourceContent.bytes)).toEqual(Array.from(originalBytes));

    const index = await store.readLibraryIndex(scope);
    expect(index.markdown).toContain('高数 笔记');
    expect(index.markdown).toContain('TXT（.txt）');
    expect(index.markdown).toContain('已完成');
    expect(index.markdown).toContain('本地生成的简短说明');
    expect(index.markdown).toContain('关键词一、关键词二');
    const links = extractLinks(index.markdown);
    expect(links).toHaveLength(2);
    for (const link of links) {
      expect(link.startsWith('/')).toBe(false);
      expect(link).not.toContain('..');
      const target = path.resolve(libraryDir, decodeURIComponent(link));
      expect(target.startsWith(`${libraryDir}${path.sep}`)).toBe(true);
      await expect(fs.access(target)).resolves.toBeUndefined();
    }
  });

  it('消化器抛错时记录可读失败原因，重新消化可恢复；消化中拒绝重复重试', async () => {
    let shouldFail = false;
    let gate: Promise<void> | undefined;
    const processor: DigestProcessor = {
      digest: async (input) => {
        if (shouldFail) throw new Error('解析器故障');
        if (gate) await gate;
        return { markdown: `# ${input.title}\n`, summary: '恢复成功', keywords: ['重试'] };
      }
    };
    const store = await openWorkbenchStore({ dataRoot, digestProcessors: { txt: processor } });
    const workspace = (await store.getSnapshot()).workspaces[0]!;
    const scope: LibraryScopeRequest = { mode: 'exam', workspaceId: workspace.id };

    shouldFail = true;
    const first = await store.importLibraryFiles({
      ...scope,
      files: [{ name: '会失败.txt', bytes: utf8('fail') }]
    });
    const firstId = first.importedIds[0]!;
    const failed = await waitForNoDigesting(store, scope);
    expect(failed.entries[0]!.digest.status).toBe('failed');
    expect(failed.entries[0]!.digest.error).toBe('解析器故障');

    shouldFail = false;
    const retried = await store.retryLibraryDigest({
      mode: 'exam',
      workspaceId: workspace.id,
      entryId: firstId
    });
    expect(retried.entries[0]!.digest.status).toBe('digesting');
    const recovered = await waitForNoDigesting(store, scope);
    expect(recovered.entries[0]!.digest).toMatchObject({
      status: 'done',
      summary: '恢复成功',
      keywords: ['重试']
    });
    const index = await store.readLibraryIndex(scope);
    expect(index.markdown).toContain('恢复成功');

    let releaseGate: (() => void) | undefined;
    gate = new Promise<void>((resolve) => {
      releaseGate = resolve;
    });
    const second = await store.importLibraryFiles({
      ...scope,
      files: [{ name: '等待中.txt', bytes: utf8('wait') }]
    });
    const secondId = second.importedIds[0]!;
    // 处理器的微任务进入 digest 后停在 gate 上，此时状态必为消化中。
    await new Promise((resolve) => setTimeout(resolve, 20));
    await expect(
      store.retryLibraryDigest({ mode: 'exam', workspaceId: workspace.id, entryId: secondId })
    ).rejects.toThrow('该资料正在消化中，请稍候');
    releaseGate?.();
    const done = await waitForNoDigesting(store, scope);
    expect(done.entries.find((entry) => entry.id === secondId)?.digest.status).toBe('done');
  });

  it('重命名会同步磁盘文件名、标题与索引链接，重复与非法名称被拒绝', async () => {
    const store = await openWorkbenchStore({
      dataRoot,
      digestProcessors: { txt: makeProcessor() }
    });
    const workspace = (await store.getSnapshot()).workspaces[0]!;
    const scope: LibraryScopeRequest = { mode: 'exam', workspaceId: workspace.id };
    const libraryDir = path.join(dataRoot, 'workspaces', 'exam', workspace.id, 'library');

    const imported = await store.importLibraryFiles({
      ...scope,
      files: [
        { name: '原始笔记.txt', bytes: utf8('first') },
        { name: '第二份.txt', bytes: utf8('second') }
      ]
    });
    const [firstId, secondId] = imported.importedIds as [string, string];
    await waitForNoDigesting(store, scope);

    const renamed = await store.renameLibraryEntry({
      mode: 'exam',
      workspaceId: workspace.id,
      entryId: firstId,
      title: '重命名笔记'
    });
    const renamedEntry = renamed.entries.find((entry) => entry.id === firstId)!;
    expect(renamedEntry.title).toBe('重命名笔记');
    expect(renamedEntry.fileName).toBe('重命名笔记.txt');
    await expect(
      fs.stat(path.join(libraryDir, 'sources', firstId, '原始笔记.txt'))
    ).rejects.toMatchObject({ code: 'ENOENT' });
    const newPath = path.join(libraryDir, 'sources', firstId, '重命名笔记.txt');
    await expect(fs.readFile(newPath, 'utf8')).resolves.toBe('first');
    await expect(fs.stat(path.join(libraryDir, 'digested', `${firstId}.md`))).resolves.toBeTruthy();

    const index = await store.readLibraryIndex(scope);
    expect(index.markdown).toContain('重命名笔记');
    expect(index.markdown).not.toContain('原始笔记');
    for (const link of extractLinks(index.markdown)) {
      const target = path.resolve(libraryDir, decodeURIComponent(link));
      await expect(fs.access(target)).resolves.toBeUndefined();
    }

    await expect(
      store.renameLibraryEntry({
        mode: 'exam',
        workspaceId: workspace.id,
        entryId: secondId,
        title: '重命名笔记'
      })
    ).rejects.toThrow('已存在同名资料');

    for (const [title, message] of [
      ['', '资料名称不能为空'],
      ['   ', '资料名称不能为空'],
      ['a/b', '不能包含'],
      ['a\\b', '不能包含'],
      ['CON', '系统保留'],
      ['末尾.', '不能以点或空格结尾'],
      ['长'.repeat(81), '不能超过 80']
    ] as const) {
      await expect(
        store.renameLibraryEntry({
          mode: 'exam',
          workspaceId: workspace.id,
          entryId: secondId,
          title
        })
      ).rejects.toThrow(message);
    }
    await expect(
      store.renameLibraryEntry({
        mode: 'exam',
        workspaceId: workspace.id,
        entryId: '../越界',
        title: '合法名称'
      })
    ).rejects.toThrow('资料不存在');
    await expect(
      store.renameLibraryEntry({
        mode: 'exam',
        workspaceId: workspace.id,
        entryId: firstId,
        title: '../逃逸'
      })
    ).rejects.toThrow();
    expect(await pathExists(path.join(libraryDir, '逃逸.txt'))).toBe(false);
    expect(await pathExists(path.join(libraryDir, '..', '逃逸.txt'))).toBe(false);
  });

  it('删除清理源文件、消化产物与索引条目，并在重启后保持持久化', async () => {
    const store = await openWorkbenchStore({
      dataRoot,
      digestProcessors: { txt: makeProcessor(), md: makeProcessor() }
    });
    const workspace = (await store.getSnapshot()).workspaces[0]!;
    const scope: LibraryScopeRequest = { mode: 'exam', workspaceId: workspace.id };
    const libraryDir = path.join(dataRoot, 'workspaces', 'exam', workspace.id, 'library');

    const imported = await store.importLibraryFiles({
      ...scope,
      files: [
        { name: '保留.txt', bytes: utf8('keep') },
        { name: '删除.md', bytes: utf8('delete') }
      ]
    });
    const [keepId, deleteId] = imported.importedIds as [string, string];
    await waitForNoDigesting(store, scope);

    const afterDelete = await store.deleteLibraryEntry({
      mode: 'exam',
      workspaceId: workspace.id,
      entryId: deleteId
    });
    expect(afterDelete.entries.map((entry) => entry.id)).toEqual([keepId]);
    expect(await pathExists(path.join(libraryDir, 'sources', deleteId))).toBe(false);
    expect(await pathExists(path.join(libraryDir, 'digested', `${deleteId}.md`))).toBe(false);
    const index = await store.readLibraryIndex(scope);
    expect(index.markdown).not.toContain('删除');
    expect(index.markdown).toContain('保留');
    for (const link of extractLinks(index.markdown)) {
      const target = path.resolve(libraryDir, decodeURIComponent(link));
      await expect(fs.access(target)).resolves.toBeUndefined();
    }

    const reopened = await openWorkbenchStore({
      dataRoot,
      digestProcessors: { txt: makeProcessor(), md: makeProcessor() }
    });
    const persisted = await reopened.getLibrary(scope);
    expect(persisted.entries).toHaveLength(1);
    expect(persisted.entries[0]).toMatchObject({
      id: keepId,
      title: '保留',
      fileName: '保留.txt',
      digest: { status: 'done', summary: '本地生成的简短说明' }
    });
    const persistedDigest = await reopened.readLibraryDigest({
      mode: 'exam',
      workspaceId: workspace.id,
      entryId: keepId
    });
    expect(persistedDigest.markdown).toContain('# 保留');

    const manifestPath = path.join(libraryDir, 'library.json');
    const manifest = JSON.parse(await fs.readFile(manifestPath, 'utf8')) as {
      entries: Array<{ digest: { status: string } }>;
    };
    manifest.entries[0]!.digest.status = 'digesting';
    await fs.writeFile(manifestPath, JSON.stringify(manifest), 'utf8');

    const recovered = await openWorkbenchStore({
      dataRoot,
      digestProcessors: { txt: makeProcessor() }
    });
    const afterRecovery = await recovered.getLibrary(scope);
    expect(afterRecovery.entries[0]!.digest.status).toBe('failed');
    expect(afterRecovery.entries[0]!.digest.error).toBe('上次消化未完成，请重新消化');
    const retried = await recovered.retryLibraryDigest({
      mode: 'exam',
      workspaceId: workspace.id,
      entryId: keepId
    });
    expect(retried.entries[0]!.digest.status).toBe('digesting');
    const done = await waitForNoDigesting(recovered, scope);
    expect(done.entries[0]!.digest.status).toBe('done');
  });

  it('工作区与模式之间的资料库互相隔离，越界路径与跨工作区请求被拒绝', async () => {
    const store = await openWorkbenchStore({ dataRoot });
    const examWorkspace = (await store.getSnapshot()).workspaces[0]!;
    const withExploration = await store.createWorkspace({
      mode: 'exploration',
      name: '论文阅读'
    });
    const explorationWorkspace = withExploration.workspaces.find(
      (workspace) => workspace.mode === 'exploration'
    )!;
    const examScope: LibraryScopeRequest = { mode: 'exam', workspaceId: examWorkspace.id };
    const explorationScope: LibraryScopeRequest = {
      mode: 'exploration',
      workspaceId: explorationWorkspace.id
    };

    await store.importLibraryFiles({
      ...examScope,
      files: [{ name: '备考资料.txt', bytes: utf8('exam') }]
    });
    await store.importLibraryFiles({
      ...explorationScope,
      files: [{ name: '探索资料.txt', bytes: utf8('exploration') }]
    });

    const examLibrary = await store.getLibrary(examScope);
    const explorationLibrary = await store.getLibrary(explorationScope);
    expect(examLibrary.entries.map((entry) => entry.title)).toEqual(['备考资料']);
    expect(explorationLibrary.entries.map((entry) => entry.title)).toEqual(['探索资料']);
    expect(examLibrary.workspaceId).toBe(examWorkspace.id);
    expect(explorationLibrary.workspaceId).toBe(explorationWorkspace.id);

    const examLibraryDir = path.join(dataRoot, 'workspaces', 'exam', examWorkspace.id, 'library');
    const explorationLibraryDir = path.join(
      dataRoot,
      'workspaces',
      'exploration',
      explorationWorkspace.id,
      'library'
    );
    expect(await pathExists(path.join(examLibraryDir, 'sources'))).toBe(true);
    expect(await pathExists(path.join(explorationLibraryDir, 'sources'))).toBe(true);

    await expect(
      store.getLibrary({ mode: 'exploration', workspaceId: examWorkspace.id })
    ).rejects.toThrow('工作区不存在');
    await expect(
      store.getLibrary({ mode: 'exam', workspaceId: explorationWorkspace.id })
    ).rejects.toThrow('工作区不存在');
    await expect(
      store.importLibraryFiles({
        mode: 'exploration',
        workspaceId: examWorkspace.id,
        files: [{ name: '越界.txt', bytes: utf8('x') }]
      })
    ).rejects.toThrow('工作区不存在');
    await expect(
      store.readLibrarySource({
        mode: 'exam',
        workspaceId: examWorkspace.id,
        entryId: '../escape'
      })
    ).rejects.toThrow('资料不存在');
    await expect(
      store.readLibrarySource({
        mode: 'exam',
        workspaceId: examWorkspace.id,
        entryId: explorationLibrary.entries[0]!.id
      })
    ).rejects.toThrow('资料不存在');

    expect(() => resolveLibraryPath(examLibraryDir, '..', '逃逸.txt')).toThrow(
      '文件路径超出当前工作区资料库范围'
    );
    expect(() => resolveLibraryPath(examLibraryDir, 'C:\\逃逸.txt')).toThrow(
      '文件路径超出当前工作区资料库范围'
    );
    expect(resolveLibraryPath(examLibraryDir, 'sources', 'ok.txt')).toBe(
      path.join(examLibraryDir, 'sources', 'ok.txt')
    );

    const deleted = await store.deleteWorkspace({
      mode: 'exploration',
      id: explorationWorkspace.id
    });
    expect(deleted.workspaces.some((workspace) => workspace.id === explorationWorkspace.id)).toBe(
      false
    );
    await waitFor(
      async () => !(await pathExists(explorationLibraryDir)),
      '工作区资料库目录清理'
    );
  });

  it('通过 IPC 完成导入、读取、重命名、索引查看，并在系统打开与定位中使用库内路径', async () => {
    const harness = await createWorkbenchHarness();
    try {
      const workspace = (await harness.api.getSnapshot()).workspaces[0]!;
      const scope: LibraryScopeRequest = { mode: 'exam', workspaceId: workspace.id };
      const libraryDir = path.join(harness.dataRoot, 'workspaces', 'exam', workspace.id, 'library');
      const bytes = new Uint8Array([0, 1, 2, 250, 255]);

      const imported = await harness.api.importLibraryFiles({
        ...scope,
        files: [{ name: '示例.txt', bytes }]
      });
      const entryId = imported.importedIds[0]!;
      expect(imported.snapshot.entries).toHaveLength(1);

      const content = await harness.api.readLibrarySource({ ...scope, entryId });
      expect(content.fileName).toBe('示例.txt');
      expect(content.mimeType).toBe('text/plain');
      expect(Array.from(content.bytes)).toEqual(Array.from(bytes));

      await harness.api.openLibrarySource({ ...scope, entryId });
      await harness.api.revealLibrarySource({ ...scope, entryId });
      const expectedPath = path.join(libraryDir, 'sources', entryId, '示例.txt');
      expect(harness.shellCalls).toEqual([
        { action: 'open', path: expectedPath },
        { action: 'reveal', path: expectedPath }
      ]);
      expect(harness.shellCalls.every((call) => call.path.startsWith(libraryDir))).toBe(true);

      const renamed = await harness.api.renameLibraryEntry({
        ...scope,
        entryId,
        title: '改名后'
      });
      expect(renamed.entries[0]!.fileName).toBe('改名后.txt');
      await harness.api.openLibrarySource({ ...scope, entryId });
      expect(harness.shellCalls.at(-1)).toEqual({
        action: 'open',
        path: path.join(libraryDir, 'sources', entryId, '改名后.txt')
      });
      await expect(
        harness.api.openLibrarySource({ ...scope, entryId: '../bad' })
      ).rejects.toThrow('资料不存在');

      const index = await harness.api.readLibraryIndex(scope);
      expect(index.markdown).toContain('改名后');
      expect(index.markdown).toContain('未生成');

      const deleted = await harness.api.deleteLibraryEntry({ ...scope, entryId });
      expect(deleted.entries).toHaveLength(0);
      expect(await pathExists(path.join(libraryDir, 'sources', entryId))).toBe(false);
    } finally {
      await harness.dispose();
    }
  });

  it('系统默认应用打开失败时返回可读错误', async () => {
    const harness = await createWorkbenchHarness(undefined, {
      shell: {
        openPath: async () => '未找到可打开该文件的应用',
        showItemInFolder: () => undefined
      }
    });
    try {
      const workspace = (await harness.api.getSnapshot()).workspaces[0]!;
      const scope: LibraryScopeRequest = { mode: 'exam', workspaceId: workspace.id };
      const imported = await harness.api.importLibraryFiles({
        ...scope,
        files: [{ name: '无法打开.pdf', bytes: utf8('pdf') }]
      });
      await expect(
        harness.api.openLibrarySource({ ...scope, entryId: imported.importedIds[0]! })
      ).rejects.toThrow('无法用系统默认应用打开该文件：未找到可打开该文件的应用');
    } finally {
      await harness.dispose();
    }
  });
});
