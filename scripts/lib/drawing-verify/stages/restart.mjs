// 重启持久化阶段：关闭后复用数据目录重启、重开产物面板渲染与重启网络边界。
import { assert, sleep } from '../../electron-harness.mjs';
import { navigateToWorkspace } from '../../chat-markdown-verify/browser.mjs';
import { isExternalUrl } from '../../chat-markdown-verify/helpers.mjs';
import {
  openArtifactPanel,
  openWorkspace,
  readArtifacts,
  readPerformanceResources,
  selectFunctionArtifact,
  setTheme,
  waitForFunctionPreview,
  waitForPanelReady
} from '../browser.mjs';
import { captureEvidenceScreenshot } from '../capture.mjs';
import { closeSession, launchSession } from '../session.mjs';

export async function closeSecondSessionStage(ctx) {
  await ctx.check('关闭 Electron 后复用同一数据目录重启', async () => {
    assert(ctx.session2, '绘图渲染实例不存在');
    await closeSession(ctx, ctx.session2);
    ctx.session2 = null;
  });
}

export async function launchRestartStage(ctx) {
  const { options } = ctx;
  await ctx.check('重启后产物仍存在且可重新打开渲染（暗色截图）', async () => {
    ctx.session3 = await launchSession(ctx, '重启验证启动', ctx.monitor3);
    const session = ctx.session3;
    await navigateToWorkspace(session.client, options.timeoutMs);
    await openWorkspace(session.client, session.assertAlive, options);
    const snapshot = await readArtifacts(
      session.client,
      ctx.evidence.fixtures.workspaceId,
      options
    );
    ctx.evidence.artifacts.afterRestart = snapshot.artifacts;
    assert(snapshot.artifacts.length === 4, `重启后产物数量不符：${snapshot.artifacts.length}`);
    await setTheme(session.client, 'dark', options);
    await openArtifactPanel(session.client, options);
    await waitForPanelReady(
      session.client,
      session.assertAlive,
      options,
      '重启后产物面板列出 4 个产物'
    );
    const selected = await selectFunctionArtifact(session.client, options);
    assert(selected, '重启后产物列表缺少函数图产物');
    await waitForFunctionPreview(
      session.client,
      session.assertAlive,
      options,
      '重启后函数图产物重新渲染完成'
    );
    await sleep(300);
    return captureEvidenceScreenshot(
      ctx,
      session.client,
      `drawing-artifact-restart-dark-${options.width}x${options.height}.png`,
      {
        theme: 'dark',
        kind: 'artifact-restart',
        preview: 'function'
      }
    );
  });
}

export async function verifyRestartNetworkStage(ctx) {
  await ctx.check('重启后渲染无外部网络请求', async () => {
    const session = ctx.session3;
    assert(session, '重启验证实例不存在');
    const externalPerf = await readPerformanceResources(session.client, ctx.options);
    const monitor = ctx.monitor3;
    assert(monitor.externalRequests.length === 0, '重启后出现外部网络请求');
    assert(
      (Array.isArray(externalPerf) ? externalPerf : []).every((url) => !isExternalUrl(url)),
      '重启后运行时资源包含外部 URL'
    );
    ctx.evidence.restartNetwork = {
      requestCount: monitor.requests.length,
      externalRequests: 0
    };
    return ctx.evidence.restartNetwork;
  });
}

export async function closeRestartSession(ctx) {
  await closeSession(ctx, ctx.session3);
  ctx.session3 = null;
}
