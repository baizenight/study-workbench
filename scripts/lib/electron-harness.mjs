// 零依赖的 Electron 真机冒烟辅助库：只使用 Node 22 内置模块与全局 fetch / WebSocket。
// 这个文件不导入 electron，也不在导入时执行任何副作用；便于直接用 node 导入做纯函数自测。

import { spawn } from 'node:child_process';
import { mkdir, rm, stat, writeFile } from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

export { sleep };

export const DEFAULT_OPTIONS = Object.freeze({
  outDir: null,
  width: 1512,
  height: 982,
  skipBuild: false,
  screenshotsOnly: false,
  keepData: false,
  timeoutMs: 30000,
  json: false,
  help: false
});

export const PRODUCT_TITLE = '香香软软小南梁专属可爱学习大集吧';
export const WORKBENCH_API_KEYS = Object.freeze([
  'createWorkspace',
  'deleteWorkspace',
  'getSnapshot',
  'renameWorkspace',
  'selectWorkspace',
  'setActiveMode',
  'setTheme'
]);
export const WINDOW_CONTROLS_API_KEYS = Object.freeze([
  'close',
  'getState',
  'minimize',
  'onStateChanged',
  'toggleMaximize'
]);

// ---------------------------------------------------------------------------
// 通用工具
// ---------------------------------------------------------------------------

export function errorMessage(error) {
  if (error instanceof Error) return error.message;
  if (typeof error === 'string') return error;
  try {
    return JSON.stringify(error);
  } catch {
    return String(error);
  }
}

function describeValue(value) {
  if (value === undefined) return 'undefined';
  try {
    const json = JSON.stringify(value);
    return json === undefined ? String(value) : json;
  } catch {
    return String(value);
  }
}

export function assert(condition, message) {
  if (!condition) throw new Error(message);
  return condition;
}

export function assertEqual(actual, expected, label) {
  if (!Object.is(actual, expected)) {
    throw new Error(`${label}：期望 ${describeValue(expected)}，实际 ${describeValue(actual)}`);
  }
  return actual;
}

export function assertDeepEqual(actual, expected, label) {
  const actualText = describeValue(actual);
  const expectedText = describeValue(expected);
  if (actualText !== expectedText) {
    throw new Error(`${label}：期望 ${expectedText}，实际 ${actualText}`);
  }
  return actual;
}

export function resolveRootFromMetaUrl(metaUrl) {
  const scriptDir = path.dirname(fileURLToPath(metaUrl));
  return path.resolve(scriptDir, '..');
}

export function isMainModule(metaUrl, entry = process.argv[1]) {
  if (!entry) return false;
  const a = path.resolve(entry);
  const b = path.resolve(fileURLToPath(metaUrl));
  return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
}

// ---------------------------------------------------------------------------
// CLI 参数
// ---------------------------------------------------------------------------

function parsePositiveInteger(raw, flag) {
  const text = String(raw);
  if (!/^\d+$/.test(text)) {
    throw new Error(`${flag} 需要正整数，收到「${text}」`);
  }
  const value = Number(text);
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new Error(`${flag} 需要正整数，收到「${text}」`);
  }
  return value;
}

export function parseArgs(argv = []) {
  const options = { ...DEFAULT_OPTIONS };
  const booleanFlags = new Map([
    ['--skip-build', 'skipBuild'],
    ['--screenshots-only', 'screenshotsOnly'],
    ['--keep-data', 'keepData'],
    ['--json', 'json'],
    ['--help', 'help'],
    ['-h', 'help']
  ]);

  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (typeof token !== 'string' || token.length === 0) {
      throw new Error('参数必须是非空字符串');
    }

    let name = token;
    let inlineValue;
    if (token.startsWith('--')) {
      const eq = token.indexOf('=');
      if (eq > 2) {
        name = token.slice(0, eq);
        inlineValue = token.slice(eq + 1);
      }
    }

    if (booleanFlags.has(name)) {
      if (inlineValue !== undefined) throw new Error(`${name} 不接受取值`);
      options[booleanFlags.get(name)] = true;
      continue;
    }

    if (name === '--out' || name === '--width' || name === '--height' || name === '--timeout') {
      let value = inlineValue;
      if (value === undefined) {
        if (index + 1 >= argv.length) throw new Error(`${name} 缺少取值`);
        value = argv[index + 1];
        if (typeof value !== 'string' || value.startsWith('--')) {
          throw new Error(`${name} 缺少取值`);
        }
        index += 1;
      }
      if (value.length === 0) throw new Error(`${name} 缺少取值`);
      if (name === '--out') options.outDir = value;
      else if (name === '--width') options.width = parsePositiveInteger(value, name);
      else if (name === '--height') options.height = parsePositiveInteger(value, name);
      else options.timeoutMs = parsePositiveInteger(value, name);
      continue;
    }

    throw new Error(`未知参数：${token}`);
  }

  return options;
}

