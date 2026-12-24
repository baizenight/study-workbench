#!/usr/bin/env node
// Ticket 05 真机验收入口（薄 CLI）：管理页/启停/导入导出/自动工具调用/手动技巧入口与重启持久化。
import { errorMessage, isMainModule, resolveRootFromMetaUrl } from './lib/electron-harness.mjs';
import { createLogger } from './lib/digest-verify/runtime.mjs';
import { formatHelp, formatSummary, parseCliArgs } from './lib/skill-verify/cli.mjs';
import { runVerification } from './lib/skill-verify/pipeline.mjs';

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
  options.command = ['node scripts/verify-skills-ui.mjs', ...process.argv.slice(2)].join(' ').trim();
  const root = resolveRootFromMetaUrl(import.meta.url);
  try {
    const { evidence, evidencePath } = await runVerification(options, { root, log });
    if (options.json) {
      process.stdout.write(`${JSON.stringify(evidence, null, 2)}\n`);
    } else {
      process.stdout.write(`${formatSummary(evidence, { evidencePath })}\n`);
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
