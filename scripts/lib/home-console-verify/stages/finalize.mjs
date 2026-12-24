// 收尾检查阶段：清理隔离 Electron 进程与临时目录；校验无外部网络请求与诊断干净。
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { assert } from '../../electron-harness.mjs';
import { cleanupRuntime } from '../../digest-verify/runtime.mjs';
import { isExternalUrl, uniqueSorted } from '../../chat-markdown-verify/helpers.mjs';
import { runStep } from '../context.mjs';

export async function runFinalizeChecks(ctx) {
  await runStep(ctx, '清理隔离 Electron 进程与临时目录', async () => {
    const cleanupErrors = await cleanupRuntime(ctx.state, { log: ctx.log });
    if (ctx.tempRoot && !ctx.options.keepData) {
      try {
        await writeFile(path.join(ctx.tempRoot, '.cleanup-marker'), '');
      } catch {
        // 临时目录可能已被 cleanupRuntime 清理
      }
    }
    ctx.tempRemoved = true;
    ctx.evidence.cleanup = {
      keptData: ctx.options.keepData,
      tempRemoved: !ctx.options.keepData,
      errors: cleanupErrors
    };
    assert(cleanupErrors.length === 0, `清理出现错误：${JSON.stringify(cleanupErrors)}`);
  });

  await runStep(ctx, '无外部网络请求、无页面异常/控制台错误/日志错误/弹窗，诊断干净', async () => {
    const requests = ctx.monitor.requests;
    const external = uniqueSorted([
      ...ctx.monitor.externalRequests,
      ...requests.filter(isExternalUrl)
    ]);
    assert(external.length === 0, `出现外部网络请求：${external.join(', ')}`);
    assert(ctx.monitor.exceptions.length === 0, `页面异常：${JSON.stringify(ctx.monitor.exceptions)}`);
    assert(ctx.monitor.consoleErrors.length === 0, `控制台错误：${JSON.stringify(ctx.monitor.consoleErrors)}`);
    assert(ctx.monitor.logErrors.length === 0, `日志错误：${JSON.stringify(ctx.monitor.logErrors)}`);
    assert(ctx.monitor.dialogs.length === 0, `出现弹窗：${JSON.stringify(ctx.monitor.dialogs)}`);
    ctx.evidence.network = {
      requestCount: requests.length,
      requests: uniqueSorted(requests),
      externalRequests: external
    };
    ctx.evidence.diagnostics = {
      exceptions: ctx.monitor.exceptions.slice(),
      consoleErrors: ctx.monitor.consoleErrors.slice(),
      logErrors: ctx.monitor.logErrors.slice(),
      dialogs: ctx.monitor.dialogs.slice(),
      errors: ctx.errors.slice()
    };
  });
}
