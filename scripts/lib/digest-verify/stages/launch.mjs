// 启动阶段：拉起隔离 Electron、连接 CDP、注入安全探针并校验视口。
import { assert, evaluate } from '../../electron-harness.mjs';
import { PROBE_SCRIPT } from '../probes.mjs';
import {
  applyViewport,
  connectPageSession,
  createAliveChecker,
  spawnElectronInstance,
  waitForPageReady
} from '../runtime.mjs';

export async function launchAndVerifyReadiness(ctx) {
  const { state, options, log } = ctx;
  ctx.setStage('launch');
  const launch = await spawnElectronInstance({
    root: ctx.root,
    dataRoot: state.dataRoot,
    profileDir: state.profileDir,
    log,
    state
  });
  ctx.assertAlive = createAliveChecker({ launchState: launch.launchState, getClient: () => state.client });

  ctx.setStage('cdp');
  const { client } = await connectPageSession({
    port: launch.port,
    timeoutMs: options.timeoutMs,
    assertAlive: ctx.assertAlive,
    state,
    monitor: ctx.monitor,
    log
  });
  ctx.client = client;
  log('[verify] CDP 已连接，已启用 Page / Runtime / Log / Network');

  ctx.setStage('readiness');
  await ctx.runner.check('页面就绪并注入安全探针后重新加载', async () => {
    await waitForPageReady(client, { timeoutMs: options.timeoutMs, beforePoll: ctx.assertAlive });
    await client.send(
      'Page.addScriptToEvaluateOnNewDocument',
      { source: PROBE_SCRIPT },
      { timeoutMs: options.timeoutMs }
    );
    await client.send('Page.reload', {}, { timeoutMs: options.timeoutMs });
    await waitForPageReady(client, { timeoutMs: options.timeoutMs, beforePoll: ctx.assertAlive });
    const hasProbe = await evaluate(
      client,
      'Boolean(window.__digestProbe && Array.isArray(window.__digestProbe.networkCalls))',
      { awaitPromise: false, returnByValue: true, timeoutMs: options.timeoutMs }
    );
    assert(hasProbe === true, '安全探针未在页面脚本前注入（window.__digestProbe 缺失）');
    await applyViewport(client, {
      width: options.width,
      height: options.height,
      timeoutMs: options.timeoutMs
    });
    return { width: options.width, height: options.height };
  });
}
