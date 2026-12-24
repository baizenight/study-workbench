// 灵感阶段：灵感卡真实展示（无模型配置引导）与每日灵感页一致，标题可跳转，返回后不丢状态。
import { access } from 'node:fs/promises';
import path from 'node:path';
import { assert } from '../../electron-harness.mjs';
import { clickNavLink, ev } from '../../preset-verify/ui.mjs';
import { clickAndAssert, runStep, waitExpression, waitHome } from '../context.mjs';
import { clickSelectorExpression, textOf } from '../expressions.mjs';

export async function runInspirationChecks(ctx) {
  await runStep(ctx, '灵感卡真实展示（无模型配置引导）与每日灵感页一致，标题可跳转，返回后不丢状态', async () => {
    const client = ctx.session.client;
    await clickNavLink(ctx, client, ctx.session.assertAlive, '主页');
    await waitHome(ctx, ctx.session);
    const beforeCard = await ev(
      client,
      `(() => ({ guidance: ${textOf('.inspiration-card .inspiration-guidance')} }))()`,
      ctx.options.timeoutMs
    );
    assert(/尚未配置.*模型/.test(beforeCard.guidance), `进入前灵感卡应显示真实配置引导：${beforeCard.guidance}`);
    await clickAndAssert(ctx, ctx.session, clickSelectorExpression('.inspiration-card .card-title a'), '点击灵感卡标题');
    await waitExpression(
      ctx,
      ctx.session,
      `String(document.querySelector('#page-heading')?.textContent || '').trim() === '每日灵感'`,
      '进入每日灵感页'
    );
    const inspirationPage = await ev(
      client,
      `(() => ({ bodyText: document.body.innerText }))()`,
      ctx.options.timeoutMs
    );
    const pageHasGuidance = /尚未配置.*模型/.test(inspirationPage.bodyText);
    assert(pageHasGuidance, '每日灵感页应显示无模型配置引导');
    let cachedFileCreated = false;
    try {
      await access(path.join(ctx.dataRoot, 'inspiration.json'));
      cachedFileCreated = true;
    } catch {
      cachedFileCreated = false;
    }
    assert(!cachedFileCreated, '无模型配置时不应写入 inspiration.json 缓存');
    ctx.evidence.inspiration = {
      cardGuidance: beforeCard.guidance,
      pageHasGuidance,
      cachedFileCreated
    };
    await clickNavLink(ctx, client, ctx.session.assertAlive, '主页');
    await waitHome(ctx, ctx.session);
    const backCard = await ev(
      client,
      `(() => ({
        guidance: ${textOf('.inspiration-card .inspiration-guidance')},
        todoDone: Boolean(document.querySelector('.todo-card input[aria-label="取消完成待办 背单词"]:checked')),
        statsValue: ${textOf('.stats-card .stats-value')}
      }))()`,
      ctx.options.timeoutMs
    );
    ctx.evidence.inspiration.backCard = backCard;
    assert(/尚未配置.*模型/.test(backCard.guidance), '返回主页灵感卡仍显示真实配置引导');
    assert(backCard.todoDone, '往返后待办完成状态应保持');
    assert(backCard.statsValue !== '0 秒', '往返后统计卡时长应保持');
  });
}
