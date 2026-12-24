import { access, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
// 验证脚本使用纯 JS ESM（不在 tsconfig 声明范围内），直接导入真实实现做行为测试。
// @ts-expect-error - 无类型声明的验证脚本模块
import { createContext, fallbackCleanup, finalizeEvidence } from '../../scripts/lib/home-console-verify/context.mjs';
// @ts-expect-error - 无类型声明的验证脚本模块
import { runFinalizeChecks } from '../../scripts/lib/home-console-verify/stages/finalize.mjs';

const TEST_PREFIX = 'study-workbench-11-cleanup-test-';
const cleanupRoots: string[] = [];

async function makeIsolatedTree(): Promise<{ root: string; tempRoot: string }> {
  const root = await mkdtemp(path.join(os.tmpdir(), TEST_PREFIX));
  cleanupRoots.push(root);
  const tempRoot = path.join(root, 'isolated');
  await mkdir(path.join(tempRoot, 'data'), { recursive: true });
  await mkdir(path.join(tempRoot, 'profile'), { recursive: true });
  await writeFile(path.join(tempRoot, 'data', 'settings.json'), '{}', 'utf8');
  await writeFile(path.join(tempRoot, 'profile', 'Preferences'), '{}', 'utf8');
  return { root, tempRoot };
}

function createTestContext(root: string, tempRoot: string | null, keepData = false) {
  const ctx = createContext(
    {
      width: 1512,
      height: 982,
      outDir: null,
      keepData,
      timeoutMs: 5000,
      command: 'test'
    },
    { root, log: () => undefined }
  );
  ctx.tempRoot = tempRoot;
  ctx.dataRoot = tempRoot ? path.join(tempRoot, 'data') : null;
  ctx.profileDir = tempRoot ? path.join(tempRoot, 'profile') : null;
  // 故意模拟旧实现未把 tempRoot 交给 runtime state 的情形，清理逻辑必须先完成交接再真实删除。
  ctx.state.tempRoot = null;
  ctx.state.keepData = keepData;
  return ctx;
}

async function exists(target: string): Promise<boolean> {
  try {
    await access(target);
    return true;
  } catch {
    return false;
  }
}

afterEach(async () => {
  for (const root of cleanupRoots.splice(0)) {
    await rm(root, { recursive: true, force: true }).catch(() => undefined);
  }
});

describe('ticket 11 真机验证脚本：隔离临时目录清理', () => {
  it('收尾检查真实递归删除临时目录，并以 access(ENOENT) 确认后才标记 tempRemoved', async () => {
    const { root, tempRoot } = await makeIsolatedTree();
    const ctx = createTestContext(root, tempRoot);

    await runFinalizeChecks(ctx);

    expect(ctx.evidence.cleanup).toEqual({ keptData: false, tempRemoved: true, errors: [] });
    expect(ctx.tempRemoved).toBe(true);
    expect(await exists(tempRoot)).toBe(false);
    await expect(access(tempRoot)).rejects.toMatchObject({ code: 'ENOENT' });
    expect(ctx.runner.checks.every((check: { ok: boolean }) => check.ok)).toBe(true);
  });

  it('--keep-data 保留隔离目录且不误报 tempRemoved', async () => {
    const { root, tempRoot } = await makeIsolatedTree();
    const ctx = createTestContext(root, tempRoot, true);

    await runFinalizeChecks(ctx);

    expect(ctx.evidence.cleanup).toEqual({ keptData: true, tempRemoved: false, errors: [] });
    expect(ctx.tempRemoved).toBe(false);
    expect(await exists(tempRoot)).toBe(true);
    expect(await exists(path.join(tempRoot, 'data', 'settings.json'))).toBe(true);
  });

  it('清理前目录不存在时必须让清理检查失败、evidence.ok 为 false 并记录 diagnostics.errors', async () => {
    const { root, tempRoot } = await makeIsolatedTree();
    const missingRoot = path.join(tempRoot, 'does-not-exist');
    const ctx = createTestContext(root, missingRoot);

    await expect(runFinalizeChecks(ctx)).rejects.toThrow('清理出现错误');

    const cleanupCheck = ctx.runner.checks.find(
      (check: { name: string }) => check.name === '清理隔离 Electron 进程与临时目录'
    ) as { ok: boolean; error?: string } | undefined;
    expect(cleanupCheck?.ok).toBe(false);
    expect(ctx.evidence.cleanup.tempRemoved).toBe(false);
    expect(ctx.evidence.cleanup.errors.length).toBeGreaterThan(0);
    expect(ctx.errors.length).toBeGreaterThan(0);

    const { evidence } = await finalizeEvidence(ctx, Date.now());
    expect(evidence.ok).toBe(false);
    expect(evidence.diagnostics.errors.length).toBeGreaterThan(0);
    expect(evidence.cleanup.tempRemoved).toBe(false);
  });

  it('失败兜底路径同样真实清理隔离目录并写入 evidence.cleanup', async () => {
    const { root, tempRoot } = await makeIsolatedTree();
    const ctx = createTestContext(root, tempRoot);

    await fallbackCleanup(ctx);

    expect(ctx.evidence.cleanup).toEqual({ keptData: false, tempRemoved: true, errors: [] });
    expect(ctx.tempRemoved).toBe(true);
    expect(await exists(tempRoot)).toBe(false);
  });
});
