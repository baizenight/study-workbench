// 暗/亮主题阶段：切换与等待字体、滚动定位、采集 DOM、校验与截图、本主题网络边界。
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import {
  assert,
  captureScreenshot,
  evaluate,
  readPngDimensions,
  sleep
} from '../../electron-harness.mjs';
import { applyViewport, waitForCondition, waitForPageReady } from '../../digest-verify/runtime.mjs';
import {
  assertFonts,
  assertFormulaGeometry,
  assertLayout,
  assertNoRawMathFallback,
  assertSafetyBoundaries,
  assertThemeMarkdown
} from '../assertions.mjs';
import {
  navigateToWorkspace,
  reloadPage,
  settleChatScroll,
  waitTwoFrames
} from '../browser.mjs';
import { THEMES } from '../fixture.mjs';
import {
  isExternalUrl,
  sha256Hex,
  toRepoRelativePosixPath,
  uniqueSorted
} from '../helpers.mjs';
import { COLLECT_EXPRESSION, FIXTURE_READY_EXPRESSION } from '../probes.mjs';

async function prepareTheme(ctx, theme, label) {
  const { client2, options } = ctx;
  const snapshot = await evaluate(
    client2,
    `window.workbench.setTheme({ theme: ${JSON.stringify(theme)} })`,
    { awaitPromise: true, returnByValue: true, timeoutMs: options.timeoutMs }
  );
  assert(
    snapshot?.settings?.theme === theme,
    `setTheme 返回主题不符：${JSON.stringify(snapshot?.settings?.theme)}`
  );
  await reloadPage(client2, { timeoutMs: options.timeoutMs });
  await waitForPageReady(client2, { timeoutMs: options.timeoutMs, beforePoll: ctx.assertAlive2 });
  await applyViewport(client2, {
    width: options.width,
    height: options.height,
    timeoutMs: options.timeoutMs
  });
  await navigateToWorkspace(client2, options.timeoutMs);
  await waitForCondition(client2, FIXTURE_READY_EXPRESSION, {
    timeoutMs: options.timeoutMs,
    description: `${label}夹具渲染完成`,
    beforePoll: ctx.assertAlive2
  });
  await waitForCondition(
    client2,
    `document.documentElement.dataset.theme === ${JSON.stringify(theme)}`,
    {
      timeoutMs: options.timeoutMs,
      description: `${label} dataset.theme=${theme}`,
      beforePoll: ctx.assertAlive2
    }
  );
  const fontStatus = await evaluate(
    client2,
    'document.fonts.ready.then(() => document.fonts.status)',
    { awaitPromise: true, returnByValue: true, timeoutMs: options.timeoutMs }
  );
  assert(fontStatus === 'loaded', `document.fonts.status 应为 loaded，实际 ${fontStatus}`);
  await waitForCondition(
    client2,
    "document.fonts.status === 'loaded' && document.fonts.check('16px KaTeX_Main') === true",
    {
      timeoutMs: options.timeoutMs,
      description: `${label} KaTeX_Main 字体就绪`,
      beforePoll: ctx.assertAlive2
    }
  );
  await waitTwoFrames(client2, options.timeoutMs);
  return { theme, datasetTheme: theme, fontStatus };
}

async function settleThemeScroll(ctx, label, report) {
  const { measurement, scroll } = await settleChatScroll(ctx.client2, {
    timeoutMs: ctx.options.timeoutMs
  });
  report.scroll = scroll;
  if (measurement.computed) {
    ctx.log(
      `[verify] ${label}：scrollTop=0 时公式未完全可见，按可行区间 [${measurement.computed.lower}, ${measurement.computed.upper}] 调整到 ${measurement.computed.target}`
    );
  }
  assert(
    measurement.fits,
    `公式矩形无法同时完整位于消息区与视口内：${JSON.stringify({
      scroll,
      math: measurement.math,
      computed: measurement.computed ?? null
    })}`
  );
  return scroll;
}

async function collectThemeEvidence(ctx, report, perfResources) {
  const data = await evaluate(ctx.client2, COLLECT_EXPRESSION, {
    awaitPromise: false,
    returnByValue: true,
    timeoutMs: ctx.options.timeoutMs
  });
  assert(data && data.markdown && data.layout && data.fonts, 'DOM 证据表达式返回空');
  report.datasetTheme = data.datasetTheme ?? null;
  report.viewport = data.viewport ?? report.viewport;
  report.hash = data.hash ?? null;
  report.layout = data.layout;
  report.markdown = data.markdown;
  report.fonts = data.fonts;
  report.scroll = { ...(report.scroll ?? {}), ...(data.scroll ?? {}) };
  perfResources.splice(
    0,
    perfResources.length,
    ...(Array.isArray(data.performanceResources) ? data.performanceResources : [])
  );
  return data;
}

