// Electron 会话生命周期：启动、连接 CDP、应用视口与关闭清理。
import { sleep } from '../electron-harness.mjs';
import {
  applyViewport,
  cleanupRuntime,
  connectPageSession,
  createAliveChecker,
  spawnElectronInstance,
  waitForPageReady
} from '../digest-verify/runtime.mjs';

export async function launchSession(ctx, label, monitor) {
  const { options, root, log, evidence } = ctx;
  const state = {
    child: null,
    client: null,
    tempRoot: null,
    dataRoot: null,
    profileDir: null,
    cleanupPromise: null
  };
  ctx.states.push(state);
  const launchResult = await spawnElectronInstance({
    root,
    dataRoot: ctx.dataRoot,
    profileDir: ctx.profileDir,
    log,
    state
  });
  const assertAlive = createAliveChecker({
    launchState: launchResult.launchState,
    getClient: () => state.client
  });
  const { client } = await connectPageSession({
    port: launchResult.port,
    timeoutMs: options.timeoutMs,
    assertAlive,
    state,
    monitor,
    log
  });
  await waitForPageReady(client, { timeoutMs: options.timeoutMs, beforePoll: assertAlive });
  const viewport = await applyViewport(client, {
    width: options.width,
    height: options.height,
    timeoutMs: options.timeoutMs
  });
  evidence.viewport.devicePixelRatio =
    Math.round((Number(viewport?.devicePixelRatio) || 1) * 100) / 100;
  log(`[verify] ${label} 启动完成`);
  return { state, client, assertAlive };
}

export async function closeSession(ctx, session) {
  if (!session) return;
  // 共享 tempRoot 统一在 finally 清理，单个 Electron 实例退出只关闭进程。
  session.state.tempRoot = null;
  const cleanupErrors = await cleanupRuntime(session.state, { log: ctx.log });
  if (Array.isArray(cleanupErrors) && cleanupErrors.length > 0) {
    throw new Error(`Electron 清理异常：${JSON.stringify(cleanupErrors)}`);
  }
  await sleep(350);
}
