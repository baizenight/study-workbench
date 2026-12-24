#!/usr/bin/env node
import { exitCodeForEvidence } from './lib/explicit-retrieval-verify/evidence.mjs';
// Ticket 15 真机 Electron 验收：显式引用检索与出处（127.0.0.1 本地 mock OpenAI 服务，无外网/真实 Key）。
//
// 用法：
//   node scripts/verify-explicit-retrieval-ui.mjs [--skip-build] [--keep-data] [--json]
//                                               [--out-dir docs/ui/screenshots]
//                                               [--width 1512] [--height 982]
//                                               [--timeout 60000] [--digest-timeout 45000]

import { errorMessage, isMainModule, resolveRootFromMetaUrl } from './lib/electron-harness.mjs';
import { createLogger } from './lib/digest-verify/runtime.mjs';
import { formatHelp, parseCliArgs } from './lib/explicit-retrieval-verify/cli.mjs';
import { runVerification } from './lib/explicit-retrieval-verify/pipeline.mjs';
import { formatSummary } from './lib/explicit-retrieval-verify/report.mjs';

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
  options.command = ['node scripts/verify-explicit-retrieval-ui.mjs', ...process.argv.slice(2)]
    .join(' ')
    .trim();
  const root = resolveRootFromMetaUrl(import.meta.url);
  try {
    const { evidence, evidencePath } = await runVerification(options, { root, log });
    if (options.json) process.stdout.write(`${JSON.stringify(evidence, null, 2)}\n`);
    else process.stdout.write(`${formatSummary(evidence, { evidencePath })}\n`);
    process.exitCode = exitCodeForEvidence(evidence);
  } catch (error) {
    log(`[verify] 未预期异常：${errorMessage(error)}`);
    process.exitCode = 1;
  }
}

if (isMainModule(import.meta.url)) {
  await cliMain();
}