export function formatHelp() {
  return [
    '用法：node scripts/smoke.mjs [选项]',
    '',
    '对生产构建的 Electron 应用执行真机冒烟、主题切换验证与主页截图（暗色 + 浅色）。',
    '',
    '选项：',
    `  --out <dir>          截图输出目录（默认：<工作树>/docs/ui/screenshots）`,
    `  --width <n>          视口宽度（默认：${DEFAULT_OPTIONS.width}）`,
    `  --height <n>         视口高度（默认：${DEFAULT_OPTIONS.height}）`,
    '  --skip-build         跳过构建，直接使用现有 dist/ 与 dist-electron/',
    '  --screenshots-only   仅启动检查、主题切换、验证与两张截图，跳过写操作 CRUD',
    '  --keep-data          保留临时数据目录与 Chromium profile（便于排查）',
    `  --timeout <ms>       等待与步骤超时（默认：${DEFAULT_OPTIONS.timeoutMs}）`,
    '  --json               仅向 stdout 输出最终 JSON 结果（日志与构建输出走 stderr）',
    '  -h, --help           显示本帮助',
    '',
    '示例：',
    '  node scripts/smoke.mjs',
    '  node scripts/smoke.mjs --skip-build --screenshots-only --out docs/ui/screenshots',
    '  node scripts/smoke.mjs --width 1280 --height 800 --json',
    '',
    '说明：脚本每次都会创建独立的临时数据目录与 Chromium profile，不读写正式用户数据；',
    '      Electron 进程只按本次启动的 PID 结束，不会按镜像名结束其它 Electron 进程。'
  ].join('\n');
}

// ---------------------------------------------------------------------------
// PNG / CSP 纯函数
// ---------------------------------------------------------------------------

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** 读取 PNG IHDR 中的实际宽度/高度（字节 16/20 大端），并校验 PNG 签名。 */
export function readPngDimensions(input) {
  const buffer = Buffer.isBuffer(input) ? input : Buffer.from(input ?? []);
  if (buffer.length < 24) {
    throw new Error(`PNG 数据过短（${buffer.length} 字节）`);
  }
  if (!buffer.subarray(0, 8).equals(PNG_SIGNATURE)) {
    throw new Error('PNG 签名无效');
  }
  const chunkType = buffer.subarray(12, 16).toString('ascii');
  if (chunkType !== 'IHDR') {
    throw new Error(`PNG 首个数据块不是 IHDR（实际为 ${JSON.stringify(chunkType)}）`);
  }
  const width = buffer.readUInt32BE(16);
  const height = buffer.readUInt32BE(20);
  if (width <= 0 || height <= 0) {
    throw new Error(`PNG 尺寸无效：${width}x${height}`);
  }
  return { width, height };
}

export function analyzeCsp(policy) {
  const problems = [];
  if (typeof policy !== 'string' || policy.trim().length === 0) {
    return { ok: false, problems: ['缺少 CSP meta 或 content 为空'], directives: {} };
  }

  const directives = new Map();
  for (const rawPart of policy.split(';')) {
    const part = rawPart.trim();
    if (part.length === 0) continue;
    const tokens = part.split(/\s+/);
    const name = tokens[0].toLowerCase();
    if (!directives.has(name)) directives.set(name, tokens.slice(1));
  }

  const scriptSrc = directives.get('script-src');
  if (!scriptSrc) {
    problems.push("缺少 script-src 指令（需要 script-src 'self'）");
  } else {
    if (!scriptSrc.includes("'self'")) problems.push("script-src 缺少 'self'");
    if (scriptSrc.includes("'unsafe-inline'")) problems.push("script-src 不得包含 'unsafe-inline'");
    if (scriptSrc.includes("'unsafe-eval'")) problems.push("script-src 不得包含 'unsafe-eval'");
  }

  const connectSrc = directives.get('connect-src');
  if (!connectSrc) {
    problems.push("缺少 connect-src 指令（需要 connect-src 'self'）");
  } else {
    if (!connectSrc.includes("'self'")) problems.push("connect-src 缺少 'self'");
    if (connectSrc.some((token) => /localhost/i.test(token))) {
      problems.push("connect-src 不得包含 localhost");
    }
  }

  return {
    ok: problems.length === 0,
    problems,
    directives: Object.fromEntries(directives)
  };
}

// ---------------------------------------------------------------------------
// Electron 启动参数与环境
// ---------------------------------------------------------------------------

