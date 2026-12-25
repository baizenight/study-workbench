// 零依赖 Electron 真机冒烟 + 截图脚本（ESM，Node 22+）。
// 只使用 Node 内置模块与全局 fetch / WebSocket；不新增 npm 依赖。
//
// 用法：见 `node scripts/smoke.mjs --help`。

import { spawn, spawnSync } from 'node:child_process';
import { rmSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import electronPath from 'electron';
import { startMockOpenAiServer } from './lib/chat-model-verify/mock-openai-server.mjs';
import {
  CdpClient,
  WINDOW_CONTROLS_API_KEYS,
  PRODUCT_TITLE,
  analyzeCsp,
  analyzeThemeTimeline,
  assert,
  assertDeepEqual,
  assertEqual,
  buildElectronArgs,
  buildElectronEnv,
  buildTaskkillArgs,
  buildThemeTimelineScript,
  captureScreenshot,
  createCheckRunner,
  createDiagnostics,
  errorMessage,
  evaluate,
  formatDiagnostic,
  formatHelp,
  formatSummary,
  getFreePort,
  injectThemeTimelineBeforeNavigation,
  isMainModule,
  killProcessTree,
  loadIpcChannels,
  parseArgs,
  pickAboutBlankPageTarget,
  releaseGateFile,
  removeDirectory,
  resolveRootFromMetaUrl,
  runBuild,
  sleep,
  verifyBuildOutputs,
  waitForChildExit,
  waitForEval,
  waitForPageTarget
} from './lib/electron-harness.mjs';

const EXAM_SMOKE_NAME = '冒烟测试工作区';
const EXAM_RENAMED_NAME = '冒烟重命名';
const EXPLORATION_SMOKE_NAME = '探索冒烟';
const DEFAULT_WORKSPACE_NAME = '默认工作区';
/** workbench IPC 固定事件订阅方法（不新增 invoke 通道）：01 关窗事件 + 03a 对话流事件 + 右侧栏工作区文件变化事件。 */
const WORKBENCH_EVENT_API_KEYS = Object.freeze([
  'onAppCloseRequest',
  'onChatStream',
  'onWorkspaceFilesChanged'
]);
const THEME_TO_LIGHT_LABEL = '切换到浅色主题';
const THEME_TO_DARK_LABEL = '切换到深色主题';

function createLogger() {
  return (...parts) => {
    const line = parts
      .map((part) => (typeof part === 'string' ? part : String(part)))
      .join(' ');
    process.stderr.write(`${line}\n`);
  };
}

function createState() {
  return {
    child: null,
    client: null,
    tempRoot: null,
    dataRoot: null,
    profileDir: null,
    restartProfileDir: null,
    keepData: false,
    cleanupPromise: null,
    cleaned: false,
    signalReceived: null
  };
}

function describeOptions(options, root, outDir) {
  return {
    outDir,
    width: options.width,
    height: options.height,
    skipBuild: options.skipBuild,
    screenshotsOnly: options.screenshotsOnly,
    keepData: options.keepData,
    timeoutMs: options.timeoutMs,
    json: options.json
  };
}

async function statOrNull(target) {
  try {
    return await stat(target);
  } catch {
    return null;
  }
}

async function readJsonFile(filePath, label) {
  let raw;
  try {
    raw = await readFile(filePath, 'utf8');
  } catch (error) {
    throw new Error(`无法读取${label}（${filePath}）：${errorMessage(error)}`);
  }
  try {
    return JSON.parse(raw);
  } catch (error) {
    throw new Error(`${label}不是有效 JSON（${filePath}）：${errorMessage(error)}`);
  }
}

function attachElectronProcess(child, { log, launchState }) {
  const appendOutput = (chunk, streamName) => {
    const text = chunk.toString('utf8');
    launchState.outputTail = (launchState.outputTail + text).slice(-6000);
    for (const rawLine of text.split(/\r?\n/)) {
      const line = rawLine.trimEnd();
      if (line.length > 0) log(`[electron:${streamName}] ${line}`);
    }
  };
  child.stdout?.on('data', (chunk) => appendOutput(chunk, 'out'));
  child.stderr?.on('data', (chunk) => appendOutput(chunk, 'err'));
  child.once('error', (error) => {
    launchState.error = error;
    log(`[smoke] Electron 进程错误：${errorMessage(error)}`);
  });
  child.once('exit', (code, signal) => {
    launchState.exited = true;
    launchState.exitInfo = { code, signal };
    log(`[smoke] Electron 已退出（code=${code ?? 'null'}${signal ? `，signal=${signal}` : ''}）`);
  });
}

function buildEarlyExitMessage(exitInfo, outputTail) {
  const code = exitInfo?.code ?? 'null';
  const signal = exitInfo?.signal ?? null;
  const tail = String(outputTail ?? '').trim();
  const hint =
    exitInfo?.code === 0
      ? '退出码为 0 通常意味着单实例锁被占用（例如残留的 Electron/冒烟进程或另一个开发实例）；请先结束残留的 Electron 进程后重试。'
      : '可能原因：单实例锁被既有 Electron 进程占用、构建产物缺失或异常、主进程启动报错；请先结束残留 Electron 进程并检查下方输出。';
  return [
    `Electron 在调试连接就绪前提前退出（退出码 ${code}${signal ? `，信号 ${signal}` : ''}）。`,
    hint,
    tail.length > 0 ? `--- Electron 输出末尾 ---\n${tail}` : '（Electron 未输出日志）'
  ].join('\n');
}

function createAliveChecker({ launchState, getClient }) {
  return () => {
    if (launchState.error) {
      throw new Error(
        `启动 Electron 失败：${errorMessage(launchState.error)}${
          launchState.outputTail.trim()
            ? `\n--- Electron 输出末尾 ---\n${launchState.outputTail.trim()}`
            : ''
        }`
      );
    }
    if (launchState.exited) {
      throw new Error(buildEarlyExitMessage(launchState.exitInfo, launchState.outputTail));
    }
    const client = typeof getClient === 'function' ? getClient() : null;
    if (client && client.closed) {
      throw new Error('CDP 连接已关闭（Electron 可能已退出）');
    }
  };
}

async function spawnElectronInstance({ root, dataRoot, profileDir, log, state, extraEnv = null }) {
  const port = await getFreePort();
  const args = buildElectronArgs({ port, profileDir });
  const env = buildElectronEnv(process.env, { dataDir: dataRoot, extraEnv });
  log(`[smoke] 启动 Electron（调试端口 ${port}）：${electronPath} ${args.join(' ')}`);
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
  return { child, port, args, launchState };
}

async function connectPageSession({ port, timeoutMs, assertAlive, state, diagnostics, log }) {
  const deadline = Date.now() + timeoutMs;
  const remainingMs = (label) => {
    if (typeof assertAlive === 'function') assertAlive();
    const left = deadline - Date.now();
    if (left <= 0) {
      throw new Error(`${label}超时（${timeoutMs}ms）`);
    }
    return Math.max(1, left);
  };
  let target;
  try {
    target = await waitForPageTarget({
      port,
      timeoutMs: remainingMs('等待 Electron 调试页面'),
      onPoll: assertAlive
    });
  } catch (error) {
    if (typeof assertAlive === 'function') assertAlive();
    throw error;
  }
  log(`[smoke] 已发现调试页面：${target.url ?? '(无 URL)'}（${target.id ?? '无 id'}）`);
  const client = new CdpClient(target.webSocketDebuggerUrl, { defaultTimeoutMs: timeoutMs });
  state.client = client;
  try {
    await client.connect();
  } catch (error) {
    throw new Error(`连接 CDP 失败：${errorMessage(error)}`);
  }
  if (diagnostics) {
    client.onEvent((method, params) => diagnostics.handleEvent(method, params));
  }
  for (const method of ['Page.enable', 'Runtime.enable', 'Log.enable', 'Network.enable']) {
    await client.send(method, {}, { timeoutMs: remainingMs(`启用 CDP ${method} `) });
  }
  return { client, target };
}

async function callWorkbench(client, method, arg, timeoutMs) {
  const argLiteral = arg === undefined ? '' : JSON.stringify(arg);
  const methodLiteral = JSON.stringify(method);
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
  if (!outcome || typeof outcome !== 'object') {
    return { ok: false, error: 'workbench 调用返回了无效结果' };
  }
  return outcome;
}

async function waitForPageReady(client, { timeoutMs, assertAlive, requireToken }) {
  const deadline = Date.now() + timeoutMs;
  const checkAlive = () => {
    if (typeof assertAlive === 'function') assertAlive();
  };
  const remainingMs = () => {
    checkAlive();
    const left = deadline - Date.now();
    if (left <= 0) throw new Error(`等待页面就绪超时（${timeoutMs}ms）`);
    return left;
  };
  const waitCondition = async (expression, description) => {
    await waitForEval(client, expression, {
      timeoutMs: remainingMs(),
      description,
      beforePoll: checkAlive
    });
  };

  if (typeof requireToken === 'string' && requireToken.length > 0) {
    await waitCondition(
      `window.__workbenchThemeTimelineToken === ${JSON.stringify(requireToken)}`,
      '页面就绪：新文档时间线注入标记出现'
    );
  }
  await waitCondition('document.readyState === "complete"', '页面就绪：document.readyState 为 complete');
  await waitCondition(
    'Boolean(document.querySelector("#root") && document.querySelector("#root").childElementCount > 0)',
    '页面就绪：#root 挂载完成'
  );
  await waitCondition(
    'typeof window.workbench === "object" && window.workbench !== null',
    '页面就绪：window.workbench 暴露完成'
  );
  await waitCondition(
    '(async () => { if (document.fonts && document.fonts.ready) { await document.fonts.ready; } return !document.fonts || document.fonts.status === "loaded"; })()',
    '页面就绪：字体加载完成'
  );

  // 等待 React 在拿到快照后渲染出主页内容（h1）；若出现致命错误界面则立即失败。
  for (;;) {
    const left = remainingMs();
    let state;
    try {
      state = await evaluate(
        client,
        `(() => {
          const root = document.querySelector('#root');
          if (!root) return { kind: 'pending' };
          const fatal = root.querySelector('.app-fatal');
          const heading = root.querySelector('h1');
          const headingText = heading?.textContent?.trim() || '';
          if (fatal || headingText === '无法载入学习工作台') {
            const message =
              root.querySelector('.app-fatal-message')?.textContent?.trim() ||
              fatal?.textContent?.trim() ||
              headingText ||
              '';
            return { kind: 'fatal', message };
          }
          if (heading) return { kind: 'ready' };
          return { kind: 'pending' };
        })()`,
        { awaitPromise: false, returnByValue: true, timeoutMs: Math.max(500, Math.min(left, 10000)) }
      );
    } catch {
      state = { kind: 'pending' };
    }
    if (state?.kind === 'ready') break;
    if (state?.kind === 'fatal') {
      throw new Error(`应用渲染了致命错误界面：${state.message || '未知错误'}`);
    }
    if (Date.now() >= deadline) {
      throw new Error(`等待页面就绪超时（${timeoutMs}ms）：主页内容（h1）尚未渲染`);
    }
    await sleep(150);
  }

  await evaluate(
    client,
    'new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))',
    { awaitPromise: true, returnByValue: true, timeoutMs: remainingMs() }
  );
  await sleep(250);
}

async function applyViewport(client, { width, height, timeoutMs }) {
  await client.send(
    'Emulation.setDeviceMetricsOverride',
    {
      width,
      height,
      deviceScaleFactor: 1,
      mobile: false,
      screenWidth: width,
      screenHeight: height
    },
    { timeoutMs }
  );
  await sleep(100);
}

async function readThemeTimelineState(client, timeoutMs) {
  const state = await evaluate(
    client,
    `(() => ({
      token: typeof window.__workbenchThemeTimelineToken === 'string' ? window.__workbenchThemeTimelineToken : null,
      timeline: Array.isArray(window.__workbenchThemeTimeline) ? window.__workbenchThemeTimeline.slice() : null,
      theme: document.documentElement ? document.documentElement.dataset.theme ?? null : null
    }))()`,
    { awaitPromise: false, returnByValue: true, timeoutMs }
  );
  if (!state || typeof state !== 'object') return { token: null, timeline: null, theme: null };
  return state;
}

async function runInitialChecks({ client, runner, options, dataRoot, workbenchApiKeys }) {
  const timeoutMs = options.timeoutMs;
  const expectedWorkbenchKeys = [...workbenchApiKeys, ...WORKBENCH_EVENT_API_KEYS].sort();

  await runner.check(`页面标题包含「${PRODUCT_TITLE}」`, async () => {
    const title = await evaluate(client, 'document.title', { awaitPromise: false, timeoutMs });
    assert(
      typeof title === 'string' && title.includes(PRODUCT_TITLE),
      `当前 document.title：${JSON.stringify(title)}`
    );
    return title;
  });

  await runner.check('初始路由 hash 为 #/home', async () => {
    const hash = await evaluate(client, 'window.location.hash', { awaitPromise: false, timeoutMs });
    assertEqual(hash, '#/home', 'window.location.hash');
    return hash;
  });

  await runner.check('初始主题 dataset.theme 为 dark', async () => {
    const theme = await evaluate(
      client,
      'document.documentElement.dataset.theme ?? null',
      { awaitPromise: false, timeoutMs }
    );
    assertEqual(theme, 'dark', 'document.documentElement.dataset.theme');
    return theme;
  });

  await runner.check('主页 h1 为「主页」', async () => {
    const heading = await evaluate(
      client,
      'document.querySelector("h1")?.textContent?.trim() ?? null',
      { awaitPromise: false, timeoutMs }
    );
    assertEqual(heading, '主页', '主页 h1 文本');
    return heading;
  });

  await runner.check(
    "生产 CSP 合规（script-src 'self' 且无 unsafe-inline/unsafe-eval；connect-src 'self' 且不含 localhost）",
    async () => {
      const policy = await evaluate(
        client,
        `document.querySelector('meta[http-equiv="Content-Security-Policy"]')?.getAttribute('content') ?? null`,
        { awaitPromise: false, timeoutMs }
      );
      const analysis = analyzeCsp(policy);
      assert(
        analysis.ok,
        `${analysis.problems.join('；')}（当前策略：${JSON.stringify(policy)}）`
      );
      return analysis;
    }
  );

  await runner.check(
    `window.workbench 暴露的 API 键与 contract.ts 的 IPC_CHANNELS + 固定事件方法 onAppCloseRequest/onChatStream/onWorkspaceFilesChanged 一致（${expectedWorkbenchKeys.length} 个）`,
    async () => {
      const info = await evaluate(
        client,
        `(() => {
          const api = window.workbench;
          if (!api || (typeof api !== 'object' && typeof api !== 'function')) return { exists: false, keys: [] };
          return { exists: true, keys: Object.keys(api).sort() };
        })()`,
        { awaitPromise: false, timeoutMs }
      );
      assert(info && info.exists, 'window.workbench 不存在');
      assertDeepEqual(
        info.keys,
        expectedWorkbenchKeys,
        'window.workbench 键列表（期望来自 contract.ts 的 IPC_CHANNELS + onAppCloseRequest/onChatStream 事件订阅）'
      );
      return info.keys;
    }
  );

  await runner.check('window.windowControls 暴露的 API 键精确匹配', async () => {
    const info = await evaluate(
      client,
      `(() => {
        const api = window.windowControls;
        if (!api || (typeof api !== 'object' && typeof api !== 'function')) return { exists: false, keys: [] };
        return { exists: true, keys: Object.keys(api).sort() };
      })()`,
      { awaitPromise: false, timeoutMs }
    );
    assert(
      info && info.exists,
      'window.windowControls 不存在（窗口控制 typed API 尚未暴露或 preload 尚未合入）'
    );
    assertDeepEqual(info.keys, WINDOW_CONTROLS_API_KEYS, 'window.windowControls 键列表');
    return info.keys;
  });

  await runner.check(
    '未向渲染层泄露 Node/Electron 能力（require/process/Buffer/module/ipcRenderer/electron 均为 undefined）',
    async () => {
      const outcome = await evaluate(
        client,
        `(() => {
          const names = ['require', 'process', 'Buffer', 'module', 'ipcRenderer', 'electron'];
          const leaked = names.filter((name) => typeof window[name] !== 'undefined');
          return { leaked };
        })()`,
        { awaitPromise: false, timeoutMs }
      );
      assert(outcome && Array.isArray(outcome.leaked), '无法检测 Node/Electron 全局暴露');
      assert(outcome.leaked.length === 0, `检测到意外暴露：${outcome.leaked.join(', ')}`);
      return outcome;
    }
  );

  await runner.check('windowControls.getState() 返回 { maximized: boolean, fullscreen: boolean }', async () => {
    const outcome = await evaluate(
      client,
      `(async () => {
        try {
          const api = window.windowControls;
          if (!api || typeof api.getState !== 'function') return { ok: false, error: 'window.windowControls.getState 不可用' };
          const state = await api.getState();
          return { ok: true, state };
        } catch (error) {
          return { ok: false, error: error && error.message ? String(error.message) : String(error) };
        }
      })()`,
      { awaitPromise: true, returnByValue: true, timeoutMs }
    );
    assert(outcome && outcome.ok, `getState 调用失败：${outcome?.error ?? '未知错误'}`);
    const state = outcome.state;
    assert(state && typeof state === 'object', 'getState 返回了非对象');
    assertDeepEqual(Object.keys(state).sort(), ['fullscreen', 'maximized'], 'getState 返回键列表');
    assert(typeof state.maximized === 'boolean', `maximized 不是 boolean：${JSON.stringify(state.maximized)}`);
    assert(typeof state.fullscreen === 'boolean', `fullscreen 不是 boolean：${JSON.stringify(state.fullscreen)}`);
    return state;
  });

  await runner.check('初始快照：theme=dark 且 exam 工作区包含「默认工作区」', async () => {
    const outcome = await callWorkbench(client, 'getSnapshot', undefined, timeoutMs);
    if (!outcome.ok) throw new Error(`getSnapshot 失败：${outcome.error ?? '未知错误'}`);
    const snapshot = outcome.value;
    assert(snapshot && typeof snapshot === 'object', 'getSnapshot 返回了非对象');
    assertEqual(snapshot.settings?.theme, 'dark', '快照 settings.theme');
    assert(Array.isArray(snapshot.workspaces), '快照缺少 workspaces 数组');
    const examNames = snapshot.workspaces
      .filter((workspace) => workspace && workspace.mode === 'exam')
      .map((workspace) => workspace.name);
    assert(
      examNames.includes(DEFAULT_WORKSPACE_NAME),
      `exam 工作区缺少「${DEFAULT_WORKSPACE_NAME}」：${JSON.stringify(examNames)}`
    );
    return { theme: snapshot.settings.theme, examNames };
  });

  await runner.check('数据目录（初始）：settings.json 与 todos.json 已创建且为有效 JSON', async () => {
    const settings = await readJsonFile(path.join(dataRoot, 'settings.json'), 'settings.json');
    assertEqual(settings?.theme, 'dark', '初始 settings.json 的 theme');
    const todos = await readJsonFile(path.join(dataRoot, 'todos.json'), 'todos.json');
    assert(todos && typeof todos === 'object' && !Array.isArray(todos), 'todos.json 顶层应为对象');
    assert(Array.isArray(todos.items), 'todos.json 缺少 items 数组');
    assert(todos.items.length === 0, `初始 todos.json 应为空列表，实际 ${todos.items.length} 条`);
    return { theme: settings.theme, todoCount: todos.items.length };
  });

  await runner.check('初始待办：getTodos() 返回空 items（06 待办 API 可用）', async () => {
    const outcome = await callWorkbench(client, 'getTodos', undefined, timeoutMs);
    if (!outcome.ok) throw new Error(`getTodos 失败：${outcome.error ?? '未知错误'}`);
    const todoSnapshot = outcome.value;
    assert(todoSnapshot && Array.isArray(todoSnapshot.items), 'getTodos 未返回 items 数组');
    assertEqual(todoSnapshot.items.length, 0, '初始待办数量');
    return { itemCount: todoSnapshot.items.length };
  });
}

async function runThemeToggleChecks({ client, runner, options, dataRoot, assertAlive }) {
  const timeoutMs = options.timeoutMs;

  await runner.check(`主题切换：真实点击「${THEME_TO_LIGHT_LABEL}」按钮后 dataset.theme 变为 light`, async () => {
    const outcome = await evaluate(
      client,
      `(() => {
        const label = ${JSON.stringify(THEME_TO_LIGHT_LABEL)};
        const buttons = Array.from(document.querySelectorAll('button'));
        const button = buttons.find((candidate) => candidate.getAttribute('aria-label') === label);
        if (!button) {
          const labels = buttons
            .map((candidate) => candidate.getAttribute('aria-label'))
            .filter(Boolean)
            .slice(0, 20);
          return { found: false, labels };
        }
        if (button.disabled) return { found: true, clicked: false, reason: '按钮处于 disabled 状态' };
        button.click();
        return { found: true, clicked: true };
      })()`,
      { awaitPromise: false, returnByValue: true, timeoutMs }
    );
    assert(
      outcome && outcome.found,
      `未找到 aria-label 为「${THEME_TO_LIGHT_LABEL}」的主题按钮（现有带标签按钮：${JSON.stringify(outcome?.labels ?? [])}）`
    );
    assert(outcome.clicked === true, `主题按钮未点击：${outcome.reason ?? '未知原因'}`);

    await waitForEval(client, 'document.documentElement.dataset.theme === "light"', {
      timeoutMs,
      description: '主题切换后 dataset.theme 变为 light',
      beforePoll: assertAlive
    });
    await sleep(350);

    const theme = await evaluate(client, 'document.documentElement.dataset.theme', {
      awaitPromise: false,
      timeoutMs
    });
    assertEqual(theme, 'light', '切换后 document.documentElement.dataset.theme');
    return { theme };
  });

  await runner.check(`主题切换：按钮标签更新为「${THEME_TO_DARK_LABEL}」`, async () => {
    const labels = await evaluate(
      client,
      `Array.from(document.querySelectorAll('button'))
        .map((candidate) => candidate.getAttribute('aria-label'))
        .filter(Boolean)`,
      { awaitPromise: false, timeoutMs }
    );
    assert(
      Array.isArray(labels) && labels.includes(THEME_TO_DARK_LABEL),
      `未找到标签「${THEME_TO_DARK_LABEL}」，当前按钮标签：${JSON.stringify(labels)}`
    );
    return labels;
  });

  await runner.check('主题切换：window.workbench.getSnapshot() 的 settings.theme 为 light', async () => {
    const outcome = await callWorkbench(client, 'getSnapshot', undefined, timeoutMs);
    if (!outcome.ok) throw new Error(`getSnapshot 失败：${outcome.error ?? '未知错误'}`);
    assertEqual(outcome.value?.settings?.theme, 'light', '快照 settings.theme');
    return { theme: outcome.value.settings.theme };
  });

  await runner.check('主题切换：磁盘 settings.json 持久化 theme=light', async () => {
    const settings = await readJsonFile(path.join(dataRoot, 'settings.json'), 'settings.json');
    assertEqual(settings?.theme, 'light', 'settings.json 中的 theme');
    return { theme: settings.theme };
  });
}

async function runThemeReloadChecks({ client, runner, options, assertAlive, report }) {
  const timeoutMs = options.timeoutMs;
  const token = `reload-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  report.checked = true;
  let reloadReady = false;

  await runner.check(
    '主题重载：注册时间线脚本并 Page.reload 后等待页面就绪',
    async () => {
      const source = buildThemeTimelineScript(token);
      const added = await client.send('Page.addScriptToEvaluateOnNewDocument', { source }, { timeoutMs });
      await client.send('Page.reload', { ignoreCache: true }, { timeoutMs });
      await waitForPageReady(client, { timeoutMs, assertAlive, requireToken: token });
      reloadReady = true;
      return { identifier: added?.identifier ?? null, token };
    }
  );

  await runner.check('主题重载：reload 后 dataset.theme 与快照 settings.theme 均为 light', async () => {
    if (!reloadReady) throw new Error('前置失败：reload 未完成或页面未就绪');
    const state = await readThemeTimelineState(client, timeoutMs);
    assertEqual(state.theme, 'light', 'reload 后 documentElement.dataset.theme');
    const outcome = await callWorkbench(client, 'getSnapshot', undefined, timeoutMs);
    if (!outcome.ok) throw new Error(`getSnapshot 失败：${outcome.error ?? '未知错误'}`);
    assertEqual(outcome.value?.settings?.theme, 'light', 'reload 后快照 settings.theme');
    return { theme: state.theme, snapshotTheme: outcome.value.settings.theme };
  });

  await runner.check("主题重载：data-theme 时间线仅 ['light']（无暗色闪回）", async () => {
    if (!reloadReady) throw new Error('前置失败：reload 未完成或页面未就绪');
    const state = await readThemeTimelineState(client, timeoutMs);
    report.observedTimeline = state.timeline;
    const analysis = analyzeThemeTimeline(state.timeline, 'light');
    assert(
      analysis.ok,
      `亮色重载主题时间线不符合预期：${analysis.problems.join('；')}（reload 后当前 dataset.theme=${JSON.stringify(state.theme)}）`
    );
    return analysis;
  });
}

async function runLightRestartChecks({
  root,
  state,
  runner,
  options,
  dataRoot,
  log,
  platform = process.platform,
  report,
  warnings
}) {
  const timeoutMs = options.timeoutMs;
  report.checked = true;

  const closed = await runner.check(
    '亮色重启：关闭首次启动实例并释放单实例锁/数据目录',
    async () => {
      const exited = await closeElectronSession(state, { log, platform });
      if (!exited) {
        throw new Error('首次启动的 Electron 未能优雅退出，无法在同一数据目录上重启。');
      }
      await sleep(250);
      return true;
    }
  );
  if (!closed.ok) return;

  const restartProfileDir = path.join(state.tempRoot, 'profile-restart');
  await mkdir(restartProfileDir, { recursive: true });
  state.restartProfileDir = restartProfileDir;

  // 亮色重启启动门闩：主进程创建隐藏窗口并先加载 about:blank（不显示）后等待该文件出现；
  // 冒烟侧在门闩释放前直连约 about:blank 页面 target 的页面级 CDP，在业务导航前注入首次文档时间线脚本，
  // 随后写门闩放行主进程加载真正的业务页面。
  const gatePath = path.join(state.tempRoot, 'light-restart-start.gate');
  await mkdir(path.dirname(gatePath), { recursive: true });
  await rm(gatePath, { force: true });
  const gateState = { released: false };
  const releaseStartGate = (reason) => releaseGateFile(gatePath, gateState, { log, reason });
  log(
    `[smoke] 亮色重启：使用同一数据目录 ${dataRoot} 与新的 Chromium profile ${restartProfileDir}（启动门闩 ${gatePath}）`
  );

  const { port, launchState } = await spawnElectronInstance({
    root,
    dataRoot,
    profileDir: restartProfileDir,
    log,
    state,
    extraEnv: { STUDY_WORKBENCH_SMOKE_START_GATE: gatePath }
  });
  const assertAliveRestart = createAliveChecker({
    launchState,
    getClient: () => state.client
  });
  const restartDiagnostics = createDiagnostics();
  const firstToken = `restart-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  const preNavigationBudgetMs = Math.min(timeoutMs, 6000);

  // 1) 门闩内主进程只加载了 about:blank：找到该页面 target，直连页面级 ws 注入首次文档脚本，
  //    注入成功后才释放门闩让主进程 loadFile/loadURL 业务页面。失败路径在 finally 中无条件放行门闩。
  let fallbackReason = null;
  let injectionInfo = null;
  let targetInfo = null;
  let client = null;
  try {
    const target = await waitForPageTarget({
      port,
      timeoutMs: preNavigationBudgetMs,
      intervalMs: 50,
      onPoll: assertAliveRestart,
      pickTarget: pickAboutBlankPageTarget
    });
    targetInfo = { id: target.id ?? null, url: typeof target.url === 'string' ? target.url : null };
    log(
      `[smoke] 亮色重启：门闩内发现 about:blank 页面 target（${target.id ?? '无 id'}，url=${JSON.stringify(target.url ?? '')}），连接页面级 CDP 注入首次文档时间线…`
    );
    const pageClient = new CdpClient(target.webSocketDebuggerUrl, {
      defaultTimeoutMs: Math.max(1000, preNavigationBudgetMs)
    });
    state.client = pageClient;
    try {
      await pageClient.connect();
    } catch (error) {
      throw new Error(`连接页面级 CDP 失败：${errorMessage(error)}`);
    }
    if (pageClient.closed) {
      throw new Error('页面级 CDP 连接在注入前关闭');
    }
    client = pageClient;
    pageClient.onEvent((method, params) => restartDiagnostics.handleEvent(method, params));
    const injected = await injectThemeTimelineBeforeNavigation(pageClient, {
      source: buildThemeTimelineScript(firstToken),
      timeoutMs: Math.min(timeoutMs, 3000)
    });
    injectionInfo = { identifier: injected.identifier };
    const released = await releaseStartGate('首次文档时间线脚本已注入');
    if (!released) {
      throw new Error(`无法写入启动门闩文件：${gatePath}`);
    }
  } catch (error) {
    fallbackReason = `页面级 CDP 首次文档注入失败：${errorMessage(error)}`;
  } finally {
    if (!gateState.released) {
      // 任何失败/超时路径都必须放行重启实例，避免其在主进程门闩处无限等待而挂死。
      await releaseStartGate('首次文档注入未完成，放行重启实例避免门闩挂死');
    }
  }

  if (fallbackReason) {
    log(`[smoke][warn] 亮色重启：${fallbackReason}；准备退化为页面级 reload 时间线校验`);
  }

  // 2) 若尚未连接页面级 CDP（如门闩内等待 target 失败），按普通流程连接并启用诊断与 Page/Runtime/Log/Network。
  if (!client) {
    const connected = await connectPageSession({
      port,
      timeoutMs: Math.max(1000, Math.min(timeoutMs, 8000)),
      assertAlive: assertAliveRestart,
      state,
      diagnostics: restartDiagnostics,
      log
    });
    client = connected.client;
    log('[smoke] 亮色重启：CDP 已连接，已启用 Page / Runtime / Log / Network');
  }

  let method = 'reload-fallback';
  let firstFrameInjected = false;
  let activeToken = firstToken;

  if (!fallbackReason) {
    try {
      await waitForEval(
        client,
        `window.__workbenchThemeTimelineToken === ${JSON.stringify(firstToken)}`,
        {
          timeoutMs: Math.min(timeoutMs, 8000),
          intervalMs: 100,
          description: '亮色重启首次文档时间线注入标记',
          beforePoll: assertAliveRestart
        }
      );
      method = 'page-cdp-before-navigation';
      firstFrameInjected = true;
    } catch (error) {
      fallbackReason = `首次文档未出现时间线注入标记（${errorMessage(error)}）`;
      log(`[smoke][warn] 亮色重启：${fallbackReason}；准备退化为页面级 reload 时间线校验`);
    }
  }

  if (!firstFrameInjected) {
    method = 'reload-fallback';
    activeToken = `restart-reload-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    const warning = `亮色重启首帧注入未能自动验证：${fallbackReason ?? '未知原因'}。已退化为 Page.reload 时间线校验，应用“亮色启动首帧无闪回”仍需人工确认。`;
    warnings.push(warning);
    log(`[smoke][warn] ${warning}`);
  }

  report.method = method;
  report.firstFrameInjected = firstFrameInjected;
  report.reason = firstFrameInjected ? null : fallbackReason;
  report.targetId = targetInfo?.id ?? null;
  report.injection = injectionInfo;

  let readyCheck;
  if (firstFrameInjected) {
    readyCheck = await runner.check(
      '亮色重启：首次文档脚本前注入时间线并等待页面就绪（自动验证启动首帧）',
      async () => {
        await waitForPageReady(client, {
          timeoutMs,
          assertAlive: assertAliveRestart,
          requireToken: activeToken
        });
        return true;
      }
    );
  } else {
    readyCheck = await runner.check(
      '亮色重启：页面级 CDP 注入时间线并 reload 等待就绪（首帧需人工确认）',
      async () => {
        const added = await client.send(
          'Page.addScriptToEvaluateOnNewDocument',
          { source: buildThemeTimelineScript(activeToken) },
          { timeoutMs }
        );
        await client.send('Page.reload', { ignoreCache: true }, { timeoutMs });
        await waitForPageReady(client, {
          timeoutMs,
          assertAlive: assertAliveRestart,
          requireToken: activeToken
        });
        return { identifier: added?.identifier ?? null, token: activeToken };
      }
    );
  }

  const recordRestartDiagnosticsCheck = async () => {
    await runner.check(
      '亮色重启运行期间无未处理异常 / console.error / 日志错误 / 网络加载失败 / HTTP ≥ 400',
      () => {
        if (restartDiagnostics.errors.length > 0) {
          const lines = restartDiagnostics.errors.slice(0, 8).map(formatDiagnostic);
          const more =
            restartDiagnostics.errors.length > 8
              ? `；另有 ${restartDiagnostics.errors.length - 8} 条`
              : '';
          throw new Error(`${restartDiagnostics.errors.length} 条运行时错误：${lines.join('；')}${more}`);
        }
      }
    );
    restartDiagnostics.disable();
  };

  if (!readyCheck.ok) {
    await recordRestartDiagnosticsCheck();
    return;
  }

  await runner.check('亮色重启：dataset.theme=light 且快照 settings.theme=light', async () => {
    const stateView = await readThemeTimelineState(client, timeoutMs);
    assertEqual(stateView.theme, 'light', '重启后 documentElement.dataset.theme');
    const outcome = await callWorkbench(client, 'getSnapshot', undefined, timeoutMs);
    if (!outcome.ok) throw new Error(`getSnapshot 失败：${outcome.error ?? '未知错误'}`);
    assertEqual(outcome.value?.settings?.theme, 'light', '重启后快照 settings.theme');
    return { theme: stateView.theme, snapshotTheme: outcome.value.settings.theme };
  });

  const timelineCheckName = firstFrameInjected
    ? "亮色重启：首次启动时间线仅 ['light']（无暗色闪回）"
    : "亮色重启：reload 后时间线仅 ['light']（首帧注入未自动确认，需人工确认启动首帧）";
  await runner.check(timelineCheckName, async () => {
    const stateView = await readThemeTimelineState(client, timeoutMs);
    report.observedTimeline = stateView.timeline;
    const analysis = analyzeThemeTimeline(stateView.timeline, 'light');
    assert(
      analysis.ok,
      `亮色重启主题时间线不符合预期：${analysis.problems.join('；')}（重启后当前 dataset.theme=${JSON.stringify(stateView.theme)}，注入方式=${method}）`
    );
    return analysis;
  });

  await recordRestartDiagnosticsCheck();
}

async function runCrudChecks({ client, runner, options, dataRoot }) {
  const timeoutMs = options.timeoutMs;
  let examId = null;
  let explorationId = null;

  await runner.check(`CRUD：createWorkspace(exam) 创建「${EXAM_SMOKE_NAME}」`, async () => {
    const outcome = await callWorkbench(
      client,
      'createWorkspace',
      { mode: 'exam', name: EXAM_SMOKE_NAME },
      timeoutMs
    );
    if (!outcome.ok) throw new Error(`createWorkspace 被拒绝：${outcome.error ?? '未知错误'}`);
    const snapshot = outcome.value;
    assert(snapshot && Array.isArray(snapshot.workspaces), 'createWorkspace 未返回有效快照');
    const created = snapshot.workspaces.find(
      (workspace) => workspace && workspace.mode === 'exam' && workspace.name === EXAM_SMOKE_NAME
    );
    assert(created, `创建后的快照中找不到 exam 工作区「${EXAM_SMOKE_NAME}」`);
    assert(
      typeof created.id === 'string' && created.id.length > 0,
      '创建的工作区缺少有效 id'
    );
    examId = created.id;
    return { id: created.id, name: created.name };
  });

  await runner.check(`CRUD：renameWorkspace(exam) 重命名为「${EXAM_RENAMED_NAME}」`, async () => {
    if (!examId) throw new Error('前置失败：冒烟测试工作区未创建');
    const outcome = await callWorkbench(
      client,
      'renameWorkspace',
      { mode: 'exam', id: examId, name: EXAM_RENAMED_NAME },
      timeoutMs
    );
    if (!outcome.ok) throw new Error(`renameWorkspace 被拒绝：${outcome.error ?? '未知错误'}`);
    const snapshot = outcome.value;
    const renamed = snapshot?.workspaces?.find(
      (workspace) => workspace && workspace.mode === 'exam' && workspace.id === examId
    );
    assert(renamed, '重命名后的快照中找不到该工作区');
    assertEqual(renamed.name, EXAM_RENAMED_NAME, '快照中的工作区名称');

    const metaPath = path.join(dataRoot, 'workspaces', 'exam', examId, 'workspace.json');
    const meta = await readJsonFile(metaPath, 'workspace.json');
    assertEqual(meta?.name, EXAM_RENAMED_NAME, 'workspace.json 中的工作区名称');
    return { id: examId, name: renamed.name };
  });

  await runner.check(
    '数据目录：根文件与 exam 工作区布局完整（settings.json、todos.json、workspace.json、学习档案.md、library/INDEX.md、artifacts/、threads/threads.json）',
    async () => {
      if (!examId) throw new Error('前置失败：冒烟测试工作区未创建');
      const workspaceDir = path.join(dataRoot, 'workspaces', 'exam', examId);
      const requiredFiles = [
        ['settings.json', path.join(dataRoot, 'settings.json')],
        ['todos.json', path.join(dataRoot, 'todos.json')],
        ['workspaces/exam/<id>/workspace.json', path.join(workspaceDir, 'workspace.json')],
        ['workspaces/exam/<id>/学习档案.md', path.join(workspaceDir, '学习档案.md')],
        ['workspaces/exam/<id>/library/INDEX.md', path.join(workspaceDir, 'library', 'INDEX.md')],
        ['workspaces/exam/<id>/threads/threads.json', path.join(workspaceDir, 'threads', 'threads.json')]
      ];
      const requiredDirs = [
        ['workspaces/exam/<id>/artifacts/', path.join(workspaceDir, 'artifacts')],
        ['workspaces/exam/<id>/library/', path.join(workspaceDir, 'library')],
        ['workspaces/exam/<id>/threads/', path.join(workspaceDir, 'threads')]
      ];
      const problems = [];
      for (const [label, target] of requiredFiles) {
        const info = await statOrNull(target);
        if (!info) problems.push(`缺少 ${label}`);
        else if (!info.isFile()) problems.push(`${label} 不是文件`);
      }
      for (const [label, target] of requiredDirs) {
        const info = await statOrNull(target);
        if (!info) problems.push(`缺少目录 ${label}`);
        else if (!info.isDirectory()) problems.push(`${label} 不是目录`);
      }
      assert(problems.length === 0, `数据目录布局不完整：${problems.join('；')}`);
      return { workspaceDir };
    }
  );

  await runner.check(`CRUD：createWorkspace(exploration) 创建「${EXPLORATION_SMOKE_NAME}」`, async () => {
    const outcome = await callWorkbench(
      client,
      'createWorkspace',
      { mode: 'exploration', name: EXPLORATION_SMOKE_NAME },
      timeoutMs
    );
    if (!outcome.ok) throw new Error(`createWorkspace 被拒绝：${outcome.error ?? '未知错误'}`);
    const snapshot = outcome.value;
    assert(snapshot && Array.isArray(snapshot.workspaces), 'createWorkspace 未返回有效快照');
    const created = snapshot.workspaces.find(
      (workspace) =>
        workspace && workspace.mode === 'exploration' && workspace.name === EXPLORATION_SMOKE_NAME
    );
    assert(created, `创建后的快照中找不到 exploration 工作区「${EXPLORATION_SMOKE_NAME}」`);
    assert(
      typeof created.id === 'string' && created.id.length > 0,
      '创建的探索工作区缺少有效 id'
    );
    explorationId = created.id;
    return { id: created.id, name: created.name };
  });

  await runner.check(`模式隔离：exam 列表不含「${EXPLORATION_SMOKE_NAME}」，exploration 列表含之`, async () => {
    if (!explorationId) throw new Error('前置失败：探索工作区未创建');
    const outcome = await callWorkbench(client, 'getSnapshot', undefined, timeoutMs);
    if (!outcome.ok) throw new Error(`getSnapshot 失败：${outcome.error ?? '未知错误'}`);
    const workspaces = outcome.value?.workspaces;
    assert(Array.isArray(workspaces), '快照缺少 workspaces 数组');
    const examNames = workspaces
      .filter((workspace) => workspace && workspace.mode === 'exam')
      .map((workspace) => workspace.name);
    const explorationNames = workspaces
      .filter((workspace) => workspace && workspace.mode === 'exploration')
      .map((workspace) => workspace.name);
    assert(
      !examNames.includes(EXPLORATION_SMOKE_NAME),
      `exam 列表意外包含「${EXPLORATION_SMOKE_NAME}」：${JSON.stringify(examNames)}`
    );
    assert(
      examNames.includes(EXAM_RENAMED_NAME),
      `exam 列表缺少「${EXAM_RENAMED_NAME}」：${JSON.stringify(examNames)}`
    );
    assert(
      explorationNames.includes(EXPLORATION_SMOKE_NAME),
      `exploration 列表缺少「${EXPLORATION_SMOKE_NAME}」：${JSON.stringify(explorationNames)}`
    );
    return { examNames, explorationNames };
  });

  await runner.check(
    '安全：跨模式 renameWorkspace 被拒绝（mode=exam 修改 exploration 工作区，错误含「工作区不存在」）',
    async () => {
      if (!explorationId) throw new Error('前置失败：探索工作区未创建');
      const outcome = await callWorkbench(
        client,
        'renameWorkspace',
        { mode: 'exam', id: explorationId, name: '越权重命名' },
        timeoutMs
      );
      assert(outcome.ok === false, '跨模式重命名竟被接受');
      const message = String(outcome.error ?? '');
      assert(message.includes('工作区不存在'), `拒绝信息未包含「工作区不存在」：${message}`);

      const snapshotOutcome = await callWorkbench(client, 'getSnapshot', undefined, timeoutMs);
      if (!snapshotOutcome.ok) throw new Error(`getSnapshot 失败：${snapshotOutcome.error ?? '未知错误'}`);
      const target = snapshotOutcome.value?.workspaces?.find(
        (workspace) =>
          workspace && workspace.mode === 'exploration' && workspace.id === explorationId
      );
      assert(target, '跨模式重命名后找不到原 exploration 工作区');
      assertEqual(target.name, EXPLORATION_SMOKE_NAME, '原 exploration 工作区名称（不应被改动）');
      return { rejectedWith: message };
    }
  );

  await runner.check('校验：空名称 createWorkspace 被拒绝', async () => {
    const outcome = await callWorkbench(
      client,
      'createWorkspace',
      { mode: 'exam', name: '   ' },
      timeoutMs
    );
    assert(outcome.ok === false, '空名称创建工作区竟被接受');
    assert(
      typeof outcome.error === 'string' && outcome.error.length > 0,
      '拒绝时缺少错误信息'
    );

    const snapshotOutcome = await callWorkbench(client, 'getSnapshot', undefined, timeoutMs);
    if (snapshotOutcome.ok) {
      const blanks = (snapshotOutcome.value?.workspaces ?? []).filter(
        (workspace) =>
          workspace && typeof workspace.name === 'string' && workspace.name.trim().length === 0
      );
      assert(blanks.length === 0, '快照中存在名称为空的工作区');
    }
    return { rejectedWith: outcome.error };
  });

  await runner.check(
    `CRUD：deleteWorkspace(exam) 删除后恢复 exam 列表（仅剩「${DEFAULT_WORKSPACE_NAME}」）`,
    async () => {
      if (!examId) throw new Error('前置失败：冒烟测试工作区未创建');
      const outcome = await callWorkbench(
        client,
        'deleteWorkspace',
        { mode: 'exam', id: examId },
        timeoutMs
      );
      if (!outcome.ok) throw new Error(`deleteWorkspace 被拒绝：${outcome.error ?? '未知错误'}`);
      const workspaces = outcome.value?.workspaces;
      assert(Array.isArray(workspaces), 'deleteWorkspace 未返回有效快照');
      const examNames = workspaces
        .filter((workspace) => workspace && workspace.mode === 'exam')
        .map((workspace) => workspace.name);
      assertDeepEqual(examNames, [DEFAULT_WORKSPACE_NAME], '删除后 exam 工作区列表');

      const dir = path.join(dataRoot, 'workspaces', 'exam', examId);
      const info = await statOrNull(dir);
      assert(!info, `exam 工作区目录仍存在：${dir}`);
      return { examNames };
    }
  );

  await runner.check('CRUD：deleteWorkspace(exploration) 删除并清理探索工作区目录', async () => {
    if (!explorationId) throw new Error('前置失败：探索工作区未创建');
    const outcome = await callWorkbench(
      client,
      'deleteWorkspace',
      { mode: 'exploration', id: explorationId },
      timeoutMs
    );
    if (!outcome.ok) throw new Error(`deleteWorkspace 被拒绝：${outcome.error ?? '未知错误'}`);
    const workspaces = outcome.value?.workspaces;
    assert(Array.isArray(workspaces), 'deleteWorkspace 未返回有效快照');
    assert(
      !workspaces.some(
        (workspace) =>
          workspace &&
          workspace.mode === 'exploration' &&
          (workspace.id === explorationId || workspace.name === EXPLORATION_SMOKE_NAME)
      ),
      '探索工作区仍在快照中'
    );
    const dir = path.join(dataRoot, 'workspaces', 'exploration', explorationId);
    const info = await statOrNull(dir);
    assert(!info, `探索工作区目录未删除：${dir}`);
    return {
      explorationCount: workspaces.filter(
        (workspace) => workspace && workspace.mode === 'exploration'
      ).length
    };
  });
}

async function runChatChecks(args) {
  const { client, runner, timeoutMs } = args;
  const mockServer = await startMockOpenAiServer();
  let modelConfigId = null;
  try {
    const created = await callWorkbench(
      client,
      'createModelConfig',
      {
        name: '冒烟本地模拟模型',
        providerTemplateId: 'ollama',
        baseUrl: mockServer.baseUrl,
        model: 'smoke-mock-model',
        apiKey: 'sk-smoke-local'
      },
      timeoutMs
    );
    if (!created.ok) throw new Error(`创建对话用本地模拟模型失败：${created.error}`);
    const config = created.value?.modelConfigs?.find((item) => item.name === '冒烟本地模拟模型');
    if (!config) throw new Error('创建对话用本地模拟模型失败：快照中未找到配置');
    modelConfigId = config.id;
    await runner.check('对话前置：配置本机 127.0.0.1 模拟模型为默认模型（无真实 Key、无外网）', async () => {
      if (created.value.defaultModelConfigId !== config.id) {
        throw new Error(`默认模型应为刚创建的本地模拟模型，实际 ${created.value.defaultModelConfigId}`);
      }
      return { modelConfigId: config.id };
    });
    await runChatChecksWithModel(args);
  } finally {
    if (modelConfigId) {
      try {
        await callWorkbench(client, 'deleteModelConfig', { id: modelConfigId }, timeoutMs);
      } catch {
        // 临时配置清理失败不覆盖对话阶段结果；隔离数据目录会在结束时整体删除。
      }
    }
    await mockServer.close().catch(() => {});
  }
}

async function runChatChecksWithModel({ client, runner, options, dataRoot, width, height, outDir, screenshots, log, timeoutMs }) {
  await runner.check('对话线程：新建、发送消息、流式回答与 threads.json 持久化', async () => {
    const snapshotOutcome = await callWorkbench(client, 'getSnapshot', undefined, timeoutMs);
    if (!snapshotOutcome.ok) throw new Error(`读取快照失败：${snapshotOutcome.error}`);
    const examWorkspace = snapshotOutcome.value.workspaces.find((workspace) => workspace.mode === 'exam');
    assert(Boolean(examWorkspace), '应存在默认备考工作区');
    const scope = { mode: 'exam', workspaceId: examWorkspace.id };

    const createOutcome = await callWorkbench(client, 'createChatThread', scope, timeoutMs);
    if (!createOutcome.ok) throw new Error(`新建对话线程失败：${createOutcome.error}`);
    const threadId = createOutcome.value.activeThreadId;
    assert(typeof threadId === 'string' && threadId.length > 0, '新建对话线程后应有 activeThreadId');
    assertEqual(createOutcome.value.threads.length, 1, '默认工作区应只有烟雾测试创建的 1 条对话线程');

    const prompt = '冒烟测试：请给我一个简短的复习建议';
    const sendOutcome = await callWorkbench(
      client,
      'sendChatMessage',
      { ...scope, threadId, content: prompt },
      timeoutMs
    );
    if (!sendOutcome.ok) throw new Error(`发送对话消息失败：${sendOutcome.error}`);

    let finished = null;
    for (let attempt = 0; attempt < 120; attempt += 1) {
      const chatOutcome = await callWorkbench(client, 'getChatSnapshot', scope, timeoutMs);
      if (chatOutcome.ok) {
        const thread = chatOutcome.value.threads.find((item) => item.id === threadId);
        const assistant = thread?.messages.filter((message) => message.role === 'assistant').at(-1);
        if (assistant && assistant.status === 'complete' && assistant.content.length > 0) {
          finished = { thread, assistant };
          break;
        }
        if (assistant && assistant.status === 'error') {
          throw new Error(`本地模拟模型应答失败：${assistant.errorMessage ?? '未知错误'}`);
        }
      }
      await sleep(50);
    }
    if (!finished) throw new Error('等待对话流式回答完成超时');
    assertEqual(finished.thread.messages.length, 2, '对话应包含 1 条用户消息与 1 条助手消息');
    assert(finished.thread.messages[0].content === prompt, '应持久化用户消息原文');
    assert(
      finished.assistant.content.includes('已收到第 1 轮请求'),
      '本地模拟模型首轮回答应包含第 1 轮请求标记'
    );
    assert(
      finished.assistant.content.includes('本地模拟流式回答完成'),
      '本地模拟模型回答应流式输出到结束标记'
    );

    const threadsPath = path.join(dataRoot, 'workspaces', 'exam', examWorkspace.id, 'threads', 'threads.json');
    const persisted = await readJsonFile(threadsPath, `对话持久化文件 ${threadsPath}`);
    const persistedThread = Array.isArray(persisted.threads)
      ? persisted.threads.find((item) => item.id === threadId)
      : null;
    assert(Boolean(persistedThread), 'threads.json 应包含新建的对话线程');
    assertEqual(persistedThread.messages.length, 2, 'threads.json 应持久化用户与助手消息');
    assertEqual(persistedThread.messages[1].content, finished.assistant.content, 'threads.json 助手回答应与快照一致');

    const lightOutcome = await callWorkbench(client, 'setTheme', { theme: 'light' }, timeoutMs);
    if (!lightOutcome.ok) throw new Error(`切换到浅色主题失败：${lightOutcome.error}`);
    await evaluate(client, "window.location.hash = '#/workspace'; true", { timeoutMs });
    await client.send('Page.reload', { ignoreCache: true }, { timeoutMs });
    await waitForEval(client, "document.querySelector('textarea[aria-label=\"输入消息\"]') !== null", {
      timeoutMs,
      description: '备考对话输入框可见'
    });
    await waitForEval(client, "document.body.innerText.includes('本地模拟流式回答完成')", {
      timeoutMs,
      description: '备考对话页面展示本地模拟模型回答'
    });
    await waitForEval(client, 'document.documentElement.dataset.theme === "light"', {
      timeoutMs,
      description: '浅色对话页主题已生效'
    });
    await sleep(350);
    return { threadId, assistantChars: finished.assistant.content.length };
  });

  await mkdir(outDir, { recursive: true });
  const lightFile = `chat-light-${width}x${height}.png`;
  await runner.check(`截图：浅色备考对话（${lightFile}）`, async () => {
    const shot = await captureScreenshot(client, {
      filePath: path.join(outDir, lightFile),
      width,
      height,
      timeoutMs,
      log
    });
    screenshots.push({ name: 'chat-light', theme: 'light', file: lightFile, ...shot });
    log(`[smoke] 对话页浅色截图已保存：${lightFile}`);
    return shot;
  });

  const darkOutcome = await callWorkbench(client, 'setTheme', { theme: 'dark' }, timeoutMs);
  if (!darkOutcome.ok) throw new Error(`切换到暗色主题失败：${darkOutcome.error}`);
  await client.send('Page.reload', { ignoreCache: true }, { timeoutMs });
  await waitForEval(client, 'document.documentElement.dataset.theme === "dark"', {
    timeoutMs,
    description: '暗色对话页主题已生效'
  });
  await sleep(350);
  const darkFile = `chat-dark-${width}x${height}.png`;
  await runner.check(`截图：暗色备考对话（${darkFile}）`, async () => {
    const shot = await captureScreenshot(client, {
      filePath: path.join(outDir, darkFile),
      width,
      height,
      timeoutMs,
      log
    });
    screenshots.push({ name: 'chat-dark', theme: 'dark', file: darkFile, ...shot });
    log(`[smoke] 对话页暗色截图已保存：${darkFile}`);
    return shot;
  });

  const restoreOutcome = await callWorkbench(client, 'setTheme', { theme: 'light' }, timeoutMs);
  if (!restoreOutcome.ok) throw new Error(`恢复浅色主题失败：${restoreOutcome.error}`);
  await client.send('Page.reload', { ignoreCache: true }, { timeoutMs });
  await waitForEval(client, 'document.documentElement.dataset.theme === "light"', {
    timeoutMs,
    description: '恢复浅色主题以继续重启检查'
  });
  await sleep(200);
}

async function shutdownElectron(state, { log, platform }) {
  const child = state.child;
  if (!child) return true;
  const hasExited = () => child.exitCode !== null || child.signalCode !== null;
  if (hasExited()) return true;
  const client = state.client;

  if (client && !client.closed) {
    // 尝试通过页面 window.close() 触发正常退出；不等待响应，避免连接先关闭时出现噪声。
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
      log('[smoke] Electron 已通过 window.close() 优雅退出');
      return true;
    }
    if (!client.closed) {
      try {
        await client.send('Browser.close', {}, { timeoutMs: 1000 });
      } catch {
        // 继续走 taskkill
      }
      if (await waitForChildExit(child, 1000)) {
        log('[smoke] Electron 已通过 Browser.close 退出');
        return true;
      }
    }
  }

  if (hasExited()) return true;
  if (!child.pid) return false;
  log(`[smoke] 优雅关闭超时，使用 taskkill /PID ${child.pid} /T /F 结束 Electron 进程树`);
  await killProcessTree(child.pid, { platform });
  return waitForChildExit(child, 3000);
}

async function closeElectronSession(state, { log, platform = process.platform }) {
  const exited = await shutdownElectron(state, { log, platform });
  if (state.client) {
    try {
      state.client.close();
    } catch {
      // ignore
    }
  }
  state.client = null;
  if (exited) state.child = null;
  return exited;
}

function cleanupRuntime(state, { log, platform = process.platform }) {
  if (state.cleanupPromise) return state.cleanupPromise;
  state.cleanupPromise = (async () => {
    const cleanupErrors = [];

    try {
      const exited = await shutdownElectron(state, { log, platform });
      if (!exited && state.child && state.child.pid) {
        cleanupErrors.push({
          stage: 'cleanup',
          message: `Electron 进程（PID ${state.child.pid}）未能确认退出，请检查并手动结束残留进程。`
        });
      }
    } catch (error) {
      cleanupErrors.push({
        stage: 'cleanup',
        message: `关闭 Electron 失败：${errorMessage(error)}`
      });
    }

    if (state.client) {
      try {
        state.client.close();
      } catch {
        // ignore
      }
    }

    if (state.tempRoot) {
      if (state.keepData) {
        log(`[smoke] --keep-data：已保留临时数据目录 ${state.dataRoot}`);
        log(`[smoke] --keep-data：已保留 Chromium profile ${state.profileDir}`);
        if (state.restartProfileDir) {
          log(`[smoke] --keep-data：已保留重启校验 Chromium profile ${state.restartProfileDir}`);
        }
        log(`[smoke] --keep-data：临时根目录 ${state.tempRoot}`);
      } else {
        try {
          await removeDirectory(state.tempRoot);
        } catch (error) {
          cleanupErrors.push({
            stage: 'cleanup',
            message: `清理临时目录失败（${state.tempRoot}）：${errorMessage(error)}`
          });
        }
      }
    }

    state.cleaned = true;
    return cleanupErrors;
  })();
  return state.cleanupPromise;
}

function registerProcessHooks(state, log) {
  const onSignal = (signal) => {
    if (state.signalReceived) return;
    state.signalReceived = signal;
    log(`[smoke] 收到 ${signal}，正在清理 Electron 与临时目录…`);
    cleanupRuntime(state, { log })
      .catch((error) => log(`[smoke] 信号清理失败：${errorMessage(error)}`))
      .finally(() => {
        process.exit(signal === 'SIGINT' ? 130 : 143);
      });
  };
  process.on('SIGINT', () => onSignal('SIGINT'));
  process.on('SIGTERM', () => onSignal('SIGTERM'));

  // 同步兜底：即使异步清理失败也尽量不残留本次启动的 Electron 进程与临时目录。
  process.on('exit', () => {
    const child = state.child;
    if (child && child.pid && child.exitCode === null && child.signalCode === null) {
      try {
        if (process.platform === 'win32') {
          spawnSync('taskkill', buildTaskkillArgs(child.pid), { stdio: 'ignore', windowsHide: true });
        } else {
          process.kill(child.pid, 'SIGKILL');
        }
      } catch {
        // ignore
      }
    }
    if (!state.cleaned && state.tempRoot && !state.keepData) {
      try {
        rmSync(state.tempRoot, { recursive: true, force: true, maxRetries: 2, retryDelay: 100 });
      } catch {
        // ignore
      }
    }
  });
}

async function runSmoke(options, { root, state, log, platform = process.platform }) {
  const startedAt = Date.now();
  const outDir = path.resolve(
    process.cwd(),
    options.outDir ?? path.join(root, 'docs', 'ui', 'screenshots')
  );
  const { width, height, timeoutMs } = options;
  const diagnostics = createDiagnostics();
  const screenshots = [];
  const errors = [];
  const warnings = [];
  const themeStartup = {
    reloadNoFlash: { checked: false, observedTimeline: null },
    restartStartup: {
      checked: false,
      method: null,
      firstFrameInjected: false,
      targetId: null,
      injection: null,
      observedTimeline: null,
      reason: null
    }
  };
  let workbenchContract = null;
  const runner = createCheckRunner({
    onResult: (record) => {
      log(record.ok ? `✓ ${record.name}` : `✗ ${record.name}：${record.error}`);
    }
  });

  let client = null;
  let cdpAttached = false;
  let diagnosticsCheckRecorded = false;

  const recordDiagnosticsCheck = async () => {
    if (diagnosticsCheckRecorded) return;
    diagnosticsCheckRecorded = true;
    await runner.check(
      '运行时无未处理异常 / console.error / 日志错误 / 网络加载失败 / HTTP ≥ 400',
      () => {
        if (diagnostics.errors.length > 0) {
          const lines = diagnostics.errors.slice(0, 8).map(formatDiagnostic);
          const more =
            diagnostics.errors.length > 8 ? `；另有 ${diagnostics.errors.length - 8} 条` : '';
          throw new Error(`${diagnostics.errors.length} 条运行时错误：${lines.join('；')}${more}`);
        }
      }
    );
    diagnostics.disable();
  };

  log(`[smoke] 工作树根目录：${root}`);
  log(`[smoke] 截图输出目录：${outDir}`);
  log(`[smoke] 目标视口：${width}x${height} @1x；超时：${timeoutMs}ms`);

  let currentStage = 'contract';
  try {
    workbenchContract = await loadIpcChannels(root);
    log(
      `[smoke] 从 ${path.relative(root, workbenchContract.contractPath)} 解析到 ${workbenchContract.keys.length} 个 IPC_CHANNELS 键：${workbenchContract.keys.join(', ')}`
    );
    currentStage = 'build';
    if (!options.skipBuild) {
      log('[smoke] 开始构建主进程与渲染层…');
      await runBuild(root, { log });
    } else {
      log('[smoke] 已指定 --skip-build，跳过构建');
    }
    await verifyBuildOutputs(root);
    currentStage = 'temp';

    const tempRoot = await mkdtemp(path.join(os.tmpdir(), 'study-workbench-smoke-'));
    const dataRoot = path.join(tempRoot, 'data');
    const profileDir = path.join(tempRoot, 'profile');
    state.tempRoot = tempRoot;
    state.dataRoot = dataRoot;
    state.profileDir = profileDir;
    state.keepData = options.keepData;
    await mkdir(dataRoot, { recursive: true });
    await mkdir(profileDir, { recursive: true });
    log(`[smoke] 临时数据根目录：${tempRoot}`);
    log(`[smoke] 工作台数据目录：${dataRoot}`);

    currentStage = 'launch';
    const { port, launchState } = await spawnElectronInstance({
      root,
      dataRoot,
      profileDir,
      log,
      state
    });
    const assertAlive = createAliveChecker({ launchState, getClient: () => state.client });

    currentStage = 'cdp';
    const { client: pageClient } = await connectPageSession({
      port,
      timeoutMs,
      assertAlive,
      state,
      diagnostics,
      log
    });
    client = pageClient;
    cdpAttached = true;
    log('[smoke] CDP 已连接，已启用 Page / Runtime / Log / Network');

    currentStage = 'readiness';
    const ready = await runner.check(
      '页面就绪（readyState=complete、#root 已挂载、window.workbench 可用、字体 ready、两帧 rAF + 250ms）',
      async () => {
        await waitForPageReady(client, { timeoutMs, assertAlive });
        return true;
      }
    );

    if (!ready.ok) {
      await recordDiagnosticsCheck();
      log('[smoke] 页面未就绪，终止后续页面检查与截图。');
    } else {
      currentStage = 'viewport';
      await applyViewport(client, { width, height, timeoutMs });
      await runner.check(`视口尺寸与请求一致（${width}x${height} @1x）`, async () => {
        const viewport = await evaluate(
          client,
          '({ innerWidth: window.innerWidth, innerHeight: window.innerHeight, devicePixelRatio: window.devicePixelRatio })',
          { awaitPromise: false, returnByValue: true, timeoutMs }
        );
        assert(viewport && typeof viewport === 'object', '无法读取视口信息');
        assertEqual(viewport.innerWidth, width, 'window.innerWidth');
        assertEqual(viewport.innerHeight, height, 'window.innerHeight');
        assert(
          typeof viewport.devicePixelRatio === 'number' &&
            Math.abs(viewport.devicePixelRatio - 1) < 1e-6,
          `window.devicePixelRatio：期望 1（容差 1e-6），实际 ${String(viewport.devicePixelRatio)}`
        );
        return viewport;
      });

      currentStage = 'initial-checks';
      await runInitialChecks({
        client,
        runner,
        options,
        dataRoot,
        workbenchApiKeys: workbenchContract.keys
      });

      currentStage = 'screenshot-dark';
      await mkdir(outDir, { recursive: true });
      const darkFile = `home-dark-${width}x${height}.png`;
      await runner.check(`截图：暗色主页（${darkFile}）`, async () => {
        const shot = await captureScreenshot(client, {
          filePath: path.join(outDir, darkFile),
          width,
          height,
          timeoutMs,
          log
        });
        screenshots.push({ name: 'home-dark', theme: 'dark', file: darkFile, ...shot });
        log(`[smoke] 已保存暗色主页截图：${shot.path}（${shot.width}x${shot.height}，${shot.bytes} 字节）`);
        return shot;
      });

      currentStage = 'theme-toggle';
      await runThemeToggleChecks({
        client,
        runner,
        options,
        dataRoot,
        assertAlive
      });

      currentStage = 'screenshot-light';
      const lightFile = `home-light-${width}x${height}.png`;
      await runner.check(`截图：亮色主页（${lightFile}）`, async () => {
        const shot = await captureScreenshot(client, {
          filePath: path.join(outDir, lightFile),
          width,
          height,
          timeoutMs,
          log
        });
        screenshots.push({ name: 'home-light', theme: 'light', file: lightFile, ...shot });
        log(`[smoke] 已保存亮色主页截图：${shot.path}（${shot.width}x${shot.height}，${shot.bytes} 字节）`);
        return shot;
      });

      currentStage = 'theme-reload';
      await runThemeReloadChecks({
        client,
        runner,
        options,
        assertAlive,
        report: themeStartup.reloadNoFlash
      });

      currentStage = 'popup-probe';
      await runner.check(
        "导航拦截：window.open('https://example.com') 被拦截并返回 null（预期）",
        async () => {
          diagnostics.beginPopupProbe();
          let outcome;
          try {
            outcome = await evaluate(
              client,
              `(() => {
                try {
                  const opened = window.open('https://example.com', '_blank');
                  const blocked = opened === null || opened === undefined;
                  if (!blocked) {
                    try { opened.close(); } catch (_) {}
                  }
                  return {
                    threw: false,
                    blocked,
                    resultType: opened === null ? 'null' : typeof opened
                  };
                } catch (error) {
                  return {
                    threw: true,
                    blocked: false,
                    message: error && error.message ? String(error.message) : String(error)
                  };
                }
              })()`,
              { awaitPromise: false, returnByValue: true, timeoutMs }
            );
            await sleep(500);
          } finally {
            diagnostics.endPopupProbe();
          }
          assert(outcome && typeof outcome === 'object', 'window.open 探针未返回结果');
          assert(!outcome.threw, `window.open 探针抛出异常：${outcome.message ?? '未知'}`);
          assert(
            outcome.blocked === true,
            `window.open 未被拦截（返回类型：${outcome.resultType ?? '未知'}）`
          );
          return outcome;
        }
      );
      await sleep(300);

      if (!options.screenshotsOnly) {
        currentStage = 'crud';
        await runCrudChecks({ client, runner, options, dataRoot });
        currentStage = 'chat';
        await runChatChecks({
          client,
          runner,
          options,
          dataRoot,
          width,
          height,
          outDir,
          screenshots,
          log,
          timeoutMs
        });
      } else {
        log('[smoke] --screenshots-only：跳过写操作 CRUD 与工作区布局检查（启动级 settings.json / todos.json 已在初始检查中校验）');
      }

      await sleep(200);
      await recordDiagnosticsCheck();

      if (!options.screenshotsOnly) {
        currentStage = 'light-restart';
        await runLightRestartChecks({
          root,
          state,
          runner,
          options,
          dataRoot,
          log,
          platform,
          report: themeStartup.restartStartup,
          warnings
        });
      } else {
        log('[smoke] --screenshots-only：跳过亮色重启启动检查');
      }
    }
  } catch (error) {
    errors.push({ stage: currentStage, message: errorMessage(error) });
    log(`[smoke] 阶段「${currentStage}」失败：${errorMessage(error)}`);
    if (cdpAttached) {
      try {
        await recordDiagnosticsCheck();
      } catch {
        // 诊断收集失败不覆盖主错误
      }
    }
    diagnostics.disable();
  } finally {
    const cleanupErrors = await cleanupRuntime(state, { log, platform }).catch((error) => [
      { stage: 'cleanup', message: errorMessage(error) }
    ]);
    errors.push(...cleanupErrors);
  }

  const ok = errors.length === 0 && runner.checks.every((check) => check.ok);
  const durationMs = Date.now() - startedAt;
  return {
    ok,
    root,
    options: describeOptions(options, root, outDir),
    workbenchApiKeys: workbenchContract ? [...workbenchContract.keys] : [],
    checks: runner.checks,
    screenshots,
    dataRoot: state.dataRoot ?? null,
    dataRetained: Boolean(state.keepData && state.tempRoot),
    tempRoot: state.tempRoot ?? null,
    profileDir: state.profileDir ?? null,
    restartProfileDir: state.restartProfileDir ?? null,
    themeStartup,
    warnings,
    diagnostics: {
      errors: diagnostics.errors,
      ignored: diagnostics.ignored
    },
    errors,
    durationMs,
    finishedAt: new Date().toISOString()
  };
}

async function cliMain() {
  const log = createLogger();
  let options;
  try {
    options = parseArgs(process.argv.slice(2));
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
  registerProcessHooks(state, log);

  let result;
  try {
    result = await runSmoke(options, { root, state, log });
  } catch (error) {
    let cleanupErrors = [];
    try {
      cleanupErrors = await cleanupRuntime(state, { log });
    } catch (cleanupError) {
      cleanupErrors = [{ stage: 'cleanup', message: errorMessage(cleanupError) }];
    }
    const outDir = path.resolve(
      process.cwd(),
      options.outDir ?? path.join(root, 'docs', 'ui', 'screenshots')
    );
    result = {
      ok: false,
      root,
      options: describeOptions(options, root, outDir),
      workbenchApiKeys: [],
      checks: [],
      screenshots: [],
      dataRoot: state.dataRoot ?? null,
      dataRetained: Boolean(state.keepData && state.tempRoot),
      tempRoot: state.tempRoot ?? null,
      profileDir: state.profileDir ?? null,
      restartProfileDir: state.restartProfileDir ?? null,
      themeStartup: null,
      warnings: [],
      diagnostics: { errors: [], ignored: [] },
      errors: [
        { stage: 'internal', message: errorMessage(error) },
        ...cleanupErrors
      ],
      durationMs: 0,
      finishedAt: new Date().toISOString()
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
