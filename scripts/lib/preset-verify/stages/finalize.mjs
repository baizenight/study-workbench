// 收尾阶段：清理 Electron/模拟服务/临时目录、无外部网络与诊断校验、汇总并写出 evidence JSON。
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { assert, errorMessage, removeDirectory } from '../../electron-harness.mjs';
import { cleanupRuntime } from '../../digest-verify/runtime.mjs';
import { isExternalUrl, uniqueSorted } from '../../chat-markdown-verify/helpers.mjs';
import { nowIso } from '../context.mjs';

export async function runFinalizeChecks(ctx) {
  const { log, options, runner } = ctx;

  await runner.check('清理隔离 Electron 进程、本地模拟服务与临时目录', async () => {
    const cleanupErrors = [];
    const cleanup2 = await cleanupRuntime(ctx.state2, { log });
    for (const item of cleanup2) cleanupErrors.push({ stage: `state2:${item.stage}`, message: item.message });
    const cleanup1 = await cleanupRuntime(ctx.state1, { log });
    for (const item of cleanup1) cleanupErrors.push({ stage: `state1:${item.stage}`, message: item.message });
    if (ctx.server) {
      ctx.serverRequests = ctx.server.requests.slice();
      try {
        await ctx.server.close();
      } catch (error) {
        cleanupErrors.push({ stage: 'mock-server', message: errorMessage(error) });
      }
      ctx.server = null;
    }
    let tempRemoved = false;
    if (!options.keepData && ctx.tempRoot) {
      try {
        await removeDirectory(ctx.tempRoot);
        tempRemoved = true;
        ctx.tempRemoved = true;
      } catch (error) {
        cleanupErrors.push({ stage: 'remove-temp', message: errorMessage(error) });
      }
    }
    ctx.evidence.cleanup = {
      keptData: options.keepData,
      tempRemoved,
      state2Cleaned: true,
      state1Cleaned: true,
      mockServerClosed: true,
      errors: cleanupErrors
    };
    assert(cleanupErrors.length === 0, `清理出现错误：${JSON.stringify(cleanupErrors)}`);
  });

  await runner.check('无外部网络请求、无页面异常/控制台错误/日志错误/弹窗，诊断干净', async () => {
    const requests = ctx.monitor.requests;
    const external = uniqueSorted([...ctx.monitor.externalRequests, ...requests.filter(isExternalUrl)]);
    assert(external.length === 0, `出现外部网络请求：${external.join(', ')}`);
    assert(ctx.monitor.exceptions.length === 0, `页面异常：${JSON.stringify(ctx.monitor.exceptions)}`);
    assert(ctx.monitor.consoleErrors.length === 0, `控制台错误：${JSON.stringify(ctx.monitor.consoleErrors)}`);
    assert(ctx.monitor.logErrors.length === 0, `日志错误：${JSON.stringify(ctx.monitor.logErrors)}`);
    assert(ctx.monitor.dialogs.length === 0, `出现弹窗：${JSON.stringify(ctx.monitor.dialogs)}`);
    assert(ctx.errors.length === 0, `流程存在未预期异常：${JSON.stringify(ctx.errors)}`);
    const mockRequests = (ctx.serverRequests.length > 0 ? ctx.serverRequests : ctx.server?.requests ?? []).map(
      (request) => {
        const systemMessage = request.messages.find((message) => message.role === 'system')?.content ?? '';
        return {
          index: request.index,
          path: request.path,
          model: request.model,
          stream: request.stream,
          messageCount: request.messageCount,
          roles: request.messages.map((message) => message.role),
          authorizationPresent: request.authorizationPresent,
          systemPromptLength: systemMessage.length,
          systemHasPresetSection: systemMessage.includes('当前预设：'),
          systemHasMathPreset: systemMessage.includes('当前预设：数学')
        };
      }
    );
    ctx.evidence.network = {
      requestCount: requests.length,
      requests: uniqueSorted(requests),
      externalRequests: external,
      mockModelRequestCount: mockRequests.length,
      mockRequests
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

export async function fallbackCleanup(ctx) {
  const { log, options } = ctx;
  try {
    const cleanup2 = await cleanupRuntime(ctx.state2, { log });
    for (const item of cleanup2) ctx.errors.push({ stage: `state2:${item.stage}`, message: item.message });
    const cleanup1 = await cleanupRuntime(ctx.state1, { log });
    for (const item of cleanup1) ctx.errors.push({ stage: `state1:${item.stage}`, message: item.message });
  } catch (error) {
    ctx.errors.push({ stage: 'cleanup-runtime', message: errorMessage(error) });
  }
  if (ctx.server) {
    ctx.serverRequests = ctx.server.requests.slice();
    try {
      await ctx.server.close();
    } catch {
      // 已在检查或此处尽力关闭
    }
    ctx.server = null;
  }
  if (!options.keepData && ctx.tempRoot && !ctx.tempRemoved) {
    try {
      await removeDirectory(ctx.tempRoot);
      ctx.tempRemoved = true;
    } catch (error) {
      ctx.errors.push({ stage: 'remove-temp', message: errorMessage(error) });
    }
  }
  if (!ctx.evidence.cleanup) {
    ctx.evidence.cleanup = {
      keptData: options.keepData,
      tempRemoved: ctx.tempRemoved,
      state2Cleaned: true,
      state1Cleaned: true,
      mockServerClosed: true,
      errors: []
    };
  }
}

export async function finalizeEvidence(ctx, startedAt) {
  const evidence = ctx.evidence;
  evidence.durationMs = Date.now() - startedAt;
  evidence.generatedAt = nowIso();
  const externalRequests = uniqueSorted([
    ...ctx.monitor.externalRequests,
    ...ctx.monitor.requests.filter(isExternalUrl)
  ]);
  evidence.network.requestCount = ctx.monitor.requests.length;
  evidence.network.requests = uniqueSorted(ctx.monitor.requests);
  evidence.network.externalRequests = externalRequests;
  if (!evidence.network.mockRequests || evidence.network.mockRequests.length === 0) {
    evidence.network.mockModelRequestCount = ctx.serverRequests.length;
  }
  evidence.diagnostics = {
    exceptions: ctx.monitor.exceptions.slice(),
    consoleErrors: ctx.monitor.consoleErrors.slice(),
    logErrors: ctx.monitor.logErrors.slice(),
    dialogs: ctx.monitor.dialogs.slice(),
    errors: ctx.errors.slice()
  };
  evidence.bugs = ctx.bugs.slice();
  evidence.checks = ctx.runner.checks.map((check) =>
    check.ok
      ? { name: check.name, ok: true }
      : { name: check.name, ok: false, error: check.error ?? '未知错误' }
  );
  evidence.ok =
    evidence.checks.length > 0 &&
    evidence.checks.every((check) => check.ok) &&
    evidence.diagnostics.errors.length === 0 &&
    evidence.diagnostics.exceptions.length === 0 &&
    evidence.diagnostics.consoleErrors.length === 0 &&
    evidence.diagnostics.logErrors.length === 0 &&
    evidence.diagnostics.dialogs.length === 0 &&
    evidence.network.externalRequests.length === 0 &&
    evidence.bugs.length === 0;
  await mkdir(path.dirname(ctx.evidencePath), { recursive: true });
  await writeFile(ctx.evidencePath, `${JSON.stringify(evidence, null, 2)}\n`, 'utf8');
  return { evidence, evidencePath: ctx.evidencePath, outDir: ctx.outDir };
}
