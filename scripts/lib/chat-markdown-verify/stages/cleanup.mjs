// Electron 进程、临时目录与信号清理阶段。
import { assert, errorMessage, removeDirectory } from '../../electron-harness.mjs';
import { cleanupRuntime } from '../../digest-verify/runtime.mjs';

export async function runCleanupStage(ctx) {
  ctx.setStage('cleanup');
  ctx.cleanupCheckRan = true;
  await ctx.runner.check('清理 Electron 进程与临时目录', async () => {
    const cleanupErrors = [];
    const errors2 = await cleanupRuntime(ctx.state2, { log: ctx.log }).catch((error) => [
      { stage: 'cleanup-2', message: errorMessage(error) }
    ]);
    if (Array.isArray(errors2)) cleanupErrors.push(...errors2);
    const errors1 = await cleanupRuntime(ctx.state1, { log: ctx.log }).catch((error) => [
      { stage: 'cleanup-1', message: errorMessage(error) }
    ]);
    if (Array.isArray(errors1)) cleanupErrors.push(...errors1);
    ctx.client2 = null;
    if (!ctx.options.keepData && ctx.tempRoot && !ctx.tempRemoved) {
      await removeDirectory(ctx.tempRoot);
      ctx.tempRemoved = true;
      ctx.log(`[verify] 已清理临时目录：${ctx.tempRoot}`);
    } else if (ctx.options.keepData && ctx.tempRoot) {
      ctx.log(`[verify] 保留临时目录：${ctx.tempRoot}`);
    }
    assert(cleanupErrors.length === 0, `清理异常：${JSON.stringify(cleanupErrors)}`);
  });
}

export async function finalizeVerificationResources(ctx) {
  const { errors, log, options } = ctx;
  try {
    const cleanupErrors2 = await cleanupRuntime(ctx.state2, { log });
    if (!ctx.cleanupCheckRan && Array.isArray(cleanupErrors2) && cleanupErrors2.length > 0) {
      errors.push({ stage: 'cleanup-finally-2', message: JSON.stringify(cleanupErrors2) });
    }
  } catch (error) {
    errors.push({ stage: 'cleanup-finally-2', message: errorMessage(error) });
  }
  try {
    const cleanupErrors1 = await cleanupRuntime(ctx.state1, { log });
    if (!ctx.cleanupCheckRan && Array.isArray(cleanupErrors1) && cleanupErrors1.length > 0) {
      errors.push({ stage: 'cleanup-finally-1', message: JSON.stringify(cleanupErrors1) });
    }
  } catch (error) {
    errors.push({ stage: 'cleanup-finally-1', message: errorMessage(error) });
  }
  ctx.client2 = null;
  if (!options.keepData && ctx.tempRoot && !ctx.tempRemoved) {
    try {
      await removeDirectory(ctx.tempRoot);
      ctx.tempRemoved = true;
      log(`[verify] 已清理临时目录：${ctx.tempRoot}`);
    } catch (error) {
      errors.push({ stage: 'cleanup-temp', message: errorMessage(error) });
    }
  } else if (options.keepData && ctx.tempRoot) {
    log(`[verify] 保留临时目录：${ctx.tempRoot}`);
  }
}

export function installSignalHandlers(ctx) {
  let handlingSignal = false;
  const handleSignal = (signal) => {
    if (handlingSignal) return;
    handlingSignal = true;
    ctx.log(`[verify] 收到 ${signal}，正在清理 Electron 与临时目录…`);
    void (async () => {
      try {
        await cleanupRuntime(ctx.state2, { log: ctx.log }).catch(() => {});
        await cleanupRuntime(ctx.state1, { log: ctx.log }).catch(() => {});
        if (!ctx.options.keepData && ctx.tempRoot && !ctx.tempRemoved) {
          await removeDirectory(ctx.tempRoot).catch(() => {});
          ctx.tempRemoved = true;
        }
      } finally {
        process.exit(130);
      }
    })();
  };
  const onSigint = () => handleSignal('SIGINT');
  const onSigterm = () => handleSignal('SIGTERM');
  process.once('SIGINT', onSigint);
  process.once('SIGTERM', onSigterm);
  return () => {
    process.removeListener('SIGINT', onSigint);
    process.removeListener('SIGTERM', onSigterm);
  };
}
