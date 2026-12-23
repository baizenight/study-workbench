#!/usr/bin/env node
// Ticket 03b 真机验收：对话 Markdown + 本地 KaTeX 公式排版、字体、可见性与暗/亮截图。
//
// 自包含 CLI（ESM，Node 22+，零新增依赖），复用 scripts/lib/electron-harness.mjs 与
// scripts/lib/digest-verify/runtime.mjs。真实 Electron 通过 createMockAgentRuntime()
// 运行，无法从界面发送自定义夹具消息，因此脚本：
//   1. 第一次启动应用解析备考工作区 ID 后关闭（保留隔离数据目录与 profile，释放单实例锁）；
//   2. 直接写入 <dataRoot>/workspaces/exam/<workspaceId>/threads/threads.json 夹具；
//   3. 使用同一数据目录第二次启动应用，进入工作区验证夹具渲染与安全/布局/字体/网络，
//      生成暗色与亮色 1512x982 截图并写出 docs/ui/chat-markdown-evidence.json。
//
// 用法：
//   node scripts/verify-chat-markdown-ui.mjs [--skip-build] [--keep-data] [--json]
//                                            [--out-dir docs/ui/screenshots]
//                                            [--width 1512] [--height 982]
//                                            [--timeout 60000] [--help|-h]

import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  assert,
  captureScreenshot,
  createCheckRunner,
  errorMessage,
  evaluate,
  isMainModule,
  readPngDimensions,
  removeDirectory,
  resolveRootFromMetaUrl,
  runBuild,
  sleep,
  verifyBuildOutputs
} from './lib/electron-harness.mjs';
import {
  applyViewport,
  cleanupRuntime,
  connectPageSession,
  createAliveChecker,
  createLogger,
  createState,
  spawnElectronInstance,
  waitForCondition,
  waitForPageReady
} from './lib/digest-verify/runtime.mjs';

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

const SCRIPT_RELATIVE_PATH = 'scripts/verify-chat-markdown-ui.mjs';
const COMMAND_TEXT = 'node scripts/verify-chat-markdown-ui.mjs';
const EVIDENCE_RELATIVE_PATH = 'docs/ui/chat-markdown-evidence.json';
const TEMP_PREFIX = 'study-workbench-03b-chat-';

const FIXTURE_THREAD_ID = 'thread-newton-2';
const FIXTURE_THREAD_TITLE = '牛顿第二定律：公式与排版';
const FIXTURE_USER_CONTENT = '请按 Markdown 和公式讲解牛顿第二定律';
const FIXTURE_TIME = '2026-12-23T08:00:00.000Z';
const FIXTURE_NAME = '牛顿第二定律 Markdown + KaTeX 真机排版夹具';

// 实际内容必须包含 $F = ma$、$$\na = \frac{F}{m}\n$$ 与 fenced ts 代码块。
const FIXTURE = [
  '## 牛顿第二定律',
  '',
  '物体加速度与合外力成正比，公式为 $F = ma$。',
  '',
  '$$',
  'a = \\frac{F}{m}',
  '$$',
  '',
  '- 合外力与加速度方向相同',
  '- 质量是惯性大小的量度',
  '',
  '1. 确定研究对象',
  '2. 列出受力方程',
  '',
  '| 物理量 | 符号 | 单位 |',
  '| --- | --- | --- |',
  '| 力 | F | N |',
  '',
  '```ts',
  'const force = (m: number, a: number) => m * a;',
  '```',
  '',
  '> 公式适用于惯性参考系。'
].join('\n');

const FIXTURE_READY_EXPRESSION = String.raw`(() => {
  const assistant = document.querySelector('.chat-message-assistant');
  if (!assistant) return false;
  const text = assistant.textContent || '';
  const roleMath = assistant.querySelectorAll('[role="math"]');
  const katex = assistant.querySelectorAll('.katex');
  const display = assistant.querySelectorAll('.katex-display');
  return (
    text.includes('牛顿第二定律') &&
    roleMath.length === 2 &&
    katex.length === 2 &&
    display.length === 1 &&
    !text.includes('$')
  );
})()`;

const SCROLL_MEASURE_EXPRESSION = String.raw`(() => {
  const messages = document.querySelector('.chat-messages');
  const assistant = document.querySelector('.chat-message-assistant');
  if (!messages || !assistant) return null;
  const round = (value) => Math.round(value * 100) / 100;
  const mr = messages.getBoundingClientRect();
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const math = Array.from(assistant.querySelectorAll('[role="math"]')).map((el) => {
    const r = el.getBoundingClientRect();
    return {
      top: round(r.top),
      bottom: round(r.bottom),
      left: round(r.left),
      right: round(r.right),
      width: round(r.width),
      height: round(r.height)
    };
  });
  const messagesRect = {
    top: round(mr.top),
    bottom: round(mr.bottom),
    left: round(mr.left),
    right: round(mr.right),
    width: round(mr.width),
    height: round(mr.height)
  };
  const fits = math.length === 2 && math.every((r) =>
    r.width > 0 &&
    r.height > 0 &&
    r.top >= messagesRect.top - 0.5 &&
    r.bottom <= messagesRect.bottom + 0.5 &&
    r.left >= messagesRect.left - 0.5 &&
    r.right <= messagesRect.right + 0.5 &&
    r.top >= -0.5 &&
    r.bottom <= vh + 0.5 &&
    r.left >= -0.5 &&
    r.right <= vw + 0.5
  );
  return {
    scrollTop: round(messages.scrollTop),
    scrollHeight: messages.scrollHeight,
    clientHeight: messages.clientHeight,
    scrollWidth: messages.scrollWidth,
    clientWidth: messages.clientWidth,
    maxScrollTop: Math.max(0, messages.scrollHeight - messages.clientHeight),
    messagesRect,
    math,
    fits,
    viewport: { innerWidth: vw, innerHeight: vh }
  };
})()`;

