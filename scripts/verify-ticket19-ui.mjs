#!/usr/bin/env node
// Electron DOM 点击 +（拦截系统选择框）并派发 change，验证模型请求、档案和附件检索出处。
// 运行 node scripts/verify-ticket19-ui.mjs [--skip-build] [--keep-data] [--json]
//   [--out-dir docs/ui/screenshots] [--width 1512] [--height 982] [--timeout 60000]
import { errorMessage, isMainModule, resolveRootFromMetaUrl } from './lib/electron-harness.mjs';
import { createLogger } from './lib/digest-verify/runtime.mjs';
import { parseCliArgs } from './lib/ticket19-verify/cli.mjs';
import { runVerification } from './lib/ticket19-verify/evidence.mjs';

async function cliMain() {
  const log = createLogger();
  let options;
  try {
    options = parseCliArgs(process.argv.slice(2));
  } catch (error) {
    process.stderr.write(`参数错误：${errorMessage(error)}\n`);
    process.exitCode = 2;
    return;
  }
  if (options.help) {
    process.stdout.write('Ticket 19 附件、@ 引用与学习档案真机验收（node scripts/verify-ticket19-ui.mjs）\n');
    return;
  }
  const root = resolveRootFromMetaUrl(import.meta.url);
  try {
    const { evidence, evidencePath } = await runVerification(options, { root, log });
    if (options.json) process.stdout.write(`${JSON.stringify(evidence, null, 2)}\n`);
    else {
      const lines = [
        '超级备考学习系统 · Ticket 19 真机验收',
        `结论：${evidence.ok ? '通过' : '失败'}`,
        `证据：${evidencePath}`,
        `截图：${evidence.screenshots.length} 张`,
        ...evidence.checks.map((check) => `${check.ok ? '✓' : '✗'} ${check.name}${check.ok ? '' : `：${check.error}`}`)
      ];
      process.stdout.write(`${lines.join('\n')}\n`);
    }
    process.exitCode = evidence.ok ? 0 : 1;
  } catch (error) {
    log(`[verify] 未预期异常：${errorMessage(error)}`);
    process.exitCode = 1;
  }
}

if (isMainModule(import.meta.url)) await cliMain();
