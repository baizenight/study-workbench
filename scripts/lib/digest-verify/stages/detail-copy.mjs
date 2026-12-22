// 详情区截图、复制按钮状态与剪贴板一致性检查。
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { assert, captureScreenshot, evaluate } from '../../electron-harness.mjs';
import { readClipboardText } from '../probes.mjs';
import {
  buildCopyClickExpression,
  buildCopyStatusExpression,
  buildScrollTopExpression
} from '../selectors.mjs';
import { waitForCondition } from '../runtime.mjs';

export async function captureRenderedScreenshot(ctx, record) {
  const label = record.fixture.slug;
  ctx.setStage(`screenshot-rendered-${label}`);
  await ctx.runner.check(`截图（${label}）：渲染视图 digest-detail-rendered-${label}.png`, async () => {
    await evaluate(ctx.client, buildScrollTopExpression(), {
      awaitPromise: false,
      returnByValue: true,
      timeoutMs: ctx.options.timeoutMs
    });
    await mkdir(ctx.outDir, { recursive: true });
    const filePath = path.join(ctx.outDir, `digest-detail-rendered-${label}.png`);
    const shot = await captureScreenshot(ctx.client, {
      filePath,
      width: ctx.options.width,
      height: ctx.options.height,
      timeoutMs: ctx.options.timeoutMs,
      log: ctx.log
    });
    ctx.screenshots.push({
      kind: `rendered-${label}`,
      path: shot.path,
      width: shot.width,
      height: shot.height,
      bytes: shot.bytes
    });
    return shot;
  });
}

export async function clickCopyAndWait(ctx, record) {
  const label = record.fixture.slug;
  ctx.setStage(`copy-${label}`);
  await ctx.runner.check(
    `复制 Markdown 原文（${label}）：按钮可点击且状态显示“已复制”`,
    async () => {
      const click = await evaluate(ctx.client, buildCopyClickExpression(), {
        awaitPromise: false,
        returnByValue: true,
        timeoutMs: ctx.options.timeoutMs
      });
      assert(click?.ok, `复制按钮不可用：${click?.error ?? '未知原因'}`);
      await waitForCondition(ctx.client, buildCopyStatusExpression(), {
        timeoutMs: 6000,
        description: '复制状态显示“已复制”',
        beforePoll: ctx.assertAlive
      });
      return true;
    }
  );
}

export async function captureCopyScreenshot(ctx, record) {
  const label = record.fixture.slug;
  ctx.setStage(`screenshot-copy-${label}`);
  await ctx.runner.check(`截图（${label}）：已复制状态 digest-detail-copy-${label}.png`, async () => {
    await mkdir(ctx.outDir, { recursive: true });
    const filePath = path.join(ctx.outDir, `digest-detail-copy-${label}.png`);
    const shot = await captureScreenshot(ctx.client, {
      filePath,
      width: ctx.options.width,
      height: ctx.options.height,
      timeoutMs: ctx.options.timeoutMs,
      log: ctx.log
    });
    ctx.screenshots.push({
      kind: `copy-${label}`,
      path: shot.path,
      width: shot.width,
      height: shot.height,
      bytes: shot.bytes
    });
    return shot;
  });
}

export async function verifyClipboard(ctx, record) {
  const label = record.fixture.slug;
  ctx.setStage(`clipboard-${label}`);
  await ctx.runner.check(
    `复制 Markdown 原文（${label}）：剪贴板内容与 Markdown 原文一致`,
    async () => {
      const clipboard = await readClipboardText(ctx.client, ctx.options.timeoutMs);
      if (!clipboard.ok) {
        if (clipboard.unavailable) {
          ctx.warn(
            `剪贴板读取不可用（${label}）：${clipboard.error}；已通过页面“已复制”状态确认复制动作`
          );
          return { skipped: true };
        }
        throw new Error(`读取剪贴板失败：${clipboard.error ?? '未知错误'}`);
      }
      const clipboardText = String(clipboard.text ?? '');
      const expectedText = String(record.markdown ?? '');
      // Windows 剪贴板文本（CF_UNICODETEXT）会把换行规范为 CRLF，读取时按换行规范化后逐字符比较。
      const normalizedClipboard = clipboardText.replace(/\r\n/g, '\n');
      const normalizedExpected = expectedText.replace(/\r\n/g, '\n');
      assert(
        normalizedClipboard === normalizedExpected,
        `剪贴板内容与消化产物 Markdown 不一致（剪贴板 ${normalizedClipboard.length} 字符，期望 ${normalizedExpected.length} 字符）`
      );
      return { length: normalizedClipboard.length };
    }
  );
}
