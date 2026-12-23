import { promises as fs } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  DigestCancelledError,
  DigestResourceLimitError,
  DigestTimeoutError
} from '../../src/main/backend/digest/errors';
import {
  createLocalDigestProcessors
} from '../../src/main/backend/digest/local-processors';
import {
  resolveDigestWorkerPath,
  runDigestWorker
} from '../../src/main/backend/digest/worker/client';
import { createWorkbenchHarness, type WorkbenchHarness } from '../helpers/workbench-harness';
import { createTempDir, removeTempDir } from '../helpers/temp-dir';

const dirs: string[] = [];
const harnesses: WorkbenchHarness[] = [];

async function tempDir(): Promise<string> {
  const dir = await createTempDir('study-workbench-digest-worker-');
  dirs.push(dir);
  return dir;
}

async function writeWorker(dir: string, name: string, source: string): Promise<string> {
  const target = path.join(dir, name);
  await fs.writeFile(target, source, 'utf8');
  return target;
}

function utf8(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

async function waitFor(
  check: () => Promise<boolean> | boolean,
  label: string,
  timeoutMs = 5000
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (await check()) return;
    if (Date.now() > deadline) throw new Error(`等待超时：${label}`);
    await new Promise((resolve) => setTimeout(resolve, 15));
  }
}

afterEach(async () => {
  while (harnesses.length > 0) {
    const harness = harnesses.pop()!;
    await harness.dispose().catch(() => undefined);
  }
  while (dirs.length > 0) {
    const dir = dirs.pop()!;
    await removeTempDir(dir).catch(() => undefined);
  }
});

describe('本地消化 worker 客户端', () => {
  it('默认解析得到全局构建的 worker，显式路径优先', async () => {
    const dir = await tempDir();
    const custom = await writeWorker(dir, 'custom-worker.mjs', 'export {};\n');
    expect(resolveDigestWorkerPath({ workerPath: custom })).toBe(path.resolve(custom));
    const resolved = resolveDigestWorkerPath();
    expect(resolved.endsWith('digest-worker.mjs')).toBe(true);
  });

  it('已取消的 signal 在启动 worker 前立即以真实取消错误拒绝', async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(
      runDigestWorker({
        kind: 'txt',
        title: '笔记',
        fileName: '笔记.txt',
        bytes: utf8('# 标题'),
        signal: controller.signal,
        workerPath: 'missing-worker.mjs'
      })
    ).rejects.toBeInstanceOf(DigestCancelledError);
  });

  it('解析期间不阻塞主进程事件循环，真实 AbortController 取消会终止 worker', async () => {
    const dir = await tempDir();
    const busyWorker = await writeWorker(
      dir,
      'busy.mjs',
      'for (;;) { /* 持续占用 worker 线程 */ }\n'
    );
    const controller = new AbortController();
    let ticks = 0;
    const interval = setInterval(() => {
      ticks += 1;
    }, 10);
    try {
      const startedAt = Date.now();
      const pending = runDigestWorker({
        kind: 'txt',
        title: '大文件',
        fileName: '大文件.txt',
        bytes: utf8('内容'),
        signal: controller.signal,
        timeoutMs: 5000,
        workerPath: busyWorker
      });
      setTimeout(() => controller.abort(), 120);
      await expect(pending).rejects.toMatchObject({
        name: 'DigestCancelledError',
        message: '消化已取消'
      });
      expect(Date.now() - startedAt).toBeLessThan(2000);
      expect(ticks).toBeGreaterThanOrEqual(4);
    } finally {
      clearInterval(interval);
    }
  });

  it('超时会终止卡住的 worker 并返回可读超时错误', async () => {
    const dir = await tempDir();
    const busyWorker = await writeWorker(dir, 'busy.mjs', 'for (;;) {}\n');
    const startedAt = Date.now();
    await expect(
      runDigestWorker({
        kind: 'pdf',
        title: '卡住',
        fileName: '卡住.pdf',
        bytes: utf8('%PDF-1.7'),
        timeoutMs: 80,
        workerPath: busyWorker
      })
    ).rejects.toBeInstanceOf(DigestTimeoutError);
    await expect(
      runDigestWorker({
        kind: 'pdf',
        title: '卡住',
        fileName: '卡住.pdf',
        bytes: utf8('%PDF-1.7'),
        timeoutMs: 80,
        workerPath: busyWorker
      })
    ).rejects.toThrow(/消化超时（超过 80 毫秒）/);
    expect(Date.now() - startedAt).toBeLessThan(3000);
  });

  it('worker 返回失败消息、异常退出与内存不足都映射为可读错误', async () => {
    const dir = await tempDir();
    const failWorker = await writeWorker(
      dir,
      'fail.mjs',
      "import { parentPort } from 'node:worker_threads';\nparentPort.postMessage({ ok: false, errorName: 'Error', message: '解析器失败：文档损坏' });\n"
    );
    await expect(
      runDigestWorker({
        kind: 'pptx',
        title: '损坏',
        fileName: '损坏.pptx',
        bytes: utf8('x'),
        workerPath: failWorker
      })
    ).rejects.toThrow('解析器失败：文档损坏');

    const exitWorker = await writeWorker(dir, 'exit.mjs', 'process.exit(3);\n');
    await expect(
      runDigestWorker({
        kind: 'pptx',
        title: '退出',
        fileName: '退出.pptx',
        bytes: utf8('x'),
        workerPath: exitWorker
      })
    ).rejects.toThrow(/退出码 3/);

    const heapWorker = await writeWorker(
      dir,
      'heap.mjs',
      "throw new Error('Reached heap limit Allocation failed');\n"
    );
    await expect(
      runDigestWorker({
        kind: 'pdf',
        title: '内存',
        fileName: '内存.pdf',
        bytes: utf8('x'),
        workerPath: heapWorker
      })
    ).rejects.toMatchObject({ name: 'DigestResourceLimitError' });
  });

  it('真实资源上限：小堆 worker 分配内存超限时返回资源限制错误', async () => {
    const dir = await tempDir();
    const oomWorker = await writeWorker(
      dir,
      'oom.mjs',
      "const chunks = [];\nfor (;;) chunks.push(new Array(200000).fill('x').join(''));\n"
    );
    await expect(
      runDigestWorker({
        kind: 'pdf',
        title: '超限',
        fileName: '超限.pdf',
        bytes: utf8('x'),
        timeoutMs: 4000,
        resourceLimits: { maxOldGenerationSizeMb: 12, maxYoungGenerationSizeMb: 4, stackSizeMb: 2 },
        workerPath: oomWorker
      })
    ).rejects.toBeInstanceOf(DigestResourceLimitError);
  }, 15_000);
});