const COLLECT_EXPRESSION = String.raw`(() => {
  const q = (selector, root) => (root || document).querySelector(selector);
  const qa = (selector, root) => Array.from((root || document).querySelectorAll(selector));
  const round = (value) => Math.round(value * 100) / 100;
  const rectOf = (el) => {
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return {
      x: round(r.x),
      y: round(r.y),
      top: round(r.top),
      left: round(r.left),
      width: round(r.width),
      height: round(r.height),
      right: round(r.right),
      bottom: round(r.bottom)
    };
  };
  const inlineOverflowX = (el) => Boolean(el && el.scrollWidth > el.clientWidth + 1);
  const viewport = {
    innerWidth: window.innerWidth,
    innerHeight: window.innerHeight,
    devicePixelRatio: Math.round(window.devicePixelRatio * 100) / 100
  };
  const assistant = q('.chat-message-assistant');
  const messagesEl = q('.chat-messages');
  const messagesRect = rectOf(messagesEl);
  const assistantText = assistant ? String(assistant.textContent || '') : '';
  const mathEls = assistant ? qa('[role="math"]', assistant) : [];
  const inViewport = (r) => Boolean(
    r &&
    r.width > 0 &&
    r.height > 0 &&
    r.top >= -0.5 &&
    r.bottom <= viewport.innerHeight + 0.5 &&
    r.left >= -0.5 &&
    r.right <= viewport.innerWidth + 0.5
  );
  const inMessages = (r) => Boolean(
    r &&
    messagesRect &&
    r.top >= messagesRect.top - 0.5 &&
    r.bottom <= messagesRect.bottom + 0.5 &&
    r.left >= messagesRect.left - 0.5 &&
    r.right <= messagesRect.right + 0.5
  );
  const math = mathEls.map((el, index) => {
    const r = el.getBoundingClientRect();
    const rect = {
      x: round(r.x),
      y: round(r.y),
      top: round(r.top),
      left: round(r.left),
      width: round(r.width),
      height: round(r.height),
      right: round(r.right),
      bottom: round(r.bottom)
    };
    const katexEls = qa('.katex', el);
    const katexEl = katexEls[0] || null;
    const katexRectRaw = katexEl ? katexEl.getBoundingClientRect() : null;
    const katexRect = katexRectRaw
      ? {
          x: round(katexRectRaw.x),
          y: round(katexRectRaw.y),
          top: round(katexRectRaw.top),
          left: round(katexRectRaw.left),
          width: round(katexRectRaw.width),
          height: round(katexRectRaw.height),
          right: round(katexRectRaw.right),
          bottom: round(katexRectRaw.bottom)
        }
      : null;
    const katexDisplayEl = q('.katex-display', el);
    const isBlock = el.classList.contains('library-md-math-block');
    const isInline = el.classList.contains('library-md-math-inline');
    const kind = isBlock ? 'block' : isInline ? 'inline' : katexDisplayEl ? 'block' : 'inline';
    const katexInsideWrapper = Boolean(
      katexRectRaw &&
      katexRectRaw.left >= r.left - 1 &&
      katexRectRaw.right <= r.right + 1 &&
      katexRectRaw.top >= r.top - 1 &&
      katexRectRaw.bottom <= r.bottom + 1
    );
    return {
      index,
      kind,
      className: typeof el.className === 'string' ? el.className : '',
      ariaLabel: el.getAttribute('aria-label') || '',
      hasKatex: katexEls.length > 0,
      katexCount: katexEls.length,
      hasKatexHtml: Boolean(katexEl && q('.katex-html', katexEl)),
      hasKatexDisplay: Boolean(katexDisplayEl),
      katexText: katexEl ? String(katexEl.textContent || '') : '',
      wrapperText: String(el.textContent || ''),
      wrapperScrollWidth: el.scrollWidth,
      wrapperClientWidth: el.clientWidth,
      wrapperOverflowX: el.scrollWidth > el.clientWidth + 1,
      rect,
      katexRect,
      katexInsideWrapper,
      fullyInMessages: inMessages(rect),
      fullyInViewport: inViewport(rect)
    };
  });
  const dangerousSelector = 'script, img, iframe, svg, object, embed, a, link, style, [onerror], [onload], [onclick], [src], [href]';
  const dangerousEls = assistant ? qa(dangerousSelector, assistant) : [];
  const styledEls = assistant ? qa('[style]', assistant) : [];
  const nonKatexStyled = styledEls.filter((el) => !el.closest('.katex'));
  const unsafeStylePattern = /url\s*\(|expression\s*\(|javascript:|@import/i;
  const unsafeStyleEls = styledEls.filter((el) => unsafeStylePattern.test(String(el.getAttribute('style') || '')));
  const headings = assistant
    ? qa('h1,h2,h3,h4,h5,h6', assistant).map((el) => ({
        tag: el.tagName.toLowerCase(),
        text: String(el.textContent || '').trim()
      }))
    : [];
  const firstHeading = headings.length > 0 ? headings[0] : null;
  const pageHeadingEl = q('.chat-page-title') || q('#page-heading');
  const threadTitleEl = q('.chat-thread-title');
  const rawLatexPattern = /\\frac|\\int|\\href/;
  const hasDollarText = assistantText.includes('$');
  const rawLatexVisible = rawLatexPattern.test(assistantText) || hasDollarText;
  const totalKatexEls = assistant ? qa('.katex', assistant) : [];
  const fallbackEls = assistant ? qa('.library-md-math-fallback', assistant) : [];
  const katexFaces = Array.from(document.fonts)
    .filter((face) => String(face.family || '').includes('KaTeX'))
    .map((face) => ({
      family: String(face.family || '').replace(/^["']|["']$/g, ''),
      status: face.status,
      weight: face.weight,
      style: face.style
    }));
  const loadedKatexFaces = katexFaces.filter((face) => face.status === 'loaded');
  const fonts = {
    status: document.fonts.status,
    ready: document.fonts.status === 'loaded',
    checkMain: document.fonts.check('16px KaTeX_Main'),
    checkSize1: document.fonts.check('16px KaTeX_Size1'),
    katexFaceCount: katexFaces.length,
    katexLoadedCount: loadedKatexFaces.length,
    katexLoadedFamilies: Array.from(new Set(loadedKatexFaces.map((face) => face.family))).sort(),
    katexFaces
  };
  const body = document.body;
  const docEl = document.documentElement;
  const bodyScroll = {
    scrollWidth: body ? body.scrollWidth : 0,
    clientWidth: body ? body.clientWidth : 0,
    scrollHeight: body ? body.scrollHeight : 0,
    clientHeight: body ? body.clientHeight : 0
  };
  const docScroll = {
    scrollWidth: docEl ? docEl.scrollWidth : 0,
    clientWidth: docEl ? docEl.clientWidth : 0,
    scrollHeight: docEl ? docEl.scrollHeight : 0,
    clientHeight: docEl ? docEl.clientHeight : 0
  };
  const composerEl = q('.chat-composer');
  const rightPanelEl = q('#chat-right-panel') || q('.chat-right-panel');
  const toggleEl = q('.chat-right-panel-toggle');
  const sendEl = q('.chat-send-button');
  const messagesScroll = messagesEl
    ? {
        scrollTop: round(messagesEl.scrollTop),
        scrollHeight: messagesEl.scrollHeight,
        clientHeight: messagesEl.clientHeight,
        scrollWidth: messagesEl.scrollWidth,
        clientWidth: messagesEl.clientWidth,
        maxScrollTop: Math.max(0, messagesEl.scrollHeight - messagesEl.clientHeight)
      }
    : null;
  const sidebarThreads = qa('.thread-list .thread-new-button, .thread-list .thread-item-title').map((el) =>
    String(el.textContent || '').trim()
  );
  const sidebarThreadTitles = qa('.thread-item-title').map((el) => String(el.textContent || '').trim());
  const toolButtons = qa('.chat-composer-toolbar button').map((el) => ({
    label: el.getAttribute('aria-label') || '',
    disabled: Boolean(el.disabled),
    text: String(el.textContent || '').trim()
  }));
  const layout = {
    rects: {
      page: rectOf(q('.chat-page')),
      topbar: rectOf(q('.chat-page-topbar')),
      workspace: rectOf(q('.chat-workspace')),
      column: rectOf(q('.chat-column')),
      panel: rectOf(q('.chat-panel')),
      threadHeader: rectOf(q('.chat-thread-header')),
      messages: rectOf(messagesEl),
      assistant: rectOf(assistant),
      user: rectOf(q('.chat-message-user')),
      composer: rectOf(composerEl),
      composerRow: rectOf(q('.chat-composer-row')),
      input: rectOf(q('.chat-input')),
      send: rectOf(sendEl),
      toggle: rectOf(toggleEl),
      rightPanel: rectOf(rightPanelEl),
      sidebar: rectOf(q('.sidebar')),
      pageHeading: rectOf(pageHeadingEl),
      threadTitle: rectOf(threadTitleEl)
    },
    rightPanelVisible: Boolean(rightPanelEl && !rightPanelEl.hidden && rightPanelEl.getClientRects().length > 0),
    toggleExpanded: toggleEl ? toggleEl.getAttribute('aria-expanded') : null,
    toggleAriaLabel: toggleEl ? toggleEl.getAttribute('aria-label') : null,
    toolButtons,
    sidebarThreads,
    sidebarThreadTitles,
    bodyScroll,
    docScroll,
    overflowX:
      bodyScroll.scrollWidth > window.innerWidth + 1 ||
      docScroll.scrollWidth > window.innerWidth + 1 ||
      bodyScroll.scrollWidth > bodyScroll.clientWidth + 1,
    overflowY:
      bodyScroll.scrollHeight > window.innerHeight + 1 ||
      docScroll.scrollHeight > window.innerHeight + 1 ||
      bodyScroll.scrollHeight > bodyScroll.clientHeight + 1,
    composerOverflowX: inlineOverflowX(composerEl),
    rightPanelOverflowX: inlineOverflowX(rightPanelEl),
    messagesOverflowX: inlineOverflowX(messagesEl),
    composerScrollWidth: composerEl ? composerEl.scrollWidth : null,
    composerClientWidth: composerEl ? composerEl.clientWidth : null,
    rightPanelScrollWidth: rightPanelEl ? rightPanelEl.scrollWidth : null,
    rightPanelClientWidth: rightPanelEl ? rightPanelEl.clientWidth : null
  };
  const markdown = {
    h1Text: pageHeadingEl ? String(pageHeadingEl.textContent || '').trim() : '',
    threadTitle: threadTitleEl ? String(threadTitleEl.textContent || '').trim() : '',
    headingCount: headings.length,
    headings,
    heading: firstHeading ? firstHeading.text : '',
    headingTag: firstHeading ? firstHeading.tag : null,
    counts: {
      ul: assistant ? qa('ul', assistant).length : 0,
      ol: assistant ? qa('ol', assistant).length : 0,
      table: assistant ? qa('table', assistant).length : 0,
      pre: assistant ? qa('pre', assistant).length : 0,
      code: assistant ? qa('code', assistant).length : 0,
      blockquote: assistant ? qa('blockquote', assistant).length : 0,
      headings: headings.length
    },
    preLanguages: assistant ? qa('pre code', assistant).map((el) => String(el.className || '')) : [],
    math,
    mathCount: math.length,
    roleMathCount: mathEls.length,
    totalKatex: totalKatexEls.length,
    katexDisplayCount: assistant ? qa('.katex-display', assistant).length : 0,
    fallbackCount: fallbackEls.length,
    hasDollarText,
    rawLatexVisible,
    dangerousCount: dangerousEls.length,
    dangerousTags: dangerousEls.map((el) => el.tagName.toLowerCase()),
    styledElementCount: styledEls.length,
    katexStyledElementCount: styledEls.length - nonKatexStyled.length,
    nonKatexStyledCount: nonKatexStyled.length,
    unsafeStyleCount: unsafeStyleEls.length,
    onlyKatexInlineStyles: nonKatexStyled.length === 0
  };
  const performanceResources = performance.getEntriesByType('resource').map((entry) => String(entry.name));
  return {
    viewport,
    datasetTheme: docEl ? docEl.dataset.theme || null : null,
    hash: window.location.hash,
    markdown,
    layout,
    fonts,
    scroll: messagesScroll,
    performanceResources,
    assistantTextLength: assistantText.length
  };
})()`;

