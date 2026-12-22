// 消化产物验证：源文件完整性、Markdown 结构、索引链接与资料库页面重载。
import { assert, evaluate, sleep } from '../../electron-harness.mjs';
import { validateDigestMarkdown } from '../expectations.mjs';
import { callWorkbench, readSourceBase64 } from '../ipc.mjs';
import { buildLibraryPageReadyExpression } from '../selectors.mjs';
import { waitForCondition, waitForPageReady } from '../runtime.mjs';

export async function verifySourceIntegrity(ctx) {
  ctx.setStage('source-integrity');
  await ctx.runner.check('源文件字节保持不变（所有导入夹具）', async () => {
    const problems = [];
    for (const record of ctx.records) {
      const outcome = await readSourceBase64(
        ctx.client,
        { ...ctx.scope, entryId: record.entry.id },
        ctx.options.timeoutMs
      );
      if (!outcome.ok) {
        problems.push(`${record.fixture.file}: 读取源文件失败：${outcome.error}`);
        continue;
      }
      const returned = Buffer.from(outcome.value.base64, 'base64');
      if (!returned.equals(record.fixture.data)) {
        problems.push(
          `${record.fixture.file}: 源文件字节与夹具不一致（实际 ${returned.length} 字节，期望 ${record.fixture.data.length} 字节）`
        );
      }
    }
    assert(problems.length === 0, problems.join('；'));
    return { checked: ctx.records.length };
  });
}

export async function verifyDigestMarkdown(ctx) {
  ctx.setStage('digest-markdown');
  await ctx.runner.check(
    '消化产物 Markdown 结构化（标题层级、表格、公式、页码/幻灯片定位、图片位置）',
    async () => {
      const problems = [];
      for (const record of ctx.records) {
        if (record.fixture.expect !== 'done') continue;
        const outcome = await callWorkbench(
          ctx.client,
          'readLibraryDigest',
          { ...ctx.scope, entryId: record.entry.id },
          ctx.options.timeoutMs
        );
        if (!outcome.ok) {
          problems.push(`${record.fixture.file}: readLibraryDigest 失败：${outcome.error}`);
          continue;
        }
        const markdown = String(outcome.value?.markdown ?? '');
        record.markdown = markdown;
        if (markdown.trim().length === 0) {
          problems.push(`${record.fixture.file}: 消化产物为空`);
          continue;
        }
        for (const problem of validateDigestMarkdown(record.fixture, markdown)) {
          problems.push(`${record.fixture.file}: ${problem}`);
        }
      }
      assert(problems.length === 0, problems.join('；'));
      return { checked: ctx.records.filter((record) => record.fixture.expect === 'done').length };
    }
  );
}

export async function verifyIndex(ctx) {
  ctx.setStage('index');
  await ctx.runner.check('索引条目已更新（非空简短说明/关键词与消化产物链接）', async () => {
    const outcome = await callWorkbench(ctx.client, 'readLibraryIndex', ctx.scope, ctx.options.timeoutMs);
    if (!outcome.ok) throw new Error(`readLibraryIndex 失败：${outcome.error}`);
    const markdown = String(outcome.value?.markdown ?? '');
    assert(/简短说明：(?!暂无)[^\n]*\S/.test(markdown), '索引中缺少非空简短说明');
    assert(/关键词：(?!暂无)[^\n]*\S/.test(markdown), '索引中缺少非空关键词');
    for (const record of ctx.records) {
      if (record.fixture.expect !== 'done') continue;
      assert(
        markdown.includes(`digested/${record.entry.id}.md`),
        `索引缺少消化产物链接 digested/${record.entry.id}.md`
      );
    }
    return { length: markdown.length };
  });
}

export async function verifyLibraryPage(ctx) {
  const { client, options, fixtures, runner } = ctx;
  ctx.setStage('library-page');
  await runner.check('打开资料库页面并列出全部导入资料', async () => {
    // 工作区创建/选中与夹具导入走后端 IPC；先固定路由到 #/library，再整页重载让渲染层重取快照。
    const hash = await evaluate(
      client,
      `(() => {
        window.location.hash = '#/library';
        return window.location.hash;
      })()`,
      { awaitPromise: false, returnByValue: true, timeoutMs: options.timeoutMs }
    );
    assert(hash === '#/library', `切换到资料库路由失败（当前哈希：${hash}）`);
    await client.send('Page.reload', {}, { timeoutMs: options.timeoutMs });
    await waitForPageReady(client, { timeoutMs: options.timeoutMs, beforePoll: ctx.assertAlive });
    await waitForCondition(client, buildLibraryPageReadyExpression(fixtures.length), {
      timeoutMs: options.timeoutMs,
      description: '资料库页面列出全部条目',
      beforePoll: ctx.assertAlive
    });
    await sleep(200);
    return { entries: fixtures.length };
  });
}
