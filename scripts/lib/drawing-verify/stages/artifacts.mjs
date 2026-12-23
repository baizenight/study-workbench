// 产物与联网边界阶段：按钮保存为产物、产物面板重读渲染、渲染期间零外部请求。
import { assert, sleep } from '../../electron-harness.mjs';
import { isExternalUrl, uniqueSorted } from '../../chat-markdown-verify/helpers.mjs';
import {
  clickSaveButton,
  countSaveButtons,
  openArtifactPanel,
  openWorkspace,
  readArtifacts,
  readPanelDom,
  readPerformanceResources,
  reloadForTheme,
  selectFunctionArtifact,
  setTheme,
  waitForArtifactCount,
  waitForFunctionPreview,
  waitForPanelReady,
  waitForThemeDataset
} from '../browser.mjs';
import { captureEvidenceScreenshot } from '../capture.mjs';

async function saveArtifactsCheck(ctx) {
  const { options } = ctx;
  await ctx.check('通过对话绘图按钮将四类绘图保存为工作区产物文件', async () => {
    const session = ctx.session2;
    assert(session, '绘图渲染实例不存在');
    await setTheme(session.client, 'dark', options);
    await reloadForTheme(session.client, session.assertAlive, options);
    await openWorkspace(session.client, session.assertAlive, options);
    await waitForThemeDataset(
      session.client,
      'dark',
      session.assertAlive,
      options,
      '保存前主题为 dark'
    );
    const totalButtons = await countSaveButtons(session.client, options);
    assert(totalButtons >= 4, `保存按钮数量不足：${totalButtons}`);
    for (let index = 0; index < 4; index += 1) {
      const clicked = await clickSaveButton(session.client, index, options);
      assert(clicked, `第 ${index + 1} 个保存按钮不存在`);
      await waitForArtifactCount(session.client, session.assertAlive, options, {
        index,
        workspaceId: ctx.evidence.fixtures.workspaceId
      });
    }
    const snapshot = await readArtifacts(
      session.client,
      ctx.evidence.fixtures.workspaceId,
      options
    );
    ctx.evidence.artifacts.savedByUi = snapshot.artifacts;
    const kinds = snapshot.artifacts.map((artifact) => artifact.kind).sort();
    assert(
      JSON.stringify(kinds) === JSON.stringify(['function', 'geometry', 'mermaid', 'svg']),
      `保存后的产物类型不符：${kinds.join(', ')}`
    );
    return { artifacts: snapshot.artifacts.map((artifact) => artifact.fileName) };
  });
}

async function openArtifactPanelCheck(ctx) {
  const { options } = ctx;
  await ctx.check('打开产物文件面板并从磁盘重新读取渲染函数图产物', async () => {
    const session = ctx.session2;
    assert(session, '绘图渲染实例不存在');
    await openArtifactPanel(session.client, options);
    await waitForPanelReady(
      session.client,
      session.assertAlive,
      options,
      '产物文件面板列出 4 个产物'
    );
    const selected = await selectFunctionArtifact(session.client, options);
    assert(selected, '产物列表缺少函数图产物');
    await waitForFunctionPreview(
      session.client,
      session.assertAlive,
      options,
      '函数图产物重新渲染完成'
    );
    const panelDom = await readPanelDom(session.client, options);
    ctx.evidence.artifactPanel = panelDom;
    assert(panelDom.open && panelDom.label === '产物文件', '产物面板未打开');
    await sleep(250);
    return captureEvidenceScreenshot(
      ctx,
      session.client,
      `drawing-artifacts-panel-dark-${options.width}x${options.height}.png`,
      {
        theme: 'dark',
        kind: 'artifact-panel',
        preview: panelDom.previewView
      }
    );
  });
}

async function networkBoundaryCheck(ctx) {
  const { options } = ctx;
  await ctx.check('联网边界：渲染与产物预览期间无外部网络请求', async () => {
    const session = ctx.session2;
    const monitor = ctx.monitor2;
    ctx.evidence.network.requests = uniqueSorted(monitor.requests);
    ctx.evidence.network.externalRequests = uniqueSorted(monitor.externalRequests);
    ctx.evidence.network.requestCount = monitor.requests.length;
    ctx.evidence.console = {
      exceptions: monitor.exceptions.slice(0, 20),
      consoleErrors: monitor.consoleErrors.slice(0, 20),
      logErrors: monitor.logErrors.slice(0, 20)
    };
    const externalPerf = await readPerformanceResources(session.client, options);
    ctx.evidence.network.externalResources = uniqueSorted(
      (Array.isArray(externalPerf) ? externalPerf : []).filter(isExternalUrl)
    );
    assert(monitor.requests.length > 0, '未观测到任何资源请求');
    assert(ctx.evidence.network.externalRequests.length === 0, '渲染期间出现外部网络请求');
    assert(ctx.evidence.network.externalResources.length === 0, '运行时资源包含外部 URL');
    assert(monitor.exceptions.length === 0, `渲染期间有异常：${monitor.exceptions.join(' | ')}`);
    return {
      requestCount: monitor.requests.length,
      externalRequests: 0,
      externalResources: 0
    };
  });
}

export async function runArtifactsStage(ctx) {
  await saveArtifactsCheck(ctx);
  await openArtifactPanelCheck(ctx);
  await networkBoundaryCheck(ctx);
}