// ---------------------------------------------------------------------------
// CLI 参数与帮助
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

function parseCliArgs(argv = []) {
  const options = { ...DEFAULT_OPTIONS };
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
    if (
      name === '--skip-build' ||
      name === '--keep-data' ||
      name === '--json' ||
      name === '--help' ||
      name === '-h'
    ) {
      if (inlineValue !== undefined) throw new Error(`${name} 不接受取值`);
      if (name === '--skip-build') options.skipBuild = true;
      else if (name === '--keep-data') options.keepData = true;
      else if (name === '--json') options.json = true;
      else options.help = true;
      continue;
    }
    if (name === '--out-dir' || name === '--width' || name === '--height' || name === '--timeout') {
      let value = inlineValue;
      if (value === undefined) {
        if (index + 1 >= argv.length) throw new Error(`${name} 缺少取值`);
        value = argv[index + 1];
        if (typeof value !== 'string' || value.startsWith('--')) throw new Error(`${name} 缺少取值`);
        index += 1;
      }
      if (value.length === 0) throw new Error(`${name} 缺少取值`);
      if (name === '--out-dir') options.outDir = value;
      else if (name === '--width') options.width = parsePositiveInteger(value, name);
      else if (name === '--height') options.height = parsePositiveInteger(value, name);
      else options.timeoutMs = parsePositiveInteger(value, name);
      continue;
    }
    throw new Error(`未知参数：${token}`);
  }
  return options;
}

