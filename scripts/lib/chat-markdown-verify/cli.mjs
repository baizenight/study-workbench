// verify-chat-markdown-ui.mjs 命令行参数解析与帮助文本。
import { parseArgv, parsePositiveInteger } from '../verify-cli.mjs';
import { COMMAND_TEXT, EVIDENCE_RELATIVE_PATH } from './fixture.mjs';

export const DEFAULT_OPTIONS = Object.freeze({
  skipBuild: false,
  keepData: false,
  json: false,
  help: false,
  outDir: null,
  width: 1512,
  height: 982,
  timeoutMs: 60000
});

export function parseCliArgs(argv = []) {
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

export function formatHelp() {
  return [
    'Ticket 03b 对话 Markdown + KaTeX 真机验收（Node 22+，复用 scripts/lib/electron-harness.mjs）',
    '',
    '用法：',
    `  ${COMMAND_TEXT} [选项]`,
    '',
    '选项：',
    `  --out-dir <dir>       截图输出目录（默认 docs/ui/screenshots；相对路径从当前目录解析）`,
    `  --width <px>          视口宽度（默认 ${DEFAULT_OPTIONS.width}）`,
    `  --height <px>         视口高度（默认 ${DEFAULT_OPTIONS.height}）`,
    '  --skip-build          跳过构建，仅校验现有 dist/ 与 dist-electron/ 产物',
    '  --keep-data           保留隔离的临时数据目录与 Chromium profile（便于排查）',
    `  --timeout <ms>        等待与操作超时（默认 ${DEFAULT_OPTIONS.timeoutMs}）`,
    '  --json                仅向 stdout 输出完整证据 JSON（日志与构建输出走 stderr）',
    '  -h, --help            显示本帮助',
    '',
    '输出：',
    `  证据文件：${EVIDENCE_RELATIVE_PATH}（始终写入，失败时也尽量写入）`,
    '  截图：    docs/ui/screenshots/chat-markdown-{dark,light}-<width>x<height>.png',
    '',
    '说明：',
    '  脚本每次创建独立临时目录与 Chromium profile，不读写正式用户数据；',
    '  首次启动只用于解析备考工作区 ID，关闭后写入 threads.json 夹具，再二次启动复用同一数据目录；',
    '  验证暗色与亮色主题下的真实 KaTeX 排版 DOM、字体加载、公式可见性/无裁剪、安全边界、',
    '  布局溢出与零外部网络请求；全部检查通过时退出码为 0。'
  ].join('\n');
}