describe('真实 worker 与 DigestScheduler 生命周期', () => {
  async function createSlowHarness(
    timeoutMs: number
  ): Promise<{ harness: WorkbenchHarness; scope: { mode: 'exam'; workspaceId: string } }> {
    const dir = await tempDir();
    const slowWorker = await writeWorker(dir, 'slow.mjs', 'for (;;) {}\n');
    const harness = await createWorkbenchHarness(undefined, {
      digestProcessors: createLocalDigestProcessors({ workerPath: slowWorker }),
      digestOptions: { timeoutMs }
    });
    harnesses.push(harness);
    const snapshot = await harness.api.getSnapshot();
    const workspace = snapshot.workspaces.find((item) => item.name === '默认工作区')!;
    return { harness, scope: { mode: 'exam', workspaceId: workspace.id } };
  }

  it('调度器超时生效：卡住的 worker 被终止并记录可读失败原因', async () => {
    const { harness, scope } = await createSlowHarness(120);
    const startedAt = Date.now();
    await harness.api.importLibraryFiles({
      ...scope,
      files: [{ name: '超时.txt', bytes: utf8('慢速内容') }]
    });
    let latest = await harness.api.getLibrary(scope);
    await waitFor(async () => {
      latest = await harness.api.getLibrary(scope);
      return latest.entries[0]?.digest.status === 'failed';
    }, '超时失败落盘');
    expect(Date.now() - startedAt).toBeLessThan(3000);
    expect(latest.entries[0]?.digest.error).toMatch(/消化超时/);
  });

  it('删除消化中的条目会取消在途 worker，且不产生残留消化产物', async () => {
    const { harness, scope } = await createSlowHarness(30_000);
    const imported = await harness.api.importLibraryFiles({
      ...scope,
      files: [{ name: '删除中.txt', bytes: utf8('待删除内容') }]
    });
    const entryId = imported.importedIds[0]!;
    expect((await harness.api.getLibrary(scope)).entries[0]?.digest.status).toBe('digesting');
    const startedAt = Date.now();
    const afterDelete = await harness.api.deleteLibraryEntry({ ...scope, entryId });
    expect(Date.now() - startedAt).toBeLessThan(3000);
    expect(afterDelete.entries).toEqual([]);
    const snapshot = await harness.api.getLibrary(scope);
    expect(snapshot.entries).toEqual([]);
  });

  it('dispose 会终止在途 worker 并等待调度器收尾', async () => {
    const dir = await tempDir();
    const slowWorker = await writeWorker(dir, 'slow.mjs', 'for (;;) {}\n');
    const harness = await createWorkbenchHarness(undefined, {
      digestProcessors: createLocalDigestProcessors({ workerPath: slowWorker }),
      digestOptions: { timeoutMs: 30_000 }
    });
    const snapshot = await harness.api.getSnapshot();
    const workspace = snapshot.workspaces.find((item) => item.name === '默认工作区')!;
    await harness.api.importLibraryFiles({
      mode: 'exam',
      workspaceId: workspace.id,
      files: [{ name: '退出中.txt', bytes: utf8('退出内容') }]
    });
    expect((await harness.api.getLibrary({
      mode: 'exam',
      workspaceId: workspace.id
    })).entries[0]?.digest.status).toBe('digesting');
    const startedAt = Date.now();
    await harness.dispose();
    expect(Date.now() - startedAt).toBeLessThan(3000);
  });
});
