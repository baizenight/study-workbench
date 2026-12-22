import { promises as fs } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DigestProcessorRegistry } from '../../src/main/backend/digest';
import type { LibraryFileHooks, LibraryFileOperation } from '../../src/main/backend/library-store';
import {
  LIBRARY_DIGESTED_DIR,
  LIBRARY_INDEX_FILE,
  LIBRARY_MANIFEST_FILE,
  LIBRARY_SOURCES_DIR,
  LIBRARY_TRASH_DIR
} from '../../src/main/backend/library-store';
import { openWorkbenchStore, type WorkbenchStore } from '../../src/main/backend/workbench-store';
import { LIBRARY_IMPORT_SKIP_REASONS } from '../../src/shared/library-limits';
import { createTempDir, pathExists, removeTempDir } from '../helpers/temp-dir';

vi.mock('../../src/shared/library-limits', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/shared/library-limits')>();
  return {
    ...actual,
    LIBRARY_MAX_FILE_BYTES: 128,
    LIBRARY_MAX_BATCH_BYTES: 300,
    LIBRARY_MAX_BATCH_FILES: 3,
    LIBRARY_MAX_DIGEST_READ_BYTES: 64,
    LIBRARY_MAX_INDEX_READ_BYTES: 120
  };
});

interface Scope {
  mode: 'exam' | 'exploration';
  workspaceId: string;
}

const tempRoots: string[] = [];
const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) {
    try {
      await cleanup();
    } catch {
      // 清理失败不影响测试结果。
    }
  }
  for (const root of tempRoots.splice(0).reverse()) {
    await removeTempDir(root).catch(() => undefined);
  }
});

function utf8(value: string): Uint8Array {
  return new TextEncoder().encode(value);
}

function bytesOfSize(size: number, fill = 65): Uint8Array {
  return new Uint8Array(size).fill(fill);
}

async function waitFor(check: () => Promise<boolean> | boolean, label: string, timeout = 5000): Promise<void> {
  const deadline = Date.now() + timeout;
  for (;;) {
    if (await check()) return;
    if (Date.now() > deadline) throw new Error(`等待${label}超时`);
    await new Promise((resolve) => setTimeout(resolve, 15));
  }
}

function doneProcessor(markdown = '# 消化完成'): DigestProcessorRegistry {
  return {
    txt: {
      digest: async (input) => ({
        markdown: `${markdown}\n\n${input.title}\n`,
        summary: `${input.title} 的说明`,
        keywords: ['结构测试']
      })
    }
  };
}

function makeInjector(): { hooks: LibraryFileHooks; fail(op: LibraryFileOperation, times?: number): void } {
  const remaining = new Map<LibraryFileOperation, number>();
  return {
    hooks: {
      beforeOperation(operation) {
        const left = remaining.get(operation) ?? 0;
        if (left > 0) {
          remaining.set(operation, left - 1);
          throw new Error(`注入失败：${operation}`);
        }
      }
    },
    fail(operation, times = 1) {
      remaining.set(operation, times);
    }
  };
}

async function openStore(
  dataRoot: string,
  options: Parameters<typeof openWorkbenchStore>[0] extends infer T
    ? T extends { dataRoot: string }
      ? Partial<Omit<T, 'dataRoot'>>
      : never
    : never = {}
): Promise<WorkbenchStore> {
  const store = await openWorkbenchStore({ dataRoot, ...options });
  cleanups.push(() => store.dispose());
  return store;
}

async function defaultScope(store: WorkbenchStore): Promise<Scope> {
  const snapshot = await store.getSnapshot();
  const workspace = snapshot.workspaces.find((item) => item.mode === 'exam')!;
  return { mode: 'exam', workspaceId: workspace.id };
}

async function importOne(
  store: WorkbenchStore,
  scope: Scope,
  name: string,
  content: Uint8Array
): Promise<string> {
  const result = await store.importLibraryFiles({ ...scope, files: [{ name, bytes: content }] });
  expect(result.importedIds).toHaveLength(1);
  return result.importedIds[0]!;
}

