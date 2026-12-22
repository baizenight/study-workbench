// verify-digest-ui.mjs 命令行参数解析与帮助文本（保持既有参数兼容）。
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

export function parseCliArgs(argv) {
  const options = { ...DEFAULT_OPTIONS };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--skip-build') options.skipBuild = true;
    else if (arg === '--keep-data') options.keepData = true;
    else if (arg === '--json') options.json = true;
    else if (arg === '--help' || arg === '-h') options.help = true;
    else if (arg === '--out-dir') {
      const value = argv[index + 1];
      if (!value) throw new Error('--out-dir 缺少目录参数');
      options.outDir = value;
      index += 1;
    } else if (arg === '--width' || arg === '--height' || arg === '--timeout' || arg === '--digest-timeout') {
      const value = argv[index + 1];
      if (!value) throw new Error(`${arg} 缺少数值参数`);
      const numeric = Number(value);
      if (!Number.isFinite(numeric) || numeric <= 0) throw new Error(`${arg} 参数非法：${value}`);
      index += 1;
      if (arg === '--width') options.width = Math.round(numeric);
      else if (arg === '--height') options.height = Math.round(numeric);
      else if (arg === '--timeout') options.timeoutMs = Math.round(numeric);
      else options.digestTimeoutMs = Math.round(numeric);
    } else {
      throw new Error(`未知参数：${arg}`);
    }
  }
  return options;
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
