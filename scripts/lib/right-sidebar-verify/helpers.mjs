// 右侧栏真机验证辅助：参数解析、DOM 探针表达式与工作区/文件点击。
import { assert, evaluate, sleep } from '../electron-harness.mjs';
import { waitForCondition } from '../digest-verify/runtime.mjs';
import { parseArgv, parsePositiveInteger } from '../verify-cli.mjs';

export const PNG_1X1 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

function parseViewport(raw, flag) {
  const value = parsePositiveInteger(raw, flag);
  if (value < 1100) throw new Error(`${flag} 至少为 1100 才能验证可调宽右侧栏，收到「${value}」`);
  return value;
}

export function parseArgs(argv) {
  return parseArgv(argv, {
    defaults: {
      skipBuild: false,
      keepData: false,
      json: false,
      outDir: 'docs/ui/screenshots',
      width: 1512,
      height: 982,
      timeoutMs: 60000
    },
    booleanOptions: {
      '--skip-build': 'skipBuild',
      '--keep-data': 'keepData',
      '--json': 'json',
      '--help': 'help'
    },
    valueOptions: {
      '--out-dir': { key: 'outDir' },
      '--width': { key: 'width', parse: (value, flag) => parseViewport(value, flag) },
      '--height': { key: 'height', parse: (value, flag) => parsePositiveInteger(value, flag) },
      '--timeout': { key: 'timeoutMs', parse: (value, flag) => parsePositiveInteger(value, flag) }
    }
  });
}

export function createMonitor() {
  return {
    requests: [],
    externalRequests: [],
    exceptions: [],
    consoleErrors: [],
    logErrors: [],
    dialogs: []
  };
}

export const previewTextContains = (text) =>
  `(() => { const preview = document.querySelector('#chat-right-panel .workspace-files-preview'); return Boolean(preview && (preview.textContent || '').includes(${JSON.stringify(text)})); })()`;

const findFileButton = (name) =>
  `[...document.querySelectorAll('#chat-right-panel button')].find((button) => { const label = button.querySelector('.workspace-files-item-name'); return Boolean(label && label.textContent === ${JSON.stringify(name)}); })`;

export const fileButtonExists = (name) => `Boolean(${findFileButton(name)})`;

const clickFileButton = (name) =>
  `(() => { const button = ${findFileButton(name)}; if (!button) return false; button.click(); return true; })()`;

export async function waitCycle(client, expression, description, timeoutMs, alive, intervalMs = 120) {
  await waitForCondition(client, expression, {
    timeoutMs,
    description,
    intervalMs,
    beforePoll: alive
  });
}

export async function clickWorkspace(client, timeoutMs, alive, name) {
  const expression = `(() => { const button = [...document.querySelectorAll('.workspace-name-button')].find((candidate) => candidate.getAttribute('title') === ${JSON.stringify(name)}); if (!button) return false; button.click(); return true; })()`;
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    alive();
    const clicked = await evaluate(client, expression, {
      awaitPromise: false,
      returnByValue: true,
      timeoutMs: 5000
    });
    if (clicked) return;
    await sleep(150);
  }
  throw new Error(`未找到工作区按钮：${name}`);
}

export async function clickFile(client, timeoutMs, alive, name) {
  await waitCycle(client, fileButtonExists(name), `右侧栏出现文件 ${name}`, timeoutMs, alive);
  const clicked = await evaluate(client, clickFileButton(name), {
    awaitPromise: false,
    returnByValue: true,
    timeoutMs: 5000
  });
  assert(clicked === true, `无法点击文件按钮 ${name}`);
}