export function buildElectronArgs({ port, profileDir }) {
  if (!Number.isInteger(port) || port <= 0 || port > 65535) {
    throw new Error(`无效的调试端口：${port}`);
  }
  if (typeof profileDir !== 'string' || profileDir.length === 0) {
    throw new Error('缺少 Chromium profile 目录');
  }
  return [
    '.',
    `--remote-debugging-port=${port}`,
    '--remote-debugging-address=127.0.0.1',
    `--user-data-dir=${profileDir}`
  ];
}

export function buildElectronEnv(baseEnv, { dataDir }) {
  if (typeof dataDir !== 'string' || dataDir.length === 0) {
    throw new Error('缺少 STUDY_WORKBENCH_DATA_DIR');
  }
  const env = { ...(baseEnv ?? {}) };
  for (const key of Object.keys(env)) {
    const upper = key.toUpperCase();
    if (upper === 'ELECTRON_RENDERER_URL' || upper === 'ELECTRON_RUN_AS_NODE') {
      delete env[key];
    }
  }
  env.STUDY_WORKBENCH_DATA_DIR = dataDir;
  return env;
}

export function buildTaskkillArgs(pid) {
  if (!Number.isInteger(pid) || pid <= 0) {
    throw new Error(`无效的进程 PID：${pid}`);
  }
  return ['/PID', String(pid), '/T', '/F'];
}

export function getFreePort(host = '127.0.0.1') {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.once('error', reject);
    server.listen(0, host, () => {
      const address = server.address();
      const port = typeof address === 'object' && address !== null ? address.port : 0;
      server.close((error) => {
        if (error) reject(error);
        else if (!Number.isInteger(port) || port <= 0) reject(new Error('无法分配空闲调试端口'));
        else resolve(port);
      });
    });
  });
}

export async function waitForChildExit(child, timeoutMs = 3000) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return true;
  return new Promise((resolve) => {
    let settled = false;
    const finish = (exited) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      child.removeListener('exit', onExit);
      resolve(exited);
    };
    const onExit = () => finish(true);
    const timer = setTimeout(() => finish(false), timeoutMs);
    child.once('exit', onExit);
  });
}

export async function killProcessTree(pid, { platform = process.platform, spawnImpl = spawn } = {}) {
  if (!Number.isInteger(pid) || pid <= 0) throw new Error(`无效的进程 PID：${pid}`);
  if (platform === 'win32') {
    await new Promise((resolve, reject) => {
      let killer;
      try {
        killer = spawnImpl('taskkill', buildTaskkillArgs(pid), { stdio: 'ignore', windowsHide: true });
      } catch (error) {
        reject(error);
        return;
      }
      killer.once('error', (error) => reject(error));
      killer.once('exit', () => resolve());
    });
    return;
  }
  try {
    process.kill(pid, 'SIGKILL');
  } catch (error) {
    if (error && error.code !== 'ESRCH') throw error;
  }
}

export async function removeDirectory(dir, { maxRetries = 8, retryDelay = 200 } = {}) {
  await rm(dir, { recursive: true, force: true, maxRetries, retryDelay });
}

// ---------------------------------------------------------------------------
// 构建
// ---------------------------------------------------------------------------

const BUILD_OUTPUTS = Object.freeze([
  'dist-electron/main/main.js',
  'dist-electron/preload/preload.js',
  'dist/renderer/index.html'
]);

export async function verifyBuildOutputs(root) {
  const missing = [];
  for (const relative of BUILD_OUTPUTS) {
    const target = path.join(root, relative);
    let info = null;
    try {
      info = await stat(target);
    } catch {
      info = null;
    }
    if (!info) missing.push(relative);
    else if (!info.isFile()) missing.push(`${relative}（不是文件）`);
  }
  if (missing.length > 0) {
    throw new Error(
      `构建产物缺失：${missing.join('、')}。请先完成构建，或去掉 --skip-build 让脚本自动构建。`
    );
  }
}

export function runNodeCommand(
  scriptPath,
  args = [],
  { cwd, env = process.env, log = () => {}, spawnImpl = spawn, label = path.basename(scriptPath) } = {}
) {
  return new Promise((resolve, reject) => {
    let child;
    try {
      child = spawnImpl(process.execPath, [scriptPath, ...args], {
        cwd,
        env,
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true
      });
    } catch (error) {
      reject(new Error(`${label} 启动失败：${errorMessage(error)}`));
      return;
    }

    let tail = '';
    let settled = false;
    const append = (chunk, streamName) => {
      const text = chunk.toString('utf8');
      tail = (tail + text).slice(-4000);
      for (const rawLine of text.split(/\r?\n/)) {
        const line = rawLine.trimEnd();
        if (line.length > 0) log(`[build:${streamName}] ${line}`);
      }
    };

    child.stdout?.on('data', (chunk) => append(chunk, 'out'));
    child.stderr?.on('data', (chunk) => append(chunk, 'err'));
    child.once('error', (error) => {
      if (settled) return;
      settled = true;
      reject(new Error(`${label} 启动失败：${errorMessage(error)}`));
    });
    child.once('exit', (code, signal) => {
      if (settled) return;
      settled = true;
      if (code === 0) {
        resolve({ code, signal });
      } else {
        const output = tail.trim();
        reject(
          new Error(
            `${label} 失败（退出码 ${code ?? 'null'}${signal ? `，信号 ${signal}` : ''}）${
              output.length > 0 ? `。输出末尾：\n${output}` : ''
            }`
          )
        );
      }
    });
  });
}

