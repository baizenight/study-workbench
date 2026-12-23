// 预设管理页置顶阶段：UI 勾选/取消置顶、1–3 数量上下限与后端越界拒绝校验。
import { assert } from '../../electron-harness.mjs';
import { waitForCondition } from '../../digest-verify/runtime.mjs';
import { PIN_STATE_EXPRESSION, clickPinExpression } from '../probes.mjs';
import { ev } from '../ui.mjs';
import {
  CUSTOM_PRESET,
  UPDATED_PINNED_IDS,
  getPresetSnapshotOf,
  waitForPinState
} from '../context.mjs';

export async function runManagementPinningChecks(ctx) {
  const { options, runner } = ctx;

  await runner.check('置顶预设 UI 切换与 1–3 数量校验：取消计算机、勾选水课并验证上下限与后端拒绝越界', async () => {
    const changes = [];
    const readPinState = () => ev(ctx.client1, PIN_STATE_EXPRESSION, options.timeoutMs);

    const initial = await readPinState();
    assert(initial.summary === '已置顶 3/3', `初始摘要应为已置顶 3/3：${initial.summary}`);
    const waterInitial = initial.pins.find((pin) => pin.name === '水课');
    const customInitial = initial.pins.find((pin) => pin.name === CUSTOM_PRESET.name);
    assert(waterInitial.disabled === true && waterInitial.checked === false, '置顶 3 个时水课复选框应禁用且未选中');
    assert(customInitial.disabled === true, '置顶 3 个时自定义预设复选框应禁用');
    changes.push({ step: 'initial', summary: initial.summary, disabledUnpinned: [waterInitial.name, customInitial.name] });

    let clicked = await ev(ctx.client1, clickPinExpression('计算机'), options.timeoutMs);
    assert(clicked.clicked === true, `取消置顶计算机失败：${JSON.stringify(clicked)}`);
    let state = await waitForPinState(ctx, ctx.client1, ['builtin-math', 'builtin-language'], '已置顶 2/3', '取消置顶计算机');
    assert(state.state.pins.find((pin) => pin.name === '水课').disabled === false, '置顶 2 个时水课复选框应可用');
    changes.push({ step: 'unpin-computer', summary: state.state.summary, pinned: state.snapshot.pinnedPresetIds });

    clicked = await ev(ctx.client1, clickPinExpression('水课'), options.timeoutMs);
    assert(clicked.clicked === true, `勾选置顶水课失败：${JSON.stringify(clicked)}`);
    state = await waitForPinState(ctx, ctx.client1, ['builtin-math', 'builtin-language', 'builtin-water'], '已置顶 3/3', '勾选置顶水课');
    assert(state.state.pins.find((pin) => pin.name === '计算机').checked === false, '计算机应保持未置顶');
    assert(state.state.pins.find((pin) => pin.name === '通用').disabled === true, '置顶 3 个时未置顶的通用复选框应禁用');
    assert(state.state.pins.find((pin) => pin.name === CUSTOM_PRESET.name).disabled === true, '置顶 3 个时未置顶的自定义复选框应禁用');
    changes.push({ step: 'pin-water', summary: state.state.summary, pinned: state.snapshot.pinnedPresetIds });

    clicked = await ev(ctx.client1, clickPinExpression('语言'), options.timeoutMs);
    assert(clicked.clicked === true, '取消置顶语言失败');
    state = await waitForPinState(ctx, ctx.client1, ['builtin-math', 'builtin-water'], '已置顶 2/3', '取消置顶语言');
    changes.push({ step: 'unpin-language', summary: state.state.summary, pinned: state.snapshot.pinnedPresetIds });

    clicked = await ev(ctx.client1, clickPinExpression('水课'), options.timeoutMs);
    assert(clicked.clicked === true, '取消置顶水课失败');
    state = await waitForPinState(ctx, ctx.client1, ['builtin-math'], '已置顶 1/3', '取消置顶水课仅剩数学');
    const mathPin = state.state.pins.find((pin) => pin.name === '数学');
    const lowerBoundAttempt = await ev(ctx.client1, clickPinExpression('数学'), options.timeoutMs);
    assert(lowerBoundAttempt?.clicked === true, `下限校验点击数学复选框失败：${JSON.stringify(lowerBoundAttempt)}`);
    await waitForCondition(
      ctx.client1,
      `(() => {
        const alert = document.querySelector('.preset-mgmt-alert');
        return Boolean(alert && String(alert.textContent || '').includes('请至少置顶 1 个预设'));
      })()`,
      {
        timeoutMs: options.timeoutMs,
        description: '仅剩 1 个置顶时取消置顶显示下限错误提示',
        beforePoll: ctx.assertAlive1
      }
    );
    const afterLowerBound = await getPresetSnapshotOf(ctx, ctx.client1);
    assert(
      JSON.stringify(afterLowerBound.pinnedPresetIds) === JSON.stringify(['builtin-math']),
      `下限校验提示后置顶不应变化：${JSON.stringify(afterLowerBound.pinnedPresetIds)}`
    );
    const lowerBoundAlert = await ev(ctx.client1, PIN_STATE_EXPRESSION, options.timeoutMs);
    assert(
      lowerBoundAlert.alert.includes('请至少置顶 1 个预设'),
      `下限提示文本不符：${JSON.stringify(lowerBoundAlert.alert)}`
    );
    changes.push({
      step: 'only-math-lower-bound-click',
      summary: state.state.summary,
      pinned: state.snapshot.pinnedPresetIds,
      mathPin,
      alert: lowerBoundAlert.alert,
      unchanged: true
    });

    clicked = await ev(ctx.client1, clickPinExpression('语言'), options.timeoutMs);
    assert(clicked.clicked === true, '重新置顶语言失败');
    state = await waitForPinState(ctx, ctx.client1, ['builtin-math', 'builtin-language'], '已置顶 2/3', '重新置顶语言');
    changes.push({ step: 'repin-language', summary: state.state.summary, pinned: state.snapshot.pinnedPresetIds });

    clicked = await ev(ctx.client1, clickPinExpression('水课'), options.timeoutMs);
    assert(clicked.clicked === true, '重新置顶水课失败');
    state = await waitForPinState(ctx, ctx.client1, UPDATED_PINNED_IDS, '已置顶 3/3', '重新置顶水课');
    changes.push({ step: 'repin-water', summary: state.state.summary, pinned: state.snapshot.pinnedPresetIds });

    const apiValidation = await ev(
      ctx.client1,
      `(async () => {
        const inputs = {
          empty: { pinnedPresetIds: [] },
          tooMany: { pinnedPresetIds: ['builtin-math', 'builtin-language', 'builtin-water', 'builtin-general'] },
          duplicate: { pinnedPresetIds: ['builtin-math', 'builtin-math'] },
          missing: { pinnedPresetIds: ['builtin-math', 'does-not-exist'] }
        };
        const results = {};
        for (const [key, input] of Object.entries(inputs)) {
          try {
            await window.workbench.setPinnedPresets(input);
            results[key] = { ok: true };
          } catch (error) {
            results[key] = { ok: false, error: String(error && error.message ? error.message : error) };
          }
        }
        return results;
      })()`,
      options.timeoutMs,
      true
    );
    const expectedMessages = {
      empty: '置顶预设数量必须为 1–3 个',
      tooMany: '置顶预设数量必须为 1–3 个',
      duplicate: '置顶预设不能重复',
      missing: '置顶预设不存在'
    };
    for (const [key, expectedMessage] of Object.entries(expectedMessages)) {
      assert(apiValidation[key]?.ok === false, `setPinnedPresets 应拒绝 ${key} 输入`);
      assert(
        apiValidation[key].error.includes(expectedMessage),
        `setPinnedPresets ${key} 错误信息应包含「${expectedMessage}」，实际 ${JSON.stringify(apiValidation[key].error)}`
      );
    }
    const finalSnapshot = await getPresetSnapshotOf(ctx, ctx.client1);
    assert(
      JSON.stringify(finalSnapshot.pinnedPresetIds) === JSON.stringify(UPDATED_PINNED_IDS),
      `置顶校验失败后状态应保持不变：${JSON.stringify(finalSnapshot.pinnedPresetIds)}`
    );
    ctx.evidence.management.pinning = {
      initial: { summary: initial.summary, pins: initial.pins },
      changes,
      apiValidation,
      finalPinnedPresetIds: finalSnapshot.pinnedPresetIds,
      finalSummary: state.state.summary,
      finalPins: state.state.pins
    };
  });
}
