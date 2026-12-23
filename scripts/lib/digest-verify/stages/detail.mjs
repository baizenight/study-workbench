// 已完成消化条目的详情检查流程：打开、渲染断言、安全边界、截图、复制与剪贴板核对。
import { assert, evaluate, sleep } from '../../electron-harness.mjs';
import { TYPE_LABELS } from '../config.mjs';
import { assertRenderedView, buildRenderExpectations, collectEditProblems, collectSecurityProblems } from '../expectations.mjs';
import { inspectDetail } from '../ipc.mjs';
import { readXssMarkers } from '../probes.mjs';
import {
  buildDetailMetaExpression,
  buildDigestReadyExpression,
  buildSelectEntryExpression
} from '../selectors.mjs';
import { waitForCondition } from '../runtime.mjs';
import {
  captureCopyScreenshot,
  captureRenderedScreenshot,
  clickCopyAndWait,
  verifyClipboard
} from './detail-copy.mjs';

async function openDetail(ctx, record) {
  const { fixture, entry } = record;
  const label = fixture.slug;
  const typeLabel = TYPE_LABELS[entry.type] ?? entry.type;
  ctx.setStage(`detail-open-${label}`);
  await ctx.runner.check(`打开资料详情：${fixture.file}（${entry.title} · ${typeLabel}）`, async () => {
    const selectOutcome = await evaluate(ctx.client, buildSelectEntryExpression(entry, typeLabel), {
      awaitPromise: false,
      returnByValue: true,
      timeoutMs: ctx.options.timeoutMs
    });
    assert(
      selectOutcome?.ok,
      `选择条目失败：${selectOutcome?.error ?? '未知'}；候选：${(selectOutcome?.candidates ?? []).join(' | ')}`
    );
    await waitForCondition(ctx.client, buildDetailMetaExpression(entry.fileName), {
      timeoutMs: ctx.options.timeoutMs,
      description: `详情显示 ${entry.fileName}`,
      beforePoll: ctx.assertAlive
    });
    await waitForCondition(ctx.client, buildDigestReadyExpression(), {
      timeoutMs: ctx.options.timeoutMs,
      description: `${fixture.file} 消化产物渲染`,
      beforePoll: ctx.assertAlive
    });
    await sleep(200);
    return true;
  });
}

async function verifyRenderedView(ctx, record) {
  const { fixture, entry } = record;
  const label = fixture.slug;
  ctx.setStage(`detail-render-${label}`);
  await ctx.runner.check(
    `渲染视图（${label}）：标题/表格/公式/${fixture.slug === 'malicious' ? '正常内容' : '图片位置'}可见`,
    async () => {
      const snapshot = await inspectDetail(ctx.client, ctx.options.timeoutMs);
      const problems = assertRenderedView(snapshot, buildRenderExpectations(fixture, entry));
      assert(
        snapshot.hasDigestView || snapshot.tables.length > 0 || snapshot.headings.length > 0,
        '详情区未出现消化产物渲染视图'
      );
      assert(problems.length === 0, problems.join('；'));
      return {
        headings: snapshot.headings.length,
        tables: snapshot.tables.length,
        mathElements: snapshot.mathEls.length,
        images: snapshot.images.length
      };
    }
  );
}

async function verifyDetailSafety(ctx, record) {
  const { fixture } = record;
  const label = fixture.slug;
  ctx.setStage(`detail-safety-${label}`);
  await ctx.runner.check(
    `详情区（${label}）：无编辑入口、无脚本执行/事件属性/危险 URL`,
    async () => {
      const snapshot = await inspectDetail(ctx.client, ctx.options.timeoutMs);
      const xssMarkers = await readXssMarkers(ctx.client, ctx.options.timeoutMs);
      const problems = [...collectEditProblems(snapshot), ...collectSecurityProblems(snapshot, xssMarkers)];
      if (problems.length > 0) {
        ctx.securityFindings.push(...problems.map((problem) => `${label}: ${problem}`));
        throw new Error(problems.join('；'));
      }
      return true;
    }
  );
}

export async function verifyDoneDetails(ctx) {
  const doneRecords = ctx.records.filter((record) => record.fixture.expect === 'done');
  for (const record of doneRecords) {
    await openDetail(ctx, record);
    await verifyRenderedView(ctx, record);
    await verifyDetailSafety(ctx, record);
    if (record.fixture.screenshot !== false) await captureRenderedScreenshot(ctx, record);
    await clickCopyAndWait(ctx, record);
    if (record.fixture.screenshot !== false) await captureCopyScreenshot(ctx, record);
    await verifyClipboard(ctx, record);
  }
}