async function validateThemeReport(ctx, theme, label, report) {
  await ctx.runner.check(
    `${label}：主题、标题、Markdown 结构与 2 个 KaTeX 公式排版 DOM`,
    async () => assertThemeMarkdown(report, theme)
  );
  await ctx.runner.check(
    `${label}：安全与样式边界（无危险节点、仅 KaTeX 内联样式）`,
    async () => assertSafetyBoundaries(report)
  );
  await ctx.runner.check(
    `${label}：文本无原始 $ / 裸 LaTeX 残留与降级回退`,
    async () => assertNoRawMathFallback(report)
  );
  await ctx.runner.check(
    `${label}：2 个公式矩形非零且完整位于消息区与视口内`,
    async () => assertFormulaGeometry(report)
  );
  await ctx.runner.check(
    `${label}：KaTeX 字体加载完成（document.fonts.status=loaded，KaTeX_Main loaded）`,
    async () => assertFonts(report)
  );
  await ctx.runner.check(
    `${label}：布局与溢出检查（右侧栏/输入区/消息区/页面滚动）`,
    async () => assertLayout(report)
  );
}

async function captureThemeScreenshot(ctx, theme, report) {
  const { options, outDir } = ctx;
  await sleep(200);
  const filePath = path.join(
    outDir,
    `chat-markdown-${theme}-${options.width}x${options.height}.png`
  );
  const shot = await captureScreenshot(ctx.client2, {
    filePath,
    width: options.width,
    height: options.height,
    timeoutMs: options.timeoutMs,
    log: ctx.log
  });
  const buffer = await readFile(filePath);
  const dims = readPngDimensions(buffer);
  assert(
    dims.width === options.width && dims.height === options.height,
    `截图尺寸不符：期望 ${options.width}x${options.height}，实际 ${dims.width}x${dims.height}`
  );
  assert(
    buffer.length > 0 && buffer.length === shot.bytes,
    `截图字节数异常：文件 ${buffer.length}，返回 ${shot.bytes}`
  );
  const summary = {
    theme,
    path: toRepoRelativePosixPath(ctx.root, filePath),
    width: dims.width,
    height: dims.height,
    bytes: buffer.length,
    sha256: sha256Hex(buffer)
  };
  report.screenshot = summary;
  ctx.screenshotAbsPaths[theme] = filePath;
  ctx.evidence.screenshots.push(summary);
  return summary;
}

function recordThemeNetwork(report, { requestSlice, perfResources }) {
  const externalSlice = requestSlice.filter(isExternalUrl);
  const externalPerf = perfResources.filter(isExternalUrl);
  report.network = {
    requestCount: requestSlice.length,
    requests: uniqueSorted(requestSlice),
    externalRequests: uniqueSorted(externalSlice),
    resourceCount: perfResources.length,
    externalResources: uniqueSorted(externalPerf)
  };
  return { externalSlice, externalPerf };
}

async function runTheme(ctx, theme) {
  const label = theme === 'dark' ? '暗色' : '亮色';
  const report = ctx.evidence[theme];
  const requestStart = ctx.monitor2.requests.length;
  const perfResources = ctx.themePerformanceResources[theme];
  ctx.setStage(`theme-${theme}`);

  const prepResult = await ctx.runner.check(
    `${label}：切换主题、重载并等待夹具/公式/字体就绪`,
    async () => prepareTheme(ctx, theme, label)
  );
  if (prepResult.ok) {
    ctx.setStage(`theme-${theme}-scroll`);
    await ctx.runner.check(
      `${label}：定位 .chat-messages 滚动使 2 个公式完整可见`,
      async () => settleThemeScroll(ctx, label, report)
    );

    ctx.setStage(`theme-${theme}-collect`);
    const collectResult = await ctx.runner.check(
      `${label}：采集 Markdown/公式/字体/布局 DOM 证据`,
      async () => collectThemeEvidence(ctx, report, perfResources)
    );
    if (collectResult.ok) {
      ctx.setStage(`theme-${theme}-validate`);
      await validateThemeReport(ctx, theme, label, report);
    }

    ctx.setStage(`theme-${theme}-screenshot`);
    await ctx.runner.check(
      `${label}：截取 ${ctx.options.width}x${ctx.options.height} PNG 并校验尺寸/哈希`,
      async () => captureThemeScreenshot(ctx, theme, report)
    );
  }

  ctx.setStage(`theme-${theme}-network`);
  const requestSlice = ctx.monitor2.requests.slice(requestStart);
  const { externalSlice, externalPerf } = recordThemeNetwork(report, {
    requestSlice,
    perfResources
  });
  if (prepResult.ok) {
    await ctx.runner.check(`${label}：本主题窗口仅本地资源、无外部网络请求`, async () => {
      assert(
        requestSlice.length > 0,
        '本主题窗口未观测到任何资源请求（Network 域可能未记录重载）'
      );
      assert(
        externalSlice.length === 0,
        `本主题出现外部请求：${uniqueSorted(externalSlice).join(', ')}`
      );
      assert(
        externalPerf.length === 0,
        `本主题 performance 资源出现外部地址：${uniqueSorted(externalPerf).join(', ')}`
      );
    });
  }
}

export async function runThemeStage(ctx) {
  for (const theme of THEMES) {
    await runTheme(ctx, theme);
  }
}