export async function runBuild(root, { log = () => {}, env = process.env, spawnImpl = spawn } = {}) {
  const viteBin = path.join(root, 'node_modules', 'vite', 'bin', 'vite.js');
  const buildMain = path.join(root, 'scripts', 'build-main.mjs');

  try {
    await stat(viteBin);
  } catch {
    throw new Error(`找不到 Vite 构建入口：${viteBin}（请先安装依赖）`);
  }
  try {
    await stat(buildMain);
  } catch {
    throw new Error(`找不到主进程构建脚本：${buildMain}`);
  }

  await runNodeCommand(buildMain, [], { cwd: root, env, log, spawnImpl, label: '主进程构建（scripts/build-main.mjs）' });
  await runNodeCommand(viteBin, ['build'], { cwd: root, env, log, spawnImpl, label: '渲染层构建（vite build）' });
}

// ---------------------------------------------------------------------------
// 运行时诊断收集
// ---------------------------------------------------------------------------

function formatRemoteObject(arg) {
  if (arg === null || arg === undefined) return String(arg);
  if (typeof arg !== 'object') return String(arg);
  if ('value' in arg) {
    if (typeof arg.value === 'string') return arg.value;
    if (arg.value === undefined) return 'undefined';
    try {
      const json = JSON.stringify(arg.value);
      return json === undefined ? String(arg.value) : json;
    } catch {
      return String(arg.value);
    }
  }
  if (typeof arg.description === 'string') return arg.description;
  if (typeof arg.unserializableValue === 'string') return arg.unserializableValue;
  return String(arg.type ?? 'unknown');
}

const DIAGNOSTIC_LABELS = {
  exception: '未捕获异常',
  'console.error': 'console.error',
  log: '日志错误',
  'network-failed': '网络加载失败',
  'http-error': 'HTTP 错误'
};

export function formatDiagnostic(entry) {
  const label = DIAGNOSTIC_LABELS[entry.kind] ?? entry.kind ?? '诊断';
  const text = String(entry.text ?? '').trim() || '（无详情）';
  return `${label}：${text}${entry.url ? `（${entry.url}）` : ''}`;
}

export function createDiagnostics() {
  const errors = [];
  const ignored = [];
  const requests = new Map();
  let popupProbeActive = false;
  let disabled = false;

  const expectedPopupReason = (entry) => {
    const haystack = `${entry.text ?? ''} ${entry.url ?? ''}`;
    if (/example\.com/i.test(haystack)) {
      return '预期被阻止的弹窗探测（window.open https://example.com）';
    }
    if (
      popupProbeActive &&
      (entry.kind === 'network-failed' || entry.kind === 'log' || entry.kind === 'console.error') &&
      /ERR_BLOCKED_BY_CLIENT|ERR_BLOCKED_BY_RESPONSE|ERR_ABORTED/i.test(entry.text ?? '')
    ) {
      return '预期被阻止的弹窗探测（窗口打开被拒绝）';
    }
    return null;
  };

  const record = (entry) => {
    if (disabled) return;
    const reason = expectedPopupReason(entry);
    if (reason) ignored.push({ ...entry, reason });
    else errors.push(entry);
  };

  return {
    errors,
    ignored,
    beginPopupProbe() {
      popupProbeActive = true;
    },
    endPopupProbe() {
      popupProbeActive = false;
    },
    disable() {
      disabled = true;
    },
    handleEvent(method, params) {
      if (disabled) return;
      const payload = params && typeof params === 'object' ? params : {};

      if (method === 'Runtime.exceptionThrown') {
        const details = payload.exceptionDetails ?? {};
        const description =
          details.exception?.description ?? details.exception?.value ?? details.text ?? '未知异常';
        record({
          kind: 'exception',
          text: String(description),
          url: typeof details.url === 'string' ? details.url : null
        });
        return;
      }

      if (method === 'Runtime.consoleAPICalled') {
        if (payload.type !== 'error') return;
        const args = Array.isArray(payload.args) ? payload.args : [];
        const text = args.map(formatRemoteObject).join(' ');
        const frame = Array.isArray(payload.stackTrace?.callFrames)
          ? payload.stackTrace.callFrames[0]
          : undefined;
        record({
          kind: 'console.error',
          text: text.length > 0 ? text : 'console.error()',
          url: typeof frame?.url === 'string' ? frame.url : null
        });
        return;
      }

      if (method === 'Log.entryAdded') {
        const entry = payload.entry ?? {};
        if (entry.level !== 'error') return;
        record({
          kind: 'log',
          text: String(entry.text ?? ''),
          url: typeof entry.url === 'string' && entry.url.length > 0 ? entry.url : null,
          source: entry.source ?? null
        });
        return;
      }

      if (method === 'Network.requestWillBeSent') {
        const requestId = payload.requestId;
        const url = payload.request?.url;
        if (typeof requestId === 'string' && typeof url === 'string') {
          if (requests.size > 1000) requests.clear();
          requests.set(requestId, url);
        }
        return;
      }

      if (method === 'Network.loadingFailed') {
        const requestId = payload.requestId;
        const url = (typeof requestId === 'string' && requests.get(requestId)) || '';
        const errorText = String(payload.errorText ?? '未知错误');
        const blockedReason = payload.blockedReason ? `（blockedReason: ${payload.blockedReason}）` : '';
        record({ kind: 'network-failed', text: `${errorText}${blockedReason}`, url });
        return;
      }

      if (method === 'Network.responseReceived') {
        const response = payload.response ?? {};
        const status = Number(response.status);
        const requestId = payload.requestId;
        const url =
          (typeof response.url === 'string' && response.url.length > 0 && response.url) ||
          (typeof requestId === 'string' && requests.get(requestId)) ||
          '';
        if (Number.isFinite(status) && status >= 400) {
          record({ kind: 'http-error', text: `HTTP ${status}`, url, status });
        }
        return;
      }

      if (method === 'Network.loadingFinished') {
        if (typeof payload.requestId === 'string') requests.delete(payload.requestId);
      }
    }
  };
}