function formatHelp() {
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

// ---------------------------------------------------------------------------
// 通用辅助
// ---------------------------------------------------------------------------

function createMonitor() {
  return {
    requests: [],
    externalRequests: [],
    exceptions: [],
    consoleErrors: [],
    logErrors: [],
    dialogs: []
  };
}

function sha256Hex(input) {
  return createHash('sha256').update(input).digest('hex');
}

function uniqueSorted(values) {
  return Array.from(new Set(values)).sort();
}

function isExternalUrl(url) {
  return /^(https?|wss?):/i.test(String(url ?? ''));
}

function normalizeDevicePixelRatio(value) {
  const numeric = Number(value);
  if (!Number.isFinite(numeric) || numeric <= 0) return 1;
  return Math.round(numeric * 100) / 100;
}

function toRepoRelativePosixPath(root, targetPath) {
  return path.relative(root, targetPath).split(path.sep).join('/');
}

function createEmptyThemeReport(theme, width, height) {
  return {
    theme,
    datasetTheme: null,
    viewport: { innerWidth: width, innerHeight: height, devicePixelRatio: 1 },
    hash: null,
    scroll: {
      scrollTop: null,
      scrollHeight: null,
      clientHeight: null,
      scrollWidth: null,
      clientWidth: null,
      maxScrollTop: null,
      messagesRect: null
    },
    screenshot: null,
    layout: {
      rects: {},
      rightPanelVisible: false,
      toggleExpanded: null,
      toggleAriaLabel: null,
      toolButtons: [],
      sidebarThreads: [],
      sidebarThreadTitles: [],
      bodyScroll: { scrollWidth: 0, clientWidth: 0, scrollHeight: 0, clientHeight: 0 },
      docScroll: { scrollWidth: 0, clientWidth: 0, scrollHeight: 0, clientHeight: 0 },
      overflowX: null,
      overflowY: null,
      composerOverflowX: null,
      rightPanelOverflowX: null,
      messagesOverflowX: null,
      composerScrollWidth: null,
      composerClientWidth: null,
      rightPanelScrollWidth: null,
      rightPanelClientWidth: null
    },
    markdown: {
      h1Text: '',
      threadTitle: '',
      heading: '',
      headingTag: null,
      headingCount: 0,
      headings: [],
      counts: { ul: 0, ol: 0, table: 0, pre: 0, code: 0, blockquote: 0, headings: 0 },
      preLanguages: [],
      math: [],
      mathCount: 0,
      roleMathCount: 0,
      totalKatex: 0,
      katexDisplayCount: 0,
      fallbackCount: 0,
      hasDollarText: null,
      rawLatexVisible: null,
      dangerousCount: null,
      dangerousTags: [],
      styledElementCount: 0,
      katexStyledElementCount: 0,
      nonKatexStyledCount: null,
      unsafeStyleCount: null,
      onlyKatexInlineStyles: null
    },
    fonts: {
      status: null,
      ready: false,
      checkMain: false,
      checkSize1: false,
      katexFaceCount: 0,
      katexLoadedCount: 0,
      katexLoadedFamilies: [],
      katexFaces: []
    },
    network: {
      requestCount: 0,
      requests: [],
      externalRequests: [],
      resourceCount: 0,
      externalResources: []
    }
  };
}

async function waitTwoFrames(client, timeoutMs) {
  await evaluate(
    client,
    'new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))',
    { awaitPromise: true, returnByValue: true, timeoutMs }
  );
}

async function navigateToWorkspace(client, timeoutMs) {
  return evaluate(
    client,
    `(() => {
      if (window.location.hash !== '#/workspace') window.location.hash = '#/workspace';
      window.dispatchEvent(new HashChangeEvent('hashchange'));
      return window.location.hash;
    })()`,
    { awaitPromise: false, returnByValue: true, timeoutMs }
  );
}

async function reloadPage(client, { timeoutMs }) {
  let off = null;
  let timer = null;
  const loaded = new Promise((resolve, reject) => {
    off = client.on('Page.loadEventFired', () => {
      if (off) {
        off();
        off = null;
      }
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      resolve(true);
    });
    timer = setTimeout(() => {
      if (off) {
        off();
        off = null;
      }
      reject(new Error(`等待页面重载 loadEventFired 超时（${timeoutMs}ms）`));
    }, timeoutMs);
  });
  try {
    await Promise.all([client.send('Page.reload', {}, { timeoutMs }), loaded]);
  } finally {
    if (off) off();
    if (timer) clearTimeout(timer);
  }
}

async function settleChatScroll(client, { timeoutMs }) {
  const hasMessages = await evaluate(
    client,
    `(() => {
      const messages = document.querySelector('.chat-messages');
      if (!messages) return false;
      messages.scrollTop = 0;
      return true;
    })()`,
    { awaitPromise: false, returnByValue: true, timeoutMs }
  );
  if (!hasMessages) throw new Error('缺少 .chat-messages，无法定位滚动');
  await waitTwoFrames(client, timeoutMs);
  await sleep(350);
  let measurement = await evaluate(client, SCROLL_MEASURE_EXPRESSION, {
    awaitPromise: false,
    returnByValue: true,
    timeoutMs
  });
  if (!measurement) throw new Error('缺少 .chat-messages 或 .chat-message-assistant，无法测量公式可见性');

  const toReportScroll = (value) => ({
    scrollTop: value.scrollTop,
    scrollHeight: value.scrollHeight,
    clientHeight: value.clientHeight,
    scrollWidth: value.scrollWidth,
    clientWidth: value.clientWidth,
    maxScrollTop: value.maxScrollTop,
    messagesRect: value.messagesRect
  });

  if (!measurement.fits) {
    const mr = measurement.messagesRect;
    const clipTop = Math.max(mr.top, 0);
    const clipBottom = Math.min(mr.bottom, measurement.viewport.innerHeight);
    const items = measurement.math.map((r) => ({
      contentTop: r.top - mr.top + measurement.scrollTop,
      contentBottom: r.bottom - mr.top + measurement.scrollTop
    }));
    const lower = Math.max(0, ...items.map((item) => item.contentBottom + mr.top - clipBottom));
    const upper = Math.min(
      measurement.maxScrollTop,
      ...items.map((item) => item.contentTop + mr.top - clipTop)
    );
    const feasible = lower <= upper + 0.5;
    let target;
    if (feasible) {
      const lo = Math.ceil(lower - 0.5);
      const hi = Math.floor(upper + 0.5);
      const middle = Math.round((lower + upper) / 2);
      target = Math.min(Math.max(middle, lo), hi);
    } else {
      target = Math.round(lower);
    }
    target = Math.max(0, Math.min(target, measurement.maxScrollTop));
    await evaluate(
      client,
      `(() => {
        const messages = document.querySelector('.chat-messages');
        if (!messages) return false;
        messages.scrollTop = ${Number(target)};
        return true;
      })()`,
      { awaitPromise: false, returnByValue: true, timeoutMs }
    );
    await waitTwoFrames(client, timeoutMs);
    await sleep(200);
    measurement = await evaluate(client, SCROLL_MEASURE_EXPRESSION, {
      awaitPromise: false,
      returnByValue: true,
      timeoutMs
    });
    if (!measurement) throw new Error('滚动调整后无法测量公式可见性');
    measurement.computed = {
      lower: Math.round(lower * 100) / 100,
      upper: Math.round(upper * 100) / 100,
      target,
      feasible
    };
  }

  return { measurement, scroll: toReportScroll(measurement) };
}

// ---------------------------------------------------------------------------
// 人类可读汇总
// ---------------------------------------------------------------------------

function formatSummary(evidence, { root, outDir, evidencePath }) {
  const lines = [];
  lines.push('超级备考学习系统 · 对话 Markdown + KaTeX 真机验收');
  lines.push(`结论：${evidence.ok ? '通过' : '失败'}`);
  lines.push(`耗时：${((evidence.durationMs ?? 0) / 1000).toFixed(1)}s`);
  lines.push(
    `视口：${evidence.viewport.width}x${evidence.viewport.height} @${evidence.viewport.devicePixelRatio}x`
  );
  lines.push(
    `夹具：${evidence.fixture.name}（工作区 ${evidence.fixture.workspaceId ?? '（未解析）'}，线程 ${evidence.fixture.threadId}，${evidence.fixture.assistantChars} 字符，sha256 ${String(evidence.fixture.markdownSha256).slice(0, 12)}…）`
  );
  lines.push(`证据：${toRepoRelativePosixPath(root, evidencePath)}`);
  lines.push(`截图目录：${toRepoRelativePosixPath(root, outDir)}`);
  lines.push('');

  const checks = Array.isArray(evidence.checks) ? evidence.checks : [];
  const failedChecks = checks.filter((check) => !check.ok);
  lines.push(
    `检查：${checks.length - failedChecks.length} 通过 / ${failedChecks.length} 失败（共 ${checks.length} 项）`
  );
  for (const check of checks) {
    lines.push(check.ok ? `  ✓ ${check.name}` : `  ✗ ${check.name}：${check.error ?? '未知错误'}`);
  }

  lines.push('');
  for (const theme of ['dark', 'light']) {
    const report = evidence[theme];
    const label = theme === 'dark' ? '暗色' : '亮色';
    const markdown = report.markdown;
    const fonts = report.fonts;
    const scroll = report.scroll;
    lines.push(
      `${label}（${theme}）：dataset=${report.datasetTheme ?? 'null'}，标题「${markdown.heading || '（无）'}」，` +
        `公式 role=math ${markdown.roleMathCount} / .katex ${markdown.totalKatex} / .katex-display ${markdown.katexDisplayCount} / fallback ${markdown.fallbackCount}，` +
        `字体 ${fonts.status ?? '未知'}（KaTeX_Main ${fonts.katexLoadedFamilies?.includes('KaTeX_Main') ? 'loaded' : '未加载'}），` +
        `scrollTop=${scroll?.scrollTop ?? '—'}/${scroll?.maxScrollTop ?? '—'}，` +
        `危险节点 ${markdown.dangerousCount ?? '—'}，非 KaTeX 内联样式 ${markdown.nonKatexStyledCount ?? '—'}，` +
        `外部请求 ${report.network.externalRequests?.length ?? 0}`
    );
  }

  lines.push('');
  const screenshots = Array.isArray(evidence.screenshots) ? evidence.screenshots : [];
  lines.push(`截图：${screenshots.length} 张`);
  for (const shot of screenshots) {
    const label = shot.theme === 'dark' ? '暗色' : '亮色';
    lines.push(
      `  - ${label}：${shot.path}（${shot.width}x${shot.height}，${shot.bytes} 字节，sha256 ${String(shot.sha256).slice(0, 12)}…）`
    );
  }

  const network = evidence.network;
  lines.push('');
  lines.push(
    `网络：观测请求 ${network.requestCount} 条（去重 ${network.requests.length} 条），外部请求 ${network.externalRequests.length} 条`
  );
  const diagnostics = evidence.diagnostics;
  lines.push(
    `诊断：异常 ${diagnostics.exceptions.length} / 控制台错误 ${diagnostics.consoleErrors.length} / 日志错误 ${diagnostics.logErrors.length} / 弹窗 ${diagnostics.dialogs.length} / 阶段错误 ${diagnostics.errors.length}`
  );
  for (const item of diagnostics.errors) {
    lines.push(`  - [${item.stage}] ${item.message}`);
  }
  return lines.join('\n');
}

// ---------------------------------------------------------------------------
// 主验证流程
// ---------------------------------------------------------------------------

async function runVerification(options, { root, log }) {
  const startedAt = Date.now();
  const outDir =
    options.outDir === null
      ? path.join(root, 'docs', 'ui', 'screenshots')
      : path.resolve(process.cwd(), options.outDir);
  const evidencePath = path.join(root, 'docs', 'ui', 'chat-markdown-evidence.json');
  const markdownSha256 = sha256Hex(FIXTURE);

  const runner = createCheckRunner({
    onResult: (record) => {
      log(record.ok ? `[verify] ✓ ${record.name}` : `[verify] ✗ ${record.name}：${record.error ?? '未知错误'}`);
    }
  });
  const monitor1 = createMonitor();
  const monitor2 = createMonitor();
  const state1 = createState();
  const state2 = createState();
  const errors = [];
  let stage = 'init';
  let tempRoot = null;
  let tempRemoved = false;
  let dataRoot = null;
  let profileDir = null;
  let workspaceId = null;
  let assertAlive2 = null;
  let client2 = null;
  let cleanupCheckRan = false;
  const themePerformanceResources = { dark: [], light: [] };
  const screenshotAbsPaths = {};

  const evidence = {
    ok: false,
    generatedAt: new Date().toISOString(),
    durationMs: 0,
    script: SCRIPT_RELATIVE_PATH,
    command: COMMAND_TEXT,
    viewport: { width: options.width, height: options.height, devicePixelRatio: 1 },
    fixture: {
      name: FIXTURE_NAME,
      workspaceId: null,
      threadId: FIXTURE_THREAD_ID,
      assistantChars: FIXTURE.length,
      markdownSha256
    },
    dark: createEmptyThemeReport('dark', options.width, options.height),
    light: createEmptyThemeReport('light', options.width, options.height),
    network: { requestCount: 0, requests: [], externalRequests: [] },
    diagnostics: { exceptions: [], consoleErrors: [], logErrors: [], dialogs: [], errors: [] },
    checks: [],
    screenshots: []
  };

  const setStage = (next) => {
    stage = next;
  };

  let handlingSignal = false;
  const handleSignal = (signal) => {
    if (handlingSignal) return;
    handlingSignal = true;
    log(`[verify] 收到 ${signal}，正在清理 Electron 与临时目录…`);
    void (async () => {
      try {
        await cleanupRuntime(state2, { log }).catch(() => {});
        await cleanupRuntime(state1, { log }).catch(() => {});
        if (!options.keepData && tempRoot && !tempRemoved) {
          await removeDirectory(tempRoot).catch(() => {});
          tempRemoved = true;
        }
      } finally {
        process.exit(130);
      }
    })();
  };
  const onSigint = () => handleSignal('SIGINT');
  const onSigterm = () => handleSignal('SIGTERM');
  process.once('SIGINT', onSigint);
  process.once('SIGTERM', onSigterm);

  log(`[verify] 工作树根目录：${root}`);
  log(`[verify] 截图输出目录：${outDir}`);
  log(`[verify] 证据输出文件：${evidencePath}`);
  log(`[verify] 视口 ${options.width}x${options.height} @1x；超时 ${options.timeoutMs}ms`);

  try {
    setStage('build');
    const buildResult = await runner.check('构建主进程与渲染层并校验构建产物', async () => {
      if (!options.skipBuild) {
        log('[verify] 开始构建主进程与渲染层…');
        await runBuild(root, { log });
      } else {
        log('[verify] 已指定 --skip-build，跳过构建');
      }
      await verifyBuildOutputs(root);
    });
    if (!buildResult.ok) throw new Error(buildResult.error ?? '构建失败');

    setStage('temp');
    tempRoot = await mkdtemp(path.join(os.tmpdir(), TEMP_PREFIX));
    dataRoot = path.join(tempRoot, 'data');
    profileDir = path.join(tempRoot, 'profile');
    await mkdir(dataRoot, { recursive: true });
    await mkdir(profileDir, { recursive: true });
    state1.dataRoot = dataRoot;
    state1.profileDir = profileDir;
    state1.keepData = options.keepData;
    state1.tempRoot = null;
    state2.dataRoot = dataRoot;
    state2.profileDir = profileDir;
    state2.keepData = options.keepData;
    state2.tempRoot = null;
    log(`[verify] 临时根目录：${tempRoot}`);

    setStage('launch-1');
    const launch1Result = await runner.check('首次启动 Electron，解析备考工作区 ID', async () => {
      const launch = await spawnElectronInstance({
        root,
        dataRoot,
        profileDir,
        log,
        state: state1
      });
      const assertAlive1 = createAliveChecker({
        launchState: launch.launchState,
        getClient: () => state1.client
      });
      const { client } = await connectPageSession({
        port: launch.port,
        timeoutMs: options.timeoutMs,
        assertAlive: assertAlive1,
        state: state1,
        monitor: monitor1,
        log
      });
      await waitForPageReady(client, { timeoutMs: options.timeoutMs, beforePoll: assertAlive1 });
      const viewport = await applyViewport(client, {
        width: options.width,
        height: options.height,
        timeoutMs: options.timeoutMs
      });
      evidence.viewport.devicePixelRatio = normalizeDevicePixelRatio(viewport?.devicePixelRatio);
      const snapshot = await evaluate(client, 'window.workbench.getSnapshot()', {
        awaitPromise: true,
        returnByValue: true,
        timeoutMs: options.timeoutMs
      });
      const workspaces = Array.isArray(snapshot?.workspaces) ? snapshot.workspaces : [];
      const selectedExamId = snapshot?.settings?.selectedWorkspaceByMode?.exam;
      const selectedWorkspace = workspaces.find((workspace) => workspace && workspace.id === selectedExamId);
      const examWorkspace = selectedWorkspace ?? workspaces.find((workspace) => workspace && workspace.mode === 'exam');
      assert(
        examWorkspace && typeof examWorkspace.id === 'string' && examWorkspace.id.length > 0,
        '未在快照中找到备考模式工作区'
      );
      workspaceId = examWorkspace.id;
      evidence.fixture.workspaceId = workspaceId;
      return { workspaceId, workspaceName: examWorkspace.name ?? null, workspaceCount: workspaces.length };
    });
    if (!launch1Result.ok) throw new Error(launch1Result.error ?? '首次启动失败');

    setStage('close-1');
    const close1Result = await runner.check('关闭首次启动实例以释放单实例锁（保留隔离数据目录）', async () => {
      state1.tempRoot = null;
      const cleanupErrors = await cleanupRuntime(state1, { log });
      if (Array.isArray(cleanupErrors) && cleanupErrors.length > 0) {
        throw new Error(`首次启动实例清理异常：${JSON.stringify(cleanupErrors)}`);
      }
    });
    if (!close1Result.ok) throw new Error(close1Result.error ?? '关闭首次启动实例失败');
    await sleep(350);

    setStage('fixture');
    const fixtureResult = await runner.check('写入 threads.json 对话夹具（牛顿第二定律）', async () => {
      const threadsPath = path.join(
        dataRoot,
        'workspaces',
        'exam',
        workspaceId,
        'threads',
        'threads.json'
      );
      await mkdir(path.dirname(threadsPath), { recursive: true });
      const fixtureState = {
        threads: [
          {
            id: FIXTURE_THREAD_ID,
            title: FIXTURE_THREAD_TITLE,
            createdAt: FIXTURE_TIME,
            updatedAt: FIXTURE_TIME,
            messages: [
              {
                id: 'msg-user-1',
                role: 'user',
                content: FIXTURE_USER_CONTENT,
                status: 'complete',
                createdAt: FIXTURE_TIME
              },
              {
                id: 'msg-assistant-1',
                role: 'assistant',
                content: FIXTURE,
                status: 'complete',
                createdAt: '2026-12-23T08:00:01.000Z'
              }
            ]
          }
        ],
        activeThreadId: FIXTURE_THREAD_ID
      };
      await writeFile(threadsPath, `${JSON.stringify(fixtureState, null, 2)}\n`, 'utf8');
      const parsed = JSON.parse(await readFile(threadsPath, 'utf8'));
      assert(
        parsed.activeThreadId === FIXTURE_THREAD_ID &&
          parsed.threads?.[0]?.messages?.[1]?.content === FIXTURE,
        'threads.json 夹具回读校验失败'
      );
      log(`[verify] 已写入夹具：${threadsPath}`);
      return { threadsPath };
    });
    if (!fixtureResult.ok) throw new Error(fixtureResult.error ?? '写入夹具失败');

    setStage('launch-2');
    const launch2Result = await runner.check('复用数据目录二次启动 Electron，连接 CDP 并应用视口', async () => {
      const launch = await spawnElectronInstance({
        root,
        dataRoot,
        profileDir,
        log,
        state: state2
      });
      assertAlive2 = createAliveChecker({
        launchState: launch.launchState,
        getClient: () => state2.client
      });
      const { client } = await connectPageSession({
        port: launch.port,
        timeoutMs: options.timeoutMs,
        assertAlive: assertAlive2,
        state: state2,
        monitor: monitor2,
        log
      });
      client2 = client;
      await waitForPageReady(client2, { timeoutMs: options.timeoutMs, beforePoll: assertAlive2 });
      const viewport = await applyViewport(client2, {
        width: options.width,
        height: options.height,
        timeoutMs: options.timeoutMs
      });
      evidence.viewport.devicePixelRatio = normalizeDevicePixelRatio(viewport?.devicePixelRatio);
      return { viewport };
    });
    if (!launch2Result.ok) throw new Error(launch2Result.error ?? '二次启动失败');

    setStage('fixture-dom');
    const fixtureDomResult = await runner.check(
      '进入备考工作区并等待夹具 Markdown 与 2 个 KaTeX 公式渲染',
      async () => {
        await navigateToWorkspace(client2, options.timeoutMs);
        await waitForCondition(client2, FIXTURE_READY_EXPRESSION, {
          timeoutMs: options.timeoutMs,
          description: '工作区对话夹具就绪（标题 + 2 个 role=math + 2 个 .katex + 1 个 .katex-display）',
          beforePoll: assertAlive2
        });
      }
    );
    if (!fixtureDomResult.ok) throw new Error(fixtureDomResult.error ?? '夹具未渲染');

    setStage('themes');
    for (const theme of ['dark', 'light']) {
      const label = theme === 'dark' ? '暗色' : '亮色';
      const report = createEmptyThemeReport(theme, options.width, options.height);
      evidence[theme] = report;
      const requestStart = monitor2.requests.length;
      const perfResources = themePerformanceResources[theme];
      setStage(`theme-${theme}`);

      const prepResult = await runner.check(`${label}：切换主题、重载并等待夹具/公式/字体就绪`, async () => {
        const snapshot = await evaluate(
          client2,
          `window.workbench.setTheme({ theme: ${JSON.stringify(theme)} })`,
          { awaitPromise: true, returnByValue: true, timeoutMs: options.timeoutMs }
        );
        assert(
          snapshot?.settings?.theme === theme,
          `setTheme 返回主题不符：${JSON.stringify(snapshot?.settings?.theme)}`
        );
        await reloadPage(client2, { timeoutMs: options.timeoutMs });
        await waitForPageReady(client2, { timeoutMs: options.timeoutMs, beforePoll: assertAlive2 });
        await applyViewport(client2, {
          width: options.width,
          height: options.height,
          timeoutMs: options.timeoutMs
        });
        await navigateToWorkspace(client2, options.timeoutMs);
        await waitForCondition(client2, FIXTURE_READY_EXPRESSION, {
          timeoutMs: options.timeoutMs,
          description: `${label}夹具渲染完成`,
          beforePoll: assertAlive2
        });
        await waitForCondition(
          client2,
          `document.documentElement.dataset.theme === ${JSON.stringify(theme)}`,
          {
            timeoutMs: options.timeoutMs,
            description: `${label} dataset.theme=${theme}`,
            beforePoll: assertAlive2
          }
        );
        const fontStatus = await evaluate(
          client2,
          'document.fonts.ready.then(() => document.fonts.status)',
          { awaitPromise: true, returnByValue: true, timeoutMs: options.timeoutMs }
        );
        assert(fontStatus === 'loaded', `document.fonts.status 应为 loaded，实际 ${fontStatus}`);
        await waitForCondition(
          client2,
          "document.fonts.status === 'loaded' && document.fonts.check('16px KaTeX_Main') === true",
          {
            timeoutMs: options.timeoutMs,
            description: `${label} KaTeX_Main 字体就绪`,
            beforePoll: assertAlive2
          }
        );
        await waitTwoFrames(client2, options.timeoutMs);
        return { theme, datasetTheme: theme, fontStatus };
      });

      if (prepResult.ok) {
        setStage(`theme-${theme}-scroll`);
        await runner.check(`${label}：定位 .chat-messages 滚动使 2 个公式完整可见`, async () => {
          const { measurement, scroll } = await settleChatScroll(client2, {
            timeoutMs: options.timeoutMs
          });
          report.scroll = scroll;
          if (measurement.computed) {
            log(
              `[verify] ${label}：scrollTop=0 时公式未完全可见，按可行区间 [${measurement.computed.lower}, ${measurement.computed.upper}] 调整到 ${measurement.computed.target}`
            );
          }
          assert(
            measurement.fits,
            `公式矩形无法同时完整位于消息区与视口内：${JSON.stringify({
              scroll,
              math: measurement.math,
              computed: measurement.computed ?? null
            })}`
          );
          return scroll;
        });

        setStage(`theme-${theme}-collect`);
        const collectResult = await runner.check(
          `${label}：采集 Markdown/公式/字体/布局 DOM 证据`,
          async () => {
            const data = await evaluate(client2, COLLECT_EXPRESSION, {
              awaitPromise: false,
              returnByValue: true,
              timeoutMs: options.timeoutMs
            });
            assert(data && data.markdown && data.layout && data.fonts, 'DOM 证据表达式返回空');
            report.datasetTheme = data.datasetTheme ?? null;
            report.viewport = data.viewport ?? report.viewport;
            report.hash = data.hash ?? null;
            report.layout = data.layout;
            report.markdown = data.markdown;
            report.fonts = data.fonts;
            report.scroll = { ...(report.scroll ?? {}), ...(data.scroll ?? {}) };
            perfResources.splice(
              0,
              perfResources.length,
              ...(Array.isArray(data.performanceResources) ? data.performanceResources : [])
            );
            return data;
          }
        );

        if (collectResult.ok) {
          setStage(`theme-${theme}-validate`);
          await runner.check(
            `${label}：主题、标题、Markdown 结构与 2 个 KaTeX 公式排版 DOM`,
            async () => {
              const m = report.markdown;
              assert(
                report.datasetTheme === theme,
                `dataset.theme 应为 ${theme}，实际 ${report.datasetTheme}`
              );
              assert(
                m.heading === '牛顿第二定律',
                `Markdown 标题应为「牛顿第二定律」，实际「${m.heading}」`
              );
              assert(
                m.headingCount === 1 && m.headingTag === 'h2',
                `Markdown 应只有 1 个 h2 标题，实际 count=${m.headingCount}, tag=${m.headingTag}`
              );
              assert(
                m.threadTitle === FIXTURE_THREAD_TITLE,
                `线程标题应为「${FIXTURE_THREAD_TITLE}」，实际「${m.threadTitle}」`
              );
              assert(m.h1Text.length > 0, '页面 h1 标题为空');
              assert(
                m.counts.ul === 1 &&
                  m.counts.ol === 1 &&
                  m.counts.table === 1 &&
                  m.counts.pre === 1 &&
                  m.counts.code === 1 &&
                  m.counts.blockquote === 1,
                `Markdown 结构数量不符：${JSON.stringify(m.counts)}`
              );
              assert(
                m.preLanguages.length === 1 && m.preLanguages[0].includes('language-ts'),
                `代码块语言应为 ts，实际 ${JSON.stringify(m.preLanguages)}`
              );
              assert(
                m.math.length === 2 && m.roleMathCount === 2,
                `应渲染 2 个 [role="math"]，实际 math=${m.math.length}, roleMath=${m.roleMathCount}`
              );
              assert(m.totalKatex === 2, `应渲染 2 个 .katex，实际 ${m.totalKatex}`);
              assert(
                m.katexDisplayCount === 1,
                `应渲染 1 个 .katex-display，实际 ${m.katexDisplayCount}`
              );
              const inline = m.math.find((item) => item.kind === 'inline');
              const block = m.math.find((item) => item.kind === 'block');
              assert(inline, '缺少行内公式');
              assert(block, '缺少块级公式');
              assert(
                inline.className.includes('library-md-math-inline'),
                `行内公式容器 class 异常：${inline.className}`
              );
              assert(
                inline.hasKatex &&
                  inline.hasKatexHtml &&
                  !inline.hasKatexDisplay &&
                  inline.katexCount === 1,
                `行内公式 KaTeX 排版结构异常：${JSON.stringify(inline)}`
              );
              assert(
                inline.ariaLabel.includes('F = ma'),
                `行内公式 aria-label 未包含源公式：${inline.ariaLabel}`
              );
              assert(inline.katexText.trim().length > 0, '行内公式 .katex 文本为空');
              assert(
                block.className.includes('library-md-math-block'),
                `块级公式容器 class 异常：${block.className}`
              );
              assert(
                block.hasKatex &&
                  block.hasKatexHtml &&
                  block.hasKatexDisplay &&
                  block.katexCount === 1,
                `块级公式 KaTeX 排版结构异常：${JSON.stringify(block)}`
              );
              assert(
                block.ariaLabel.includes('\\frac'),
                `块级公式 aria-label 未包含源公式：${block.ariaLabel}`
              );
              assert(block.katexText.trim().length > 0, '块级公式 .katex 文本为空');
              assert(m.fallbackCount === 0, `不应出现公式降级提示，实际 ${m.fallbackCount}`);
            }
          );

          await runner.check(
            `${label}：安全与样式边界（无危险节点、仅 KaTeX 内联样式）`,
            async () => {
              const m = report.markdown;
              assert(
                m.dangerousCount === 0,
                `助手消息中出现危险节点：${JSON.stringify(m.dangerousTags)}`
              );
              assert(
                m.nonKatexStyledCount === 0,
                `存在 ${m.nonKatexStyledCount} 个 KaTeX 之外的内联样式元素`
              );
              assert(m.unsafeStyleCount === 0, `存在 ${m.unsafeStyleCount} 个不安全样式值`);
              assert(m.onlyKatexInlineStyles === true, '仅允许 KaTeX 内部使用内联样式');
            }
          );

          await runner.check(
            `${label}：文本无原始 $ / 裸 LaTeX 残留与降级回退`,
            async () => {
              const m = report.markdown;
              assert(m.hasDollarText === false, '助手消息文本仍包含原始 $ 分隔符');
              assert(
                m.rawLatexVisible === false,
                '助手消息文本仍包含裸 LaTeX 命令（\\frac/\\int/\\href）'
              );
              assert(m.fallbackCount === 0, `公式降级回退数量应为 0，实际 ${m.fallbackCount}`);
            }
          );

          await runner.check(
            `${label}：2 个公式矩形非零且完整位于消息区与视口内`,
            async () => {
              const m = report.markdown;
              assert(m.math.length === 2, `公式数量不足：${m.math.length}`);
              for (const item of m.math) {
                assert(
                  item.rect && item.rect.width > 0 && item.rect.height > 0,
                  `公式 #${item.index} 矩形尺寸非法：${JSON.stringify(item.rect)}`
                );
                assert(
                  item.katexRect && item.katexRect.width > 0 && item.katexRect.height > 0,
                  `公式 #${item.index} .katex 矩形尺寸非法：${JSON.stringify(item.katexRect)}`
                );
                assert(
                  item.fullyInViewport === true,
                  `公式 #${item.index} 未完整位于视口内：${JSON.stringify(item.rect)} / viewport=${JSON.stringify(report.viewport)}`
                );
                assert(
                  item.fullyInMessages === true,
                  `公式 #${item.index} 未完整位于 .chat-messages 裁剪区内：rect=${JSON.stringify(item.rect)} / messages=${JSON.stringify(report.scroll.messagesRect ?? report.layout.rects.messages)}`
                );
                assert(
                  item.katexInsideWrapper === true,
                  `公式 #${item.index} .katex 超出 role=math 容器：katex=${JSON.stringify(item.katexRect)} / wrapper=${JSON.stringify(item.rect)}`
                );
                assert(
                  item.wrapperOverflowX === false &&
                    item.wrapperScrollWidth <= item.wrapperClientWidth + 1,
                  `公式 #${item.index} 容器出现横向溢出：${item.wrapperScrollWidth} > ${item.wrapperClientWidth}`
                );
              }
            }
          );

          await runner.check(
            `${label}：KaTeX 字体加载完成（document.fonts.status=loaded，KaTeX_Main loaded）`,
            async () => {
              const f = report.fonts;
              assert(
                f.status === 'loaded' && f.ready === true,
                `document.fonts.status 应为 loaded，实际 ${f.status}`
              );
              assert(f.checkMain === true, 'document.fonts.check("16px KaTeX_Main") 应为 true');
              assert(
                f.katexLoadedFamilies.includes('KaTeX_Main'),
                `KaTeX_Main 字体未加载：${JSON.stringify(f.katexLoadedFamilies)}`
              );
              assert(
                f.katexLoadedCount >= 1,
                `未加载任何 KaTeX 字体：${JSON.stringify(f.katexFaces)}`
              );
            }
          );

          await runner.check(
            `${label}：布局与溢出检查（右侧栏/输入区/消息区/页面滚动）`,
            async () => {
              const l = report.layout;
              const vp = report.viewport;
              assert(l.rightPanelVisible === true, '右侧栏应默认可见');
              assert(
                l.toggleExpanded === 'true',
                `右侧栏切换按钮 aria-expanded 应为 true，实际 ${l.toggleExpanded}`
              );
              assert(
                l.sidebarThreads.some((title) => title.includes(FIXTURE_THREAD_TITLE)),
                `侧边栏线程列表未包含夹具线程：${JSON.stringify(l.sidebarThreads)}`
              );
              const requiredRects = ['composer', 'send', 'toggle', 'rightPanel', 'messages'];
              for (const name of requiredRects) {
                const r = l.rects[name];
                assert(
                  r && r.width > 0 && r.height > 0,
                  `${name} 矩形缺失或尺寸为 0：${JSON.stringify(r)}`
                );
                assert(
                  r.left >= -0.5 &&
                    r.top >= -0.5 &&
                    r.right <= vp.innerWidth + 0.5 &&
                    r.bottom <= vp.innerHeight + 0.5,
                  `${name} 超出视口：${JSON.stringify(r)} / ${vp.innerWidth}x${vp.innerHeight}`
                );
              }
              const assistantRect = l.rects.assistant;
              assert(
                assistantRect && assistantRect.width > 0 && assistantRect.height > 0,
                `assistant 矩形缺失或尺寸为 0：${JSON.stringify(assistantRect)}`
              );
              assert(
                l.overflowX === false && l.overflowY === false,
                `页面出现滚动溢出：overflowX=${l.overflowX}, overflowY=${l.overflowY}, body=${JSON.stringify(l.bodyScroll)}, doc=${JSON.stringify(l.docScroll)}`
              );
              assert(
                l.composerOverflowX === false,
                `输入区横向溢出：${l.composerScrollWidth} > ${l.composerClientWidth}`
              );
              assert(
                l.rightPanelOverflowX === false,
                `右侧栏横向溢出：${l.rightPanelScrollWidth} > ${l.rightPanelClientWidth}`
              );
              assert(
                l.messagesOverflowX === false,
                `消息区横向溢出：${report.scroll.scrollWidth} > ${report.scroll.clientWidth}`
              );
            }
          );
        }

        setStage(`theme-${theme}-screenshot`);
        await runner.check(
          `${label}：截取 ${options.width}x${options.height} PNG 并校验尺寸/哈希`,
          async () => {
            await sleep(200);
            const filePath = path.join(
              outDir,
              `chat-markdown-${theme}-${options.width}x${options.height}.png`
            );
            const shot = await captureScreenshot(client2, {
              filePath,
              width: options.width,
              height: options.height,
              timeoutMs: options.timeoutMs,
              log
            });
            const buffer = await readFile(filePath);
            const dims = readPngDimensions(buffer);
            assert(
              dims.width === options.width && dims.height === options.height,
              `截图尺寸不符：期望 ${options.width}x${options.height}，实际 ${dims.width}x${dims.height}`
            );
            assert(
              buffer.length > 0 && buffer.length === shot.bytes,
              `截图字节数异常：文件 ${buffer.length}，返回 ${shot.bytes}`
            );
            const sha256 = sha256Hex(buffer);
            const summary = {
              theme,
              path: toRepoRelativePosixPath(root, filePath),
              width: dims.width,
              height: dims.height,
              bytes: buffer.length,
              sha256
            };
            report.screenshot = summary;
            screenshotAbsPaths[theme] = filePath;
            evidence.screenshots.push(summary);
            return summary;
          }
        );
      }

      setStage(`theme-${theme}-network`);
      const requestSlice = monitor2.requests.slice(requestStart);
      const externalSlice = requestSlice.filter(isExternalUrl);
      const externalPerf = perfResources.filter(isExternalUrl);
      report.network = {
        requestCount: requestSlice.length,
        requests: uniqueSorted(requestSlice),
        externalRequests: uniqueSorted(externalSlice),
        resourceCount: perfResources.length,
        externalResources: uniqueSorted(externalPerf)
      };
      if (prepResult.ok) {
        await runner.check(`${label}：本主题窗口仅本地资源、无外部网络请求`, async () => {
          assert(
            requestSlice.length > 0,
            '本主题窗口未观测到任何资源请求（Network 域可能未记录重载）'
          );
          assert(
            externalSlice.length === 0,
            `本主题出现外部请求：${uniqueSorted(externalSlice).join(', ')}`
          );
          assert(
            externalPerf.length === 0,
            `本主题 performance 资源出现外部地址：${uniqueSorted(externalPerf).join(', ')}`
          );
        });
      }
    }

    setStage('global');
    await runner.check('全局网络：全程无外部 http(s)/ws 请求（仅本地资源）', async () => {
      const allRequests = [...monitor1.requests, ...monitor2.requests];
      const external = uniqueSorted([
        ...monitor1.externalRequests,
        ...monitor2.externalRequests,
        ...allRequests.filter(isExternalUrl),
        ...themePerformanceResources.dark.filter(isExternalUrl),
        ...themePerformanceResources.light.filter(isExternalUrl)
      ]);
      assert(external.length === 0, `检测到外部请求：${external.slice(0, 5).join(', ')}`);
      const unusual = uniqueSorted(
        allRequests.filter((url) => !/^(file:|about:|data:|blob:)/i.test(url))
      );
      assert(
        unusual.length === 0,
        `检测到非本地协议请求：${unusual.slice(0, 5).join(', ')}`
      );
      assert(allRequests.length > 0, '未观测到任何本地资源请求');
    });

    await runner.check('全局诊断：无未捕获异常、console.error、日志错误与意外弹窗', async () => {
      const exceptions = [...monitor1.exceptions, ...monitor2.exceptions];
      const consoleErrors = [...monitor1.consoleErrors, ...monitor2.consoleErrors];
      const logErrors = [...monitor1.logErrors, ...monitor2.logErrors];
      const dialogs = [...monitor1.dialogs, ...monitor2.dialogs];
      assert(exceptions.length === 0, `页面未捕获异常：${exceptions.join(' | ')}`);
      assert(consoleErrors.length === 0, `console.error：${consoleErrors.join(' | ')}`);
      assert(logErrors.length === 0, `日志错误：${logErrors.join(' | ')}`);
      assert(dialogs.length === 0, `意外弹窗：${dialogs.join(' | ')}`);
    });

    await runner.check('截图产物：暗色与亮色各 1 张且文件/尺寸/哈希可复核', async () => {
      assert(
        evidence.screenshots.length === 2,
        `应有 2 张截图（dark/light），实际 ${evidence.screenshots.length} 张`
      );
      const themes = evidence.screenshots.map((shot) => shot.theme).sort().join(',');
      assert(themes === 'dark,light', `截图主题应为 dark,light，实际 ${themes}`);
      for (const shot of evidence.screenshots) {
        const absPath = screenshotAbsPaths[shot.theme] ?? path.resolve(root, shot.path);
        const buffer = await readFile(absPath);
        const dims = readPngDimensions(buffer);
        assert(
          dims.width === options.width && dims.height === options.height,
          `${shot.theme} 截图尺寸不符：${dims.width}x${dims.height}`
        );
        assert(buffer.length === shot.bytes, `${shot.theme} 截图字节数不符`);
        assert(sha256Hex(buffer) === shot.sha256, `${shot.theme} 截图 sha256 不复核一致`);
      }
    });

    setStage('cleanup');
    cleanupCheckRan = true;
    await runner.check('清理 Electron 进程与临时目录', async () => {
      const cleanupErrors = [];
      const errors2 = await cleanupRuntime(state2, { log }).catch((error) => [
        { stage: 'cleanup-2', message: errorMessage(error) }
      ]);
      if (Array.isArray(errors2)) cleanupErrors.push(...errors2);
      const errors1 = await cleanupRuntime(state1, { log }).catch((error) => [
        { stage: 'cleanup-1', message: errorMessage(error) }
      ]);
      if (Array.isArray(errors1)) cleanupErrors.push(...errors1);
      client2 = null;
      if (!options.keepData && tempRoot && !tempRemoved) {
        await removeDirectory(tempRoot);
        tempRemoved = true;
        log(`[verify] 已清理临时目录：${tempRoot}`);
      } else if (options.keepData && tempRoot) {
        log(`[verify] 保留临时目录：${tempRoot}`);
      }
      assert(cleanupErrors.length === 0, `清理异常：${JSON.stringify(cleanupErrors)}`);
    });
  } catch (error) {
    errors.push({ stage, message: errorMessage(error) });
    log(`[verify] 阶段「${stage}」失败：${errorMessage(error)}`);
  } finally {
    try {
      const cleanupErrors2 = await cleanupRuntime(state2, { log });
      if (!cleanupCheckRan && Array.isArray(cleanupErrors2) && cleanupErrors2.length > 0) {
        errors.push({ stage: 'cleanup-finally-2', message: JSON.stringify(cleanupErrors2) });
      }
    } catch (error) {
      errors.push({ stage: 'cleanup-finally-2', message: errorMessage(error) });
    }
    try {
      const cleanupErrors1 = await cleanupRuntime(state1, { log });
      if (!cleanupCheckRan && Array.isArray(cleanupErrors1) && cleanupErrors1.length > 0) {
        errors.push({ stage: 'cleanup-finally-1', message: JSON.stringify(cleanupErrors1) });
      }
    } catch (error) {
      errors.push({ stage: 'cleanup-finally-1', message: errorMessage(error) });
    }
    client2 = null;
    if (!options.keepData && tempRoot && !tempRemoved) {
      try {
        await removeDirectory(tempRoot);
        tempRemoved = true;
        log(`[verify] 已清理临时目录：${tempRoot}`);
      } catch (error) {
        errors.push({ stage: 'cleanup-temp', message: errorMessage(error) });
      }
    } else if (options.keepData && tempRoot) {
      log(`[verify] 保留临时目录：${tempRoot}`);
    }
    process.removeListener('SIGINT', onSigint);
    process.removeListener('SIGTERM', onSigterm);
  }

  const allRequests = [...monitor1.requests, ...monitor2.requests];
  const allExternal = uniqueSorted([
    ...monitor1.externalRequests,
    ...monitor2.externalRequests,
    ...allRequests.filter(isExternalUrl),
    ...themePerformanceResources.dark.filter(isExternalUrl),
    ...themePerformanceResources.light.filter(isExternalUrl)
  ]);
  evidence.durationMs = Date.now() - startedAt;
  evidence.generatedAt = new Date().toISOString();
  evidence.viewport = {
    width: options.width,
    height: options.height,
    devicePixelRatio: normalizeDevicePixelRatio(evidence.viewport?.devicePixelRatio ?? 1)
  };
  evidence.network = {
    requestCount: allRequests.length,
    requests: uniqueSorted(allRequests),
    externalRequests: allExternal
  };
  evidence.diagnostics = {
    exceptions: [...monitor1.exceptions, ...monitor2.exceptions],
    consoleErrors: [...monitor1.consoleErrors, ...monitor2.consoleErrors],
    logErrors: [...monitor1.logErrors, ...monitor2.logErrors],
    dialogs: [...monitor1.dialogs, ...monitor2.dialogs],
    errors: errors.slice()
  };
  evidence.checks = runner.checks.map((check) =>
    check.ok
      ? { name: check.name, ok: true }
      : { name: check.name, ok: false, error: check.error ?? '未知错误' }
  );
  evidence.ok =
    errors.length === 0 &&
    runner.checks.length > 0 &&
    runner.checks.every((check) => check.ok) &&
    evidence.network.externalRequests.length === 0 &&
    evidence.diagnostics.exceptions.length === 0 &&
    evidence.diagnostics.consoleErrors.length === 0 &&
    evidence.diagnostics.logErrors.length === 0 &&
    evidence.diagnostics.dialogs.length === 0;

  try {
    await mkdir(path.dirname(evidencePath), { recursive: true });
    await writeFile(evidencePath, `${JSON.stringify(evidence, null, 2)}\n`, 'utf8');
  } catch (error) {
    evidence.ok = false;
    errors.push({ stage: 'write-evidence', message: errorMessage(error) });
    evidence.diagnostics.errors = errors.slice();
    log(`[verify] 写入证据文件失败：${errorMessage(error)}`);
  }

  return { evidence, evidencePath, outDir };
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
    const { evidence, evidencePath, outDir } = await runVerification(options, { root, log });
    if (options.json) {
      process.stdout.write(`${JSON.stringify(evidence, null, 2)}\n`);
    } else {
      process.stdout.write(`${formatSummary(evidence, { root, outDir, evidencePath })}\n`);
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
