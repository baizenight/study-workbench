// 主页初始阶段：校验主页使用真实数据（问候语、置顶预设、快速开始、四卡真实空态且无预览假数据）。
import { assert } from '../../electron-harness.mjs';
import { ev } from '../../preset-verify/ui.mjs';
import { runStep } from '../context.mjs';

export async function runHomeChecks(ctx) {
  await runStep(ctx, '主页使用真实数据：问候语、3 个置顶预设可用、快速开始可用、四卡真实空态且无预览假数据', async () => {
    const state = await ev(
      ctx.session.client,
      String.raw`(() => {
        const text = (selector) => String(document.querySelector(selector)?.textContent || '').replace(/\s+/g, ' ').trim();
        const bodyText = document.body.innerText;
        const timer = document.querySelector('.timer-card');
        const startButton = Array.from(timer?.querySelectorAll('button') || []).find(
          (button) => String(button.textContent || '').trim() === '开始'
        );
        const presets = Array.from(document.querySelectorAll('.hero-presets .preset-button')).map((button) => ({
          name: String(button.querySelector('.preset-name')?.textContent || '').trim(),
          disabled: Boolean(button.disabled)
        }));
        return {
          hash: window.location.hash,
          h1: text('#page-heading'),
          heroTitle: text('.hero-title'),
          eyebrow: text('.hero-eyebrow'),
          presets,
          quickDisabled: Boolean(document.querySelector('.hero-cta')?.disabled),
          fakePreviewHits: ['18:42', '2h 45m', '期末冲刺', '期末备考中', '雨声'].filter((token) => bodyText.includes(token)),
          hasWeiji: bodyText.includes('微积分'),
          todoEmpty: bodyText.includes('今天还没有待办'),
          timerStatus: text('.timer-card .timer-status'),
          timerClock: text('.timer-card .timer-time'),
          timerStartDisabled: Boolean(startButton?.disabled),
          timerGuidance: text('.timer-card .timer-guidance'),
          statsValue: text('.stats-card .stats-value'),
          trendLabel: document.querySelector('.stats-card svg.trend-chart')?.getAttribute('aria-label') || null,
          cardHeadings: Array.from(document.querySelectorAll('.home-grid .card-title, .home-grid .todo-card-title'))
            .map((el) => String(el.textContent || '').trim()),
          inspirationPill: text('.inspiration-card .card-pill'),
          inspirationGuidance: text('.inspiration-card .inspiration-guidance')
        };
      })()`,
      ctx.options.timeoutMs
    );
    ctx.evidence.home.initial = state;
    assert(state.hash === '#/home', `初始路由应为 #/home，实际 ${state.hash}`);
    assert(state.h1 === '主页', `h1 应为 主页，实际 ${state.h1}`);
    assert(state.heroTitle === '你好，今天想学什么？', `问候语不符：${state.heroTitle}`);
    assert(/备考模式/.test(state.eyebrow), `eyebrow 应含真实模式：${state.eyebrow}`);
    assert(
      state.presets.map((p) => p.name).join(',') === '数学,语言,计算机' &&
        state.presets.every((p) => !p.disabled),
      `置顶预设应默认为可用的 数学/语言/计算机：${JSON.stringify(state.presets)}`
    );
    assert(!state.quickDisabled, '快速开始按钮应可用');
    assert(
      state.fakePreviewHits.length === 0,
      `主页仍出现预览假数据：${state.fakePreviewHits.join(', ')}`
    );
    assert(!state.hasWeiji, '空科目状态下主页不应出现预览假科目「微积分」');
    assert(state.todoEmpty, '待办卡应展示真实空态');
    assert(state.timerStatus === '准备开始' && state.timerClock === '00:00', `计时卡初始状态不符：${state.timerStatus} / ${state.timerClock}`);
    assert(state.timerStartDisabled, '未选科目时开始按钮应禁用');
    assert(/请先在计时页添加学习科目/.test(state.timerGuidance), `缺少选科目提示：${state.timerGuidance}`);
    assert(state.statsValue === '0 秒', `空记录统计应为 0 秒，实际 ${state.statsValue}`);
    assert(
      state.trendLabel === '最近 7 天每日学习时长趋势',
      `趋势图应有真实可访问标签：${state.trendLabel}`
    );
    for (const heading of ['待办', '计时器', '统计', '灵感']) {
      assert(state.cardHeadings.includes(heading), `缺少卡片标题 ${heading}`);
    }
    assert(/尚未配置.*模型/.test(state.inspirationGuidance), `无模型时灵感卡应显示配置引导：${state.inspirationGuidance}`);
  });
}
