#!/usr/bin/env node
// Ticket 16 真机验收：对话内 Mermaid / SVG / 函数图 / 几何图渲染、保存为产物、
// 产物面板重新打开渲染、Electron 重启后产物持久化与离线（无外部请求）验证。
//
// 薄入口仅负责 CLI 分发；实现拆分在 scripts/lib/drawing-verify/：
//   cli（参数/帮助）、fixture（固定元信息与夹具）、probes（页面注入表达式）、
//   browser（页面交互）、capture（截图证据）、session（Electron 会话）、
//   report（证据默认值与摘要）、stages/*（构建/启动/主题/产物/重启/清理）与 pipeline（阶段编排）。
//
// 用法：
//   node scripts/verify-drawing-ui.mjs [--skip-build] [--keep-data] [--json]
//                                      [--out-dir docs/ui/screenshots]
//                                      [--width 1512] [--height 982]
//                                      [--timeout 60000] [--help|-h]

import { errorMessage, isMainModule, resolveRootFromMetaUrl } from './lib/electron-harness.mjs';
import { parseCliArgs, formatHelp } from './lib/drawing-verify/cli.mjs';
import { runVerification } from './lib/drawing-verify/pipeline.mjs';
import { formatSummary } from './lib/drawing-verify/report.mjs';
import { createLogger } from './lib/digest-verify/runtime.mjs';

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
  try {
    const { evidence, evidencePath, outDir } = await runVerification(options, { root, log });
    if (options.json) {
      process.stdout.write(`${JSON.stringify(evidence, null, 2)}\n`);
    } else {
      process.stdout.write(`${formatSummary(evidence)}\n`);
    }
    process.exitCode = evidence.ok ? 0 : 1;
  } catch (error) {
    process.stderr.write(`验证脚本异常：${errorMessage(error)}\n`);
    process.exitCode = 1;
  }
}

if (isMainModule(import.meta.url)) {
  await cliMain();
}