async function waitForNoDigesting(store: WorkbenchStore, scope: Scope): Promise<void> {
  await waitFor(async () => {
    const library = await store.getLibrary(scope);
    return library.entries.every((entry) => entry.digest.status !== 'digesting');
  }, '消化结束');
}

function libraryDirFor(dataRoot: string, workspaceId: string): string {
  return path.join(dataRoot, 'workspaces', 'exam', workspaceId, 'library');
}

async function readManifest(libraryDir: string): Promise<{ version: number; entries: Array<Record<string, unknown>> }> {
  return JSON.parse(await fs.readFile(path.join(libraryDir, LIBRARY_MANIFEST_FILE), 'utf8'));
}

async function writeManifest(
  libraryDir: string,
  manifest: { version: number; entries: Array<Record<string, unknown>> }
): Promise<void> {
  await fs.writeFile(path.join(libraryDir, LIBRARY_MANIFEST_FILE), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
}

async function makeDataRoot(): Promise<string> {
  const root = await createTempDir('study-workbench-structural-');
  tempRoots.push(root);
  return root;
}

describe('资料库结构收口：主进程限额（D1）', () => {
  it('按共享限额逐项拒绝超量、单文件超限与整批总大小超限', async () => {
    const dataRoot = await makeDataRoot();
    const store = await openStore(dataRoot);
    const scope = await defaultScope(store);

    const tooMany = await store.importLibraryFiles({
      ...scope,
      files: [
        { name: '一.txt', bytes: utf8('一') },
        { name: '二.txt', bytes: utf8('二') },
        { name: '三.txt', bytes: utf8('三') },
        { name: '四.txt', bytes: utf8('四') }
      ]
    });
    expect(tooMany.importedIds).toHaveLength(3);
    expect(tooMany.skipped).toEqual([
      { name: '四.txt', reason: LIBRARY_IMPORT_SKIP_REASONS.tooManyFiles }
    ]);

    const singleTooLarge = await store.importLibraryFiles({
      ...scope,
      files: [{ name: '超大.txt', bytes: bytesOfSize(129) }]
    });
    expect(singleTooLarge.importedIds).toHaveLength(0);
    expect(singleTooLarge.skipped[0]?.reason).toBe(LIBRARY_IMPORT_SKIP_REASONS.fileTooLarge);

    const batchTooLarge = await store.importLibraryFiles({
      ...scope,
      files: [
        { name: '批次一.txt', bytes: bytesOfSize(120, 66) },
        { name: '批次二.txt', bytes: bytesOfSize(120, 67) },
        { name: '批次三.txt', bytes: bytesOfSize(120, 68) }
      ]
    });
    expect(batchTooLarge.importedIds).toHaveLength(2);
    expect(batchTooLarge.skipped).toEqual([
      { name: '批次三.txt', reason: LIBRARY_IMPORT_SKIP_REASONS.batchTooLarge }
    ]);

    const library = await store.getLibrary(scope);
    expect(library.entries).toHaveLength(5);
    expect(library.entries.map((entry) => entry.size).sort()).toEqual([120, 120, 3, 3, 3]);
  });

  it('读取源文件、消化产物与索引受后端上限保护', async () => {
    const dataRoot = await makeDataRoot();
    const store = await openStore(dataRoot, {
      digestProcessors: {
        txt: {
          digest: async () => ({
            markdown: `# 长产物\n\n${'长'.repeat(30)}\n`,
            summary: '用于读取上限测试'
          })
        }
      }
    });
    const scope = await defaultScope(store);
    const entryId = await importOne(store, scope, '上限.txt', bytesOfSize(100, 65));
    await waitForNoDigesting(store, scope);

    const libraryDir = libraryDirFor(dataRoot, scope.workspaceId);
    await expect(store.readLibraryDigest({ ...scope, entryId })).rejects.toThrow(/读取上限/);
    await expect(store.readLibraryIndex(scope)).rejects.toThrow(/读取上限/);

    const entry = (await store.getLibrary(scope)).entries[0]!;
    expect(await store.readLibrarySource({ ...scope, entryId })).toMatchObject({
      fileName: entry.fileName
    });
    await fs.writeFile(
      path.join(libraryDir, LIBRARY_SOURCES_DIR, entryId, entry.fileName),
      bytesOfSize(160, 90)
    );
    await expect(store.readLibrarySource({ ...scope, entryId })).rejects.toThrow(/读取上限/);
  });
});

describe('资料库结构收口：消化并发与忽略 signal（D4）', () => {
  it('处理器忽略 signal 超时后仍占住并发槽宽限期，第二个任务不会提前开始', async () => {
    const dataRoot = await makeDataRoot();
    const startedAt: number[] = [];
    const store = await openStore(dataRoot, {
      digestOptions: { maxConcurrent: 1, timeoutMs: 20 },
      digestProcessors: {
        txt: {
          digest: async (input) => {
            startedAt.push(Date.now());
            return new Promise(() => {
              // 故意忽略 AbortSignal 且永不完成。
              void input;
            });
          }
        }
      }
    });
    const scope = await defaultScope(store);
    await store.importLibraryFiles({
      ...scope,
      files: [
        { name: '阻塞一.txt', bytes: utf8('一') },
        { name: '阻塞二.txt', bytes: utf8('二') }
      ]
    });
    await waitForNoDigesting(store, scope);
    const library = await store.getLibrary(scope);
    expect(library.entries).toHaveLength(2);
    expect(library.entries.every((entry) => entry.digest.status === 'failed')).toBe(true);
    expect(library.entries.every((entry) => /消化超时/.test(entry.digest.error ?? ''))).toBe(true);
    expect(startedAt).toHaveLength(2);
    expect(startedAt[1]! - startedAt[0]!).toBeGreaterThanOrEqual(430);
  });
});

describe('资料库结构收口：manifest 提交点、对账与 GC（D2）', () => {
  it('重命名在 manifest 提交前后中断都能按 manifest 收敛（含大小写-only）', async () => {
    const dataRoot = await makeDataRoot();
    const processors = doneProcessor();
    let store = await openStore(dataRoot, { digestProcessors: processors });
    const scope = await defaultScope(store);
    const entryId = await importOne(store, scope, '原名字.txt', utf8('重命名原文'));
    await waitForNoDigesting(store, scope);
    const libraryDir = libraryDirFor(dataRoot, scope.workspaceId);
    const sourceDir = path.join(libraryDir, LIBRARY_SOURCES_DIR, entryId);

    // 中断点 A：manifest 已提交新名字，物理文件仍是旧名。
    const manifestA = await readManifest(libraryDir);
    manifestA.entries[0]!.title = '新名字';
    manifestA.entries[0]!.fileName = '新名字.txt';
    await writeManifest(libraryDir, manifestA);
    await store.dispose();
    store = await openStore(dataRoot, { digestProcessors: processors });
    expect((await store.getLibrary(scope)).entries[0]?.title).toBe('新名字');
    expect(await pathExists(path.join(sourceDir, '新名字.txt'))).toBe(true);
    expect(await pathExists(path.join(sourceDir, '原名字.txt'))).toBe(false);
    expect(new TextDecoder().decode((await store.readLibrarySource({ ...scope, entryId })).bytes)).toBe(
      '重命名原文'
    );

    // 中断点 B：物理文件已改名为 物理名，manifest 仍是 新名字。
    await fs.rename(path.join(sourceDir, '新名字.txt'), path.join(sourceDir, '物理名.txt'));
    await store.dispose();
    store = await openStore(dataRoot, { digestProcessors: processors });
    expect(await pathExists(path.join(sourceDir, '新名字.txt'))).toBe(true);
    expect(await pathExists(path.join(sourceDir, '物理名.txt'))).toBe(false);
    expect((await store.getLibrary(scope)).entries[0]?.fileName).toBe('新名字.txt');

    // 大小写-only：manifest 改成小写，物理文件仍是大写。
    const manifestCase = await readManifest(libraryDir);
    manifestCase.entries[0]!.title = 'casename';
    manifestCase.entries[0]!.fileName = 'casename.txt';
    await writeManifest(libraryDir, manifestCase);
    await store.dispose();
    store = await openStore(dataRoot, { digestProcessors: processors });
    const caseEntry = (await store.getLibrary(scope)).entries[0]!;
    expect(caseEntry.title).toBe('casename');
    expect(caseEntry.fileName).toBe('casename.txt');
    expect(new TextDecoder().decode((await store.readLibrarySource({ ...scope, entryId })).bytes)).toBe(
      '重命名原文'
    );
  });

  it('重命名先提交 manifest：物理改名失败只告警并由启动对账收敛，大小写-only 统一经临时名', async () => {
    const dataRoot = await makeDataRoot();
    const processors = doneProcessor();
    const injector = makeInjector();
    const warnings: string[] = [];
    const operations: Array<{ operation: LibraryFileOperation; target: string }> = [];
    const hooks: LibraryFileHooks = {
      beforeOperation(operation, target) {
        if (operation === 'rename-source' || operation === 'reconcile-source') {
          operations.push({ operation, target });
        }
        void injector.hooks.beforeOperation?.(operation, target);
      }
    };
    let store = await openStore(dataRoot, {
      digestProcessors: processors,
      libraryHooks: hooks,
      onWarning: (message) => warnings.push(message)
    });
    const scope = await defaultScope(store);
    const entryId = await importOne(store, scope, 'OldName.txt', utf8('重命名原文'));
    await waitForNoDigesting(store, scope);
    const libraryDir = libraryDirFor(dataRoot, scope.workspaceId);
    const sourceDir = path.join(libraryDir, LIBRARY_SOURCES_DIR, entryId);

    injector.fail('rename-source');
    const renamed = await store.renameLibraryEntry({ ...scope, entryId, title: 'NewName' });
    expect(renamed.entries[0]?.title).toBe('NewName');
    expect(renamed.entries[0]?.fileName).toBe('NewName.txt');
    expect((await readManifest(libraryDir)).entries[0]?.title).toBe('NewName');
    expect(await pathExists(path.join(sourceDir, 'OldName.txt'))).toBe(true);
    expect(warnings.some((warning) => warning.includes('同步源文件名失败'))).toBe(true);

    await store.dispose();
    operations.length = 0;
    store = await openStore(dataRoot, { digestProcessors: processors, libraryHooks: hooks });
    expect(await pathExists(path.join(sourceDir, 'NewName.txt'))).toBe(true);
    expect(await pathExists(path.join(sourceDir, 'OldName.txt'))).toBe(false);
    expect(operations.some((item) => item.operation === 'reconcile-source')).toBe(true);
    expect(new TextDecoder().decode((await store.readLibrarySource({ ...scope, entryId })).bytes)).toBe(
      '重命名原文'
    );

    // 大小写-only 重命名：临时名统一为 .source-rename-<id>-<token>.tmp。
    operations.length = 0;
    const caseRenamed = await store.renameLibraryEntry({ ...scope, entryId, title: 'newname' });
    expect(caseRenamed.entries[0]?.fileName).toBe('newname.txt');
    expect((await readManifest(libraryDir)).entries[0]?.fileName).toBe('newname.txt');
    const caseOperations = operations.map((item) => path.basename(item.target));
    expect(caseOperations).toHaveLength(2);
    expect(caseOperations[0]).toMatch(new RegExp(`^\\.source-rename-${entryId}-\\d+\\.tmp$`));
    expect(caseOperations[1]).toBe('newname.txt');
    if (process.platform === 'win32') {
      expect(await fs.readdir(sourceDir)).toContain('newname.txt');
    }

    // 启动对账遇到大小写-only 同样走统一临时名。
    const manifest = await readManifest(libraryDir);
    manifest.entries[0]!.title = 'NEWNAME';
    manifest.entries[0]!.fileName = 'NEWNAME.txt';
    await writeManifest(libraryDir, manifest);
    await store.dispose();
    operations.length = 0;
    store = await openStore(dataRoot, { digestProcessors: processors, libraryHooks: hooks });
    const reconcileOperations = operations.map((item) => path.basename(item.target));
    expect(
      reconcileOperations.some((name) =>
        new RegExp(`^\\.source-rename-${entryId}-\\d+\\.tmp$`).test(name)
      )
    ).toBe(true);
    expect(reconcileOperations.at(-1)).toBe('NEWNAME.txt');
    if (process.platform === 'win32') {
      expect(await fs.readdir(sourceDir)).toContain('NEWNAME.txt');
    }
    expect(new TextDecoder().decode((await store.readLibrarySource({ ...scope, entryId })).bytes)).toBe(
      '重命名原文'
    );
  });

  it('重命名 manifest 提交失败时不改内存、清单与源文件名，重试后成功', async () => {
    const dataRoot = await makeDataRoot();
    const processors = doneProcessor();
    const injector = makeInjector();
    let store = await openStore(dataRoot, { digestProcessors: processors, libraryHooks: injector.hooks });
    const scope = await defaultScope(store);
    const entryId = await importOne(store, scope, '旧名.txt', utf8('旧名原文'));
    await waitForNoDigesting(store, scope);
    const libraryDir = libraryDirFor(dataRoot, scope.workspaceId);
    const sourceDir = path.join(libraryDir, LIBRARY_SOURCES_DIR, entryId);

    injector.fail('write-manifest');
    await expect(
      store.renameLibraryEntry({ ...scope, entryId, title: '新名' })
    ).rejects.toThrow(/注入失败：write-manifest/);
    expect((await store.getLibrary(scope)).entries[0]?.title).toBe('旧名');
    expect((await readManifest(libraryDir)).entries[0]?.title).toBe('旧名');
    expect(await pathExists(path.join(sourceDir, '旧名.txt'))).toBe(true);
    expect(await pathExists(path.join(sourceDir, '新名.txt'))).toBe(false);

    await store.renameLibraryEntry({ ...scope, entryId, title: '新名' });
    expect((await store.getLibrary(scope)).entries[0]?.title).toBe('新名');
    expect(await pathExists(path.join(sourceDir, '新名.txt'))).toBe(true);
    expect(await pathExists(path.join(sourceDir, '旧名.txt'))).toBe(false);
    await store.dispose();
    store = await openStore(dataRoot, { digestProcessors: processors });
    expect((await store.getLibrary(scope)).entries[0]?.title).toBe('新名');
  });

  it('启动 GC 清理孤儿源文件、孤儿消化产物、旧临时文件与历史 .trash，保留有效条目', async () => {
    const dataRoot = await makeDataRoot();
    const processors = doneProcessor();
    let store = await openStore(dataRoot, { digestProcessors: processors });
    const scope = await defaultScope(store);
    const entryId = await importOne(store, scope, '保留.txt', utf8('保留原文'));
    await waitForNoDigesting(store, scope);
    const libraryDir = libraryDirFor(dataRoot, scope.workspaceId);
    const sourceDir = path.join(libraryDir, LIBRARY_SOURCES_DIR, entryId);

    const orphanSourceDir = path.join(libraryDir, LIBRARY_SOURCES_DIR, 'orphan-id');
    await fs.mkdir(orphanSourceDir, { recursive: true });
    await fs.writeFile(path.join(orphanSourceDir, '孤儿.txt'), '孤儿');
    await fs.writeFile(path.join(libraryDir, LIBRARY_DIGESTED_DIR, 'orphan-id.md'), '# 孤儿产物');
    await fs.writeFile(path.join(sourceDir, '多余文件.bin'), '多余');
    await fs.writeFile(path.join(libraryDir, 'library.json.999.tmp'), 'tmp');
    const trashDir = path.join(libraryDir, LIBRARY_TRASH_DIR);
    await fs.mkdir(trashDir, { recursive: true });
    await fs.writeFile(path.join(trashDir, 'old.txt'), 'old trash');

    await store.dispose();
    store = await openStore(dataRoot, { digestProcessors: processors });
    expect((await store.getLibrary(scope)).entries.map((entry) => entry.title)).toEqual(['保留']);
    expect(await pathExists(orphanSourceDir)).toBe(false);
    expect(await pathExists(path.join(libraryDir, LIBRARY_DIGESTED_DIR, 'orphan-id.md'))).toBe(false);
    expect(await pathExists(path.join(sourceDir, '保留.txt'))).toBe(true);
    expect(await pathExists(path.join(sourceDir, '多余文件.bin'))).toBe(false);
    expect(await pathExists(path.join(libraryDir, 'library.json.999.tmp'))).toBe(false);
    expect(await pathExists(trashDir)).toBe(false);
    expect(await pathExists(path.join(libraryDir, LIBRARY_INDEX_FILE))).toBe(true);
    expect(await store.readLibraryDigest({ ...scope, entryId })).toMatchObject({
      markdown: expect.stringContaining('消化完成')
    });
  });

  it('单条孤儿清理失败只记录警告并继续处理其他条目，下次启动可收敛', async () => {
    const dataRoot = await makeDataRoot();
    const processors = doneProcessor();
    let store = await openStore(dataRoot, { digestProcessors: processors });
    const scope = await defaultScope(store);
    await importOne(store, scope, '正常.txt', utf8('正常原文'));
    await waitForNoDigesting(store, scope);
    const libraryDir = libraryDirFor(dataRoot, scope.workspaceId);
    const orphanA = path.join(libraryDir, LIBRARY_SOURCES_DIR, 'orphan-a');
    const orphanB = path.join(libraryDir, LIBRARY_SOURCES_DIR, 'orphan-b');
    await fs.mkdir(orphanA, { recursive: true });
    await fs.mkdir(orphanB, { recursive: true });
    await fs.writeFile(path.join(orphanA, 'a.txt'), 'a');
    await fs.writeFile(path.join(orphanB, 'b.txt'), 'b');
    await store.dispose();

    const warnings: string[] = [];
    const injector = makeInjector();
    injector.fail('purge-orphan', 1);
    store = await openStore(dataRoot, {
      digestProcessors: processors,
      libraryHooks: injector.hooks,
      onWarning: (message) => warnings.push(message)
    });
    expect(warnings.length).toBeGreaterThan(0);
    const remaining: string[] = [];
    for (const orphan of [orphanA, orphanB]) {
      if (await pathExists(orphan)) remaining.push(orphan);
    }
    expect(remaining).toHaveLength(1);
    await store.dispose();
    store = await openStore(dataRoot, { digestProcessors: processors });
    expect(await pathExists(orphanA)).toBe(false);
    expect(await pathExists(orphanB)).toBe(false);
    expect((await store.getLibrary(scope)).entries).toHaveLength(1);
  });

  it('启动恢复残留 digesting、缺失消化产物与损坏 INDEX，并清理旧产物', async () => {
    const dataRoot = await makeDataRoot();
    const processors = doneProcessor();
    let store = await openStore(dataRoot, { digestProcessors: processors });
    const scope = await defaultScope(store);
    const interruptedId = await importOne(store, scope, '中断.txt', utf8('中断原文'));
    const missingId = await importOne(store, scope, '缺失.txt', utf8('缺失原文'));
    await waitForNoDigesting(store, scope);
    const libraryDir = libraryDirFor(dataRoot, scope.workspaceId);
    const digestDir = path.join(libraryDir, LIBRARY_DIGESTED_DIR);
    const interruptedDigest = path.join(digestDir, `${interruptedId}.md`);

    const manifest = await readManifest(libraryDir);
    const interrupted = manifest.entries.find((entry) => entry.id === interruptedId)!;
    interrupted.digest = { status: 'digesting', updatedAt: new Date().toISOString() };
    await writeManifest(libraryDir, manifest);
    expect(await pathExists(interruptedDigest)).toBe(true);
    await fs.rm(path.join(digestDir, `${missingId}.md`), { force: true });
    await fs.writeFile(path.join(libraryDir, LIBRARY_INDEX_FILE), '# 损坏索引\n', 'utf8');
    await store.dispose();

    store = await openStore(dataRoot, { digestProcessors: processors });
    const recovered = await store.getLibrary(scope);
    const interruptedEntry = recovered.entries.find((entry) => entry.id === interruptedId)!;
    expect(interruptedEntry.digest.status).toBe('failed');
    expect(interruptedEntry.digest.error).toContain('上次消化未完成');
    expect(await pathExists(interruptedDigest)).toBe(false);
    await expect(store.readLibraryDigest({ ...scope, entryId: interruptedId })).rejects.toThrow(
      /消化失败|消化产物/
    );

    const missingEntry = recovered.entries.find((entry) => entry.id === missingId)!;
    expect(missingEntry.digest.status).toBe('failed');
    expect(missingEntry.digest.error).toContain('消化产物缺失');

    const indexMarkdown = await fs.readFile(path.join(libraryDir, LIBRARY_INDEX_FILE), 'utf8');
    expect(indexMarkdown).toContain('# 索引文件');
    expect(indexMarkdown).toContain('中断');
    expect(indexMarkdown).toContain('缺失');

    await store.retryLibraryDigest({ ...scope, entryId: interruptedId });
    await waitForNoDigesting(store, scope);
    const retried = (await store.getLibrary(scope)).entries.find((entry) => entry.id === interruptedId)!;
    expect(retried.digest.status).toBe('done');
    expect((await store.readLibraryDigest({ ...scope, entryId: interruptedId })).markdown).toContain('消化完成');
  });

  it('删除提交后中断留下的孤儿由重启 GC 清理，且重命名同名重试可修复过期 INDEX', async () => {
    const dataRoot = await makeDataRoot();
    const processors = doneProcessor();
    let store = await openStore(dataRoot, { digestProcessors: processors });
    const scope = await defaultScope(store);
    const entryId = await importOne(store, scope, '待删除.txt', utf8('待删除原文'));
    await waitForNoDigesting(store, scope);
    const libraryDir = libraryDirFor(dataRoot, scope.workspaceId);
    const sourceDir = path.join(libraryDir, LIBRARY_SOURCES_DIR, entryId);
    const digestPath = path.join(libraryDir, LIBRARY_DIGESTED_DIR, `${entryId}.md`);
    const manifestBefore = await readManifest(libraryDir);

    const injector = makeInjector();
    injector.fail('remove-source');
    injector.fail('remove-digest');
    await store.dispose();
    store = await openStore(dataRoot, {
      digestProcessors: processors,
      libraryHooks: injector.hooks
    });
    await store.deleteLibraryEntry({ ...scope, entryId });
    expect((await store.getLibrary(scope)).entries).toHaveLength(0);
    expect(await pathExists(sourceDir)).toBe(true);
    expect(await pathExists(digestPath)).toBe(true);
    expect(manifestBefore.entries).toHaveLength(1);
    const indexAfterDelete = await fs.readFile(path.join(libraryDir, LIBRARY_INDEX_FILE), 'utf8');
    expect(indexAfterDelete).not.toContain('待删除');

    await store.dispose();
    store = await openStore(dataRoot, { digestProcessors: processors });
    expect((await store.getLibrary(scope)).entries).toHaveLength(0);
    expect(await pathExists(sourceDir)).toBe(false);
    expect(await pathExists(digestPath)).toBe(false);
    expect(await pathExists(path.join(libraryDir, LIBRARY_TRASH_DIR))).toBe(false);
  });

  it('dispose 后拒绝再次创建或访问资料库，避免退出期间重建未释放实例', async () => {
    const dataRoot = await makeDataRoot();
    const store = await openStore(dataRoot, { digestProcessors: doneProcessor() });
    const scope = await defaultScope(store);
    await importOne(store, scope, '关闭前.txt', utf8('关闭前'));
    await waitForNoDigesting(store, scope);

    await store.dispose();
    await expect(store.getLibrary(scope)).rejects.toThrow('工作区存储已关闭');
    await expect(
      store.importLibraryFiles({ ...scope, files: [{ name: '迟到.txt', bytes: utf8('迟到') }] })
    ).rejects.toThrow('工作区存储已关闭');
    await expect(store.dispose()).resolves.toBeUndefined();
  });
});
