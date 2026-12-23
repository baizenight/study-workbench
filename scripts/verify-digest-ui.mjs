#!/usr/bin/env node
// Ticket 13 真机 Electron 验证脚本入口：本地消化后的资料详情渲染、复制与安全边界。
//
// 实现拆分在 scripts/lib/digest-verify/：cli（参数/帮助）、runtime（Electron/CDP 运行时）、
// selectors（全部页面选择器与表达式）、expectations（断言）、stages/*（准备/启动/资料库/详情/全局检查）。
// 复用 scripts/lib/electron-harness.mjs 与已安装的 electron，不修改 smoke.mjs。
//
// 用法：
//   pnpm build
//   node scripts/verify-digest-ui.mjs [--skip-build] [--keep-data] [--json]
//                                     [--out-dir docs/ui/screenshots]
//                                     [--width 1512] [--height 982]
//                                     [--timeout 60000] [--digest-timeout 45000]

import { errorMessage, isMainModule, resolveRootFromMetaUrl } from './lib/electron-harness.mjs';
import { formatHelp, parseCliArgs } from './lib/digest-verify/cli.mjs';
import { createFailureResult, runVerification } from './lib/digest-verify/pipeline.mjs';
import { cleanupRuntime, createLogger, createState } from './lib/digest-verify/runtime.mjs';
import { formatSummary } from './lib/digest-verify/summary.mjs';

async function cliMain() {
  const log = createLogger();
  let options;
  try {
    options = parseCliArgs(process.argv.slice(2));
  } catch (error) {
    process.stderr.write(`参数错误：${errorMessage(error)}\n\n${formatHelp()}\n`);
    process.exitCode = 2;
    return;
  }
  if (options.help) {
    process.stdout.write(`${formatHelp()}\n`);
    return;
  }

  const root = resolveRootFromMetaUrl(import.meta.url);
  const state = createState();
  let handlingSignal = false;
  const handleSignal = (signal) => {
    if (handlingSignal) return;
    handlingSignal = true;
    log(`[verify] 收到 ${signal}，正在清理 Electron 与临时目录…`);
    void cleanupRuntime(state, { log })
      .catch(() => {})
      .finally(() => process.exit(130));
  };
  process.once('SIGINT', () => handleSignal('SIGINT'));
  process.once('SIGTERM', () => handleSignal('SIGTERM'));

  let result;
  try {
    result = await runVerification(options, { root, state, log });
  } catch (error) {
    try {
      await cleanupRuntime(state, { log });
    } catch {
      // ignore cleanup failure, report original error below
    }
    result = createFailureResult(error, { root, options, state });
  }

  if (options.json) {
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  } else {
    process.stdout.write(`${formatSummary(result)}\n`);
  }
  process.exitCode = result.ok ? 0 : 1;
}

if (isMainModule(import.meta.url)) {
  await cliMain();
}
