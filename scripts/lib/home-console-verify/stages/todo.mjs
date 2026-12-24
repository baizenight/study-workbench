// 待办阶段：待办卡快速添加/勾选与待办页一致，标题可跳转，往返后状态保持与进度准确。
import { assert } from '../../electron-harness.mjs';
import { clickNavLink, ev } from '../../preset-verify/ui.mjs';
import { clickAndAssert, runStep, waitExpression, waitHome } from '../context.mjs';
import {
  clickButtonTextExpression,
  clickSelectorExpression,
  setInputExpression,
  textOf
} from '../expressions.mjs';

export async function runTodoChecks(ctx) {
  await runStep(ctx, '待办卡快速添加/勾选与待办页一致，标题可跳转，往返后状态保持', async () => {
    const client = ctx.session.client;
    await clickAndAssert(
      ctx,
      ctx.session,
      clickSelectorExpression('button[aria-label="快速添加待办"]'),
      '打开待办快速添加'
    );
    const filled = await ev(
      client,
      setInputExpression('.todo-card input[aria-label="快速添加待办内容"]', '背单词'),
      ctx.options.timeoutMs
    );
    assert(filled?.ok === true, `填写待办失败：${JSON.stringify(filled)}`);
    await clickAndAssert(
      ctx,
      ctx.session,
      clickButtonTextExpression('添加', '.todo-card'),
      '提交快速添加待办'
    );
    await waitExpression(
      ctx,
      ctx.session,
      `Boolean(document.querySelector('.todo-card input[aria-label="完成待办 背单词"]'))`,
      '待办卡出现新待办'
    );
    await clickAndAssert(
      ctx,
      ctx.session,
      clickSelectorExpression('.todo-card input[aria-label="完成待办 背单词"]'),
      '勾选待办卡待办'
    );
    await waitExpression(
      ctx,
      ctx.session,
      `Boolean(document.querySelector('.todo-card input[aria-label="取消完成待办 背单词"]:checked'))`,
      '待办卡勾选完成'
    );
    await clickAndAssert(ctx, ctx.session, clickSelectorExpression('.todo-card .todo-card-title a'), '点击待办卡标题');
    await waitExpression(
      ctx,
      ctx.session,
      `String(document.querySelector('#page-heading')?.textContent || '').trim() === '待办'`,
      '进入待办页'
    );
    await waitExpression(
      ctx,
      ctx.session,
      `Boolean(document.querySelector('input[aria-label="取消完成待办 背单词"]:checked'))`,
      '待办页同步已完成状态'
    );
    const pageFilled = await ev(
      client,
      setInputExpression('input[aria-label="新增待办"]', '复习英语'),
      ctx.options.timeoutMs
    );
    assert(pageFilled?.ok === true, `填写待办页新增失败：${JSON.stringify(pageFilled)}`);
    await clickAndAssert(ctx, ctx.session, clickButtonTextExpression('添加'), '待办页添加待办');
    await waitExpression(
      ctx,
      ctx.session,
      `Boolean(document.querySelector('input[aria-label="完成待办 复习英语"]'))`,
      '待办页出现新增待办'
    );
    await clickNavLink(ctx, client, ctx.session.assertAlive, '主页');
    await waitHome(ctx, ctx.session);
    const state = await ev(
      client,
      `(() => ({
        done: Boolean(document.querySelector('.todo-card input[aria-label="取消完成待办 背单词"]:checked')),
        open: Boolean(document.querySelector('.todo-card input[aria-label="完成待办 复习英语"]:not(:checked)')),
        progress: ${textOf('.todo-card .todo-progress')}
      }))()`,
      ctx.options.timeoutMs
    );
    ctx.evidence.todo = state;
    assert(state.done && state.open, `返回主页后待办状态丢失：${JSON.stringify(state)}`);
    assert(state.progress === '1/2 完成', `待办进度不符：${state.progress}`);
  });
}
