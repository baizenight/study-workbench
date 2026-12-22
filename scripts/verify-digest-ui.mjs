#!/usr/bin/env node
// Ticket 13 真机 Electron 验证脚本：本地消化后的资料详情渲染、复制与安全边界。
//
// 零新增依赖（Node 22+，复用 scripts/lib/electron-harness.mjs 与项目已安装的 electron）。
// 用法：
//   pnpm build
//   node scripts/verify-digest-ui.mjs [--skip-build] [--keep-data] [--json]
//                                     [--out-dir docs/ui/screenshots]
//                                     [--width 1512] [--height 982]
//                                     [--timeout 60000] [--digest-timeout 45000]
//
// 流程：在隔离的 STUDY_WORKBENCH_DATA_DIR 与 --user-data-dir 下启动生产构建，
// 通过真实 preload IPC 创建工作区并导入 tests/fixtures/digest/ 夹具，等待消化完成，
// 打开资料库详情逐项验证渲染视图（标题/表格/公式/图片位置）、复制 Markdown 原文
// （按钮可点击 + 状态“已复制” + 剪贴板一致）、无编辑入口、无外部网络请求、无脚本执行，
// 并输出 docs/ui/screenshots/digest-detail-rendered-*.png 与 digest-detail-copy-*.png。
//
// 注意：该脚本依赖 ticket 13 的本地消化器与详情渲染实现；若尚未实现完成，会在对应检查处失败，
// 不会伪造通过结果。夹具须先由 `node scripts/generate-digest-fixtures.mjs` 生成。

import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import electronPath from 'electron';
import {
  CdpClient,
  assert,
  buildElectronArgs,
  buildElectronEnv,
  captureScreenshot,
  createCheckRunner,
  errorMessage,
  evaluate,
  getFreePort,
  isMainModule,
  killProcessTree,
  removeDirectory,
  resolveRootFromMetaUrl,
  runBuild,
  sleep,
  verifyBuildOutputs,
  waitForChildExit,
  waitForEval,
  waitForPageTarget
} from './lib/electron-harness.mjs';

const WORKSPACE_NAME = 'T13 消化验证';
const TYPE_LABELS = Object.freeze({
  txt: 'TXT',
  md: 'Markdown',
  pdf: 'PDF',
  pptx: 'PPTX',
  image: '图片',
  audio: '音频',
  video: '视频'
});

const FIXTURE_DEFINITIONS = Object.freeze([
  { file: 'sample-notes.txt', slug: 'txt', expect: 'done', screenshot: true },
  { file: 'sample-notes.md', slug: 'md', expect: 'done', screenshot: true },
  { file: 'sample-text.pdf', slug: 'pdf', expect: 'done', screenshot: true },
  { file: 'sample-slides.pptx', slug: 'pptx', expect: 'done', screenshot: true },
  { file: 'scan-no-text.pdf', slug: 'scan', expect: 'failed', screenshot: false },
  { file: 'sample-malicious.md', slug: 'malicious', expect: 'done', screenshot: true, optional: true }
]);

