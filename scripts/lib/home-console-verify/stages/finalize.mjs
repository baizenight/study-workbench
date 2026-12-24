// 收尾检查阶段：清理隔离 Electron 进程与临时目录（真实删除并校验）；校验无外部网络请求与诊断干净。
import { assert } from '../../electron-harness.mjs';
import { isExternalUrl, uniqueSorted } from '../../chat-markdown-verify/helpers.mjs';
import { cleanupIsolatedTemp } from '../cleanup.mjs';
import { runStep } from '../context.mjs';

export async function runFinalizeChecks(ctx) {
  await runStep(ctx, '清理隔离 Electron 进程与临时目录', async () => {
    const result = await cleanupIsolatedTemp(ctx);
    ctx.tempRemoved = result.tempRemoved;
    ctx.evidence.cleanup = result;
    for (const item of result.errors) {
      ctx.errors.push({ stage: `cleanup:${item.stage}`, message: item.message });
    }
    if (result.errors.length > 0) {
      throw new Error(`清理出现错误：${JSON.stringify(result.errors)}`);
    }
    if (!ctx.options.keepData) {
      assert(result.tempRemoved === true, `隔离临时目录未被实际删除：${ctx.tempRoot}`);
    }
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