// ---------------------------------------------------------------------------
// 检查记录
// ---------------------------------------------------------------------------

export function createCheckRunner({ onResult } = {}) {
  const checks = [];
  const check = async (name, fn) => {
    let record;
    try {
      const value = await fn();
      record = { name, ok: true };
      checks.push(record);
      try {
        onResult?.(record);
      } catch {
        // 日志回调失败不影响检查结果
      }
      return { ok: true, value };
    } catch (error) {
      const message = errorMessage(error);
      record = { name, ok: false, error: message };
      checks.push(record);
      try {
        onResult?.(record);
      } catch {
        // 同上
      }
      return { ok: false, error: message };
    }
  };
  return { checks, check };
}

// ---------------------------------------------------------------------------
// CDP 客户端
// ---------------------------------------------------------------------------

const WS_OPEN = 1;

export class CdpClient {
  #ws = null;
  #WebSocketImpl;
  #nextId = 1;
  #pending = new Map();
  #methodHandlers = new Map();
  #eventHandlers = new Set();
  #closeHandlers = new Set();
  #closed = false;
  #defaultTimeoutMs;

  constructor(wsUrl, { WebSocketImpl = globalThis.WebSocket, defaultTimeoutMs = 15000 } = {}) {
    if (typeof WebSocketImpl !== 'function') {
      throw new Error('当前 Node 环境缺少全局 WebSocket（需要 Node 22 及以上）');
    }
    if (typeof wsUrl !== 'string' || wsUrl.length === 0) {
      throw new Error('缺少 CDP WebSocket 地址');
    }
    this.wsUrl = wsUrl;
    this.#WebSocketImpl = WebSocketImpl;
    this.#defaultTimeoutMs = defaultTimeoutMs;
  }

  get closed() {
    return this.#closed;
  }

