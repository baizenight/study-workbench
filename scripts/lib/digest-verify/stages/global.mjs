// 全局安全与稳定性检查：外部网络请求、页面探针、运行时异常/控制台错误/日志错误。
import { assert } from '../../electron-harness.mjs';
import { readProbeState, readXssMarkers } from '../probes.mjs';

export async function verifyGlobalChecks(ctx) {
  const { monitor, runner } = ctx;

  ctx.setStage('global-network');
  await runner.check('全程无外部网络请求（CDP Network 监控）', async () => {
    const external = [...new Set(monitor.externalRequests)];
    assert(
      external.length === 0,
      `捕获到外部网络请求 ${external.length} 个：${external.slice(0, 5).join('；')}`
    );
    return { requestsObserved: monitor.requests.length };
  });

  ctx.setStage('global-probe');
  await runner.check('页面探针：未调用 fetch/XHR/WebSocket 等网络 API，未执行恶意脚本/弹窗', async () => {
    const probe = await readProbeState(ctx.client, ctx.options.timeoutMs);
    assert(probe, '页面安全探针状态缺失');
    const problems = [];
    if (probe.networkCalls.length > 0) {
      problems.push(
        `网络 API 调用：${probe.networkCalls
          .slice(0, 5)
          .map((call) => `${call.kind}(${call.detail})`)
          .join('；')}`
      );
    }
    if (probe.errors.length > 0) problems.push(`页面未捕获错误：${probe.errors.slice(0, 5).join('；')}`);
    const xssMarkers = await readXssMarkers(ctx.client, ctx.options.timeoutMs);
    if (xssMarkers !== null) problems.push(`恶意载荷执行标记：${JSON.stringify(xssMarkers)}`);
    if (monitor.dialogs.length > 0) problems.push(`触发 JavaScript 弹窗：${monitor.dialogs.join('；')}`);
    if (ctx.securityFindings.length > 0) {
      problems.push(`详情安全发现：${ctx.securityFindings.slice(0, 5).join('；')}`);
    }
    assert(problems.length === 0, problems.join('；'));
    return { probeNetworkCalls: 0, dialogs: 0 };
  });

  ctx.setStage('diagnostics');
  await runner.check('运行时无未处理异常 / 控制台错误 / 日志错误', async () => {
    const problems = [];
    if (monitor.exceptions.length > 0) problems.push(`未捕获异常：${monitor.exceptions.slice(0, 5).join('；')}`);
    if (monitor.consoleErrors.length > 0) problems.push(`控制台错误：${monitor.consoleErrors.slice(0, 5).join('；')}`);
    if (monitor.logErrors.length > 0) problems.push(`日志错误：${monitor.logErrors.slice(0, 5).join('；')}`);
    assert(problems.length === 0, problems.join('；'));
    return true;
  });
}
