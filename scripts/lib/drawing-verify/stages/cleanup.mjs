// 收尾阶段：清理残留 Electron 进程、临时目录并写出证据文件。
import { mkdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { removeDirectory } from '../../electron-harness.mjs';
import { cleanupRuntime } from '../../digest-verify/runtime.mjs';
import { toRepoRelativePosixPath } from '../../chat-markdown-verify/helpers.mjs';

export async function finalizeVerificationResources(ctx) {
  const { log, options, evidence, evidencePath, root } = ctx;
  for (const state of ctx.states) {
    if (state.child && !state.exited) {
      try {
        await cleanupRuntime(state, { log });
      } catch {
        // 清理错误不覆盖主错误
      }
    }
  }
  if (ctx.tempRoot && !options.keepData) {
    await removeDirectory(ctx.tempRoot).catch(async () => {
      await rm(ctx.tempRoot, { recursive: true, force: true }).catch(() => undefined);
    });
  } else if (ctx.tempRoot) {
    evidence.tempRoot = ctx.tempRoot;
  }
  await mkdir(path.dirname(evidencePath), { recursive: true });
  await writeFile(evidencePath, `${JSON.stringify(evidence, null, 2)}\n`, 'utf8');
  log(`[verify] 证据已写入：${toRepoRelativePosixPath(root, evidencePath)}`);
}