  connect() {
    if (this.#closed) return Promise.reject(new Error('CDP 客户端已关闭'));
    if (this.#ws) return Promise.resolve();
    return new Promise((resolve, reject) => {
      let ws;
      try {
        ws = new this.#WebSocketImpl(this.wsUrl);
      } catch (error) {
        reject(new Error(`创建 CDP WebSocket 失败：${errorMessage(error)}`));
        return;
      }
      this.#ws = ws;
      let opened = false;
      const timer = setTimeout(() => {
        if (opened) return;
        try {
          ws.close();
        } catch {
          // ignore
        }
        reject(new Error(`连接 CDP WebSocket 超时（${this.#defaultTimeoutMs}ms）`));
      }, this.#defaultTimeoutMs);

      ws.addEventListener(
        'open',
        () => {
          opened = true;
          clearTimeout(timer);
          resolve();
        },
        { once: true }
      );
      ws.addEventListener('error', (event) => {
        const message =
          event && typeof event.message === 'string' && event.message.length > 0
            ? event.message
            : 'WebSocket 连接错误';
        if (!opened) {
          clearTimeout(timer);
          reject(new Error(`连接 CDP WebSocket 失败：${message}`));
        }
      });
      ws.addEventListener('message', (event) => this.#handleMessage(event?.data));
      ws.addEventListener('close', (event) => {
        if (!opened) {
          clearTimeout(timer);
          reject(new Error('CDP WebSocket 在连接完成前关闭'));
        }
        this.#handleClose(event);
      });
    });
  }

  on(method, handler) {
    if (!this.#methodHandlers.has(method)) this.#methodHandlers.set(method, new Set());
    this.#methodHandlers.get(method).add(handler);
    return () => this.#methodHandlers.get(method)?.delete(handler);
  }

  onEvent(handler) {
    this.#eventHandlers.add(handler);
    return () => this.#eventHandlers.delete(handler);
  }

  onClose(handler) {
    this.#closeHandlers.add(handler);
    return () => this.#closeHandlers.delete(handler);
  }

  send(method, params = {}, { timeoutMs } = {}) {
    return new Promise((resolve, reject) => {
      if (this.#closed || !this.#ws || this.#ws.readyState !== WS_OPEN) {
        reject(new Error(`CDP 连接不可用，无法发送命令：${method}`));
        return;
      }
      const id = this.#nextId;
      this.#nextId += 1;
      const effectiveTimeout =
        typeof timeoutMs === 'number' && Number.isFinite(timeoutMs) && timeoutMs > 0
          ? timeoutMs
          : this.#defaultTimeoutMs;
      const timer = setTimeout(() => {
        const pending = this.#pending.get(id);
        if (!pending) return;
        this.#pending.delete(id);
        pending.reject(new Error(`CDP 命令超时（${effectiveTimeout}ms）：${method}`));
      }, effectiveTimeout);
      this.#pending.set(id, {
        method,
        resolve: (result) => {
          clearTimeout(timer);
          resolve(result);
        },
        reject: (error) => {
          clearTimeout(timer);
          reject(error);
        }
      });
      try {
        this.#ws.send(JSON.stringify({ id, method, params }));
      } catch (error) {
        const pending = this.#pending.get(id);
        if (pending) {
          this.#pending.delete(id);
          clearTimeout(timer);
        }
        reject(new Error(`发送 CDP 命令失败（${method}）：${errorMessage(error)}`));
      }
    });
  }

  close() {
    const ws = this.#ws;
    if (ws) {
      try {
        ws.close();
      } catch {
        // ignore
      }
    }
    this.#handleClose({ code: 1000, reason: 'client close' });
  }

  #handleMessage(raw) {
    let text;
    if (typeof raw === 'string') {
      text = raw;
    } else if (typeof Buffer !== 'undefined' && Buffer.isBuffer(raw)) {
      text = raw.toString('utf8');
    } else if (raw instanceof ArrayBuffer) {
      text = new TextDecoder().decode(raw);
    } else if (ArrayBuffer.isView(raw)) {
      text = new TextDecoder().decode(raw);
    } else if (raw && typeof raw.text === 'function') {
      raw
        .text()
        .then((value) => this.#handleMessageText(value))
        .catch(() => {});
      return;
    } else {
      return;
    }
    this.#handleMessageText(text);
  }

  #handleMessageText(text) {
    if (typeof text !== 'string' || text.length === 0) return;
    let message;
    try {
      message = JSON.parse(text);
    } catch {
      return;
    }
    if (!message || typeof message !== 'object') return;

    if (typeof message.id === 'number') {
      const pending = this.#pending.get(message.id);
      if (!pending) return;
      this.#pending.delete(message.id);
      if (message.error) {
        const error = new Error(
          `CDP ${pending.method} 失败（${message.error.code ?? '?'}）：${message.error.message ?? '未知错误'}${
            message.error.data ? `；${message.error.data}` : ''
          }`
        );
        error.code = message.error.code;
        error.cdpData = message.error.data;
        pending.reject(error);
      } else {
        pending.resolve(message.result ?? {});
      }
      return;
    }

    if (typeof message.method === 'string') {
      const params = message.params ?? {};
      const handlers = this.#methodHandlers.get(message.method);
      if (handlers) {
        for (const handler of [...handlers]) {
          try {
            handler(params);
          } catch {
            // 监听器异常不影响 CDP 读取
          }
        }
      }
      for (const handler of [...this.#eventHandlers]) {
        try {
          handler(message.method, params);
        } catch {
          // 同上
        }
      }
    }
  }

  #handleClose(event) {
    if (this.#closed) return;
    this.#closed = true;
    const details =
      event && typeof event.code === 'number'
        ? `（code=${event.code}${event.reason ? `，${event.reason}` : ''}）`
        : '';
    for (const [id, pending] of this.#pending) {
      this.#pending.delete(id);
      pending.reject(new Error(`CDP WebSocket 已关闭${details}，未完成命令：${pending.method}`));
    }
    for (const handler of [...this.#closeHandlers]) {
      try {
        handler();
      } catch {
        // ignore
      }
    }
  }
}

export async function evaluate(
  client,
  expression,
  { awaitPromise = true, returnByValue = true, userGesture = true, timeoutMs } = {}
) {
  const response = await client.send(
    'Runtime.evaluate',
    {
      expression,
      awaitPromise,
      returnByValue,
      userGesture
    },
    { timeoutMs }
  );
  if (response.exceptionDetails) {
    const details = response.exceptionDetails;
    const description =
      details.exception?.description ?? details.exception?.value ?? details.text ?? '未知异常';
    throw new Error(`页面表达式执行失败：${description}`);
  }
  return response.result?.value;
}

export async function waitForEval(
  client,
  expression,
  {
    timeoutMs = 10000,
    intervalMs = 150,
    description = '页面条件',
    ignoreErrors = true,
    beforePoll,
    evaluateFn = evaluate
  } = {}
) {
  const deadline = Date.now() + timeoutMs;
  let lastError = null;
  for (;;) {
    if (typeof beforePoll === 'function') beforePoll();
    try {
      const value = await evaluateFn(client, expression, {
        awaitPromise: true,
        returnByValue: true,
        timeoutMs: Math.max(250, Math.min(timeoutMs, 10000))
      });
      if (value) return value;
    } catch (error) {
      lastError = error;
      if (!ignoreErrors) throw error;
    }
    if (Date.now() >= deadline) {
      const suffix = lastError ? `；最后错误：${errorMessage(lastError)}` : '';
      throw new Error(`等待${description}超时（${timeoutMs}ms）${suffix}`);
    }
    await sleep(intervalMs);
  }
}

export function pickPageTarget(targets) {
  if (!Array.isArray(targets)) return null;
  const pages = targets.filter(
    (target) =>
      target &&
      target.type === 'page' &&
      typeof target.webSocketDebuggerUrl === 'string' &&
      target.webSocketDebuggerUrl.length > 0 &&
      !String(target.url ?? '').startsWith('devtools://')
  );
  if (pages.length === 0) return null;
  return pages.find((target) => !String(target.url ?? '').startsWith('about:')) ?? pages[0];
}

export async function waitForPageTarget({
  port,
  timeoutMs = 30000,
  intervalMs = 200,
  fetchImpl = globalThis.fetch,
  onPoll
} = {}) {
  if (typeof fetchImpl !== 'function') {
    throw new Error('当前 Node 环境缺少全局 fetch（需要 Node 22 及以上）');
  }
  if (!Number.isInteger(port) || port <= 0) throw new Error(`无效的调试端口：${port}`);
  const listUrl = `http://127.0.0.1:${port}/json/list`;
  const deadline = Date.now() + timeoutMs;
  let lastError = null;

  for (;;) {
    if (typeof onPoll === 'function') onPoll();
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), Math.min(1500, Math.max(300, timeoutMs)));
      let response;
      try {
        response = await fetchImpl(listUrl, {
          signal: controller.signal,
          headers: { accept: 'application/json' }
        });
      } finally {
        clearTimeout(timer);
      }
      if (response.ok) {
        const targets = await response.json();
        const target = pickPageTarget(targets);
        if (target) return target;
        lastError = new Error('调试端口已响应，但尚未出现带 webSocketDebuggerUrl 的 page target');
      } else {
        lastError = new Error(`/json/list 返回 HTTP ${response.status}`);
      }
    } catch (error) {
      lastError = error;
    }

    if (Date.now() >= deadline) {
      throw new Error(
        `等待 Electron 调试页面超时（${timeoutMs}ms，${listUrl}）${
          lastError ? `；最后错误：${errorMessage(lastError)}` : ''
        }`
      );
    }
    await sleep(intervalMs);
  }
}

// ---------------------------------------------------------------------------
// 截图
// ---------------------------------------------------------------------------

/**
 * 截图前失焦并等待 350ms，设置透明背景覆盖，然后用 PNG IHDR 校验实际尺寸。
 * 尺寸不符或 PNG 无效时重试一次，仍失败则抛错。
 */
export async function captureScreenshot(
  client,
  { filePath, width, height, timeoutMs = 15000, waitMs = 350, log }
) {
  await evaluate(
    client,
    '(() => { const el = document.activeElement; if (el && typeof el.blur === "function") el.blur(); return true; })()',
    { awaitPromise: false, returnByValue: true, timeoutMs }
  );
  await sleep(waitMs);
  await client.send(
    'Emulation.setDefaultBackgroundColorOverride',
    { r: 0, g: 0, b: 0, a: 0 },
    { timeoutMs }
  );

  let lastError = null;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const response = await client.send(
        'Page.captureScreenshot',
        { format: 'png', fromSurface: true, captureBeyondViewport: false },
        { timeoutMs }
      );
      if (!response || typeof response.data !== 'string' || response.data.length === 0) {
        throw new Error('Page.captureScreenshot 未返回 PNG 数据');
      }
      const buffer = Buffer.from(response.data, 'base64');
      const dims = readPngDimensions(buffer);
      if (dims.width !== width || dims.height !== height) {
        throw new Error(`截图实际尺寸与请求不一致：期望 ${width}x${height}，实际 ${dims.width}x${dims.height}`);
      }
      await mkdir(path.dirname(filePath), { recursive: true });
      await writeFile(filePath, buffer);
      return { path: filePath, width: dims.width, height: dims.height, bytes: buffer.length };
    } catch (error) {
      lastError = error;
      if (attempt === 0) {
        log?.(`[smoke] 截图失败，稍后重试一次：${errorMessage(error)}`);
        await sleep(250);
      }
    }
  }
  throw lastError ?? new Error('截图失败');
}

