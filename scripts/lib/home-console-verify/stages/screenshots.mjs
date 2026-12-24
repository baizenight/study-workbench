// 主题与截图阶段：在亮/暗主题下截取主页真机截图并恢复暗色主题。
import {
  captureEvidenceScreenshot,
  clickNavLink,
  ensureTheme
} from '../../preset-verify/ui.mjs';
import { runStep, waitHome } from '../context.mjs';

export async function runScreenshotChecks(ctx) {
  await runStep(ctx, '在亮/暗主题下截取 1512×982 主页真机截图', async () => {
    const client = ctx.session.client;
    await clickNavLink(ctx, client, ctx.session.assertAlive, '主页');
    await waitHome(ctx, ctx.session);
    await ensureTheme(ctx, client, ctx.session.assertAlive, 'dark', '主页暗色');
    await captureEvidenceScreenshot(ctx, client, {
      name: 'home-console-dark',
      view: '主页暗色',
      theme: 'dark',
      fileName: `home-console-dark-${ctx.options.width}x${ctx.options.height}.png`
    });
    await ensureTheme(ctx, client, ctx.session.assertAlive, 'light', '主页亮色');
    await captureEvidenceScreenshot(ctx, client, {
      name: 'home-console-light',
      view: '主页亮色',
      theme: 'light',
      fileName: `home-console-light-${ctx.options.width}x${ctx.options.height}.png`
    });
    await ensureTheme(ctx, client, ctx.session.assertAlive, 'dark', '主页暗色恢复');
  });
}
