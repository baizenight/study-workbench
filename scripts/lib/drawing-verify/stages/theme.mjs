// 暗/亮主题阶段：切换主题、重载并等待绘图就绪、截图与记录主题 DOM 证据。
import { assert, sleep } from '../../electron-harness.mjs';
import {
  describeDrawings,
  openWorkspace,
  reloadForTheme,
  scrollMessagesTop,
  setTheme,
  waitForThemeDataset,
  waitTwoAnimationFrames
} from '../browser.mjs';
import { captureEvidenceScreenshot } from '../capture.mjs';
import { THEMES } from '../fixture.mjs';

async function runTheme(ctx, theme) {
  const { options } = ctx;
  await ctx.check(`切换 ${theme} 主题并截取对话绘图 ${options.width}x${options.height} 截图`, async () => {
    const session = ctx.session2;
    assert(session, '绘图渲染实例不存在');
    const snapshot = await setTheme(session.client, theme, options);
    assert(snapshot?.settings?.theme === theme, `setTheme 未生效：${theme}`);
    await reloadForTheme(session.client, session.assertAlive, options);
    await openWorkspace(session.client, session.assertAlive, options);
    await waitForThemeDataset(
      session.client,
      theme,
      session.assertAlive,
      options,
      `dataset.theme=${theme}`
    );
    await scrollMessagesTop(session.client, options);
    await waitTwoAnimationFrames(session.client, options);
    await sleep(250);
    const dom = await describeDrawings(session.client, options);
    ctx.evidence.drawingDom[theme] = dom;
    assert(
      dom.views.every((view) => view && view.present),
      `${theme} 主题下四类绘图未同时渲染`
    );
    return captureEvidenceScreenshot(
      ctx,
      session.client,
      `drawing-${theme}-${options.width}x${options.height}.png`,
      {
        theme,
        kind: 'chat-drawings'
      }
    );
  });
}

export async function runThemeStage(ctx) {
  for (const theme of THEMES) {
    await runTheme(ctx, theme);
  }
}
