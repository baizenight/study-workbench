#!/usr/bin/env node
// Ticket 03b 真机验收：对话 Markdown + 本地 KaTeX 公式排版、字体、可见性与暗/亮截图。
//
// 薄入口仅负责 CLI 分发；实现拆分在 scripts/lib/chat-markdown-verify/：
//   cli（参数/帮助）、fixture（固定元信息与夹具）、probes（页面注入表达式）、
//   browser（CDP 导航/滚动）、assertions（主题断言）、report（证据默认值与摘要）、
//   stages/*（构建/启动/夹具、暗/亮主题、全局检查、清理）与 pipeline（阶段编排）。
// 复用 scripts/lib/electron-harness.mjs、scripts/lib/verify-{cli,summary}.mjs 与
// scripts/lib/digest-verify/runtime.mjs，不修改 smoke.mjs。
//
// 用法：
//   node scripts/verify-chat-markdown-ui.mjs [--skip-build] [--keep-data] [--json]
//                                            [--out-dir docs/ui/screenshots]
//                                            [--width 1512] [--height 982]
//                                            [--timeout 60000] [--help|-h]

import { errorMessage, isMainModule, resolveRootFromMetaUrl } from './lib/electron-harness.mjs';
import { formatHelp, parseCliArgs } from './lib/chat-markdown-verify/cli.mjs';
import { runVerification } from './lib/chat-markdown-verify/pipeline.mjs';
import { formatSummary } from './lib/chat-markdown-verify/report.mjs';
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
      process.stdout.write(`${formatSummary(evidence, { root, outDir, evidencePath })}\n`);
    }
    process.exitCode = evidence.ok ? 0 : 1;
  } catch (error) {
    log(`[verify] 未预期异常：${errorMessage(error)}`);
    process.exitCode = 1;
  }
}

if (isMainModule(import.meta.url)) {
  await cliMain();
}
