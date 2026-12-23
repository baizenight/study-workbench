#!/usr/bin/env node
// Ticket 03c 真机验收：Composer 模型选择器、模型配置清单、对话中切换模型（保留上下文）、重启持久化、暗/亮截图。
//
// 用法：
//   node scripts/verify-chat-model-ui.mjs [--skip-build] [--keep-data] [--json]
//                                         [--out-dir docs/ui/screenshots]
//                                         [--width 1512] [--height 982]
//                                         [--timeout 60000] [--help|-h]

import { errorMessage, isMainModule, resolveRootFromMetaUrl } from './lib/electron-harness.mjs';
import { parseArgv, parsePositiveInteger } from './lib/verify-cli.mjs';
import { createLogger } from './lib/digest-verify/runtime.mjs';
import { runVerification } from './lib/chat-model-verify/pipeline.mjs';

const DEFAULT_OPTIONS = Object.freeze({
  skipBuild: false,
  keepData: false,
  json: false,
  help: false,
  outDir: null,
  width: 1512,
  height: 982,
  timeoutMs: 60000
});

function parseCliArgs(argv = []) {
  return parseArgv(argv, {
    defaults: DEFAULT_OPTIONS,
    aliases: { '-h': '--help' },
    booleanOptions: {
      '--skip-build': 'skipBuild',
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
    'Ticket 03c 对话模型选择与切换真机验收（Node 22+，复用 scripts/lib/electron-harness.mjs）',
    '',
    '用法：',
    '  node scripts/verify-chat-model-ui.mjs [选项]',
    '',
    '选项：',
    '  --out-dir <dir>       截图输出目录（默认 docs/ui/screenshots）',
    '  --width <px>          视口宽度（默认 1512）',
    '  --height <px>         视口高度（默认 982）',
    '  --skip-build          跳过构建，仅校验现有 dist/ 与 dist-electron/ 产物',
    '  --keep-data           保留隔离的临时数据目录与 Chromium profile',
    '  --timeout <ms>        等待与操作超时（默认 60000）',
    '  --json                仅向 stdout 输出完整证据 JSON（日志走 stderr）',
    '  -h, --help            显示本帮助',
    '',
    '输出：',
    '  证据文件：docs/ui/chat-model-evidence.json',
    '  截图：    docs/ui/screenshots/chat-model-{dark,light}-<width>x<height>.png',
    '            docs/ui/screenshots/chat-model-guidance-dark-<width>x<height>.png',
    '',
    '说明：',
    '  启动本机 127.0.0.1 临时 OpenAI 兼容模拟服务（无真实网络、无真实 API Key），',
    '  在隔离数据目录中通过真实 Electron + 主进程 AI SDK ToolLoopAgent 完成：',
    '  无配置指引 → 创建 A/B 模型 → 默认模型 A 首轮 → 切换 B 次轮保留上下文 →',
    '  切回默认再选 B → 暗/亮主题截图 → 重启后选择与历史保留 → 第三轮仍用 B。'
  ].join('\n');
}

function formatSummary(evidence, { evidencePath }) {
  const lines = [];
  lines.push('超级备考学习系统 · 对话模型选择与切换真机验收');
  lines.push(`结论：${evidence.ok ? '通过' : '失败'}`);
  lines.push(`视口：${evidence.viewport.width}x${evidence.viewport.height}`);
  lines.push(`证据：${evidencePath}`);
  lines.push('');
  for (const check of evidence.checks) {
    lines.push(`${check.ok ? '✓' : '✗'} ${check.name}${check.ok ? '' : `：${check.error}`}`);
  }
  lines.push('');
  lines.push(`截图：${evidence.screenshots.length} 张`);
  for (const shot of evidence.screenshots) {
    lines.push(`  - ${shot.theme}：${shot.path}（${shot.width}x${shot.height}，${shot.bytes} 字节）`);
  }
  lines.push(`外部请求：${evidence.network.externalRequests?.length ?? 0} 条；模拟模型请求：${evidence.network.mockModelRequests ?? 0} 条`);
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
