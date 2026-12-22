import { promises as fs } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type {
  DigestProcessor,
  DigestProcessorRegistry
} from '../../src/main/backend/digest';
import { readJsonFile, readJsonIfPossible } from '../../src/main/backend/fs-utils';
import {
  LIBRARY_DIGESTED_DIR,
  LIBRARY_INDEX_FILE,
  LIBRARY_MANIFEST_FILE,
  LIBRARY_SOURCES_DIR,
  LIBRARY_TRASH_DIR,
  type LibraryFileHooks,
  type LibraryFileOperation
} from '../../src/main/backend/library-store';
import {
  openWorkbenchStore,
  type OpenWorkbenchStoreOptions
} from '../../src/main/backend/workbench-store';
import type { LibrarySnapshot } from '../../src/shared/library';
import { createTempDir, pathExists, removeTempDir } from '../helpers/temp-dir';
import {
  createWorkbenchHarness,
  type WorkbenchHarness,
  type WorkbenchHarnessOptions
} from '../helpers/workbench-harness';

interface Scope {
  mode: 'exam' | 'exploration';
  workspaceId: string;
}

function utf8(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

function txtProcessor(
  run: DigestProcessor['digest']
): DigestProcessorRegistry {
  return { txt: { digest: run } };
}

function defaultTextProcessor(markdown = '# 消化产物\n'): DigestProcessorRegistry {
  return txtProcessor(async (input) => ({
    markdown: `${markdown}\n${input.title}\n`,
    summary: `${input.title} 说明`,
    keywords: ['关键词']
  }));
}

function createInjector(): {
  hooks: LibraryFileHooks;
  fail(operation: LibraryFileOperation, times?: number): void;
  clear(): void;
} {
  const failures = new Map<LibraryFileOperation, number>();
  return {
    hooks: {
      beforeOperation(operation) {
        const remaining = failures.get(operation) ?? 0;
        if (remaining > 0) {
          failures.set(operation, remaining - 1);
          throw new Error(`注入写失败：${operation}`);
        }
      }
    },
    fail(operation, times = 1) {
      failures.set(operation, (failures.get(operation) ?? 0) + times);
    },
    clear() {
      failures.clear();
    }
  };
}

async function waitFor(
  check: () => Promise<boolean> | boolean,
  label: string,
  timeoutMs = 4000
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (await check()) return;
    if (Date.now() > deadline) throw new Error(`等待超时：${label}`);
    await new Promise((resolve) => setTimeout(resolve, 15));
  }
}

async function waitForNoDigesting(
  store: Pick<WorkbenchHarness, 'api'>,
  scope: Scope
): Promise<LibrarySnapshot> {
  let latest: LibrarySnapshot | undefined;
  await waitFor(async () => {
    latest = await store.api.getLibrary(scope);
    return latest.entries.every((entry) => entry.digest.status !== 'digesting');
  }, '消化任务全部结束');
  return latest!;
}

async function workspaceScope(harness: WorkbenchHarness, name = '默认工作区'): Promise<{
  workspace: { id: string; mode: 'exam' | 'exploration'; name: string };
  scope: Scope;
}> {
  const snapshot = await harness.api.getSnapshot();
  const workspace = snapshot.workspaces.find((item) => item.name === name)!;
  return {
    workspace,
    scope: { mode: workspace.mode, workspaceId: workspace.id }
  };
}

async function libraryDirFor(
  dataRoot: string,
  workspaceId: string,
  mode: 'exam' | 'exploration' = 'exam'
): Promise<string> {
  return path.join(dataRoot, 'workspaces', mode, workspaceId, 'library');
}

const tempRoots: string[] = [];
const cleanups: Array<() => Promise<void>> = [];

async function makeTempDir(): Promise<string> {
  const dir = await createTempDir('study-workbench-rework-');
  tempRoots.push(dir);
  return dir;
}

afterEach(async () => {
  while (cleanups.length > 0) {
    const cleanup = cleanups.pop()!;
    await cleanup().catch(() => undefined);
  }
  while (tempRoots.length > 0) {
    const dir = tempRoots.pop()!;
    await removeTempDir(dir).catch(() => undefined);
  }
});

async function openStore(
  dataRoot: string,
  options: Partial<Omit<OpenWorkbenchStoreOptions, 'dataRoot'>> = {}
) {
  const store = await openWorkbenchStore({ dataRoot, ...options });
  cleanups.push(() => store.dispose());
  return store;
}

async function openHarness(
  options: WorkbenchHarnessOptions = {}
): Promise<WorkbenchHarness> {
  const harness = await createWorkbenchHarness(undefined, {
    digestProcessors: defaultTextProcessor(),
    ...options
  });
  cleanups.push(() => harness.dispose());
  return harness;
}

