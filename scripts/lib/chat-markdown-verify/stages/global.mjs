// 全局阶段：跨窗口网络与诊断检查，以及截图产物复核。
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { assert, readPngDimensions } from '../../electron-harness.mjs';
import { isExternalUrl, sha256Hex, uniqueSorted } from '../helpers.mjs';

async function verifyGlobalNetwork(ctx) {
  const { runner, monitor1, monitor2, themePerformanceResources } = ctx;
  await runner.check('全局网络：全程无外部 http(s)/ws 请求（仅本地资源）', async () => {
    const allRequests = [...monitor1.requests, ...monitor2.requests];
    const external = uniqueSorted([
      ...monitor1.externalRequests,
      ...monitor2.externalRequests,
      ...allRequests.filter(isExternalUrl),
      ...themePerformanceResources.dark.filter(isExternalUrl),
      ...themePerformanceResources.light.filter(isExternalUrl)
    ]);
    assert(external.length === 0, `检测到外部请求：${external.slice(0, 5).join(', ')}`);
    const unusual = uniqueSorted(
      allRequests.filter((url) => !/^(file:|about:|data:|blob:)/i.test(url))
    );
    assert(
      unusual.length === 0,
      `检测到非本地协议请求：${unusual.slice(0, 5).join(', ')}`
    );
    assert(allRequests.length > 0, '未观测到任何本地资源请求');
  });
}

async function verifyGlobalDiagnostics(ctx) {
  const { runner, monitor1, monitor2 } = ctx;
  await runner.check('全局诊断：无未捕获异常、console.error、日志错误与意外弹窗', async () => {
    const exceptions = [...monitor1.exceptions, ...monitor2.exceptions];
    const consoleErrors = [...monitor1.consoleErrors, ...monitor2.consoleErrors];
    const logErrors = [...monitor1.logErrors, ...monitor2.logErrors];
    const dialogs = [...monitor1.dialogs, ...monitor2.dialogs];
    assert(exceptions.length === 0, `页面未捕获异常：${exceptions.join(' | ')}`);
    assert(consoleErrors.length === 0, `console.error：${consoleErrors.join(' | ')}`);
    assert(logErrors.length === 0, `日志错误：${logErrors.join(' | ')}`);
    assert(dialogs.length === 0, `意外弹窗：${dialogs.join(' | ')}`);
  });
}

async function verifyScreenshotArtifacts(ctx) {
  const { runner, options, evidence, root, screenshotAbsPaths } = ctx;
  await runner.check('截图产物：暗色与亮色各 1 张且文件/尺寸/哈希可复核', async () => {
    assert(
      evidence.screenshots.length === 2,
      `应有 2 张截图（dark/light），实际 ${evidence.screenshots.length} 张`
    );
    const themes = evidence.screenshots.map((shot) => shot.theme).sort().join(',');
    assert(themes === 'dark,light', `截图主题应为 dark,light，实际 ${themes}`);
    for (const shot of evidence.screenshots) {
      const absPath = screenshotAbsPaths[shot.theme] ?? path.resolve(root, shot.path);
      const buffer = await readFile(absPath);
      const dims = readPngDimensions(buffer);
      assert(
        dims.width === options.width && dims.height === options.height,
        `${shot.theme} 截图尺寸不符：${dims.width}x${dims.height}`
      );
      assert(buffer.length === shot.bytes, `${shot.theme} 截图字节数不符`);
      assert(sha256Hex(buffer) === shot.sha256, `${shot.theme} 截图 sha256 不复核一致`);
    }
  });
}

export async function runGlobalChecksStage(ctx) {
  ctx.setStage('global');
  await verifyGlobalNetwork(ctx);
  await verifyGlobalDiagnostics(ctx);
  await verifyScreenshotArtifacts(ctx);
}
