// 失败状态（扫描件 PDF）详情检查：失败原因可读、重试按钮可点击、无编辑入口。
import { assert, evaluate, sleep } from '../../electron-harness.mjs';
import { TYPE_LABELS } from '../config.mjs';
import { collectEditProblems } from '../expectations.mjs';
import { inspectDetail } from '../ipc.mjs';
import {
  buildFailedDetailReadyExpression,
  buildSelectEntryExpression,
  RETRY_BUTTON_TEXT
} from '../selectors.mjs';
import { waitForCondition } from '../runtime.mjs';

export async function verifyFailedDetail(ctx) {
  const failedRecord = ctx.records.find((record) => record.fixture.expect === 'failed');
  if (!failedRecord) return;
  const { fixture, entry } = failedRecord;
  const typeLabel = TYPE_LABELS[entry.type] ?? entry.type;
  ctx.setStage('detail-failed');
  await ctx.runner.check(
    '失败状态（scan-no-text.pdf）：详情显示失败状态、可读原因与可点击的“重新消化”',
    async () => {
      const selectOutcome = await evaluate(ctx.client, buildSelectEntryExpression(entry, typeLabel), {
        awaitPromise: false,
        returnByValue: true,
        timeoutMs: ctx.options.timeoutMs
      });
      assert(
        selectOutcome?.ok,
        `选择扫描件条目失败：${selectOutcome?.error ?? '未知'}；候选：${(selectOutcome?.candidates ?? []).join(' | ')}`
      );
      await waitForCondition(ctx.client, buildFailedDetailReadyExpression(entry.fileName), {
        timeoutMs: ctx.options.timeoutMs,
        description: '扫描件详情显示失败状态',
        beforePoll: ctx.assertAlive
      });
      await sleep(150);
      const snapshot = await inspectDetail(ctx.client, ctx.options.timeoutMs);
      const reason = String(entry.digest.error ?? '').trim();
      const problems = [];
      if (!/失败/.test(snapshot.text)) problems.push('可见文本未显示失败状态');
      if (!snapshot.text.includes(reason) && !/文字层/.test(snapshot.text)) {
        problems.push(`详情区未展示可读失败原因（entry.error：${reason || '（空）'}）`);
      }
      const retryButton = snapshot.buttons.find((button) => button.text.includes(RETRY_BUTTON_TEXT));
      if (!retryButton) problems.push(`失败详情缺少“${RETRY_BUTTON_TEXT}”按钮`);
      else if (retryButton.disabled) problems.push(`“${RETRY_BUTTON_TEXT}”按钮处于禁用状态，无法重试`);
      problems.push(...collectEditProblems(snapshot));
      assert(problems.length === 0, problems.join('；'));
      return { failureReason: reason };
    }
  );
}
