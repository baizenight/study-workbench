// verify-drawing-ui.mjs 命令行参数解析与帮助文本。
import { DEFAULT_OUT_DIR } from './fixture.mjs';

export const DEFAULT_OPTIONS = Object.freeze({
  skipBuild: false,
  keepData: false,
  json: false,
  outDir: DEFAULT_OUT_DIR,
  width: 1512,
  height: 982,
  timeoutMs: 60000,
  help: false
});

export function parseCliArgs(argv = []) {
  const options = { ...DEFAULT_OPTIONS };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--help' || arg === '-h') options.help = true;
    else if (arg === '--skip-build') options.skipBuild = true;
    else if (arg === '--keep-data') options.keepData = true;
    else if (arg === '--json') options.json = true;
    else if (arg === '--out-dir') options.outDir = argv[++index];
    else if (arg === '--width') options.width = Number(argv[++index]);
    else if (arg === '--height') options.height = Number(argv[++index]);
    else if (arg === '--timeout') options.timeoutMs = Number(argv[++index]);
    else throw new Error(`未知参数：${arg}`);
  }
  if (!options.outDir) throw new Error('--out-dir 需要路径');
  for (const key of ['width', 'height', 'timeoutMs']) {
    if (!Number.isFinite(options[key]) || options[key] <= 0) {
      throw new Error(`参数 ${key} 无效`);
    }
  }
  return options;
}

export function formatHelp() {
  return [
    '用法：node scripts/verify-drawing-ui.mjs [选项]',
    '',
    '选项：',
    '  --skip-build        跳过构建（复用已有 dist）',
    '  --keep-data         保留临时数据目录用于排查',
    '  --json              以 JSON 输出证据',
    '  --out-dir <dir>     截图输出目录（默认 docs/ui/screenshots）',
    '  --width <px>        视口宽度（默认 1512）',
    '  --height <px>       视口高度（默认 982）',
    '  --timeout <ms>      单步超时（默认 60000）',
    '  --help, -h          显示帮助'
  ].join('\n');
}
