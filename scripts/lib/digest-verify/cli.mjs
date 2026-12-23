// verify-digest-ui.mjs 命令行参数解析与帮助文本（保持既有参数兼容）。
import { parseArgv } from '../verify-cli.mjs';

export const DEFAULT_OPTIONS = Object.freeze({
  skipBuild: false,
  keepData: false,
  outDir: null,
  width: 1512,
  height: 982,
  timeoutMs: 60000,
  digestTimeoutMs: 45000,
  json: false,
  help: false
});

function parsePositiveNumber(raw, arg) {
  const numeric = Number(raw);
  if (!Number.isFinite(numeric) || numeric <= 0) throw new Error(`${arg} 参数非法：${raw}`);
  return Math.round(numeric);
}

export function parseCliArgs(argv) {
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
      '--width': { key: 'width', parse: parsePositiveNumber },
      '--height': { key: 'height', parse: parsePositiveNumber },
      '--timeout': { key: 'timeoutMs', parse: parsePositiveNumber },
      '--digest-timeout': { key: 'digestTimeoutMs', parse: parsePositiveNumber }
    }
  });
}

export function formatHelp() {
  return [
    'Ticket 13 消化详情真机验证（Node 22+，复用 scripts/lib/electron-harness.mjs）',
    '',
    '用法：',
    '  node scripts/verify-digest-ui.mjs [选项]',
    '',
    '选项：',
    '  --skip-build          跳过构建（默认先执行完整构建并检查 dist 产物）',
    '  --keep-data           保留隔离的临时数据目录以便排查（默认清理）',
    '  --out-dir <dir>       截图输出目录（默认 docs/ui/screenshots）',
    '  --width <px>          视口宽度（默认 1512）',
    '  --height <px>         视口高度（默认 982）',
    '  --timeout <ms>        启动与 UI 检查超时（默认 60000）',
    '  --digest-timeout <ms> 等待消化完成超时（默认 45000）',
    '  --json                输出 JSON 结果',
    '  --help, -h            显示本帮助',
    '',
    '前置条件：',
    '  1. 已执行 node scripts/generate-digest-fixtures.mjs 生成 tests/fixtures/digest/ 夹具',
    '  2. 已实现 ticket 13 本地消化器与详情渲染（否则对应检查会失败）',
    '',
    '输出截图：',
    '  docs/ui/screenshots/digest-detail-rendered-<md|txt|pdf|pptx|malicious>.png',
    '  docs/ui/screenshots/digest-detail-copy-<md|txt|pdf|pptx|malicious>.png'
  ].join('\n');
}
