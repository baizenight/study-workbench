// 零依赖 Electron 真机冒烟 + 截图脚本（ESM，Node 22+）。
// 只使用 Node 内置模块与全局 fetch / WebSocket；不新增 npm 依赖。
//
// 用法：见 `node scripts/smoke.mjs --help`。

import { spawn, spawnSync } from 'node:child_process';
import { rmSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import electronPath from 'electron';
import {
  CdpClient,
  WORKBENCH_API_KEYS,
  WINDOW_CONTROLS_API_KEYS,
  PRODUCT_TITLE,
  analyzeCsp,
  assert,
  assertDeepEqual,
  assertEqual,
  buildElectronArgs,
  buildElectronEnv,
  buildTaskkillArgs,
  captureScreenshot,
  createCheckRunner,
  createDiagnostics,
  errorMessage,
  evaluate,
  formatDiagnostic,
  formatHelp,
  formatSummary,
  getFreePort,
  isMainModule,
  killProcessTree,
  parseArgs,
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

async function waitForPageReady(client, { timeoutMs, assertAlive }) {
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

async function runInitialChecks({ client, runner, options }) {
  const timeoutMs = options.timeoutMs;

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

  await runner.check('window.workbench 暴露的 API 键精确匹配', async () => {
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
    assertDeepEqual(info.keys, WORKBENCH_API_KEYS, 'window.workbench 键列表');
    return info.keys;
  });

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
    const settings = await readJsonFile(path.join(dataRoot, 'settings.json'), ' settings.json ');
    assertEqual(settings?.theme, 'light', 'settings.json 中的 theme');
    return { theme: settings.theme };
  });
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
    const meta = await readJsonFile(metaPath, ' workspace.json ');
    assertEqual(meta?.name, EXAM_RENAMED_NAME, 'workspace.json 中的工作区名称');
    return { id: examId, name: renamed.name };
  });

  await runner.check(
    '数据目录：exam 工作区文件布局完整（settings.json、workspace.json、学习档案.md、library/INDEX.md、artifacts/、threads/threads.json）',
    async () => {
      if (!examId) throw new Error('前置失败：冒烟测试工作区未创建');
      const workspaceDir = path.join(dataRoot, 'workspaces', 'exam', examId);
      const requiredFiles = [
        ['settings.json', path.join(dataRoot, 'settings.json')],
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

  let currentStage = 'build';
  try {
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
    const port = await getFreePort();
    const args = buildElectronArgs({ port, profileDir });
    const env = buildElectronEnv(process.env, { dataDir: dataRoot });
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

    const assertAlive = () => {
      if (launchState.error) {
        throw new Error(
          `启动 Electron 失败：${errorMessage(launchState.error)}${
            launchState.outputTail.trim() ? `\n--- Electron 输出末尾 ---\n${launchState.outputTail.trim()}` : ''
          }`
        );
      }
      if (launchState.exited) {
        throw new Error(buildEarlyExitMessage(launchState.exitInfo, launchState.outputTail));
      }
      if (client && client.closed) {
        throw new Error('CDP 连接已关闭（Electron 可能已退出）');
      }
    };

    currentStage = 'cdp';
    let target;
    try {
      target = await waitForPageTarget({
        port,
        timeoutMs,
        onPoll: assertAlive
      });
    } catch (error) {
      if (launchState.error || launchState.exited) assertAlive();
      throw error;
    }
    log(
      `[smoke] 已发现调试页面：${target.url ?? '(无 URL)'}（${target.id ?? '无 id'}）`
    );

    client = new CdpClient(target.webSocketDebuggerUrl, { defaultTimeoutMs: timeoutMs });
    state.client = client;
    try {
      await client.connect();
    } catch (error) {
      throw new Error(`连接 CDP 失败：${errorMessage(error)}`);
    }
    client.onEvent((method, params) => diagnostics.handleEvent(method, params));
    for (const method of ['Page.enable', 'Runtime.enable', 'Log.enable', 'Network.enable']) {
      await client.send(method, {}, { timeoutMs });
    }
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
      await runInitialChecks({ client, runner, options });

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
      } else {
        log('[smoke] --screenshots-only：跳过写操作 CRUD 与工作区数据目录检查');
      }

      await sleep(200);
      await recordDiagnosticsCheck();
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
    checks: runner.checks,
    screenshots,
    dataRoot: state.dataRoot ?? null,
    dataRetained: Boolean(state.keepData && state.tempRoot),
    tempRoot: state.tempRoot ?? null,
    profileDir: state.profileDir ?? null,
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
      checks: [],
      screenshots: [],
      dataRoot: state.dataRoot ?? null,
      dataRetained: Boolean(state.keepData && state.tempRoot),
      tempRoot: state.tempRoot ?? null,
      profileDir: state.profileDir ?? null,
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
