// 置顶预设阶段：点击置顶预设进入备考工作区并选中预设（新建/复用），快速开始沿用最近使用的预设。
import { assert } from '../../electron-harness.mjs';
import { clickNavLink, ev } from '../../preset-verify/ui.mjs';
import { clickAndAssert, runStep, waitExpression, waitHome } from '../context.mjs';
import { clickSelectorExpression, openPresetExpression } from '../expressions.mjs';

export async function runPresetsChecks(ctx) {
  await runStep(ctx, '点击置顶预设按规则进入备考工作区并选中预设（新建/复用），快速开始沿用最近使用的预设', async () => {
    const client = ctx.session.client;
    await clickAndAssert(ctx, ctx.session, openPresetExpression('数学'), '点击数学预设');
    await waitExpression(
      ctx,
      ctx.session,
      `window.location.hash === '#/workspace' && String(document.querySelector('h1')?.textContent || '').trim() === '默认工作区'`,
      '进入默认工作区'
    );
    await waitExpression(
      ctx,
      ctx.session,
      `document.querySelector('select[aria-label="预设选择"]')?.value === 'builtin-math'`,
      '数学预设已选中'
    );
    const math = await ev(
      client,
      String.raw`(async () => {
        const snapshot = await window.workbench.getSnapshot();
        const workspaceId = snapshot.settings.selectedWorkspaceByMode.exam;
        const chat = await window.workbench.getChatSnapshot({ mode: 'exam', workspaceId });
        return {
          activeMode: snapshot.settings.activeMode,
          workspaceId,
          workspaceName: snapshot.workspaces.find((item) => item.id === workspaceId)?.name || null,
          threadTitle: String(document.querySelector('.chat-thread-title')?.textContent || '').trim(),
          presetValue: document.querySelector('select[aria-label="预设选择"]')?.value || null,
          chat
        };
      })()`,
      ctx.options.timeoutMs,
      true
    );
    ctx.evidence.presets.math = math;
    assert(math.activeMode === 'exam', `应切回备考模式：${math.activeMode}`);
    assert(math.workspaceName === '默认工作区', `应进入默认工作区：${math.workspaceName}`);
    assert(math.chat.threads.length === 1 && math.chat.threads[0].presetId === 'builtin-math', `数学对话未新建为数学预设：${JSON.stringify(math.chat)}`);
    assert(math.chat.activeThreadId === math.chat.threads[0].id, '数学对话应为当前线程');
    const mathThreadId = math.chat.activeThreadId;

    await clickNavLink(ctx, client, ctx.session.assertAlive, '主页');
    await waitHome(ctx, ctx.session);
    await clickAndAssert(ctx, ctx.session, openPresetExpression('数学'), '再次点击数学预设');
    await waitExpression(
      ctx,
      ctx.session,
      `window.location.hash === '#/workspace' && document.querySelector('select[aria-label="预设选择"]')?.value === 'builtin-math'`,
      '复用数学对话'
    );
    const reentered = await ev(
      client,
      String.raw`(async () => {
        const snapshot = await window.workbench.getSnapshot();
        const workspaceId = snapshot.settings.selectedWorkspaceByMode.exam;
        return window.workbench.getChatSnapshot({ mode: 'exam', workspaceId });
      })()`,
      ctx.options.timeoutMs,
      true
    );
    assert(reentered.threads.length === 1 && reentered.activeThreadId === mathThreadId, `再次进入数学应复用原对话：${JSON.stringify(reentered)}`);

    await clickNavLink(ctx, client, ctx.session.assertAlive, '主页');
    await waitHome(ctx, ctx.session);
    await clickAndAssert(ctx, ctx.session, openPresetExpression('语言'), '点击语言预设');
    await waitExpression(
      ctx,
      ctx.session,
      `window.location.hash === '#/workspace' && document.querySelector('select[aria-label="预设选择"]')?.value === 'builtin-language'`,
      '语言预设已选中'
    );
    const language = await ev(
      client,
      String.raw`(async () => {
        const snapshot = await window.workbench.getSnapshot();
        const workspaceId = snapshot.settings.selectedWorkspaceByMode.exam;
        const chat = await window.workbench.getChatSnapshot({ mode: 'exam', workspaceId });
        return { workspaceId, chat };
      })()`,
      ctx.options.timeoutMs,
      true
    );
    ctx.evidence.presets.language = language;
    assert(language.chat.threads.length === 2, `语言预设应新建第二条对话：${language.chat.threads.length}`);
    const languageThreadId = language.chat.activeThreadId;
    assert(language.chat.threads.find((thread) => thread.id === languageThreadId)?.presetId === 'builtin-language', '语言线程未绑定语言预设');

    await clickNavLink(ctx, client, ctx.session.assertAlive, '主页');
    await waitHome(ctx, ctx.session);
    await clickAndAssert(ctx, ctx.session, clickSelectorExpression('.hero-cta'), '点击快速开始');
    await waitExpression(
      ctx,
      ctx.session,
      `window.location.hash === '#/workspace' && document.querySelector('select[aria-label="预设选择"]')?.value === 'builtin-language'`,
      '快速开始选中最近使用的语言预设'
    );
    const quick = await ev(
      client,
      String.raw`(async () => {
        const snapshot = await window.workbench.getSnapshot();
        const workspaceId = snapshot.settings.selectedWorkspaceByMode.exam;
        return window.workbench.getChatSnapshot({ mode: 'exam', workspaceId });
      })()`,
      ctx.options.timeoutMs,
      true
    );
    ctx.evidence.presets.quickStart = { workspaceId: language.workspaceId, chat: quick };
    assert(quick.threads.length === 2 && quick.activeThreadId === languageThreadId, `快速开始应复用最近使用的语言线程：${JSON.stringify(quick)}`);
  });
}
