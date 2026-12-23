#!/usr/bin/env node
// Ticket 10 真机验收：每日灵感生成与缓存、换一批、取材规则、无模型引导、失败重试、
// 不在后台生成、重启持久化、暗/亮截图与 evidence JSON。
//
// 用法：
//   node scripts/verify-inspiration-ui.mjs [--out-dir docs/ui/screenshots]
//                                          [--width 1440] [--height 900]
//                                          [--timeout 60000] [--rebuild]
//                                          [--keep-data] [--json] [--help|-h]

import { errorMessage, isMainModule, resolveRootFromMetaUrl } from './lib/electron-harness.mjs';
import { parseArgv, parsePositiveInteger } from './lib/verify-cli.mjs';
import { createLogger } from './lib/digest-verify/runtime.mjs';
import { runVerification } from './lib/inspiration-verify/pipeline.mjs';

const DEFAULT_OPTIONS = Object.freeze({
  rebuild: false,
  keepData: false,
  json: false,
  help: false,
  outDir: null,
  width: 1440,
  height: 900,
  timeoutMs: 60000
});

function parseCliArgs(argv = []) {
  return parseArgv(argv, {
    defaults: DEFAULT_OPTIONS,
    aliases: { '-h': '--help' },
    booleanOptions: {
      '--rebuild': 'rebuild',
      '--keep-data': 'keepData',
      '--json': 'json',
      '--help': 'help'
    },
    valueOptions: {
      '--out-dir': { key: 'outDir' },
      '--width': { key: 'width', parse: parsePositiveInteger },
      '--height': { key: 'height', parse: parsePositiveInteger },
      '--timeout': { key: 'timeoutMs', parse: parsePositiveInteger }
    }
  });
}

function formatHelp() {
  return [
    'Ticket 10 每日灵感真机验收（Node 22+，复用 scripts/lib/electron-harness.mjs）',
    '',
    '用法：',
    '  node scripts/verify-inspiration-ui.mjs [选项]',
    '',
    '选项：',
    '  --out-dir <dir>       截图输出目录（默认 docs/ui/screenshots）',
    '  --width <px>          视口宽度（默认 1440）',
    '  --height <px>         视口高度（默认 900）',
    '  --timeout <ms>        等待与操作超时（默认 60000）',
    '  --rebuild             运行前重新构建主进程与渲染层（默认直接校验并使用现有 dist/dist-electron）',
    '  --keep-data           保留隔离的临时数据目录与 Chromium profile',
    '  --json                仅向 stdout 输出完整证据 JSON（日志走 stderr）',
    '  -h, --help            显示本帮助',
    '',
    '输出：',
    '  证据文件：docs/ui/inspiration-evidence.json',
    '  截图：    docs/ui/screenshots/inspiration-*-<width>x<height>.png',
    '',
    '说明：',
    '  使用隔离数据目录启动真实 Electron 窗口并启用 CDP，仅启动本机 127.0.0.1 临时 mock',
    '  模型服务（不访问外网、不需要真实 API Key）。覆盖：无模型引导、配置模型后不在个人页',
    '  后台生成、首次打开主页生成并缓存、同日重载/重启不重复调用模型、换一批更新缓存、',
    '  最近预设与近 7 天计时科目取材规则、失败提示与重试、暗/亮主题截图。'
  ].join('\n');
}

function formatSummary(evidence, { evidencePath }) {
  const lines = [];
  lines.push('超级备考学习系统 · 每日灵感真机验收');
  lines.push(`结论：${evidence.ok ? '通过' : '失败'}`);
  lines.push(`耗时：${((evidence.durationMs ?? 0) / 1000).toFixed(1)}s`);
  lines.push(`视口：${evidence.viewport.width}x${evidence.viewport.height}`);
  lines.push(`证据：${evidencePath}`);
  lines.push('');
  for (const check of evidence.checks) {
    lines.push(`${check.ok ? '✓' : '✗'} ${check.name}${check.ok ? '' : `：${check.error}`}`);
  }
  lines.push('');
  lines.push(`截图：${evidence.screenshots.length} 张`);
  for (const shot of evidence.screenshots) {
    lines.push(`  - [${shot.theme}] ${shot.path}（${shot.width}x${shot.height}，${shot.bytes} 字节）`);
  }
  lines.push(
    `外部请求：${evidence.network.externalRequests?.length ?? 0} 条；模拟模型请求：${evidence.network.mockModelRequestCount ?? 0} 条`
  );
  return lines.join('\n');
}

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
  options.command = ['node scripts/verify-inspiration-ui.mjs', ...process.argv.slice(2)].join(' ').trim();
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
