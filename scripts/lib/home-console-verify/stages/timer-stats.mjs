// 计时与统计阶段：计时器卡未选科目禁止开始；选科目/切模式/开始/暂停/继续/结束与计时页一致并可进入统计页。
import { assert, sleep } from '../../electron-harness.mjs';
import { clickNavLink, ev } from '../../preset-verify/ui.mjs';
import { clickAndAssert, runStep, waitExpression, waitHome } from '../context.mjs';
import {
  clickButtonTextExpression,
  clickSelectorExpression,
  setInputExpression,
  textOf
} from '../expressions.mjs';

export async function runTimerStatsChecks(ctx) {
  await runStep(ctx, '计时器卡未选科目禁止开始；选科目/切模式/开始/暂停/继续/结束与计时页一致并可进入统计', async () => {
    const client = ctx.session.client;
    await clickNavLink(ctx, client, ctx.session.assertAlive, '主页');
    await waitHome(ctx, ctx.session);
    await clickAndAssert(ctx, ctx.session, clickSelectorExpression('.timer-card .card-title a'), '点击计时器卡标题');
    await waitExpression(
      ctx,
      ctx.session,
      `String(document.querySelector('#page-heading')?.textContent || '').trim() === '计时'`,
      '进入计时页'
    );
    const subjectFilled = await ev(
      client,
      setInputExpression('#timer-new-subject', '微积分'),
      ctx.options.timeoutMs
    );
    assert(subjectFilled?.ok === true, `填写新科目失败：${JSON.stringify(subjectFilled)}`);
    await clickAndAssert(ctx, ctx.session, clickButtonTextExpression('新增科目'), '新增科目');
    await waitExpression(
      ctx,
      ctx.session,
      `(() => {
        const select = document.querySelector('#timer-subject-select');
        return Boolean(select && select.value && Array.from(select.options).some((option) => option.textContent.trim() === '微积分'));
      })()`,
      '科目新增并自动选中'
    );
    const subjectSnapshot = await ev(
      client,
      `window.workbench.getTimerSnapshot()`,
      ctx.options.timeoutMs,
      true
    );
    const subjectId = subjectSnapshot.subjects.find((subject) => subject.name === '微积分')?.id;
    assert(typeof subjectId === 'string' && subjectId.length > 0, '未找到新增科目 ID');

    await clickNavLink(ctx, client, ctx.session.assertAlive, '主页');
    await waitHome(ctx, ctx.session);
    const initialCard = await ev(
      client,
      `(() => {
        const card = document.querySelector('.timer-card');
        const select = card?.querySelector('select[aria-label="选择计时科目"]');
        return {
          selectValue: select?.value ?? null,
          options: Array.from(select?.options || []).map((option) => option.textContent.trim()),
          startDisabled: Boolean(Array.from(card?.querySelectorAll('button') || []).find((button) => String(button.textContent || '').trim() === '开始')?.disabled),
          guidance: ${textOf('.timer-card .timer-guidance')}
        };
      })()`,
      ctx.options.timeoutMs
    );
    ctx.evidence.timer.initial = initialCard;
    assert(initialCard.options.includes('微积分'), `主页科目下拉未载入微积分：${JSON.stringify(initialCard)}`);
    assert(initialCard.selectValue === subjectId, `新增科目后应默认选中：${initialCard.selectValue}`);
    assert(!initialCard.startDisabled, '已选科目后开始按钮应可用');
    assert(initialCard.guidance === '', `已选科目后不应显示选科目提示：${initialCard.guidance}`);

    await clickAndAssert(
      ctx,
      ctx.session,
      clickButtonTextExpression('番茄钟', '.timer-card .segmented'),
      '切换番茄钟模式'
    );
    await waitExpression(
      ctx,
      ctx.session,
      `(() => {
        const button = Array.from(document.querySelectorAll('.timer-card .segmented button')).find((el) => String(el.textContent || '').trim() === '番茄钟');
        return button?.getAttribute('aria-pressed') === 'true' && ${textOf('.timer-card .timer-time')} === '25:00';
      })()`,
      '番茄钟空闲显示 25:00'
    );
    await clickAndAssert(
      ctx,
      ctx.session,
      clickButtonTextExpression('开始', '.timer-card .timer-controls'),
      '主页开始计时'
    );
    await waitExpression(
      ctx,
      ctx.session,
      `(${textOf('.timer-card .timer-status')}).includes('番茄钟 · 专注中')`,
      '主页计时运行中'
    );
    await sleep(1200);
    const runningClock = await ev(client, textOf('.timer-card .timer-time'), ctx.options.timeoutMs);
    assert(runningClock !== '25:00', `计时运行后表盘应递减：${runningClock}`);
    await clickAndAssert(
      ctx,
      ctx.session,
      clickButtonTextExpression('暂停', '.timer-card .timer-controls'),
      '主页暂停计时'
    );
    await waitExpression(
      ctx,
      ctx.session,
      `(${textOf('.timer-card .timer-status')}) === '已暂停'`,
      '主页计时已暂停'
    );
    const pausedClock = await ev(client, textOf('.timer-card .timer-time'), ctx.options.timeoutMs);

    await clickAndAssert(ctx, ctx.session, clickSelectorExpression('.timer-card .card-title a'), '点击计时器卡标题进入计时页');
    await waitExpression(
      ctx,
      ctx.session,
      `String(document.querySelector('#page-heading')?.textContent || '').trim() === '计时' && document.querySelector('[role="timer"]')?.textContent.trim() === ${JSON.stringify(pausedClock)}`,
      '计时页表盘与主页一致'
    );
    const timerPagePaused = await ev(
      client,
      `(() => ({
        status: ${textOf('.timer-status-chip')},
        subject: ${textOf('.timer-subject-pill')},
        selectedMode: Array.from(document.querySelectorAll('[role="tab"]')).find((tab) => tab.getAttribute('aria-selected') === 'true')?.textContent.trim() || null
      }))()`,
      ctx.options.timeoutMs
    );
    ctx.evidence.timer.paused = { clock: pausedClock, ...timerPagePaused };
    assert(timerPagePaused.status.includes('已暂停'), `计时页状态应为已暂停：${timerPagePaused.status}`);
    assert(timerPagePaused.subject.includes('微积分'), `计时页科目应为微积分：${timerPagePaused.subject}`);
    assert(timerPagePaused.selectedMode === '番茄钟', `计时页模式应为番茄钟：${timerPagePaused.selectedMode}`);

    await clickAndAssert(ctx, ctx.session, clickButtonTextExpression('继续'), '计时页继续计时');
    await waitExpression(
      ctx,
      ctx.session,
      `Boolean(Array.from(document.querySelectorAll('button')).find((button) => String(button.textContent || '').trim() === '暂停'))`,
      '计时页继续运行'
    );
    await clickNavLink(ctx, client, ctx.session.assertAlive, '主页');
    await waitHome(ctx, ctx.session);
    await waitExpression(
      ctx,
      ctx.session,
      `Boolean(Array.from(document.querySelectorAll('.timer-card button')).find((button) => String(button.textContent || '').trim() === '暂停'))`,
      '返回主页计时仍在运行'
    );
    await clickAndAssert(
      ctx,
      ctx.session,
      clickButtonTextExpression('结束', '.timer-card .timer-controls'),
      '主页结束计时'
    );
    await waitExpression(
      ctx,
      ctx.session,
      `(${textOf('.timer-card .timer-status')}) === '准备开始' && Boolean(Array.from(document.querySelectorAll('.timer-card button')).find((button) => String(button.textContent || '').trim() === '开始'))`,
      '主页计时结束回到空闲'
    );
    await waitExpression(
      ctx,
      ctx.session,
      `window.workbench.getTimerSnapshot().then((snapshot) => snapshot.activeSession === null && snapshot.records.length === 1)`,
      '计时记录已落盘'
    );
    const afterEnd = await ev(
      client,
      `(async () => {
        const snapshot = await window.workbench.getTimerSnapshot();
        return { record: snapshot.records[0], statsValue: ${textOf('.stats-card .stats-value')} };
      })()`,
      ctx.options.timeoutMs,
      true
    );
    ctx.evidence.timer.ended = afterEnd;
    assert(afterEnd.record.subjectName === '微积分' && afterEnd.record.mode === 'pomodoro', `计时记录字段不符：${JSON.stringify(afterEnd.record)}`);
    assert(afterEnd.record.effectiveSeconds > 0, '计时记录有效时长应大于 0');
    assert(afterEnd.statsValue !== '0 秒', `统计卡应实时更新今日时长：${afterEnd.statsValue}`);

    await clickAndAssert(ctx, ctx.session, clickSelectorExpression('.stats-card .card-title a'), '点击统计卡标题');
    await waitExpression(
      ctx,
      ctx.session,
      `String(document.querySelector('#page-heading')?.textContent || '').trim() === '学习统计'`,
      '进入学习统计页'
    );
    const recordDate = JSON.stringify(afterEnd.record.date);
    const statsPage = await ev(
      client,
      `(() => {
        const item = Array.from(document.querySelectorAll('.study-stats-summary-item')).find(
          (node) => String(node.querySelector('dt')?.textContent || '').trim() === '当日累计'
        );
        const point = Array.from(document.querySelectorAll('circle[data-date]')).find(
          (node) => node.getAttribute('data-date') === ${recordDate}
        );
        return {
          todayTotal: String(item?.querySelector('dd')?.textContent || '').trim(),
          pointDate: point?.getAttribute('data-date') || null,
          pointSeconds: point?.getAttribute('data-seconds') || null
        };
      })()`,
      ctx.options.timeoutMs
    );
    ctx.evidence.stats.page = statsPage;
    assert(statsPage.todayTotal === afterEnd.statsValue, `统计页当日累计应与主页一致：主页 ${afterEnd.statsValue} / 页面 ${statsPage.todayTotal}`);
    assert(Number(statsPage.pointSeconds) === afterEnd.record.effectiveSeconds, `统计趋势点应与计时记录一致：${statsPage.pointSeconds} / ${afterEnd.record.effectiveSeconds}`);
  });
}