// ---------------------------------------------------------------------------
// 人类可读汇总
// ---------------------------------------------------------------------------

export function formatSummary(result) {
  const lines = [];
  lines.push('超级备考学习系统 · Electron 真机冒烟');
  lines.push(`结论：${result.ok ? '通过' : '失败'}`);
  lines.push(`耗时：${((result.durationMs ?? 0) / 1000).toFixed(1)}s`);
  const options = result.options ?? {};
  if (options.width && options.height) lines.push(`视口：${options.width}x${options.height} @1x`);
  if (options.outDir) lines.push(`截图目录：${options.outDir}`);

  const checks = Array.isArray(result.checks) ? result.checks : [];
  const failedChecks = checks.filter((check) => !check.ok);
  lines.push('');
  lines.push(`检查：${checks.length - failedChecks.length} 通过 / ${failedChecks.length} 失败（共 ${checks.length} 项）`);
  for (const check of checks) {
    lines.push(check.ok ? `  ✓ ${check.name}` : `  ✗ ${check.name}：${check.error ?? '未知错误'}`);
  }

  const screenshots = Array.isArray(result.screenshots) ? result.screenshots : [];
  lines.push('');
  lines.push(`截图：${screenshots.length} 张`);
  for (const shot of screenshots) {
    const themeLabel = shot.theme === 'dark' ? '暗色' : shot.theme === 'light' ? '亮色' : shot.name;
    lines.push(`  - ${themeLabel}：${shot.path}（${shot.width}x${shot.height}，${shot.bytes} 字节）`);
  }

  const ignored = result.diagnostics?.ignored ?? [];
  if (ignored.length > 0) {
    lines.push('');
    lines.push(`预期忽略的诊断：${ignored.length} 条`);
    for (const item of ignored.slice(0, 5)) {
      lines.push(`  - ${formatDiagnostic(item)}（${item.reason ?? '预期'}）`);
    }
    if (ignored.length > 5) lines.push(`  … 另有 ${ignored.length - 5} 条`);
  }

  const diagnosticErrors = result.diagnostics?.errors ?? [];
  if (diagnosticErrors.length > 0) {
    lines.push('');
    lines.push(`运行时诊断错误：${diagnosticErrors.length} 条`);
    for (const item of diagnosticErrors.slice(0, 8)) {
      lines.push(`  - ${formatDiagnostic(item)}`);
    }
    if (diagnosticErrors.length > 8) lines.push(`  … 另有 ${diagnosticErrors.length - 8} 条`);
  }

  lines.push('');
  lines.push(`数据目录：${result.dataRoot ?? '（未创建）'}（${result.dataRetained ? '已保留' : '已清理'}）`);
  if (result.dataRetained && result.tempRoot) lines.push(`临时目录：${result.tempRoot}`);

  const errors = Array.isArray(result.errors) ? result.errors : [];
  if (errors.length > 0) {
    lines.push('');
    lines.push('致命错误：');
    for (const item of errors) {
      lines.push(`  - [${item.stage ?? 'error'}] ${item.message ?? String(item)}`);
    }
  }

  if (!result.ok) {
    lines.push('');
    lines.push('失败项：');
    if (failedChecks.length === 0 && errors.length === 0) lines.push('  - 未知失败');
    for (const check of failedChecks) {
      lines.push(`  - ${check.name}：${check.error ?? '未知错误'}`);
    }
    for (const item of errors) {
      lines.push(`  - [${item.stage ?? 'error'}] ${item.message ?? String(item)}`);
    }
  }

  return lines.join('\n');
}