function deferred<T = void>(): {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason?: unknown) => void;
} {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe('ticket 12 返工：写盘失败与一致性（P0-1）', () => {
  it('导入写盘失败时回滚内存/磁盘并清理孤儿源文件，重试可成功且不启动消化', async () => {
    let digestCalls = 0;
    const injector = createInjector();
    const harness = await openHarness({
      digestProcessors: txtProcessor(async (input) => {
        digestCalls += 1;
        return { markdown: `${input.title} 已消化\n` };
      }),
      libraryHooks: injector.hooks
    });
    const { workspace, scope } = await workspaceScope(harness);
    const libraryDir = await libraryDirFor(harness.dataRoot, workspace.id);
    const manifestPath = path.join(libraryDir, LIBRARY_MANIFEST_FILE);
    const indexPath = path.join(libraryDir, LIBRARY_INDEX_FILE);
    const beforeManifest = await fs.readFile(manifestPath, 'utf8');
    const beforeIndex = await fs.readFile(indexPath, 'utf8');

    injector.fail('write-manifest');
    await expect(
      harness.api.importLibraryFiles({
        ...scope,
        files: [{ name: '预算.txt', bytes: utf8('预算原文') }]
      })
    ).rejects.toThrow(/注入写失败：write-manifest/);

    expect((await harness.api.getLibrary(scope)).entries).toEqual([]);
    expect(await fs.readFile(manifestPath, 'utf8')).toBe(beforeManifest);
    expect(await fs.readFile(indexPath, 'utf8')).toBe(beforeIndex);
    expect(await fs.readdir(path.join(libraryDir, LIBRARY_SOURCES_DIR))).toEqual([]);
    expect(digestCalls).toBe(0);

    const retry = await harness.api.importLibraryFiles({
      ...scope,
      files: [{ name: '预算.txt', bytes: utf8('预算原文') }]
    });
    expect(retry.importedIds).toHaveLength(1);
    const done = await waitForNoDigesting(harness, scope);
    expect(done.entries[0]?.digest.status).toBe('done');
    expect(digestCalls).toBe(1);
    const sourceDir = path.join(libraryDir, LIBRARY_SOURCES_DIR, retry.importedIds[0]!);
    expect(await fs.readFile(path.join(sourceDir, '预算.txt'), 'utf8')).toBe('预算原文');
    const manifest = JSON.parse(await fs.readFile(manifestPath, 'utf8'));
    expect(manifest.version).toBe(1);
    expect(manifest.entries).toHaveLength(1);
    expect(await fs.readFile(indexPath, 'utf8')).toContain('预算');
  });

  it('重命名部分持久化（manifest 成功、INDEX 失败）后回滚，重试成功且同名重试可修复 INDEX', async () => {
    const injector = createInjector();
    const harness = await openHarness({ libraryHooks: injector.hooks });
    const { workspace, scope } = await workspaceScope(harness);
    const libraryDir = await libraryDirFor(harness.dataRoot, workspace.id);
    const imported = await harness.api.importLibraryFiles({
      ...scope,
      files: [{ name: '旧名.txt', bytes: utf8('旧原文') }]
    });
    const entryId = imported.importedIds[0]!;
    await waitForNoDigesting(harness, scope);
    const sourceRoot = path.join(libraryDir, LIBRARY_SOURCES_DIR, entryId);
    const manifestPath = path.join(libraryDir, LIBRARY_MANIFEST_FILE);
    const indexPath = path.join(libraryDir, LIBRARY_INDEX_FILE);

    injector.fail('write-index');
    await expect(
      harness.api.renameLibraryEntry({ ...scope, entryId, title: '新名' })
    ).rejects.toThrow(/注入写失败：write-index/);

    const afterFailure = await harness.api.getLibrary(scope);
    expect(afterFailure.entries[0]?.title).toBe('旧名');
    expect(afterFailure.entries[0]?.fileName).toBe('旧名.txt');
    expect(await pathExists(path.join(sourceRoot, '旧名.txt'))).toBe(true);
    expect(await pathExists(path.join(sourceRoot, '新名.txt'))).toBe(false);
    expect(await fs.readFile(manifestPath, 'utf8')).toContain('旧名');
    expect(await fs.readFile(indexPath, 'utf8')).not.toContain('新名');

    const renamed = await harness.api.renameLibraryEntry({ ...scope, entryId, title: '新名' });
    expect(renamed.entries[0]?.title).toBe('新名');
    expect(await pathExists(path.join(sourceRoot, '新名.txt'))).toBe(true);
    expect(await pathExists(path.join(sourceRoot, '旧名.txt'))).toBe(false);
    expect(await harness.api.readLibraryIndex(scope)).toMatchObject({
      markdown: expect.stringContaining('新名')
    });

    // 模拟此前只写成功 manifest、INDEX 仍是旧内容：同名重命名必须重写 INDEX 修复。
    await fs.writeFile(indexPath, '# 过期索引\n', 'utf8');
    await harness.api.renameLibraryEntry({ ...scope, entryId, title: '新名' });
    const repaired = await harness.api.readLibraryIndex(scope);
    expect(repaired.markdown).toContain('# 索引文件');
    expect(repaired.markdown).toContain('新名');
    expect(repaired.markdown).not.toBe('# 过期索引\n');
    expect(await fs.readFile(manifestPath, 'utf8')).toContain('新名');
  });

  it('重命名回滚写也失败时保留可重试收敛：错误合并且再次重试成功', async () => {
    const injector = createInjector();
    const harness = await openHarness({ libraryHooks: injector.hooks });
    const { scope } = await workspaceScope(harness);
    const imported = await harness.api.importLibraryFiles({
      ...scope,
      files: [{ name: '原名.txt', bytes: utf8('内容') }]
    });
    const entryId = imported.importedIds[0]!;
    await waitForNoDigesting(harness, scope);

    injector.fail('write-index');
    injector.fail('restore-manifest');
    await expect(
      harness.api.renameLibraryEntry({ ...scope, entryId, title: '改名' })
    ).rejects.toThrow(/回滚资料库清单失败/);
    // 回滚 manifest 失败后磁盘可能残留新清单；重试同名或改名都应收敛回一致。
    expect((await harness.api.getLibrary(scope)).entries[0]?.title).toBe('原名');
    const next = await harness.api.renameLibraryEntry({ ...scope, entryId, title: '改名' });
    expect(next.entries[0]?.title).toBe('改名');
    expect((await harness.api.getLibrary(scope)).entries[0]?.title).toBe('改名');
  });

  it('删除在移动/持久化失败时恢复文件与条目，清理失败不阻断且重启后清空回收目录', async () => {
    const injector = createInjector();
    const harness = await openHarness({ libraryHooks: injector.hooks });
    const { workspace, scope } = await workspaceScope(harness);
    const libraryDir = await libraryDirFor(harness.dataRoot, workspace.id);
    const imported = await harness.api.importLibraryFiles({
      ...scope,
      files: [{ name: '待删除.txt', bytes: utf8('删除原文') }]
    });
    const entryId = imported.importedIds[0]!;
    const done = await waitForNoDigesting(harness, scope);
    expect(done.entries[0]?.digest.status).toBe('done');
    const sourceDir = path.join(libraryDir, LIBRARY_SOURCES_DIR, entryId);
    const digestPath = path.join(libraryDir, LIBRARY_DIGESTED_DIR, `${entryId}.md`);

    // 移动消化产物到回收目录失败 → 已移动的源目录必须恢复。
    injector.fail('move-digest-to-trash');
    await expect(
      harness.api.deleteLibraryEntry({ ...scope, entryId })
    ).rejects.toThrow(/注入写失败：move-digest-to-trash/);
    expect((await harness.api.getLibrary(scope)).entries).toHaveLength(1);
    expect(await pathExists(path.join(sourceDir, '待删除.txt'))).toBe(true);
    expect(await pathExists(digestPath)).toBe(true);

    // 持久化 INDEX 失败 → 已移入回收目录的文件必须恢复，条目仍在。
    injector.fail('write-index');
    await expect(
      harness.api.deleteLibraryEntry({ ...scope, entryId })
    ).rejects.toThrow(/注入写失败：write-index/);
    expect((await harness.api.getLibrary(scope)).entries[0]?.title).toBe('待删除');
    expect(await pathExists(path.join(sourceDir, '待删除.txt'))).toBe(true);
    expect(await pathExists(digestPath)).toBe(true);
    const source = await harness.api.readLibrarySource({ ...scope, entryId });
    expect(new TextDecoder().decode(source.bytes)).toBe('删除原文');

    // 提交成功但回收目录清理（fs.rm）失败：删除仍应成功返回，重启时清理残留。
    injector.fail('purge-trash');
    const afterDelete = await harness.api.deleteLibraryEntry({ ...scope, entryId });
    expect(afterDelete.entries).toHaveLength(0);
    expect(await pathExists(sourceDir)).toBe(false);
    expect(await pathExists(digestPath)).toBe(false);
    expect(await harness.api.getLibrary(scope)).toMatchObject({ entries: [] });
    expect(await harness.api.readLibraryIndex(scope)).toMatchObject({
      markdown: expect.not.stringContaining('待删除')
    });
    const trashRoot = path.join(libraryDir, LIBRARY_TRASH_DIR);
    await harness.restart();
    expect(await fs.readdir(trashRoot)).toEqual([]);
  });

  it('重新消化持久化失败回滚旧状态与旧产物，之后可再次重试', async () => {
    let version = 1;
    const injector = createInjector();
    const harness = await openHarness({
      digestProcessors: txtProcessor(async (input) => ({
        markdown: `# ${input.title} v${version}\n`
      })),
      libraryHooks: injector.hooks
    });
    const { workspace, scope } = await workspaceScope(harness);
    const imported = await harness.api.importLibraryFiles({
      ...scope,
      files: [{ name: '反复.txt', bytes: utf8('原文') }]
    });
    const entryId = imported.importedIds[0]!;
    await waitForNoDigesting(harness, scope);
    const libraryDir = await libraryDirFor(harness.dataRoot, workspace.id);
    const digestPath = path.join(libraryDir, LIBRARY_DIGESTED_DIR, `${entryId}.md`);
    expect(await fs.readFile(digestPath, 'utf8')).toContain('v1');

    version = 2;
    injector.fail('write-manifest');
    await expect(
      harness.api.retryLibraryDigest({ ...scope, entryId })
    ).rejects.toThrow(/注入写失败：write-manifest/);
    const afterFailure = (await harness.api.getLibrary(scope)).entries[0]!;
    expect(afterFailure.digest.status).toBe('done');
    expect((await harness.api.readLibraryDigest({ ...scope, entryId })).markdown).toContain('v1');
    expect(await fs.readFile(digestPath, 'utf8')).toContain('v1');

    await harness.api.retryLibraryDigest({ ...scope, entryId });
    const done = await waitForNoDigesting(harness, scope);
    expect(done.entries[0]?.digest.status).toBe('done');
    expect((await harness.api.readLibraryDigest({ ...scope, entryId })).markdown).toContain('v2');
  });

  it('消化失败、写产物失败、持久化失败均可重试，不留下幽灵产物或未处理 rejection', async () => {
    let shouldFail = true;
    let pendingGate: ReturnType<typeof deferred<void>> | null = null;
    const injector = createInjector();
    const harness = await openHarness({
      digestProcessors: txtProcessor(async (input) => {
        if (shouldFail && input.title === '首败') throw new Error('解析器挂了');
        if (pendingGate && input.title === '首败') {
          const gate = pendingGate;
          pendingGate = null;
          await gate.promise;
        }
        return { markdown: `# ${input.title} 成功\n` };
      }),
      libraryHooks: injector.hooks
    });
    const { workspace, scope } = await workspaceScope(harness);
    const libraryDir = await libraryDirFor(harness.dataRoot, workspace.id);

    // 处理器异常 → 失败状态可重试，无产物文件。
    const imported = await harness.api.importLibraryFiles({
      ...scope,
      files: [{ name: '首败.txt', bytes: utf8('原文') }]
    });
    const entryId = imported.importedIds[0]!;
    const failed = await waitForNoDigesting(harness, scope);
    expect(failed.entries[0]?.digest.status).toBe('failed');
    expect(failed.entries[0]?.digest.error).toContain('解析器挂了');
    const digestPath = path.join(libraryDir, LIBRARY_DIGESTED_DIR, `${entryId}.md`);
    expect(await pathExists(digestPath)).toBe(false);
    await expect(
      harness.api.readLibraryDigest({ ...scope, entryId })
    ).rejects.toThrow('消化失败，尚未生成消化产物');

    // 处理器成功但写产物失败（write-digest）→ 失败且不残留产物。
    shouldFail = false;
    injector.fail('write-digest');
    await harness.api.retryLibraryDigest({ ...scope, entryId });
    const writeFailed = await waitForNoDigesting(harness, scope);
    expect(writeFailed.entries[0]?.digest.status).toBe('failed');
    expect(writeFailed.entries[0]?.digest.error).toContain('无法写入消化产物');
    expect(await pathExists(digestPath)).toBe(false);

    // 重试时写产物成功但 manifest 写失败一次 → 清理幽灵产物并保存失败状态。
    const gate = deferred<void>();
    pendingGate = gate;
    await harness.api.retryLibraryDigest({ ...scope, entryId });
    injector.fail('write-manifest');
    gate.resolve();
    const failedAgain = await waitForNoDigesting(harness, scope);
    expect(failedAgain.entries[0]?.digest.status).toBe('failed');
    expect(failedAgain.entries[0]?.digest.error).toContain('无法保存消化结果');
    expect(await pathExists(digestPath)).toBe(false);
    expect((await harness.api.readLibraryIndex(scope)).markdown).not.toContain(
      `digested/${entryId}.md`
    );

    // 再重试成功。
    await harness.api.retryLibraryDigest({ ...scope, entryId });
    const done = await waitForNoDigesting(harness, scope);
    expect(done.entries[0]?.digest.status).toBe('done');
    expect((await harness.api.readLibraryDigest({ ...scope, entryId })).markdown).toContain(
      '首败 成功'
    );
  });

  it('消化完成持久化连续失败只记录警告且不产生未处理 rejection，重启后恢复为可重试失败', async () => {
    const gate = deferred<void>();
    const warnings: string[] = [];
    const injector = createInjector();
    const dataRoot = await makeTempDir();
    const store = await openStore(dataRoot, {
      digestProcessors: txtProcessor(async () => {
        await gate.promise;
        return { markdown: '# 延迟完成\n' };
      }),
      libraryHooks: injector.hooks,
      onWarning: (warning) => warnings.push(warning)
    });
    const snapshot = await store.getSnapshot();
    const workspace = snapshot.workspaces.find((item) => item.mode === 'exam')!;
    const scope: Scope = { mode: 'exam', workspaceId: workspace.id };

    const imported = await store.importLibraryFiles({
      ...scope,
      files: [{ name: '卡住.txt', bytes: utf8('原文') }]
    });
    injector.fail('write-manifest', 3);
    gate.resolve();
    await waitFor(
      () => warnings.some((warning) => warning.includes('记录消化结果失败')),
      '记录消化结果失败警告'
    );
    const still = await store.getLibrary(scope);
    expect(still.entries[0]?.digest.status).toBe('digesting');
    const manifestOnDisk = JSON.parse(
      await fs.readFile(
        path.join(await libraryDirFor(dataRoot, workspace.id), LIBRARY_MANIFEST_FILE),
        'utf8'
      )
    );
    expect(manifestOnDisk.entries[0].digest.status).toBe('digesting');
    expect(
      await pathExists(
        path.join(
          await libraryDirFor(dataRoot, workspace.id),
          LIBRARY_DIGESTED_DIR,
          `${imported.importedIds[0]!}.md`
        )
      )
    ).toBe(false);

    await store.dispose();
    const reopened = await openStore(dataRoot);
    const recovered = (await reopened.getLibrary(scope)).entries[0]!;
    expect(recovered.digest.status).toBe('failed');
    expect(recovered.digest.error).toContain('上次消化未完成');
  });
});

describe('ticket 12 返工：损坏 manifest、备份与读错误（P0-2）', () => {
  async function prepareWorkspace(): Promise<{
    dataRoot: string;
    workspaceId: string;
    scope: Scope;
    libraryDir: string;
    processors: DigestProcessorRegistry;
  }> {
    const dataRoot = await makeTempDir();
    const processors = defaultTextProcessor();
    const store = await openStore(dataRoot, { digestProcessors: processors });
    const snapshot = await store.getSnapshot();
    const workspace = snapshot.workspaces.find((item) => item.mode === 'exam')!;
    const scope: Scope = { mode: 'exam', workspaceId: workspace.id };
    await store.importLibraryFiles({
      ...scope,
      files: [{ name: '原始.txt', bytes: utf8('原始内容') }]
    });
    await waitFor(async () => {
      const lib = await store.getLibrary(scope);
      return lib.entries.every((entry) => entry.digest.status === 'done');
    }, '准备资料完成消化');
    await store.dispose();
    cleanups.push(() => removeTempDir(dataRoot));
    return {
      dataRoot,
      workspaceId: workspace.id,
      scope,
      libraryDir: path.join(dataRoot, 'workspaces', 'exam', workspace.id, 'library'),
      processors
    };
  }

  it('损坏 JSON 时先备份原始字节并给出警告，再重置为空资料库而不覆盖前丢失', async () => {
    const { dataRoot, libraryDir, scope } = await prepareWorkspace();
    const manifestPath = path.join(libraryDir, LIBRARY_MANIFEST_FILE);
    const broken = '{"version":1,"entries":[';
    await fs.writeFile(manifestPath, broken, 'utf8');
    const warnings: string[] = [];
    const reopened = await openStore(dataRoot, { onWarning: (w) => warnings.push(w) });

    const names = (await fs.readdir(libraryDir)).filter((name) =>
      name.startsWith(`${LIBRARY_MANIFEST_FILE}.bak-`)
    );
    expect(names).toHaveLength(1);
    expect(await fs.readFile(path.join(libraryDir, names[0]!), 'utf8')).toBe(broken);
    expect(warnings.some((w) => w.includes('已损坏') && w.includes(names[0]!))).toBe(true);
    const manifest = JSON.parse(await fs.readFile(manifestPath, 'utf8'));
    expect(manifest).toEqual({ version: 1, entries: [] });
    expect((await reopened.getLibrary(scope)).entries).toEqual([]);
  });

  it('未知 manifest 版本：先备份、保留原文件与 INDEX 并报错，不覆盖', async () => {
    const { dataRoot, libraryDir, scope } = await prepareWorkspace();
    const manifestPath = path.join(libraryDir, LIBRARY_MANIFEST_FILE);
    const indexPath = path.join(libraryDir, LIBRARY_INDEX_FILE);
    const unknown = `${JSON.stringify({ version: 99, entries: [] })}\n`;
    await fs.writeFile(manifestPath, unknown, 'utf8');
    const indexBefore = await fs.readFile(indexPath, 'utf8');
    const warnings: string[] = [];

    await expect(
      openWorkbenchStore({ dataRoot, onWarning: (w) => warnings.push(w) })
    ).rejects.toThrow(/版本不受支持/);
    expect(await fs.readFile(manifestPath, 'utf8')).toBe(unknown);
    expect(await fs.readFile(indexPath, 'utf8')).toBe(indexBefore);
    const names = (await fs.readdir(libraryDir)).filter((name) =>
      name.startsWith(`${LIBRARY_MANIFEST_FILE}.bak-`)
    );
    expect(names).toHaveLength(1);
    expect(await fs.readFile(path.join(libraryDir, names[0]!), 'utf8')).toBe(unknown);
    expect(warnings.some((w) => w.includes('版本不受支持') && w.includes(names[0]!))).toBe(true);
    void scope;
  });

  it('部分非法与重复条目：备份原清单、给出警告并只保留合法条目', async () => {
    const { dataRoot, libraryDir, scope } = await prepareWorkspace();
    const manifestPath = path.join(libraryDir, LIBRARY_MANIFEST_FILE);
    const original = JSON.parse(await fs.readFile(manifestPath, 'utf8'));
    const validEntry = original.entries[0];
    const polluted = {
      version: 1,
      entries: [
        validEntry,
        { ...validEntry },
        { id: '../逃逸', title: '坏', extension: '.txt', type: 'txt' },
        { ...validEntry, id: 'bad-entry', title: '' }
      ]
    };
    const raw = `${JSON.stringify(polluted, null, 2)}\n`;
    await fs.writeFile(manifestPath, raw, 'utf8');
    const warnings: string[] = [];
    const reopened = await openStore(dataRoot, { onWarning: (w) => warnings.push(w) });

    const lib = await reopened.getLibrary(scope);
    expect(lib.entries).toHaveLength(1);
    expect(lib.entries[0]?.title).toBe('原始');
    const names = (await fs.readdir(libraryDir)).filter((name) =>
      name.startsWith(`${LIBRARY_MANIFEST_FILE}.bak-`)
    );
    expect(names).toHaveLength(1);
    expect(await fs.readFile(path.join(libraryDir, names[0]!), 'utf8')).toBe(raw);
    expect(warnings.some((w) => w.includes('无效或重复'))).toBe(true);
    expect(await fs.readFile(path.join(libraryDir, LIBRARY_INDEX_FILE), 'utf8')).not.toContain(
      'bad-entry'
    );
  });

  it('备份失败时不得覆盖原清单或 INDEX', async () => {
    const { dataRoot, libraryDir, scope } = await prepareWorkspace();
    const manifestPath = path.join(libraryDir, LIBRARY_MANIFEST_FILE);
    const indexPath = path.join(libraryDir, LIBRARY_INDEX_FILE);
    const broken = 'not json at all';
    await fs.writeFile(manifestPath, broken, 'utf8');
    const indexBefore = await fs.readFile(indexPath, 'utf8');
    const injector = createInjector();
    injector.fail('backup-manifest');

    await expect(
      openWorkbenchStore({ dataRoot, libraryHooks: injector.hooks })
    ).rejects.toThrow(/无法备份资料库清单/);
    expect(await fs.readFile(manifestPath, 'utf8')).toBe(broken);
    expect(await fs.readFile(indexPath, 'utf8')).toBe(indexBefore);
    expect(
      (await fs.readdir(libraryDir)).filter((name) => name.includes('.bak-'))
    ).toEqual([]);
    void scope;
  });

  it('区分缺失、JSON 解析失败与 IO 读错误（EISDIR/EBUSY），不静默当空库或重写设置', async () => {
    const dir = await makeTempDir();
    const readResult = await readJsonFile(path.join(dir, 'missing.json'));
    expect(readResult).toEqual({ status: 'missing' });
    await expect(readJsonFile(dir)).rejects.toMatchObject({ code: expect.stringMatching(/EISDIR|EPERM/) });

    const realReadFile = fs.readFile.bind(fs);
    const busySpy = vi.spyOn(fs, 'readFile').mockImplementation(((
      filePath: unknown,
      ...rest: unknown[]
    ) => {
      if (String(filePath) === path.join(dir, 'x.json')) {
        return Promise.reject(Object.assign(new Error('busy'), { code: 'EBUSY' }));
      }
      return (realReadFile as (...args: unknown[]) => Promise<unknown>)(filePath, ...rest);
    }) as typeof fs.readFile);
    try {
      await expect(readJsonIfPossible(path.join(dir, 'x.json'))).rejects.toMatchObject({
        code: 'EBUSY'
      });
    } finally {
      busySpy.mockRestore();
    }

    const { dataRoot, libraryDir, scope } = await prepareWorkspace();
    const settingsPath = path.join(dataRoot, 'settings.json');
    const settingsBefore = await fs.readFile(settingsPath, 'utf8');
    const settingsSpy = vi.spyOn(fs, 'readFile').mockImplementation(((
      filePath: unknown,
      ...rest: unknown[]
    ) => {
      if (String(filePath) === settingsPath) {
        return Promise.reject(Object.assign(new Error('busy'), { code: 'EBUSY' }));
      }
      return (realReadFile as (...args: unknown[]) => Promise<unknown>)(filePath, ...rest);
    }) as typeof fs.readFile);
    try {
      await expect(openWorkbenchStore({ dataRoot })).rejects.toMatchObject({ code: 'EBUSY' });
    } finally {
      settingsSpy.mockRestore();
    }
    expect(await fs.readFile(settingsPath, 'utf8')).toBe(settingsBefore);

    const workspaceMetaPath = path.join(
      dataRoot,
      'workspaces',
      'exam',
      scope.workspaceId,
      'workspace.json'
    );
    const metaBefore = await fs.readFile(workspaceMetaPath, 'utf8');
    const metaSpy = vi.spyOn(fs, 'readFile').mockImplementation(((
      filePath: unknown,
      ...rest: unknown[]
    ) => {
      if (String(filePath) === workspaceMetaPath) {
        return Promise.reject(Object.assign(new Error('busy'), { code: 'EBUSY' }));
      }
      return (realReadFile as (...args: unknown[]) => Promise<unknown>)(filePath, ...rest);
    }) as typeof fs.readFile);
    try {
      await expect(openWorkbenchStore({ dataRoot })).rejects.toMatchObject({ code: 'EBUSY' });
    } finally {
      metaSpy.mockRestore();
    }
    expect(await fs.readFile(workspaceMetaPath, 'utf8')).toBe(metaBefore);

    const manifestPath = path.join(libraryDir, LIBRARY_MANIFEST_FILE);
    const manifestBefore = await fs.readFile(manifestPath, 'utf8');
    const manifestSpy = vi.spyOn(fs, 'readFile').mockImplementation(((
      filePath: unknown,
      ...rest: unknown[]
    ) => {
      if (String(filePath) === manifestPath) {
        return Promise.reject(Object.assign(new Error('busy'), { code: 'EBUSY' }));
      }
      return (realReadFile as (...args: unknown[]) => Promise<unknown>)(filePath, ...rest);
    }) as typeof fs.readFile);
    try {
      await expect(openWorkbenchStore({ dataRoot })).rejects.toMatchObject({ code: 'EBUSY' });
    } finally {
      manifestSpy.mockRestore();
    }
    expect(await fs.readFile(manifestPath, 'utf8')).toBe(manifestBefore);
  });
});

describe('ticket 12 返工：符号链接 / junction 越界防护（P0-3）', () => {
  async function makeDirLink(target: string, linkPath: string): Promise<void> {
    await fs.symlink(target, linkPath, process.platform === 'win32' ? 'junction' : 'dir');
  }

  async function removeDirLink(linkPath: string): Promise<void> {
    try {
      await fs.rmdir(linkPath);
    } catch {
      await fs.rm(linkPath, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  it('sources/<id> 被替换为 junction 时读、改、删均拒绝且库外文件不受影响', async () => {
    const dataRoot = await makeTempDir();
    const outside = await makeTempDir();
    cleanups.push(() => removeTempDir(outside));
    const processors = defaultTextProcessor();
    const store = await openStore(dataRoot, { digestProcessors: processors });
    const snapshot = await store.getSnapshot();
    const workspace = snapshot.workspaces.find((item) => item.mode === 'exam')!;
    const scope: Scope = { mode: 'exam', workspaceId: workspace.id };
    const imported = await store.importLibraryFiles({
      ...scope,
      files: [{ name: '笔记.txt', bytes: utf8('库内原文') }]
    });
    const entryId = imported.importedIds[0]!;
    await waitFor(async () => {
      const lib = await store.getLibrary(scope);
      return lib.entries.every((entry) => entry.digest.status !== 'digesting');
    }, '初始资料完成消化');
    await store.dispose();

    const libraryDir = await libraryDirFor(dataRoot, workspace.id);
    const victimPath = path.join(outside, '笔记.txt');
    await fs.writeFile(victimPath, '库外敏感内容', 'utf8');
    const sourceDir = path.join(libraryDir, LIBRARY_SOURCES_DIR, entryId);
    await fs.rm(sourceDir, { recursive: true, force: true });
    await makeDirLink(outside, sourceDir);
    cleanups.push(() => removeDirLink(sourceDir));

    const reopened = await openStore(dataRoot);
    await expect(
      reopened.readLibrarySource({ ...scope, entryId })
    ).rejects.toThrow(/符号链接|重解析点/);
    await expect(
      reopened.resolveLibrarySourcePath({ ...scope, entryId })
    ).rejects.toThrow(/符号链接|重解析点/);
    await expect(
      reopened.renameLibraryEntry({ ...scope, entryId, title: '篡改' })
    ).rejects.toThrow(/符号链接|重解析点/);
    await expect(
      reopened.deleteLibraryEntry({ ...scope, entryId })
    ).rejects.toThrow(/符号链接|重解析点/);

    expect(await fs.readFile(victimPath, 'utf8')).toBe('库外敏感内容');
    expect((await reopened.getLibrary(scope)).entries[0]?.title).toBe('笔记');
    expect(await pathExists(path.join(outside, '篡改.txt'))).toBe(false);
  });

  it('digested 被替换为 junction 时产物读取与重新消化均拒绝，库外产物不受影响', async () => {
    const dataRoot = await makeTempDir();
    const outside = await makeTempDir();
    cleanups.push(() => removeTempDir(outside));
    const store = await openStore(dataRoot, { digestProcessors: defaultTextProcessor() });
    const snapshot = await store.getSnapshot();
    const workspace = snapshot.workspaces.find((item) => item.mode === 'exam')!;
    const scope: Scope = { mode: 'exam', workspaceId: workspace.id };
    const imported = await store.importLibraryFiles({
      ...scope,
      files: [{ name: '产物.txt', bytes: utf8('原文') }]
    });
    const entryId = imported.importedIds[0]!;
    await waitFor(async () => {
      const lib = await store.getLibrary(scope);
      return lib.entries.every((entry) => entry.digest.status === 'done');
    }, '产物生成');
    const libraryDir = await libraryDirFor(dataRoot, workspace.id);
    const digestedDir = path.join(libraryDir, LIBRARY_DIGESTED_DIR);
    const realDigested = path.join(libraryDir, 'digested-real');
    await fs.rename(digestedDir, realDigested);
    const victimDigest = path.join(outside, `${entryId}.md`);
    await fs.writeFile(victimDigest, '库外消化产物', 'utf8');
    await makeDirLink(outside, digestedDir);
    cleanups.push(() => removeDirLink(digestedDir));

    await expect(
      store.readLibraryDigest({ ...scope, entryId })
    ).rejects.toThrow(/符号链接|重解析点/);
    await expect(
      store.retryLibraryDigest({ ...scope, entryId })
    ).rejects.toThrow(/符号链接|重解析点/);
    expect(await fs.readFile(victimDigest, 'utf8')).toBe('库外消化产物');

    await removeDirLink(digestedDir);
    await fs.rename(realDigested, digestedDir);
  });
});

describe('ticket 12 返工：消化管线并发、取消、超时与重新消化语义（P1-4）', () => {
  it('限制并发消化数（maxConcurrent=2）且全部完成', async () => {
    let active = 0;
    let maxActive = 0;
    let calls = 0;
    const processors = txtProcessor(async (input) => {
      calls += 1;
      active += 1;
      maxActive = Math.max(maxActive, active);
      await new Promise((resolve) => setTimeout(resolve, 25));
      active -= 1;
      return { markdown: `# ${input.title}\n` };
    });
    const harness = await openHarness({
      digestProcessors: processors,
      digestOptions: { maxConcurrent: 2 }
    });
    const { scope } = await workspaceScope(harness);
    const files = Array.from({ length: 5 }, (_, index) => ({
      name: `批量${index + 1}.txt`,
      bytes: utf8(`内容${index + 1}`)
    }));
    await harness.api.importLibraryFiles({ ...scope, files });
    const done = await waitForNoDigesting(harness, scope);
    expect(done.entries).toHaveLength(5);
    expect(done.entries.every((entry) => entry.digest.status === 'done')).toBe(true);
    expect(calls).toBe(5);
    expect(maxActive).toBe(2);
  });

  it('非法消化并发/超时配置被拒绝', async () => {
    const dataRoot = await makeTempDir();
    await expect(
      openWorkbenchStore({ dataRoot, digestOptions: { maxConcurrent: 0 } })
    ).rejects.toThrow(/消化并发上限无效/);
    await expect(
      openWorkbenchStore({ dataRoot, digestOptions: { maxConcurrent: 33 } })
    ).rejects.toThrow(/消化并发上限无效/);
    await expect(
      openWorkbenchStore({ dataRoot, digestOptions: { timeoutMs: 0 } })
    ).rejects.toThrow(/消化超时配置无效/);
  });

  it('删除条目会中止在途消化且不写回消化结果', async () => {
    let started!: () => void;
    const startedPromise = new Promise<void>((resolve) => {
      started = resolve;
    });
    let aborted!: () => void;
    const abortedPromise = new Promise<void>((resolve) => {
      aborted = resolve;
    });
    let seenSignal: AbortSignal | undefined;
    const harness = await openHarness({
      digestProcessors: txtProcessor(async (_input, options) => {
        seenSignal = options?.signal;
        started();
        options?.signal.addEventListener('abort', aborted, { once: true });
        return new Promise(() => undefined);
      })
    });
    const { workspace, scope } = await workspaceScope(harness);
    const imported = await harness.api.importLibraryFiles({
      ...scope,
      files: [{ name: '中止.txt', bytes: utf8('原文') }]
    });
    const entryId = imported.importedIds[0]!;
    await startedPromise;
    expect(seenSignal?.aborted).toBe(false);

    const after = await harness.api.deleteLibraryEntry({ ...scope, entryId });
    await abortedPromise;
    expect(after.entries).toHaveLength(0);
    expect(seenSignal?.aborted).toBe(true);
    const libraryDir = await libraryDirFor(harness.dataRoot, workspace.id);
    expect(
      await pathExists(path.join(libraryDir, LIBRARY_SOURCES_DIR, entryId))
    ).toBe(false);
    expect(
      await pathExists(path.join(libraryDir, LIBRARY_DIGESTED_DIR, `${entryId}.md`))
    ).toBe(false);
    expect((await harness.api.getLibrary(scope)).entries).toEqual([]);
  });

  it('超时中止处理器并记为可重试失败，晚到的处理器拒绝不会变成未处理异常', async () => {
    const unhandled: unknown[] = [];
    const listener = (reason: unknown): void => {
      unhandled.push(reason);
    };
    process.on('unhandledRejection', listener);
    cleanups.push(async () => {
      process.off('unhandledRejection', listener);
    });
    let seenSignal: AbortSignal | undefined;
    let rejectLate!: (error: unknown) => void;
    const harness = await openHarness({
      digestProcessors: txtProcessor(async (_input, options) => {
        seenSignal = options?.signal;
        return new Promise((_resolve, reject) => {
          rejectLate = reject;
        });
      }),
      digestOptions: { timeoutMs: 25, maxConcurrent: 1 }
    });
    const { workspace, scope } = await workspaceScope(harness);
    const imported = await harness.api.importLibraryFiles({
      ...scope,
      files: [{ name: '超时.txt', bytes: utf8('原文') }]
    });
    const entryId = imported.importedIds[0]!;
    const failed = await waitForNoDigesting(harness, scope);
    expect(failed.entries[0]?.digest.status).toBe('failed');
    expect(failed.entries[0]?.digest.error).toContain('消化超时');
    expect(seenSignal?.aborted).toBe(true);
    rejectLate(new Error('迟到失败'));
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(unhandled).toEqual([]);
    const libraryDir = await libraryDirFor(harness.dataRoot, workspace.id);
    expect(
      await pathExists(path.join(libraryDir, LIBRARY_DIGESTED_DIR, `${entryId}.md`))
    ).toBe(false);
  });

  it('dispose 中止并等待在途消化收尾，重启后恢复为可重试失败', async () => {
    const dataRoot = await makeTempDir();
    let started!: () => void;
    const startedPromise = new Promise<void>((resolve) => {
      started = resolve;
    });
    let aborted = false;
    let disposedAfterAbort = false;
    let seenSignal: AbortSignal | undefined;
    const store = await openStore(dataRoot, {
      digestProcessors: txtProcessor(async (_input, options) => {
        seenSignal = options?.signal;
        started();
        await new Promise<void>((resolve) => {
          options?.signal.addEventListener('abort', () => resolve(), { once: true });
        });
        aborted = true;
        await new Promise((resolve) => setTimeout(resolve, 30));
        disposedAfterAbort = true;
        throw new Error('已取消');
      })
    });
    const snapshot = await store.getSnapshot();
    const workspace = snapshot.workspaces.find((item) => item.mode === 'exam')!;
    const scope: Scope = { mode: 'exam', workspaceId: workspace.id };
    await store.importLibraryFiles({
      ...scope,
      files: [{ name: '等待.txt', bytes: utf8('原文') }]
    });
    await startedPromise;
    await store.dispose();
    expect(seenSignal?.aborted).toBe(true);
    expect(aborted).toBe(true);
    expect(disposedAfterAbort).toBe(true);

    const reopened = await openStore(dataRoot);
    const recovered = (await reopened.getLibrary(scope)).entries[0]!;
    expect(recovered.digest.status).toBe('failed');
    expect(recovered.digest.error).toContain('上次消化未完成');
  });

  it('删除工作区会中止该工作区在途消化并清理资料库', async () => {
    let started!: () => void;
    const startedPromise = new Promise<void>((resolve) => {
      started = resolve;
    });
    let aborted!: () => void;
    const abortedPromise = new Promise<void>((resolve) => {
      aborted = resolve;
    });
    let seenSignal: AbortSignal | undefined;
    const harness = await openHarness({
      digestProcessors: txtProcessor(async (_input, options) => {
        seenSignal = options?.signal;
        started();
        options?.signal.addEventListener('abort', aborted, { once: true });
        return new Promise(() => undefined);
      })
    });
    const created = await harness.api.createWorkspace({ mode: 'exam', name: '待删工作区' });
    const workspace = created.workspaces.find((item) => item.name === '待删工作区')!;
    const scope: Scope = { mode: 'exam', workspaceId: workspace.id };
    await harness.api.importLibraryFiles({
      ...scope,
      files: [{ name: '任务.txt', bytes: utf8('原文') }]
    });
    await startedPromise;

    const after = await harness.api.deleteWorkspace({ mode: 'exam', id: workspace.id });
    await abortedPromise;
    expect(seenSignal?.aborted).toBe(true);
    expect(after.workspaces.some((item) => item.id === workspace.id)).toBe(false);
    expect(
      await pathExists(path.join(harness.dataRoot, 'workspaces', 'exam', workspace.id))
    ).toBe(false);
  });

  it('重新消化开始即清理旧产物；新消化失败后无幽灵产物，再次重试成功', async () => {
    const gate = deferred<void>();
    let mode: 'v1' | 'gate-fail' | 'v2' = 'v1';
    const harness = await openHarness({
      digestProcessors: txtProcessor(async (input) => {
        if (mode === 'v1') return { markdown: `# ${input.title} v1\n` };
        if (mode === 'gate-fail') {
          await gate.promise;
          throw new Error('重新消化失败');
        }
        return { markdown: `# ${input.title} v2\n` };
      })
    });
    const { workspace, scope } = await workspaceScope(harness);
    const imported = await harness.api.importLibraryFiles({
      ...scope,
      files: [{ name: '重做.txt', bytes: utf8('原文') }]
    });
    const entryId = imported.importedIds[0]!;
    await waitForNoDigesting(harness, scope);
    const libraryDir = await libraryDirFor(harness.dataRoot, workspace.id);
    const digestPath = path.join(libraryDir, LIBRARY_DIGESTED_DIR, `${entryId}.md`);
    expect(await fs.readFile(digestPath, 'utf8')).toContain('v1');

    mode = 'gate-fail';
    const mid = await harness.api.retryLibraryDigest({ ...scope, entryId });
    expect(mid.entries[0]?.digest.status).toBe('digesting');
    expect(await pathExists(digestPath)).toBe(false);
    await expect(
      harness.api.readLibraryDigest({ ...scope, entryId })
    ).rejects.toThrow('消化产物尚未生成');
    expect((await harness.api.readLibraryIndex(scope)).markdown).not.toContain(
      `digested/${entryId}.md`
    );

    gate.resolve();
    const failed = await waitForNoDigesting(harness, scope);
    expect(failed.entries[0]?.digest.status).toBe('failed');
    expect(failed.entries[0]?.digest.error).toContain('重新消化失败');
    expect(await pathExists(digestPath)).toBe(false);
    await expect(
      harness.api.readLibraryDigest({ ...scope, entryId })
    ).rejects.toThrow('消化失败，尚未生成消化产物');

    mode = 'v2';
    await harness.api.retryLibraryDigest({ ...scope, entryId });
    const done = await waitForNoDigesting(harness, scope);
    expect(done.entries[0]?.digest.status).toBe('done');
    expect((await harness.api.readLibraryDigest({ ...scope, entryId })).markdown).toContain('v2');
    expect(await fs.readFile(digestPath, 'utf8')).toContain('v2');
  });
});