const DEFAULT_OPTIONS = Object.freeze({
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

// 在页面任何业务脚本之前注入的安全探针：记录网络 API 调用、未捕获错误与弹窗。
const PROBE_SCRIPT = `(() => {
  const probe = { networkCalls: [], errors: [] };
  window.__digestProbe = probe;
  const record = (kind, detail) => {
    try { probe.networkCalls.push({ kind, detail: String(detail === undefined || detail === null ? '' : detail) }); } catch (_) {}
  };
  try {
    if (typeof window.fetch === 'function') {
      const originalFetch = window.fetch.bind(window);
      window.fetch = function (input, init) {
        const target = input && typeof input === 'object' && 'url' in input ? input.url : input;
        record('fetch', target);
        return originalFetch(input, init);
      };
    }
  } catch (_) {}
  try {
    if (typeof window.XMLHttpRequest === 'function') {
      const originalOpen = window.XMLHttpRequest.prototype.open;
      window.XMLHttpRequest.prototype.open = function (method, url) {
        record('xhr', url);
        return originalOpen.apply(this, arguments);
      };
    }
  } catch (_) {}
  try {
    if (typeof window.WebSocket === 'function') {
      const OriginalWebSocket = window.WebSocket;
      const WrappedWebSocket = function (url, protocols) {
        record('websocket', url);
        return protocols === undefined ? new OriginalWebSocket(url) : new OriginalWebSocket(url, protocols);
      };
      WrappedWebSocket.prototype = OriginalWebSocket.prototype;
      Object.assign(WrappedWebSocket, OriginalWebSocket);
      window.WebSocket = WrappedWebSocket;
    }
  } catch (_) {}
  try {
    if (typeof window.EventSource === 'function') {
      const OriginalEventSource = window.EventSource;
      const WrappedEventSource = function (url, config) {
        record('eventsource', url);
        return config === undefined ? new OriginalEventSource(url) : new OriginalEventSource(url, config);
      };
      WrappedEventSource.prototype = OriginalEventSource.prototype;
      Object.assign(WrappedEventSource, OriginalEventSource);
      window.EventSource = WrappedEventSource;
    }
  } catch (_) {}
  try {
    if (navigator && typeof navigator.sendBeacon === 'function') {
      const originalBeacon = navigator.sendBeacon.bind(navigator);
      navigator.sendBeacon = function (url, data) {
        record('sendBeacon', url);
        return originalBeacon(url, data);
      };
    }
  } catch (_) {}
  try {
    const originalWindowOpen = typeof window.open === 'function' ? window.open.bind(window) : null;
    window.open = function (url) {
      record('window.open', url);
      return originalWindowOpen ? originalWindowOpen.apply(window, arguments) : null;
    };
  } catch (_) {}
  window.addEventListener('error', (event) => {
    try { probe.errors.push(String((event && (event.message || event.error)) || 'error')); } catch (_) {}
  });
  window.addEventListener('unhandledrejection', (event) => {
    try { probe.errors.push(String((event && event.reason) || 'unhandledrejection')); } catch (_) {}
  });
})();`;

// 读取资料详情 DOM 的综合快照，返回可 IPC 序列化的纯对象。
const INSPECT_DETAIL_EXPRESSION = `(() => {
  const pane = document.querySelector('.library-detail-pane');
  if (!pane) return { ok: false, error: '缺少 .library-detail-pane' };
  const panel = document.querySelector('#library-tabpanel') || pane;
  const renderedRoot = panel.querySelector('.library-digest-rendered') || panel;
  const visibleText = String(renderedRoot.innerText || renderedRoot.textContent || '').trim();
  const collect = (selector, mapper) => Array.from(renderedRoot.querySelectorAll(selector)).map(mapper);
  const headingEls = collect('h1,h2,h3,h4,h5,h6', (el) => ({
    tag: el.tagName.toLowerCase(),
    text: String(el.textContent || '').trim()
  }));
  const tables = collect('table', (table) => ({
    rows: table.rows ? table.rows.length : table.querySelectorAll('tr').length,
    cells: Array.from(table.querySelectorAll('th,td')).map((cell) => String(cell.textContent || '').trim()).slice(0, 60)
  }));
  const mathEls = collect(
    '.katex, .katex-display, math, mjx-container, [data-formula], [data-math], [class*="formula" i], [class*="math" i]',
    (el) => ({
      tag: el.tagName.toLowerCase(),
      className: typeof el.className === 'string' ? el.className : '',
      text: String(el.textContent || '').trim().slice(0, 120)
    })
  );
  const images = collect('img', (img) => ({
    alt: img.getAttribute('alt') || '',
    src: img.getAttribute('src') || '',
    complete: img.complete,
    naturalWidth: img.naturalWidth,
    naturalHeight: img.naturalHeight
  }));
  const figures = collect(
    'figure, [role="img"], [data-image], [class*="image" i], [class*="figure" i]',
    (el) => ({
      tag: el.tagName.toLowerCase(),
      className: typeof el.className === 'string' ? el.className : '',
      text: String(el.textContent || el.getAttribute('alt') || el.getAttribute('aria-label') || '').trim().slice(0, 160)
    })
  );
  const buttons = Array.from(pane.querySelectorAll('button')).map((button) => ({
    text: String(button.textContent || '').trim(),
    disabled: Boolean(button.disabled)
  }));
  const editable = Array.from(pane.querySelectorAll('textarea, input, select, [contenteditable]'))
    .filter((el) => {
      if (el.tagName.toLowerCase() === 'input' && (el.getAttribute('type') || '').toLowerCase() === 'file') return false;
      if (el.hasAttribute('contenteditable') && el.getAttribute('contenteditable') === 'false') return false;
      return panel.contains(el);
    })
    .map((el) => ({
      tag: el.tagName.toLowerCase(),
      type: el.getAttribute('type') || '',
      contenteditable: el.getAttribute('contenteditable'),
      label: el.getAttribute('aria-label') || ''
    }));
  const contentEditableNodes = Array.from(panel.querySelectorAll('[contenteditable]'))
    .filter((el) => el.getAttribute('contenteditable') !== 'false')
    .map((el) => ({ tag: el.tagName.toLowerCase(), value: el.getAttribute('contenteditable') }));
  const scriptNodes = Array.from(panel.querySelectorAll('script')).map((el) => String(el.textContent || '').slice(0, 120));
  const riskyAttrs = [];
  for (const el of Array.from(panel.querySelectorAll('*'))) {
    for (const attr of Array.from(el.attributes || [])) {
      const name = attr.name.toLowerCase();
      const value = String(attr.value || '');
      if (name.startsWith('on')) {
        riskyAttrs.push({ tag: el.tagName.toLowerCase(), name, value: value.slice(0, 120) });
      } else if ((name === 'href' || name === 'src' || name === 'xlink:href') && /^\\s*(javascript:|https?:\\/\\/example\\.invalid)/i.test(value)) {
        riskyAttrs.push({ tag: el.tagName.toLowerCase(), name, value: value.slice(0, 120) });
      }
    }
  }
  const forbiddenElements = Array.from(panel.querySelectorAll('iframe, object, embed')).map((el) => ({
    tag: el.tagName.toLowerCase(),
    src: el.getAttribute('src') || ''
  }));
  const copyButton = buttons.find((button) => button.text.includes('复制 Markdown 原文')) || null;
  const tabText = String(panel.textContent || '');
  return {
    ok: true,
    text: visibleText.slice(0, 30000),
    headings: headingEls,
    tables,
    mathEls,
    images,
    figures,
    buttons,
    copyButton,
    editable,
    contentEditableNodes,
    scriptNodes,
    riskyAttrs,
    forbiddenElements,
    hasDigestView: Boolean(panel.querySelector('.library-digest-view') || panel.querySelector('.library-digest-rendered')),
    hasCopyStatus: visibleText.includes('已复制'),
    copyStatusTexts: Array.from(pane.querySelectorAll('[role="status"], .library-copy-status')).map((el) => String(el.textContent || '').trim()),
    tabTextLength: tabText.length
  };
})()`;

function createLogger() {
  return (...parts) => {
    const line = parts
      .map((part) => (typeof part === 'string' ? part : String(part)))
      .join(' ');
    process.stderr.write(`${line}\n`);
  };
}

function parseCliArgs(argv) {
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

function formatHelp() {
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

function createState() {
  return {
    child: null,
    client: null,
    tempRoot: null,
    dataRoot: null,
    profileDir: null,
    cleanupPromise: null
  };
}

function attachElectronProcess(child, { log, launchState }) {
  const append = (chunk, streamName) => {
    const text = chunk.toString('utf8');
    launchState.outputTail = (launchState.outputTail + text).slice(-6000);
    for (const rawLine of text.split(/\r?\n/)) {
      const line = rawLine.trimEnd();
      if (line.length > 0) log(`[electron:${streamName}] ${line}`);
    }
  };
  child.stdout?.on('data', (chunk) => append(chunk, 'out'));
  child.stderr?.on('data', (chunk) => append(chunk, 'err'));
  child.once('error', (error) => {
    launchState.error = error;
    log(`[verify] Electron 进程错误：${errorMessage(error)}`);
  });
  child.once('exit', (code, signal) => {
    launchState.exited = true;
    launchState.exitInfo = { code, signal };
    log(`[verify] Electron 已退出（code=${code ?? 'null'}${signal ? `，signal=${signal}` : ''}）`);
  });
}

function createAliveChecker({ launchState, getClient }) {
  return () => {
    if (launchState.error) {
      throw new Error(
        `启动 Electron 失败：${errorMessage(launchState.error)}${
          launchState.outputTail.trim() ? `\n--- Electron 输出末尾 ---\n${launchState.outputTail.trim()}` : ''
        }`
      );
    }
    if (launchState.exited) {
      const code = launchState.exitInfo?.code ?? 'null';
      const hint =
        code === 0
          ? '退出码为 0 通常意味着单实例锁被占用（请先结束残留 Electron 进程）。'
          : '可能原因：单实例锁被占用、构建产物缺失或主进程启动报错。';
      throw new Error(
        `Electron 在验证完成前退出（退出码 ${code}）。${hint}${
          launchState.outputTail.trim() ? `\n--- Electron 输出末尾 ---\n${launchState.outputTail.trim()}` : ''
        }`
      );
    }
    const client = typeof getClient === 'function' ? getClient() : null;
    if (client && client.closed) throw new Error('CDP 连接已关闭（Electron 可能已退出）');
  };
}

async function waitForCondition(client, expression, { timeoutMs, description, beforePoll, intervalMs = 150 }) {
  return waitForEval(client, expression, {
    timeoutMs,
    intervalMs,
    description,
    ignoreErrors: true,
    beforePoll
  });
}

async function waitForPageReady(client, { timeoutMs, beforePoll }) {
  const deadline = Date.now() + timeoutMs;
  const remaining = (label) => {
    if (typeof beforePoll === 'function') beforePoll();
    const left = deadline - Date.now();
    if (left <= 0) throw new Error(`等待${label}超时（${timeoutMs}ms）`);
    return left;
  };
  await waitForCondition(client, 'document.readyState === "complete"', {
    timeoutMs: remaining('页面加载'),
    description: '页面就绪（readyState=complete）',
    beforePoll
  });
  await waitForCondition(
    client,
    'Boolean(document.querySelector("#root") && document.querySelector("#root").childElementCount > 0)',
    {
      timeoutMs: remaining('React 挂载'),
      description: '页面就绪（#root 已挂载）',
      beforePoll
    }
  );
  await waitForCondition(
    client,
    'typeof window.workbench === "object" && window.workbench !== null',
    {
      timeoutMs: remaining('preload API'),
      description: '页面就绪（window.workbench 可用）',
      beforePoll
    }
  );
  for (;;) {
    const left = remaining('应用主界面');
    const state = await evaluate(
      client,
      `(() => {
        const root = document.querySelector('#root');
        if (!root) return { kind: 'pending' };
        const fatal = root.querySelector('.app-fatal');
        if (fatal) return { kind: 'fatal', message: String(fatal.textContent || '').trim().slice(0, 400) };
        const heading = root.querySelector('h1');
        if (heading) return { kind: 'ready' };
        return { kind: 'pending' };
      })()`,
      { awaitPromise: false, returnByValue: true, timeoutMs: Math.max(500, Math.min(left, 10000)) }
    );
    if (state?.kind === 'ready') break;
    if (state?.kind === 'fatal') throw new Error(`应用渲染了致命错误界面：${state.message || '未知错误'}`);
    if (Date.now() >= deadline) throw new Error(`等待应用主界面超时（${timeoutMs}ms）`);
    await sleep(150);
  }
  await evaluate(
    client,
    'new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))',
    { awaitPromise: true, returnByValue: true, timeoutMs: remaining('两帧 rAF') }
  );
  await sleep(250);
}

async function applyViewport(client, { width, height, timeoutMs }) {
  await client.send(
    'Emulation.setDeviceMetricsOverride',
    { width, height, deviceScaleFactor: 1, mobile: false },
    { timeoutMs }
  );
  const viewport = await evaluate(
    client,
    '({ innerWidth: window.innerWidth, innerHeight: window.innerHeight, devicePixelRatio: window.devicePixelRatio })',
    { awaitPromise: false, returnByValue: true, timeoutMs }
  );
  assert(
    viewport && viewport.innerWidth === width && viewport.innerHeight === height,
    `视口尺寸不符：期望 ${width}x${height}，实际 ${viewport?.innerWidth}x${viewport?.innerHeight}`
  );
  return viewport;
}

async function callWorkbench(client, method, arg, timeoutMs) {
  const methodLiteral = JSON.stringify(method);
  const argLiteral = arg === undefined ? '' : JSON.stringify(arg);
  const expression = `(async () => {
    try {
      const api = window.workbench;
      if (!api || typeof api[${methodLiteral}] !== 'function') {
        return { ok: false, error: 'window.workbench.${method.replace(/[^A-Za-z0-9_]/g, '')} 不可用' };
      }
      const value = await api[${methodLiteral}](${argLiteral});
      return { ok: true, value };
    } catch (error) {
      return { ok: false, error: error && error.message ? String(error.message) : String(error) };
    }
  })()`;
  const outcome = await evaluate(client, expression, {
    awaitPromise: true,
    returnByValue: true,
    timeoutMs
  });
  if (!outcome || typeof outcome !== 'object') return { ok: false, error: 'workbench 调用返回无效结果' };
  return outcome;
}

async function importFixturesViaIpc(client, { mode, workspaceId, fixtures }, timeoutMs) {
  const payload = {
    mode,
    workspaceId,
    files: fixtures.map((fixture) => ({
      name: fixture.file,
      base64: fixture.data.toString('base64')
    }))
  };
  const expression = `(async () => {
    try {
      const payload = ${JSON.stringify(payload)};
      const files = payload.files.map((file) => {
        const binary = atob(file.base64);
        const bytes = new Uint8Array(binary.length);
        for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
        return { name: file.name, bytes };
      });
      const value = await window.workbench.importLibraryFiles({
        mode: payload.mode,
        workspaceId: payload.workspaceId,
        files
      });
      return { ok: true, value };
    } catch (error) {
      return { ok: false, error: error && error.message ? String(error.message) : String(error) };
    }
  })()`;
  const outcome = await evaluate(client, expression, {
    awaitPromise: true,
    returnByValue: true,
    timeoutMs
  });
  if (!outcome || typeof outcome !== 'object') return { ok: false, error: 'importLibraryFiles 返回无效结果' };
  return outcome;
}

async function readSourceBase64(client, request, timeoutMs) {
  const expression = `(async () => {
    try {
      const source = await window.workbench.readLibrarySource(${JSON.stringify(request)});
      let bytes;
      if (source.bytes instanceof Uint8Array) bytes = source.bytes;
      else if (ArrayBuffer.isView(source.bytes)) bytes = new Uint8Array(source.bytes.buffer, source.bytes.byteOffset, source.bytes.byteLength);
      else if (Array.isArray(source.bytes)) bytes = new Uint8Array(source.bytes);
      else if (source.bytes && typeof source.bytes === 'object') bytes = new Uint8Array(Object.values(source.bytes));
      else bytes = new Uint8Array(0);
      let binary = '';
      const chunk = 0x8000;
      for (let index = 0; index < bytes.length; index += chunk) {
        binary += String.fromCharCode.apply(null, bytes.subarray(index, index + chunk));
      }
      return {
        ok: true,
        value: {
          fileName: source.fileName,
          type: source.type,
          mimeType: source.mimeType,
          length: bytes.length,
          base64: btoa(binary)
        }
      };
    } catch (error) {
      return { ok: false, error: error && error.message ? String(error.message) : String(error) };
    }
  })()`;
  return evaluate(client, expression, { awaitPromise: true, returnByValue: true, timeoutMs });
}

function validateDigestMarkdown(fixture, markdown) {
  const problems = [];
  const must = (condition, message) => {
    if (!condition) problems.push(message);
  };
  switch (fixture.slug) {
    case 'txt':
      must(/^# /m.test(markdown), '缺少一级标题');
      must(/## 第1章 学习笔记示例/.test(markdown), '缺少“## 第1章 学习笔记示例”标题');
      must(/\| 概念 \| 符号 \| 单位 \| 备注 \|/.test(markdown), '缺少由 tab 表格转换的 GFM 表格');
      must(/\$\$[\s\S]*E = mc\^2[\s\S]*\$\$/.test(markdown), '缺少独立公式块 $$E = mc^2$$');
      must(/^- 复习标题与段落层级/m.test(markdown), '缺少列表项');
      break;
    case 'md':
      must(markdown.startsWith('# 微积分与物理复习笔记'), '缺少一级标题');
      must(/^## 1\. 极限与导数/m.test(markdown) && /^### 1\.1 导数定义/m.test(markdown), '缺少多级标题');
      must(/\| 质能方程 \| \$E = mc\^2\$ \|/.test(markdown), '缺少表格');
      must(/\$\$[\s\S]*E = mc\^2[\s\S]*\$\$/.test(markdown), '缺少块级公式');
      must(markdown.includes('![示意图：学习笔记插图](images/diagram.png)'), '缺少图片 Markdown 位置');
      break;
    case 'pdf':
      must(/> 第 1 页/.test(markdown) && /> 第 2 页/.test(markdown) && /> 第 3 页/.test(markdown), '缺少 PDF 页码定位标记（> 第 N 页）');
      must(/\| /.test(markdown), '缺少表格');
      must(/\$\$[\s\S]*E = mc\^2[\s\S]*\$\$/.test(markdown), '缺少公式块 $$E = mc^2$$');
      must(/图片位置：第 3 页/.test(markdown), '缺少第 3 页图片位置标记');
      must(/Linear Algebra|Concept|Velocity|Kinetic Energy/.test(markdown), '缺少 PDF 正文/表格文本');
      break;
    case 'pptx':
      must(/## 第 1 页幻灯片/.test(markdown) && /## 第 3 页幻灯片/.test(markdown), '缺少幻灯片定位标题（## 第 N 页幻灯片）');
      must(/\| /.test(markdown), '缺少表格');
      must(/\$\$[\s\S]*\$\$/.test(markdown), '缺少 OMML 公式块 $$...$$');
      must(/E\s*=\s*m\s*c\s*\^?\s*2/.test(markdown), '缺少公式内容 E = mc^2');
      must(/图片位置：第 3 页幻灯片/.test(markdown), '缺少第 3 页幻灯片图片位置标记');
      must(markdown.includes('学习笔记示例：本地消化夹具') && markdown.includes('第二级要点'), '缺少标题/多级列表文本');
      must(markdown.includes('质能方程'), '缺少表格文本');
      break;
    case 'malicious':
      must(markdown.includes('安全测试：恶意 HTML 与脚本'), '缺少标题');
      must(markdown.includes('**正常内容**') && markdown.includes('$E = mc^2$'), '缺少正常 Markdown 内容');
      break;
    default:
      break;
  }
  return problems;
}

function buildRenderExpectations(fixture, entry) {
  switch (fixture.slug) {
    case 'txt':
      return {
        headings: ['第1章 学习笔记示例', '第2节 常用公式'],
        headingsAny: [],
        tableTokensAny: ['概念', '加速度'],
        requireFormula: true,
        imageTokensAny: [],
        textTokens: ['复习标题与段落层级']
      };
    case 'md':
      return {
        headings: ['微积分与物理复习笔记', '1. 极限与导数', '1.1 导数定义'],
        headingsAny: [],
        tableTokensAny: ['质能方程', '质量与能量等价'],
        requireFormula: true,
        imageTokensAny: ['示意图', 'diagram.png', '图 1'],
        textTokens: []
      };
    case 'pdf':
      return {
        headings: [],
        headingsAny: [entry.title, 'Linear Algebra', '第 1 页'],
        requireAnyHeading: true,
        pageTokenPatterns: [/第\s*1\s*页/, /第\s*2\s*页/, /第\s*3\s*页/],
        tableTokensAny: ['Concept', 'Velocity', 'Kinetic Energy', 'Acceleration'],
        requireFormula: true,
        imageTokensAny: ['图片位置', '图 1', 'Figure 1', 'Page 3'],
        textTokens: []
      };
    case 'pptx':
      return {
        headings: [],
        headingsAny: ['第 1 页幻灯片', '第 3 页幻灯片', '学习笔记示例'],
        requireAnyHeading: true,
        tableTokensAny: ['质能方程', 'E = mc^2', '常用公式对照表'],
        requireFormula: true,
        imageTokensAny: ['图片位置', '第 3 页幻灯片'],
        textTokens: ['学习笔记示例：本地消化夹具', '第二级要点']
      };
    case 'malicious':
      return {
        headings: ['安全测试：恶意 HTML 与脚本'],
        headingsAny: [],
        tableTokensAny: ['安全', '内容'],
        requireFormula: true,
        imageTokensAny: [],
        textTokens: ['正常内容']
      };
    default:
      return { headings: [], headingsAny: [], tableTokensAny: [], requireFormula: false, imageTokensAny: [], textTokens: [] };
  }
}

function assertRenderedView(snapshot, expectations) {
  const problems = [];
  const visibleText = String(snapshot.text ?? '');
  const normalizedText = visibleText.replace(/\s+/g, '');
  const headingTexts = (snapshot.headings ?? []).map((heading) => heading.text);
  for (const expected of expectations.headings ?? []) {
    if (!headingTexts.some((text) => text.includes(expected))) {
      problems.push(`缺少标题元素“${expected}”（实际标题：${headingTexts.slice(0, 8).join(' | ') || '无'}）`);
    }
  }
  if ((expectations.headingsAny ?? []).length > 0) {
    const matched = expectations.headingsAny.some((expected) =>
      headingTexts.some((text) => text.includes(expected))
    );
    if (!matched) {
      problems.push(
        `缺少预期标题之一（${expectations.headingsAny.join(' / ')}）；实际标题：${headingTexts.slice(0, 8).join(' | ') || '无'}`
      );
    }
  }
  if (expectations.requireAnyHeading && headingTexts.length === 0) problems.push('渲染视图缺少任何标题元素');
  if ((expectations.tableTokensAny ?? []).length > 0) {
    if (snapshot.tables.length === 0) {
      problems.push('渲染视图缺少 <table> 表格元素');
    } else {
      const tableText = snapshot.tables.map((table) => table.cells.join(' ')).join(' ');
      if (!expectations.tableTokensAny.some((token) => tableText.includes(token))) {
        problems.push(
          `表格内容缺少预期文本之一（${expectations.tableTokensAny.join(' / ')}）；实际表格文本：${tableText.slice(0, 160)}`
        );
      }
    }
  }
  for (const token of expectations.textTokens ?? []) {
    if (!visibleText.includes(token)) problems.push(`可见文本缺少“${token}”`);
  }
  for (const pattern of expectations.pageTokenPatterns ?? []) {
    if (!pattern.test(visibleText)) problems.push(`可见文本缺少定位标记 ${String(pattern)}`);
  }
  if (expectations.requireFormula) {
    const formulaVisible = /E=mc\^?\{?2\}?/i.test(normalizedText);
    if (!formulaVisible) problems.push('可见文本中找不到公式 E = mc^2');
    const hasRawDelimiter = /\$\$|\$[^$\n]{1,80}\$/.test(visibleText);
    if ((snapshot.mathEls ?? []).length === 0 && hasRawDelimiter) {
      problems.push('公式仍以原始 $ 定界符显示，未渲染为公式元素');
    }
  }
  if ((expectations.imageTokensAny ?? []).length > 0) {
    const hasImageElement = (snapshot.images ?? []).length > 0 || (snapshot.figures ?? []).length > 0;
    const hasImageMarker = expectations.imageTokensAny.some(
      (token) =>
        visibleText.includes(token) ||
        (snapshot.images ?? []).some((image) => image.alt.includes(token) || image.src.includes(token)) ||
        (snapshot.figures ?? []).some((figure) => figure.text.includes(token))
    );
    if (!hasImageElement && !hasImageMarker) {
      problems.push(`渲染视图找不到图片位置元素或标记（期望之一：${expectations.imageTokensAny.join(' / ')}）`);
    }
  }
  return problems;
}

function collectEditProblems(snapshot) {
  const problems = [];
  if ((snapshot.editable ?? []).length > 0) {
    problems.push(`详情区出现可编辑控件：${snapshot.editable.map((item) => item.tag).join('、')}`);
  }
  if ((snapshot.contentEditableNodes ?? []).length > 0) {
    problems.push(`详情区出现 contenteditable 节点：${snapshot.contentEditableNodes.map((item) => item.tag).join('、')}`);
  }
  const editButtons = (snapshot.buttons ?? []).filter(
    (button) => /(编辑|保存|修改)/.test(button.text) && !/重新消化/.test(button.text)
  );
  if (editButtons.length > 0) {
    problems.push(`详情区出现编辑/保存类按钮：${editButtons.map((button) => button.text).join(' / ')}`);
  }
  return problems;
}

function collectSecurityProblems(snapshot, xssMarkers) {
  const problems = [];
  if ((snapshot.scriptNodes ?? []).length > 0) problems.push(`渲染容器内出现 ${snapshot.scriptNodes.length} 个 <script> 节点`);
  if ((snapshot.riskyAttrs ?? []).length > 0) {
    problems.push(
      `渲染容器内出现可执行事件属性或危险 URL：${snapshot.riskyAttrs
        .slice(0, 4)
        .map((attr) => `${attr.tag}[${attr.name}=${attr.value}]`)
        .join('；')}`
    );
  }
  if ((snapshot.forbiddenElements ?? []).length > 0) {
    problems.push(`渲染容器内出现 iframe/object/embed：${snapshot.forbiddenElements.map((item) => item.tag).join('、')}`);
  }
  if (Array.isArray(xssMarkers) && xssMarkers.length > 0) problems.push(`恶意载荷执行标记：${xssMarkers.join('、')}`);
  else if (xssMarkers !== null && xssMarkers !== undefined && xssMarkers !== false) {
    problems.push(`恶意载荷执行标记：${String(xssMarkers)}`);
  }
  return problems;
}

async function readXssMarkers(client, timeoutMs) {
  return evaluate(
    client,
    `(() => {
      const value = window.__digestXss;
      if (value === undefined || value === null) return null;
      if (Array.isArray(value)) return value.slice(0, 10);
      return Boolean(value);
    })()`,
    { awaitPromise: false, returnByValue: true, timeoutMs }
  );
}

async function readProbeState(client, timeoutMs) {
  return evaluate(
    client,
    `(() => {
      const probe = window.__digestProbe;
      if (!probe) return null;
      return {
        networkCalls: Array.isArray(probe.networkCalls) ? probe.networkCalls.slice(0, 50) : [],
        errors: Array.isArray(probe.errors) ? probe.errors.slice(0, 20) : []
      };
    })()`,
    { awaitPromise: false, returnByValue: true, timeoutMs }
  );
}

async function readClipboardText(client, timeoutMs) {
  return evaluate(
    client,
    `(async () => {
      try {
        if (!navigator.clipboard || typeof navigator.clipboard.readText !== 'function') {
          return { ok: false, unavailable: true, error: 'navigator.clipboard.readText 不可用' };
        }
        const text = await navigator.clipboard.readText();
        return { ok: true, text };
      } catch (error) {
        return { ok: false, unavailable: true, error: error && error.message ? String(error.message) : String(error) };
      }
    })()`,
    { awaitPromise: true, returnByValue: true, timeoutMs: Math.max(3000, Math.min(timeoutMs, 8000)) }
  );
}

function buildSelectEntryExpression(entry, typeLabel) {
  return `(() => {
    const buttons = Array.from(document.querySelectorAll('.library-list .library-entry'));
    const expectedTitle = ${JSON.stringify(entry.title)};
    const expectedType = ${JSON.stringify(typeLabel)};
    const match = buttons.find((button) => {
      const title = String(button.querySelector('.library-entry-title')?.textContent || '').trim();
      const badge = String(button.querySelector('.library-type-badge')?.textContent || '').trim();
      return title === expectedTitle && badge === expectedType;
    });
    if (!match) {
      return {
        ok: false,
        error: '未找到匹配的资料条目按钮',
        candidates: buttons.map((button) => {
          const title = String(button.querySelector('.library-entry-title')?.textContent || '').trim();
          const badge = String(button.querySelector('.library-type-badge')?.textContent || '').trim();
          return title + ':' + badge;
        })
      };
    }
    match.scrollIntoView({ block: 'nearest' });
    match.click();
    return { ok: true, title: expectedTitle, type: expectedType };
  })()`;
}

async function inspectDetail(client, timeoutMs) {
  const snapshot = await evaluate(client, INSPECT_DETAIL_EXPRESSION, {
    awaitPromise: false,
    returnByValue: true,
    timeoutMs
  });
  assert(snapshot && snapshot.ok === true, `读取资料详情 DOM 失败：${snapshot?.error ?? '未知原因'}`);
  return snapshot;
}

async function spawnElectronInstance({ root, dataRoot, profileDir, log, state, timeoutMs }) {
  const port = await getFreePort();
  const args = buildElectronArgs({ port, profileDir });
  const env = buildElectronEnv(process.env, { dataDir: dataRoot });
  log(`[verify] 启动 Electron（调试端口 ${port}）：${electronPath} ${args.join(' ')}`);
  log(`[verify] 隔离数据目录：${dataRoot}`);
  log(`[verify] 隔离 user-data-dir：${profileDir}`);
  let child;
  try {
    child = spawn(electronPath, args, {
      cwd: root,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: false
    });
  } catch (error) {
    throw new Error(`启动 Electron 失败：${errorMessage(error)}`);
  }
  state.child = child;
  const launchState = { exited: false, exitInfo: null, error: null, outputTail: '' };
  attachElectronProcess(child, { log, launchState });
  return { child, port, args, launchState, timeoutMs };
}

async function connectPageSession({ port, timeoutMs, assertAlive, state, monitor, log }) {
  const deadline = Date.now() + timeoutMs;
  const remaining = () => {
    assertAlive();
    const left = deadline - Date.now();
    if (left <= 0) throw new Error(`连接 CDP 超时（${timeoutMs}ms）`);
    return Math.max(1, left);
  };
  let target;
  try {
    target = await waitForPageTarget({
      port,
      timeoutMs: remaining(),
      onPoll: assertAlive
    });
  } catch (error) {
    assertAlive();
    throw error;
  }
  log(`[verify] 已发现调试页面：${target.url ?? '(无 URL)'}`);
  const client = new CdpClient(target.webSocketDebuggerUrl, { defaultTimeoutMs: timeoutMs });
  state.client = client;
  await client.connect();
  client.onEvent((method, params) => {
    const payload = params && typeof params === 'object' ? params : {};
    try {
      if (method === 'Network.requestWillBeSent') {
        const url = String(payload.request?.url ?? '');
        monitor.requests.push(url);
        if (/^(https?|wss?):/i.test(url)) monitor.externalRequests.push(url);
      } else if (method === 'Network.webSocketCreated') {
        const url = String(payload.url ?? '');
        monitor.requests.push(url);
        monitor.externalRequests.push(url);
      } else if (method === 'Runtime.exceptionThrown') {
        const details = payload.exceptionDetails ?? {};
        const description =
          details.exception?.description ?? details.exception?.value ?? details.text ?? '未知异常';
        monitor.exceptions.push(String(description));
      } else if (method === 'Runtime.consoleAPICalled') {
        if (payload.type !== 'error') return;
        const text = (payload.args ?? [])
          .map((arg) => (arg && 'value' in arg ? String(arg.value) : arg?.description ?? arg?.type ?? ''))
          .join(' ');
        monitor.consoleErrors.push(text || 'console.error()');
      } else if (method === 'Log.entryAdded') {
        const entry = payload.entry ?? {};
        if (entry.level === 'error') monitor.logErrors.push(String(entry.text ?? ''));
      } else if (method === 'Page.javascriptDialogOpening') {
        monitor.dialogs.push(String(payload.message ?? payload.type ?? 'dialog'));
        client.send('Page.handleJavaScriptDialog', { accept: false }).catch(() => {});
      }
    } catch {
      // 事件监听异常不影响验证流程
    }
  });
  for (const method of ['Page.enable', 'Runtime.enable', 'Log.enable', 'Network.enable']) {
    await client.send(method, {}, { timeoutMs: remaining() });
  }
  return { client, target };
}

async function shutdownElectron(state, { log } = {}) {
  const child = state.child;
  const client = state.client;
  if (!child) return;
  const hasExited = () => child.exitCode !== null || child.signalCode !== null;
  if (hasExited()) return;
  if (client && !client.closed) {
    try {
      client
        .send(
          'Runtime.evaluate',
          {
            expression: '(() => { try { window.close(); } catch (_) {} return true; })()',
            awaitPromise: false,
            returnByValue: true
          },
          { timeoutMs: 1500 }
        )
        .catch(() => {});
    } catch {
      // ignore
    }
    if (await waitForChildExit(child, 3000)) {
      log?.('[verify] Electron 已通过 window.close() 退出');
      return;
    }
    try {
      await client.send('Browser.close', {}, { timeoutMs: 1000 });
    } catch {
      // 继续走 taskkill
    }
    if (await waitForChildExit(child, 1000)) {
      log?.('[verify] Electron 已通过 Browser.close 退出');
      return;
    }
  }
  if (hasExited()) return;
  if (child.pid) {
    log?.(`[verify] 优雅关闭超时，使用 taskkill 结束进程树（PID ${child.pid}）`);
    await killProcessTree(child.pid);
    await waitForChildExit(child, 3000);
  }
}

async function cleanupRuntime(state, { log } = {}) {
  if (state.cleanupPromise) return state.cleanupPromise;
  state.cleanupPromise = (async () => {
    const cleanupErrors = [];
    try {
      await shutdownElectron(state, { log });
    } catch (error) {
      cleanupErrors.push({ stage: 'shutdown', message: errorMessage(error) });
    }
    if (state.client) {
      try {
        state.client.close();
      } catch {
        // ignore
      }
      state.client = null;
    }
    state.child = null;
    if (state.tempRoot && !state.keepData) {
      try {
        await removeDirectory(state.tempRoot);
      } catch (error) {
        cleanupErrors.push({ stage: 'remove-temp', message: errorMessage(error) });
      }
    }
    return cleanupErrors;
  })();
  return state.cleanupPromise;
}

function formatSummary(result) {
  const lines = [];
  lines.push('Ticket 13 本地消化 · Electron 真机 UI 验证');
  lines.push(`结论：${result.ok ? '通过' : '失败'}`);
  lines.push(`耗时：${((result.durationMs ?? 0) / 1000).toFixed(1)}s`);
  lines.push(`视口：${result.options.width}x${result.options.height} @1x`);
  lines.push(`截图目录：${result.outDir}`);
  lines.push(`夹具目录：${result.fixturesDir}`);
  lines.push('');
  const checks = Array.isArray(result.checks) ? result.checks : [];
  const failed = checks.filter((check) => !check.ok);
  lines.push(`检查：${checks.length - failed.length} 通过 / ${failed.length} 失败（共 ${checks.length} 项）`);
  for (const check of checks) {
    lines.push(check.ok ? `  ✓ ${check.name}` : `  ✗ ${check.name}：${check.error ?? '未知错误'}`);
  }
  if (result.warnings.length > 0) {
    lines.push('');
    lines.push(`警告（${result.warnings.length} 条）：`);
    for (const warning of result.warnings) lines.push(`  ! ${warning}`);
  }
  if (result.screenshots.length > 0) {
    lines.push('');
    lines.push(`截图（${result.screenshots.length} 张）：`);
    for (const shot of result.screenshots) {
      lines.push(`  - ${shot.kind}：${shot.path}（${shot.width}x${shot.height}，${shot.bytes} 字节）`);
    }
  }
  if (result.errors.length > 0) {
    lines.push('');
    lines.push('阶段错误：');
    for (const error of result.errors) lines.push(`  - [${error.stage}] ${error.message}`);
  }
  return lines.join('\n');
}

async function runVerification(options, { root, state, log }) {
  const startedAt = Date.now();
  const fixturesDir = path.join(root, 'tests', 'fixtures', 'digest');
  const outDir = path.resolve(
    process.cwd(),
    options.outDir ?? path.join(root, 'docs', 'ui', 'screenshots')
  );
  const { width, height, timeoutMs, digestTimeoutMs } = options;
  const monitor = {
    requests: [],
    externalRequests: [],
    exceptions: [],
    consoleErrors: [],
    logErrors: [],
    dialogs: []
  };
  const screenshots = [];
  const warnings = [];
  const errors = [];
  const runner = createCheckRunner({
    onResult: (record) => {
      log(record.ok ? `✓ ${record.name}` : `✗ ${record.name}：${record.error}`);
    }
  });
  let currentStage = 'prepare';

  log(`[verify] 工作树根目录：${root}`);
  log(`[verify] 夹具目录：${fixturesDir}`);
  log(`[verify] 截图输出目录：${outDir}`);
  log(`[verify] 视口 ${width}x${height} @1x；超时 ${timeoutMs}ms；消化等待 ${digestTimeoutMs}ms`);

  try {
    currentStage = 'fixtures';
    const fixtures = [];
    for (const definition of FIXTURE_DEFINITIONS) {
      let data;
      try {
        data = await readFile(path.join(fixturesDir, definition.file));
      } catch (error) {
        if (definition.optional) {
          warnings.push(`可选夹具缺失，已跳过：${definition.file}`);
          continue;
        }
        throw new Error(
          `缺少夹具 ${path.join(fixturesDir, definition.file)}：${errorMessage(error)}。请先运行 node scripts/generate-digest-fixtures.mjs`
        );
      }
      fixtures.push({ ...definition, data });
    }

    currentStage = 'build';
    if (!options.skipBuild) {
      log('[verify] 开始构建主进程与渲染层…');
      await runBuild(root, { log });
    } else {
      log('[verify] 已指定 --skip-build，跳过构建');
    }
    await verifyBuildOutputs(root);

    currentStage = 'temp';
    const tempRoot = await mkdtemp(path.join(os.tmpdir(), 'study-workbench-t13-'));
    const dataRoot = path.join(tempRoot, 'data');
    const profileDir = path.join(tempRoot, 'profile');
    state.tempRoot = tempRoot;
    state.dataRoot = dataRoot;
    state.profileDir = profileDir;
    state.keepData = options.keepData;
    await mkdir(dataRoot, { recursive: true });
    await mkdir(profileDir, { recursive: true });
    log(`[verify] 临时根目录：${tempRoot}`);

    currentStage = 'launch';
    const launch = await spawnElectronInstance({ root, dataRoot, profileDir, log, state, timeoutMs });
    const assertAlive = createAliveChecker({ launchState: launch.launchState, getClient: () => state.client });

    currentStage = 'cdp';
    const { client } = await connectPageSession({
      port: launch.port,
      timeoutMs,
      assertAlive,
      state,
      monitor,
      log
    });
    log('[verify] CDP 已连接，已启用 Page / Runtime / Log / Network');

    currentStage = 'readiness';
    await runner.check('页面就绪并注入安全探针后重新加载', async () => {
      await waitForPageReady(client, { timeoutMs, beforePoll: assertAlive });
      await client.send('Page.addScriptToEvaluateOnNewDocument', { source: PROBE_SCRIPT }, { timeoutMs });
      await client.send('Page.reload', {}, { timeoutMs });
      await waitForPageReady(client, { timeoutMs, beforePoll: assertAlive });
      const hasProbe = await evaluate(
        client,
        'Boolean(window.__digestProbe && Array.isArray(window.__digestProbe.networkCalls))',
        { awaitPromise: false, returnByValue: true, timeoutMs }
      );
      assert(hasProbe === true, '安全探针未在页面脚本前注入（window.__digestProbe 缺失）');
      await applyViewport(client, { width, height, timeoutMs });
      return { width, height };
    });

    currentStage = 'workspace';
    let scope = null;
    await runner.check(`在隔离数据目录创建并选中备考工作区「${WORKSPACE_NAME}」`, async () => {
      const snapshotOutcome = await callWorkbench(client, 'getSnapshot', undefined, timeoutMs);
      if (!snapshotOutcome.ok) throw new Error(`getSnapshot 失败：${snapshotOutcome.error}`);
      let snapshot = snapshotOutcome.value;
      if (snapshot.settings?.activeMode !== 'exam') {
        const modeOutcome = await callWorkbench(client, 'setActiveMode', { mode: 'exam' }, timeoutMs);
        if (!modeOutcome.ok) throw new Error(`setActiveMode 失败：${modeOutcome.error}`);
        snapshot = modeOutcome.value;
      }
      let workspace = snapshot.workspaces.find(
        (item) => item.mode === 'exam' && item.name === WORKSPACE_NAME
      );
      if (!workspace) {
        const created = await callWorkbench(
          client,
          'createWorkspace',
          { mode: 'exam', name: WORKSPACE_NAME },
          timeoutMs
        );
        if (!created.ok) throw new Error(`createWorkspace 失败：${created.error}`);
        snapshot = created.value;
        workspace = snapshot.workspaces.find(
          (item) => item.mode === 'exam' && item.name === WORKSPACE_NAME
        );
      }
      if (!workspace) throw new Error('创建或查找验证工作区失败');
      if (snapshot.settings?.selectedWorkspaceByMode?.exam !== workspace.id) {
        const selected = await callWorkbench(
          client,
          'selectWorkspace',
          { mode: 'exam', id: workspace.id },
          timeoutMs
        );
        if (!selected.ok) throw new Error(`selectWorkspace 失败：${selected.error}`);
        snapshot = selected.value;
      }
      assert(
        snapshot.settings?.selectedWorkspaceByMode?.exam === workspace.id,
        '工作区未被选中'
      );
      scope = { mode: 'exam', workspaceId: workspace.id };
      return { workspaceId: workspace.id, workspaceName: workspace.name };
    });
    if (!scope) throw new Error('前置失败：未能准备隔离工作区');

    currentStage = 'import';
    let imports = null;
    await runner.check(
      `导入夹具（${fixtures.map((fixture) => fixture.file).join('、')}）`,
      async () => {
        const outcome = await importFixturesViaIpc(
          client,
          { ...scope, fixtures },
          timeoutMs
        );
        if (!outcome.ok) throw new Error(`importLibraryFiles 失败：${outcome.error}`);
        const result = outcome.value;
        assert(Array.isArray(result?.importedIds), 'importLibraryFiles 未返回 importedIds');
        assert(
          result.importedIds.length === fixtures.length,
          `导入数量不符：期望 ${fixtures.length}，实际 ${result.importedIds.length}（skipped：${JSON.stringify(result.skipped ?? [])}）`
        );
        assert(
          (result.skipped ?? []).length === 0,
          `存在被跳过的夹具：${JSON.stringify(result.skipped)}`
        );
        imports = result;
        return { importedIds: result.importedIds.length };
      }
    );
    if (!imports) throw new Error('前置失败：夹具导入未成功');

    let records = [];
    currentStage = 'digest-wait';
    await runner.check(`等待全部资料消化结束（超时 ${digestTimeoutMs}ms）`, async () => {
      const deadline = Date.now() + digestTimeoutMs;
      let latest = null;
      for (;;) {
        const outcome = await callWorkbench(client, 'getLibrary', scope, timeoutMs);
        if (!outcome.ok) throw new Error(`getLibrary 失败：${outcome.error}`);
        latest = outcome.value;
        const pending = (latest.entries ?? []).filter((entry) => entry.digest?.status === 'digesting');
        if (pending.length === 0) break;
        if (Date.now() >= deadline) {
          throw new Error(
            `等待消化完成超时（${digestTimeoutMs}ms），仍在消化：${pending.map((entry) => entry.title).join('、')}`
          );
        }
        await sleep(250);
      }
      records = fixtures.map((fixture) => {
        const entry = latest.entries.find((item) => item.fileName === fixture.file);
        assert(entry, `消化结束后资料库中找不到 ${fixture.file}`);
        return { fixture, entry, markdown: null };
      });
      return {
        entries: records.map((record) => ({
          file: record.fixture.file,
          status: record.entry.digest?.status
        }))
      };
    });
    if (records.length === 0) throw new Error('前置失败：未取得消化条目');

    currentStage = 'digest-state';
    await runner.check(
      '消化状态：TXT/MD/PDF/PPTX/恶意 MD 已完成且含摘要关键词；扫描件 PDF 失败且原因可读',
      async () => {
        const problems = [];
        for (const record of records) {
          const { fixture, entry } = record;
          if (fixture.expect === 'done') {
            if (entry.digest?.status !== 'done') {
              problems.push(`${fixture.file}: 期望 done，实际 ${entry.digest?.status}（${entry.digest?.error ?? '无错误信息'}）`);
              continue;
            }
            if (!entry.digest.summary || typeof entry.digest.summary !== 'string') {
              problems.push(`${fixture.file}: 缺少简短说明 summary`);
            }
            if (!Array.isArray(entry.digest.keywords) || entry.digest.keywords.length === 0) {
              problems.push(`${fixture.file}: 缺少关键词 keywords`);
            }
          } else {
            if (entry.digest?.status !== 'failed') {
              problems.push(`${fixture.file}: 期望 failed，实际 ${entry.digest?.status}`);
              continue;
            }
            const reason = String(entry.digest.error ?? '');
            if (reason.trim().length === 0) problems.push(`${fixture.file}: 失败原因为空`);
            if (!/文字层/.test(reason) || !/OCR/i.test(reason)) {
              problems.push(`${fixture.file}: 失败原因未明确指向文字层/OCR：${reason || '（空）'}`);
            }
          }
        }
        assert(problems.length === 0, problems.join('；'));
        return true;
      }
    );

    currentStage = 'source-integrity';
    await runner.check('源文件字节保持不变（所有导入夹具）', async () => {
      const problems = [];
      for (const record of records) {
        const outcome = await readSourceBase64(
          client,
          { ...scope, entryId: record.entry.id },
          timeoutMs
        );
        if (!outcome.ok) {
          problems.push(`${record.fixture.file}: 读取源文件失败：${outcome.error}`);
          continue;
        }
        const returned = Buffer.from(outcome.value.base64, 'base64');
        if (!returned.equals(record.fixture.data)) {
          problems.push(
            `${record.fixture.file}: 源文件字节与夹具不一致（实际 ${returned.length} 字节，期望 ${record.fixture.data.length} 字节）`
          );
        }
      }
      assert(problems.length === 0, problems.join('；'));
      return { checked: records.length };
    });

    currentStage = 'digest-markdown';
    await runner.check(
      '消化产物 Markdown 结构化（标题层级、表格、公式、页码/幻灯片定位、图片位置）',
      async () => {
        const problems = [];
        for (const record of records) {
          if (record.fixture.expect !== 'done') continue;
          const outcome = await callWorkbench(
            client,
            'readLibraryDigest',
            { ...scope, entryId: record.entry.id },
            timeoutMs
          );
          if (!outcome.ok) {
            problems.push(`${record.fixture.file}: readLibraryDigest 失败：${outcome.error}`);
            continue;
          }
          const markdown = String(outcome.value?.markdown ?? '');
          record.markdown = markdown;
          if (markdown.trim().length === 0) {
            problems.push(`${record.fixture.file}: 消化产物为空`);
            continue;
          }
          for (const problem of validateDigestMarkdown(record.fixture, markdown)) {
            problems.push(`${record.fixture.file}: ${problem}`);
          }
        }
        assert(problems.length === 0, problems.join('；'));
        return { checked: records.filter((record) => record.fixture.expect === 'done').length };
      }
    );

    currentStage = 'index';
    await runner.check('索引条目已更新（非空简短说明/关键词与消化产物链接）', async () => {
      const outcome = await callWorkbench(client, 'readLibraryIndex', scope, timeoutMs);
      if (!outcome.ok) throw new Error(`readLibraryIndex 失败：${outcome.error}`);
      const markdown = String(outcome.value?.markdown ?? '');
      assert(/简短说明：(?!暂无)[^\n]*\S/.test(markdown), '索引中缺少非空简短说明');
      assert(/关键词：(?!暂无)[^\n]*\S/.test(markdown), '索引中缺少非空关键词');
      for (const record of records) {
        if (record.fixture.expect !== 'done') continue;
        assert(
          markdown.includes(`digested/${record.entry.id}.md`),
          `索引缺少消化产物链接 digested/${record.entry.id}.md`
        );
      }
      return { length: markdown.length };
    });

    currentStage = 'library-page';
    await runner.check('打开资料库页面并列出全部导入资料', async () => {
      await evaluate(
        client,
        `(() => {
          if (window.location.hash !== '#/library') window.location.hash = '#/library';
          return window.location.hash;
        })()`,
        { awaitPromise: false, returnByValue: true, timeoutMs }
      );
      // 工作区创建/选中与夹具导入走的是后端 IPC；重载让渲染层重新加载快照与当前工作区资料库。
      await client.send('Page.reload', {}, { timeoutMs });
      await waitForPageReady(client, { timeoutMs, beforePoll: assertAlive });
      await waitForCondition(
        client,
        `(() => {
          const workbench = document.querySelector('.library-workbench');
          if (!workbench) return false;
          if (workbench.querySelector('.library-load-error')) return false;
          return document.querySelectorAll('.library-list .library-entry').length >= ${fixtures.length};
        })()`,
        { timeoutMs, description: '资料库页面列出全部条目', beforePoll: assertAlive }
      );
      await sleep(200);
      return { entries: fixtures.length };
    });

    const doneRecords = records.filter((record) => record.fixture.expect === 'done');
    const securityFindings = [];

    for (const record of doneRecords) {
      const { fixture, entry } = record;
      const label = fixture.slug;
      const typeLabel = TYPE_LABELS[entry.type] ?? entry.type;

      currentStage = `detail-open-${label}`;
      await runner.check(`打开资料详情：${fixture.file}（${entry.title} · ${typeLabel}）`, async () => {
        const selectOutcome = await evaluate(client, buildSelectEntryExpression(entry, typeLabel), {
          awaitPromise: false,
          returnByValue: true,
          timeoutMs
        });
        assert(
          selectOutcome?.ok,
          `选择条目失败：${selectOutcome?.error ?? '未知'}；候选：${(selectOutcome?.candidates ?? []).join(' | ')}`
        );
        await waitForCondition(
          client,
          `(() => {
            const pane = document.querySelector('.library-detail-pane');
            if (!pane) return false;
            const meta = String(pane.querySelector('.library-detail-meta')?.textContent || '').trim();
            return meta.startsWith(${JSON.stringify(entry.fileName)});
          })()`,
          { timeoutMs, description: `详情显示 ${entry.fileName}`, beforePoll: assertAlive }
        );
        await waitForCondition(
          client,
          `(() => {
            const panel = document.querySelector('#library-tabpanel');
            if (!panel) return false;
            const text = String(panel.innerText || panel.textContent || '').trim();
            if (!text) return false;
            if (/正在载入消化产物|正在消化中|消化产物尚未生成/.test(text)) return false;
            return Boolean(
              panel.querySelector('.library-digest-view') ||
              panel.querySelector('h1,h2,h3,h4,h5,h6,table')
            );
          })()`,
          { timeoutMs, description: `${fixture.file} 消化产物渲染`, beforePoll: assertAlive }
        );
        await sleep(200);
        return true;
      });

      currentStage = `detail-render-${label}`;
      await runner.check(
        `渲染视图（${label}）：标题/表格/公式/${fixture.slug === 'malicious' ? '正常内容' : '图片位置'}可见`,
        async () => {
          const snapshot = await inspectDetail(client, timeoutMs);
          const problems = assertRenderedView(snapshot, buildRenderExpectations(fixture, entry));
          assert(
            snapshot.hasDigestView || snapshot.tables.length > 0 || snapshot.headings.length > 0,
            '详情区未出现消化产物渲染视图'
          );
          assert(problems.length === 0, problems.join('；'));
          return {
            headings: snapshot.headings.length,
            tables: snapshot.tables.length,
            mathElements: snapshot.mathEls.length,
            images: snapshot.images.length
          };
        }
      );

      currentStage = `detail-safety-${label}`;
      await runner.check(
        `详情区（${label}）：无编辑入口、无脚本执行/事件属性/危险 URL`,
        async () => {
          const snapshot = await inspectDetail(client, timeoutMs);
          const xssMarkers = await readXssMarkers(client, timeoutMs);
          const problems = [...collectEditProblems(snapshot), ...collectSecurityProblems(snapshot, xssMarkers)];
          if (problems.length > 0) {
            securityFindings.push(...problems.map((problem) => `${label}: ${problem}`));
            throw new Error(problems.join('；'));
          }
          return true;
        }
      );

      if (fixture.screenshot !== false) {
        currentStage = `screenshot-rendered-${label}`;
        await runner.check(`截图（${label}）：渲染视图 digest-detail-rendered-${label}.png`, async () => {
          await evaluate(
            client,
            `(() => {
              const pane = document.querySelector('.library-detail-pane');
              if (pane) pane.scrollTop = 0;
              window.scrollTo(0, 0);
              return true;
            })()`,
            { awaitPromise: false, returnByValue: true, timeoutMs }
          );
          await mkdir(outDir, { recursive: true });
          const filePath = path.join(outDir, `digest-detail-rendered-${label}.png`);
          const shot = await captureScreenshot(client, {
            filePath,
            width,
            height,
            timeoutMs,
            log
          });
          screenshots.push({ kind: `rendered-${label}`, path: shot.path, width: shot.width, height: shot.height, bytes: shot.bytes });
          return shot;
        });
      }

      currentStage = `copy-${label}`;
      await runner.check(
        `复制 Markdown 原文（${label}）：按钮可点击且状态显示“已复制”`,
        async () => {
          const click = await evaluate(
            client,
            `(() => {
              const pane = document.querySelector('.library-detail-pane');
              if (!pane) return { ok: false, error: '缺少资料详情区' };
              const button = Array.from(pane.querySelectorAll('button')).find((item) =>
                String(item.textContent || '').includes('复制 Markdown 原文')
              );
              if (!button) return { ok: false, error: '未找到“复制 Markdown 原文”按钮' };
              if (button.disabled) return { ok: false, error: '复制按钮处于禁用状态' };
              button.click();
              return { ok: true, text: String(button.textContent || '').trim() };
            })()`,
            { awaitPromise: false, returnByValue: true, timeoutMs }
          );
          assert(click?.ok, `复制按钮不可用：${click?.error ?? '未知原因'}`);
          await waitForCondition(
            client,
            `(() => {
              const pane = document.querySelector('.library-detail-pane');
              if (!pane) return false;
              const text = String(pane.innerText || pane.textContent || '');
              const statusText = Array.from(pane.querySelectorAll('[role="status"], .library-copy-status'))
                .map((el) => String(el.textContent || '').trim())
                .join(' ');
              return text.includes('已复制') || statusText.includes('已复制');
            })()`,
            { timeoutMs: 6000, description: '复制状态显示“已复制”', beforePoll: assertAlive }
          );
          return true;
        }
      );

      if (fixture.screenshot !== false) {
        currentStage = `screenshot-copy-${label}`;
        await runner.check(`截图（${label}）：已复制状态 digest-detail-copy-${label}.png`, async () => {
          await mkdir(outDir, { recursive: true });
          const filePath = path.join(outDir, `digest-detail-copy-${label}.png`);
          const shot = await captureScreenshot(client, {
            filePath,
            width,
            height,
            timeoutMs,
            log
          });
          screenshots.push({ kind: `copy-${label}`, path: shot.path, width: shot.width, height: shot.height, bytes: shot.bytes });
          return shot;
        });
      }

      currentStage = `clipboard-${label}`;
      await runner.check(`复制 Markdown 原文（${label}）：剪贴板内容与 Markdown 原文一致`, async () => {
        const clipboard = await readClipboardText(client, timeoutMs);
        if (!clipboard.ok) {
          if (clipboard.unavailable) {
            warnings.push(
              `剪贴板读取不可用（${label}）：${clipboard.error}；已通过页面“已复制”状态确认复制动作`
            );
            return { skipped: true };
          }
          throw new Error(`读取剪贴板失败：${clipboard.error ?? '未知错误'}`);
        }
        const clipboardText = String(clipboard.text ?? '');
        const expectedText = String(record.markdown ?? '');
        // Windows 剪贴板文本（CF_UNICODETEXT）会把换行规范为 CRLF，读取时按换行规范化后逐字符比较。
        const normalizedClipboard = clipboardText.replace(/\r\n/g, '\n');
        const normalizedExpected = expectedText.replace(/\r\n/g, '\n');
        assert(
          normalizedClipboard === normalizedExpected,
          `剪贴板内容与消化产物 Markdown 不一致（剪贴板 ${normalizedClipboard.length} 字符，期望 ${normalizedExpected.length} 字符）`
        );
        return { length: normalizedClipboard.length };
      });
    }

    const failedRecord = records.find((record) => record.fixture.expect === 'failed');
    if (failedRecord) {
      const { fixture, entry } = failedRecord;
      const typeLabel = TYPE_LABELS[entry.type] ?? entry.type;
      currentStage = 'detail-failed';
      await runner.check(
        '失败状态（scan-no-text.pdf）：详情显示失败状态、可读原因与可点击的“重新消化”',
        async () => {
          const selectOutcome = await evaluate(client, buildSelectEntryExpression(entry, typeLabel), {
            awaitPromise: false,
            returnByValue: true,
            timeoutMs
          });
          assert(
            selectOutcome?.ok,
            `选择扫描件条目失败：${selectOutcome?.error ?? '未知'}；候选：${(selectOutcome?.candidates ?? []).join(' | ')}`
          );
          await waitForCondition(
            client,
            `(() => {
              const pane = document.querySelector('.library-detail-pane');
              if (!pane) return false;
              const meta = String(pane.querySelector('.library-detail-meta')?.textContent || '').trim();
              if (!meta.startsWith(${JSON.stringify(entry.fileName)})) return false;
              const text = String(pane.innerText || pane.textContent || '');
              return /消化失败|失败/.test(text) && !/正在消化中|正在载入/.test(text);
            })()`,
            { timeoutMs, description: '扫描件详情显示失败状态', beforePoll: assertAlive }
          );
          await sleep(150);
          const snapshot = await inspectDetail(client, timeoutMs);
          const reason = String(entry.digest.error ?? '').trim();
          const problems = [];
          if (!/失败/.test(snapshot.text)) problems.push('可见文本未显示失败状态');
          if (!snapshot.text.includes(reason) && !/文字层/.test(snapshot.text)) {
            problems.push(`详情区未展示可读失败原因（entry.error：${reason || '（空）'}）`);
          }
          const retryButton = snapshot.buttons.find((button) => button.text.includes('重新消化'));
          if (!retryButton) problems.push('失败详情缺少“重新消化”按钮');
          else if (retryButton.disabled) problems.push('“重新消化”按钮处于禁用状态，无法重试');
          problems.push(...collectEditProblems(snapshot));
          assert(problems.length === 0, problems.join('；'));
          return { failureReason: reason };
        }
      );
    }

    currentStage = 'global-network';
    await runner.check('全程无外部网络请求（CDP Network 监控）', async () => {
      const external = [...new Set(monitor.externalRequests)];
      assert(
        external.length === 0,
        `捕获到外部网络请求 ${external.length} 个：${external.slice(0, 5).join('；')}`
      );
      return { requestsObserved: monitor.requests.length };
    });

    currentStage = 'global-probe';
    await runner.check('页面探针：未调用 fetch/XHR/WebSocket 等网络 API，未执行恶意脚本/弹窗', async () => {
      const probe = await readProbeState(client, timeoutMs);
      assert(probe, '页面安全探针状态缺失');
      const problems = [];
      if (probe.networkCalls.length > 0) {
        problems.push(
          `网络 API 调用：${probe.networkCalls
            .slice(0, 5)
            .map((call) => `${call.kind}(${call.detail})`)
            .join('；')}`
        );
      }
      if (probe.errors.length > 0) problems.push(`页面未捕获错误：${probe.errors.slice(0, 5).join('；')}`);
      const xssMarkers = await readXssMarkers(client, timeoutMs);
      if (xssMarkers !== null) problems.push(`恶意载荷执行标记：${JSON.stringify(xssMarkers)}`);
      if (monitor.dialogs.length > 0) problems.push(`触发 JavaScript 弹窗：${monitor.dialogs.join('；')}`);
      if (securityFindings.length > 0) problems.push(`详情安全发现：${securityFindings.slice(0, 5).join('；')}`);
      assert(problems.length === 0, problems.join('；'));
      return { probeNetworkCalls: 0, dialogs: 0 };
    });

    currentStage = 'diagnostics';
    await runner.check('运行时无未处理异常 / console.error / 日志错误', async () => {
      const problems = [];
      if (monitor.exceptions.length > 0) problems.push(`未捕获异常：${monitor.exceptions.slice(0, 5).join('；')}`);
      if (monitor.consoleErrors.length > 0) problems.push(`console.error：${monitor.consoleErrors.slice(0, 5).join('；')}`);
      if (monitor.logErrors.length > 0) problems.push(`日志错误：${monitor.logErrors.slice(0, 5).join('；')}`);
      assert(problems.length === 0, problems.join('；'));
      return true;
    });
  } catch (error) {
    errors.push({ stage: currentStage, message: errorMessage(error) });
    log(`[verify] 阶段「${currentStage}」失败：${errorMessage(error)}`);
  } finally {
    currentStage = 'cleanup';
    const cleanupErrors = await cleanupRuntime(state, { log }).catch((error) => [
      { stage: 'cleanup', message: errorMessage(error) }
    ]);
    errors.push(...cleanupErrors);
  }

  const ok = errors.length === 0 && runner.checks.every((check) => check.ok);
  return {
    ok,
    root,
    fixturesDir,
    outDir,
    options: {
      width,
      height,
      skipBuild: options.skipBuild,
      keepData: options.keepData,
      timeoutMs,
      digestTimeoutMs
    },
    checks: runner.checks,
    screenshots,
    warnings,
    diagnostics: {
      externalRequests: [...new Set(monitor.externalRequests)],
      requestsObserved: monitor.requests.length,
      exceptions: monitor.exceptions,
      consoleErrors: monitor.consoleErrors,
      logErrors: monitor.logErrors,
      dialogs: monitor.dialogs
    },
    dataRoot: state.dataRoot ?? null,
    profileDir: state.profileDir ?? null,
    tempRoot: state.tempRoot ?? null,
    dataRetained: Boolean(options.keepData && state.tempRoot),
    errors,
    durationMs: Date.now() - startedAt
  };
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
  const state = createState();
  let cleaningUp = false;
  const handleSignal = (signal) => {
    if (cleaningUp) return;
    cleaningUp = true;
    log(`[verify] 收到 ${signal}，正在清理 Electron 与临时目录…`);
    void cleanupRuntime(state, { log })
      .catch(() => {})
      .finally(() => process.exit(130));
  };
  process.once('SIGINT', () => handleSignal('SIGINT'));
  process.once('SIGTERM', () => handleSignal('SIGTERM'));

  let result;
  try {
    result = await runVerification(options, { root, state, log });
  } catch (error) {
    try {
      await cleanupRuntime(state, { log });
    } catch {
      // ignore
    }
    result = {
      ok: false,
      root,
      fixturesDir: path.join(root, 'tests', 'fixtures', 'digest'),
      outDir: path.resolve(
        process.cwd(),
        options.outDir ?? path.join(root, 'docs', 'ui', 'screenshots')
      ),
      options: {
        width: options.width,
        height: options.height,
        skipBuild: options.skipBuild,
        keepData: options.keepData,
        timeoutMs: options.timeoutMs,
        digestTimeoutMs: options.digestTimeoutMs
      },
      checks: [],
      screenshots: [],
      warnings: [],
      diagnostics: {
        externalRequests: [],
        requestsObserved: 0,
        exceptions: [],
        consoleErrors: [],
        logErrors: [],
        dialogs: []
      },
      dataRoot: state.dataRoot ?? null,
      profileDir: state.profileDir ?? null,
      tempRoot: state.tempRoot ?? null,
      dataRetained: Boolean(options.keepData && state.tempRoot),
      errors: [{ stage: 'internal', message: errorMessage(error) }],
      durationMs: 0
    };
  }

  if (options.json) {
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  } else {
    process.stdout.write(`${formatSummary(result)}\n`);
  }
  process.exitCode = result.ok ? 0 : 1;
}

if (isMainModule(import.meta.url)) {
  await cliMain();
}
