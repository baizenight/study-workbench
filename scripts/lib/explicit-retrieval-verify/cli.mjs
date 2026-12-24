import { parseArgv, parsePositiveInteger } from '../verify-cli.mjs';
import {
  DEFAULT_TIMEOUTS,
  DEFAULT_VIEWPORT,
  SCRIPT_RELATIVE_PATH
} from './config.mjs';

export const DEFAULT_OPTIONS = Object.freeze({
  skipBuild: false,
  keepData: false,
  json: false,
  help: false,
  outDir: null,
  width: DEFAULT_VIEWPORT.width,
  height: DEFAULT_VIEWPORT.height,
  timeoutMs: DEFAULT_TIMEOUTS.timeoutMs,
  digestTimeoutMs: DEFAULT_TIMEOUTS.digestTimeoutMs
});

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
      '--width': { key: 'width', parse: parsePositiveInteger },
      '--height': { key: 'height', parse: parsePositiveInteger },
      '--timeout': { key: 'timeoutMs', parse: parsePositiveInteger },
      '--digest-timeout': { key: 'digestTimeoutMs', parse: parsePositiveInteger }
    }
  });
}

export function formatHelp() {
  return [
    '用法：node ' + SCRIPT_RELATIVE_PATH + ' [选项]',
    '',
    'Ticket 15 真机 Electron 验收：显式引用检索与出处。',
    '使用 127.0.0.1 本地 mock OpenAI SSE 服务（支持流式 tool_calls），无外网与真实 Key。',
    '',
    '选项：',
    '  --skip-build          跳过 pnpm build（假定已有最新构建产物）',
    '  --keep-data           保留隔离数据目录以便排查',
    '  --json                将完整证据 JSON 输出到 stdout',
    '  --out-dir <dir>       截图输出目录（默认 docs/ui/screenshots）',
    '  --width <px>          视口宽度（默认 1512）',
    '  --height <px>         视口高度（默认 982）',
    '  --timeout <ms>        页面/IPC 超时（默认 60000）',
    '  --digest-timeout <ms> 等待资料消化超时（默认 45000）',
    '  -h, --help            显示帮助'
  ].join('\n');
}
