import { parseArgv, parsePositiveInteger } from '../verify-cli.mjs';
import { DEFAULT_OPTIONS } from './constants.mjs';

export function parseCliArgs(argv = []) {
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

export function formatHelp() {
  return [
    'Ticket 05 技巧系统真机验收（Node 22+，复用 scripts/lib/electron-harness.mjs）',
    '',
    '用法：',
    '  node scripts/verify-skills-ui.mjs [选项]',
    '',
    '选项：',
    '  --out-dir <dir>       截图输出目录（默认 docs/ui/screenshots）',
    '  --width <px>          视口宽度（默认 1440）',
    '  --height <px>         视口高度（默认 900）',
    '  --timeout <ms>        等待与操作超时（默认 60000）',
    '  --rebuild             运行前重新构建主进程与渲染层',
    '  --keep-data           保留隔离的临时数据目录与 Chromium profile',
    '  --json                仅向 stdout 输出完整证据 JSON（日志走 stderr）',
    '  -h, --help            显示本帮助',
    '',
    '输出：',
    '  证据文件：docs/ui/skills-evidence.json',
    '  截图：    docs/ui/screenshots/skills-<view>-<theme?>-<width>x<height>.png',
    '',
    '说明：',
    '  使用隔离数据目录启动真实 Electron 窗口并启用 CDP；启动本机 127.0.0.1 临时 OpenAI',
    '  兼容模拟服务（无真实网络、无真实 API Key）。覆盖：技巧管理页签 10 个内置技巧与',
    '  启停/新建/编辑/删除/导入导出、输入框手动技巧入口、自动技巧工具调用与手动技巧注入、',
    '  禁用技巧过滤、暗/亮主题、重启持久化。'
  ].join('\n');
}

export function formatSummary(evidence, { evidencePath }) {
  const lines = [];
  lines.push('超级备考学习系统 · 技巧系统与管理页真机验收');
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
