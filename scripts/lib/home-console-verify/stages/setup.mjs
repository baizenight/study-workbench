// 启动阶段：校验构建产物，并启动隔离的真实 Electron 窗口进入主页。
import { runBuild, verifyBuildOutputs } from '../../electron-harness.mjs';
import { runStep, startSession, waitHome } from '../context.mjs';

export async function runSetupChecks(ctx) {
  await runStep(
    ctx,
    '校验构建产物存在且可加载（dist/dist-electron；默认不重建源码，--rebuild 可显式重建）',
    async () => {
      if (ctx.options.rebuild) await runBuild(ctx.root, { log: ctx.log });
      await verifyBuildOutputs(ctx.root);
    }
  );

  await runStep(ctx, '启动隔离的真实 Electron 窗口并进入主页', async () => {
    await startSession(ctx);
    await waitHome(ctx, ctx.session);
  });
}
