// Ticket 20 真机验收：探索模式空状态骨架、右栏壳、探索工作区 CRUD、备考数据隔离与后端对话边界。
//
// 零依赖（仅 Node 22 内置模块 + 项目已有 electron 开发依赖 + scripts/lib/electron-harness.mjs）。
// 用法：
//   node scripts/verify-exploration-ui.mjs [--skip-build] [--keep-data]
//                                          [--out <dir>] [--evidence <file>]
//                                          [--width 1512] [--height 982] [--help]

import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import electronPath from 'electron';
import {
  CdpClient,
  assert,
  assertEqual,
  buildElectronArgs,
  buildElectronEnv,
  captureScreenshot,
  createDiagnostics,
  errorMessage,
  evaluate,
  getFreePort,
  isMainModule,
  killProcessTree,
  resolveRootFromMetaUrl,
  runBuild,
  verifyBuildOutputs,
  waitForChildExit,
  waitForEval,
  waitForPageTarget
} from './lib/electron-harness.mjs';

const ROOT = resolveRootFromMetaUrl(import.meta.url);
const DEFAULT_WIDTH = 1512;
const DEFAULT_HEIGHT = 982;
const DEFAULT_WORKSPACE_NAME = '默认工作区';
const EXAM_WORKSPACE_NAME = '备考资料';
const EXPLORATION_ONE = '文献综述';
const EXPLORATION_TWO = '论文选题';
const EXPLORATION_RENAMED = '文献精读';
const EXPLORATION_TITLE = '探索模式 · 即将上线';
const EXPLORATION_UNAVAILABLE = '探索模式即将上线，暂不开放对话';

function toRepoRelativePosixPath(targetPath) {
  return path.relative(ROOT, targetPath).split(path.sep).join('/');
}

function parseCli(argv) {
  const options = {
    skipBuild: false,
    keepData: false,
    help: false,
    width: DEFAULT_WIDTH,
    height: DEFAULT_HEIGHT,
    outDir: path.join(ROOT, 'docs', 'ui', 'screenshots'),
    evidencePath: path.join(ROOT, 'docs', 'ui', 'exploration-evidence.json')
  };
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === '--skip-build') options.skipBuild = true;
    else if (token === '--keep-data') options.keepData = true;
    else if (token === '--help' || token === '-h') options.help = true;
    else if (token === '--out' || token === '--evidence' || token === '--width' || token === '--height') {
      const value = argv[i + 1];
      if (!value) throw new Error(`${token} 缺少值`);
      i += 1;
      if (token === '--out') options.outDir = path.resolve(value);
      else if (token === '--evidence') options.evidencePath = path.resolve(value);
      else if (token === '--width') options.width = Number.parseInt(value, 10);
      else options.height = Number.parseInt(value, 10);
      if ((token === '--width' || token === '--height') && (!Number.isInteger(options[token === '--width' ? 'width' : 'height']) || options[token === '--width' ? 'width' : 'height'] <= 0)) {
        throw new Error(`${token} 必须是正整数`);
      }
    } else {
      throw new Error(`未知参数：${token}`);
    }
  }
  return options;
}

function formatHelp() {
  return [
    'Ticket 20 探索模式真机验收（Node 22+，复用 scripts/lib/electron-harness.mjs）',
    '',
    '用法：',
    '  node scripts/verify-exploration-ui.mjs [选项]',
    '',
    '选项：',
    '  --out <dir>         截图输出目录（默认 docs/ui/screenshots）',
    '  --evidence <file>   证据 JSON 路径（默认 docs/ui/exploration-evidence.json）',
    '  --skip-build        跳过构建，仅校验现有 dist/ 与 dist-electron/ 产物',
    '  --keep-data         保留隔离的临时数据目录与 Chromium profile',
    '  --width <px>        视口宽度（默认 1512）',
    '  --height <px>       视口高度（默认 982）',
    '  -h, --help          显示本帮助',
    '',
    '流程：',
    '  备考工作区与对话线程 → 切到探索模式（空状态 + 右栏壳）→ 新建/切换/重命名/删除探索工作区',
    '  → 探索空状态与右栏折叠展开 → 经真实 preload API 验证探索对话被后端拒绝',
    '  → 切回备考模式确认原工作区与线程完整。'
  ].join('\n');
}

function createSessionState() {
  return { child: null, client: null, tempRoot: null };
}

async function spawnElectron({ state, dataRoot, profileDir, width, height }) {
  const port = await getFreePort();
  const child = spawn(electronPath, buildElectronArgs({ port, profileDir }), {
    cwd: ROOT,
    env: buildElectronEnv(process.env, { dataDir: dataRoot }),
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: false
  });
  const launch = { exited: false, code: null, outputTail: '' };
  const append = (chunk) => {
    launch.outputTail = (launch.outputTail + chunk.toString('utf8')).slice(-6000);
  };
  child.stdout?.on('data', append);
  child.stderr?.on('data', append);
  child.once('exit', (code) => {
    launch.exited = true;
    launch.code = code;
  });
  state.child = child;
  const target = await waitForPageTarget({ port, timeoutMs: 30000 });
  const client = new CdpClient(target.webSocketDebuggerUrl, { defaultTimeoutMs: 20000 });
  await client.connect();
  const diagnostics = createDiagnostics();
  const requests = [];
  const runtimeExceptions = [];
  client.onEvent((method, params) => {
    diagnostics.handleEvent(method, params);
    if (method === 'Network.requestWillBeSent') {
      const url = params?.request?.url;
      if (typeof url === 'string') requests.push(url);
    }
    if (method === 'Runtime.exceptionThrown') {
      runtimeExceptions.push(params?.exceptionDetails?.exception?.description || params?.exceptionDetails?.text || 'unknown exception');
    }
  });
  for (const method of ['Page.enable', 'Runtime.enable', 'Log.enable', 'Network.enable', 'DOM.enable']) {
    await client.send(method, {});
  }
  state.client = client;
  await client.send('Emulation.setDeviceMetricsOverride', {
    width,
    height,
    deviceScaleFactor: 1,
    mobile: false
  });
  return { client, diagnostics, launch, requests, runtimeExceptions };
}

async function closeSession(state, { graceful = true } = {}) {
  const { client, child } = state;
  if (graceful && client && !client.closed) {
    try {
      await evaluate(client, 'window.windowControls?.close?.(); true');
    } catch {
      // 关闭过程中页面可能先销毁
    }
    if (child) await waitForChildExit(child, 6000);
  }
  if (client && !client.closed) client.close();
  if (child && child.exitCode === null) {
    await killProcessTree(child.pid).catch(() => {});
    await waitForChildExit(child, 4000);
  }
  state.client = null;
  state.child = null;
}

async function evalPage(client, expression) {
  return evaluate(client, expression, { awaitPromise: true, returnByValue: true, userGesture: true });
}

function jsString(value) {
  return JSON.stringify(String(value));
}

async function clickByAriaLabel(client, label) {
  return evalPage(
    client,
    `(() => { const el = document.querySelector(${jsString(`[aria-label=${JSON.stringify(label)}]`)}); if (!el || el.disabled) return false; el.click(); return true; })()`
  );
}

async function clickButtonText(client, text) {
  return evalPage(
    client,
    `(() => { const el = [...document.querySelectorAll('button')].find((button) => (button.textContent || '').trim() === ${jsString(text)}); if (!el || el.disabled) return false; el.click(); return true; })()`
  );
}

async function clickDialogButtonText(client, text) {
  return evalPage(
    client,
    `(() => { const dialog = document.querySelector('[role="dialog"]'); if (!dialog) return false; const el = [...dialog.querySelectorAll('button')].find((button) => (button.textContent || '').trim() === ${jsString(text)}); if (!el || el.disabled) return false; el.click(); return true; })()`
  );
}

async function clickSidebarWorkspace(client, name) {
  return evalPage(
    client,
    `(() => {
      const sidebar = document.querySelector('[aria-label="侧边栏"]');
      if (!sidebar) return false;
      const buttons = [...sidebar.querySelectorAll('.workspace-name-button')];
      const el = buttons.find((button) => (button.textContent || '').trim() === ${jsString(name)});
      if (!el) return false;
      el.click();
      return true;
    })()`
  );
}

async function clickSidebarNewThread(client) {
  return evalPage(
    client,
    `(() => { const el = document.querySelector('[aria-label="侧边栏"] .thread-new-button'); if (!el || el.disabled) return false; el.click(); return true; })()`
  );
}

async function setInputValue(client, selector, value) {
  return evalPage(
    client,
    `(() => {
      const el = document.querySelector(${jsString(selector)});
      if (!el) return false;
      const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(proto, 'value').set;
      setter.call(el, ${jsString(String(value))});
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    })()`
  );
}

async function setMode(client, mode) {
  return evalPage(
    client,
    `(() => {
      const el = document.querySelector('[aria-label="侧边栏"] select[aria-label="切换模式"]') || document.querySelector('select.mode-select');
      if (!el) return false;
      const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set;
      setter.call(el, ${jsString(mode)});
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    })()`
  );
}

async function waitForHeading(client, name) {
  await waitForEval(
    client,
    `document.querySelector('main h1')?.textContent?.trim() === ${jsString(name)}`,
    { timeoutMs: 12000, description: `主标题为「${name}」` }
  );
}

async function waitForText(client, text) {
  await waitForEval(
    client,
    `(document.querySelector('main')?.textContent || '').includes(${jsString(text)})`,
    { timeoutMs: 12000, description: `主区域出现「${text}」` }
  );
}

async function waitForSidebarWorkspace(client, name) {
  await waitForEval(
    client,
    `[...document.querySelectorAll('[aria-label="侧边栏"] .workspace-name')].some((el) => (el.textContent || '').trim() === ${jsString(name)})`,
    { timeoutMs: 12000, description: `侧边栏出现工作区「${name}」` }
  );
}

async function waitForSidebarNoWorkspace(client, name) {
  await waitForEval(
    client,
    `![...document.querySelectorAll('[aria-label="侧边栏"] .workspace-name')].some((el) => (el.textContent || '').trim() === ${jsString(name)})`,
    { timeoutMs: 12000, description: `侧边栏不再包含工作区「${name}」` }
  );
}

async function uiSummary(client) {
  return evalPage(
    client,
    `(() => {
      const q = (selector) => document.querySelector(selector);
      const main = q('main');
      const sidebar = q('[aria-label="侧边栏"]');
      const panel = q('#chat-right-panel');
      const allButtons = [...document.querySelectorAll('button')];
      const mainButtons = main ? [...main.querySelectorAll('button')] : [];
      const text = (el) => (el?.textContent || '').replace(/\\s+/g, ' ').trim();
      return {
        hash: location.hash,
        theme: document.documentElement.dataset.theme || null,
        sidebarNames: sidebar
          ? [...sidebar.querySelectorAll('.workspace-name')].map((el) => (el.textContent || '').trim())
          : [],
        sidebarEmpty: text(sidebar?.querySelector('.workspace-empty')),
        sidebarThreadTitles: sidebar
          ? [...sidebar.querySelectorAll('.thread-item-title')].map((el) => (el.textContent || '').trim())
          : [],
        activeMode: q('select.mode-select')?.value ?? null,
        title: text(main?.querySelector('h1')),
        meta: text(main?.querySelector('.chat-page-meta')),
        mainText: text(main),
        rightPanelPresent: Boolean(panel),
        rightPanelVisible: Boolean(panel && !panel.hidden),
        rightPanelId: panel?.id ?? null,
        rightPanelLabel: panel?.getAttribute('aria-label') ?? null,
        rightPanelText: text(panel),
        rightToggleLabel: main?.querySelector('.chat-right-panel-toggle')?.getAttribute('aria-label') ?? null,
        rightToggleExpanded: main?.querySelector('.chat-right-panel-toggle')?.getAttribute('aria-expanded') ?? null,
        hasComposerInput: Boolean(q('textarea[aria-label="输入消息"]')),
        hasComposerForm: Boolean(q('form[aria-label="发送消息"]')),
        hasChatLog: Boolean(q('[role="log"][aria-label="对话消息"]')),
        hasSendButton: mainButtons.some((button) => (button.textContent || '').trim() === '发送'),
        hasPresetControl: allButtons.some((button) => (button.getAttribute('aria-label') || button.title || '').includes('预设')),
        hasModelSelect: Boolean(q('select[aria-label="模型选择"]')),
        hasAttachmentControl: allButtons.some((button) => (button.getAttribute('aria-label') || '').includes('添加附件')),
        hasStrategyControl: mainButtons.some((button) => /策略/.test(button.getAttribute('aria-label') || button.textContent || ''))
      };
    })()`
  );
}

async function snapshotSummary(client) {
  return evalPage(
    client,
    `(async () => {
      const snapshot = await window.workbench.getSnapshot();
      return {
        activeMode: snapshot.settings.activeMode,
        selectedWorkspaceByMode: snapshot.settings.selectedWorkspaceByMode,
        workspaces: snapshot.workspaces.map((workspace) => ({
          id: workspace.id,
          name: workspace.name,
          mode: workspace.mode
        }))
      };
    })()`
  );
}

async function chatSnapshotSummary(client, scope) {
  return evalPage(
    client,
    `(async () => {
      const snapshot = await window.workbench.getChatSnapshot({ mode: ${jsString(scope.mode)}, workspaceId: ${jsString(scope.workspaceId)} });
      return {
        mode: snapshot.mode,
        workspaceId: snapshot.workspaceId,
        activeThreadId: snapshot.activeThreadId,
        threads: snapshot.threads.map((thread) => ({ id: thread.id, title: thread.title, messages: thread.messages.length }))
      };
    })()`
  );
}

async function createWorkspaceThroughUi(client, name) {
  assert(await clickByAriaLabel(client, '新建工作区'), '点击新建工作区失败');
  await waitForEval(client, "Boolean(document.querySelector('input[aria-label=\"新建工作区名称\"]'))", {
    timeoutMs: 6000,
    description: '新建工作区表单出现'
  });
  assert(await setInputValue(client, 'input[aria-label="新建工作区名称"]', name), '填写工作区名称失败');
  assert(await clickButtonText(client, '创建'), '点击创建工作区失败');
  await waitForHeading(client, name);
  await waitForSidebarWorkspace(client, name);
}

async function capture(client, { directory, width, height, name, theme, screenshots }) {
  const filePath = path.join(directory, name);
  const shot = await captureScreenshot(client, { filePath, width, height });
  screenshots.push({ name, theme, ...shot, path: toRepoRelativePosixPath(filePath) });
  return shot;
}

async function pathExists(target) {
  try {
    await stat(target);
    return true;
  } catch {
    return false;
  }
}

async function main() {
  let options;
  try {
    options = parseCli(process.argv.slice(2));
  } catch (error) {
    process.stderr.write(`参数错误：${errorMessage(error)}\n\n${formatHelp()}\n`);
    return 2;
  }
  if (options.help) {
    process.stdout.write(`${formatHelp()}\n`);
    return 0;
  }
  const startedAt = new Date();
  const checks = [];
  const screenshots = [];
  const evidence = {
    script: 'scripts/verify-exploration-ui.mjs',
    ticket: '20-exploration-mode-skeleton',
    generatedAt: startedAt.toISOString(),
    viewport: { width: options.width, height: options.height },
    ok: false,
    checks,
    screenshots,
    boundary: {},
    snapshots: {},
    files: {},
    network: {},
    diagnostics: {},
    notes: []
  };
  const state = createSessionState();
  let tempRoot = null;
  let client = null;
  let requests = [];
  let runtimeExceptions = [];
  let diagnostics = null;
  let launch = null;
  let failed = false;

  const record = async (name, fn) => {
    try {
      const detail = await fn();
      checks.push({ name, ok: true, ...(detail && typeof detail === 'object' ? detail : {}) });
      process.stdout.write(`  ✓ ${name}\n`);
      return detail;
    } catch (error) {
      failed = true;
      checks.push({ name, ok: false, error: errorMessage(error) });
      process.stdout.write(`  ✗ ${name}：${errorMessage(error)}\n`);
      throw error;
    }
  };

  try {
    if (!options.skipBuild) {
      process.stdout.write('[verify] 构建中…\n');
      await runBuild(ROOT, { log: (line) => process.stderr.write(`${line}\n`) });
    }
    await verifyBuildOutputs(ROOT);

    tempRoot = await mkdtemp(path.join(os.tmpdir(), 'ticket20-exploration-'));
    const dataRoot = path.join(tempRoot, 'data');
    const profileDir = path.join(tempRoot, 'profile');
    await mkdir(dataRoot, { recursive: true });
    await mkdir(profileDir, { recursive: true });
    await mkdir(options.outDir, { recursive: true });
    await mkdir(path.dirname(options.evidencePath), { recursive: true });

    const boot = await spawnElectron({
      state,
      dataRoot,
      profileDir,
      width: options.width,
      height: options.height
    });
    client = boot.client;
    requests = boot.requests;
    runtimeExceptions = boot.runtimeExceptions;
    diagnostics = boot.diagnostics;
    launch = boot.launch;
    await waitForEval(
      client,
      "Boolean(window.workbench && document.querySelector('[aria-label=\"侧边栏\"]') && document.querySelector('select.mode-select'))",
      { timeoutMs: 25000, description: '应用就绪' }
    );
    // 连接时页面可能已加载完成；重载一次以便 Network 域完整观测生产资源加载与外部请求。
    await client.send('Page.reload', { ignoreCache: true });
    await waitForEval(
      client,
      "Boolean(window.workbench && document.querySelector('[aria-label=\"侧边栏\"]') && document.querySelector('select.mode-select'))",
      { timeoutMs: 25000, description: '重载后应用就绪' }
    );

    let examWorkspaceId = null;
    let examThreadId = null;
    let explorationWorkspaceId = null;

    await record('备考模式初始数据就绪：默认工作区、创建「备考资料」工作区并新建对话线程', async () => {
      const initial = await snapshotSummary(client);
      assertEqual(initial.activeMode, 'exam', '初始 activeMode');
      assert(initial.workspaces.some((ws) => ws.mode === 'exam' && ws.name === DEFAULT_WORKSPACE_NAME), '缺少默认备考工作区');
      assertEqual(initial.workspaces.filter((ws) => ws.mode === 'exploration').length, 0, '初始探索工作区数量');

      assert(await clickSidebarWorkspace(client, DEFAULT_WORKSPACE_NAME), '打开默认工作区失败');
      await waitForHeading(client, DEFAULT_WORKSPACE_NAME);
      await waitForEval(client, "Boolean(document.querySelector('textarea[aria-label=\"输入消息\"]'))", {
        timeoutMs: 10000,
        description: '备考对话输入框出现'
      });

      await createWorkspaceThroughUi(client, EXAM_WORKSPACE_NAME);
      await waitForEval(client, "Boolean(document.querySelector('textarea[aria-label=\"输入消息\"]'))", {
        timeoutMs: 10000,
        description: '新备考工作区显示对话输入框'
      });
      assert(await clickSidebarNewThread(client), '点击新建对话失败');
      await waitForEval(
        client,
        "[...document.querySelectorAll('[aria-label=\"侧边栏\"] .thread-item-title')].some((el) => (el.textContent || '').trim() === '新对话')",
        { timeoutMs: 10000, description: '备考线程出现在侧边栏' }
      );

      const snapshot = await snapshotSummary(client);
      const examWs = snapshot.workspaces.find((ws) => ws.mode === 'exam' && ws.name === EXAM_WORKSPACE_NAME);
      assert(examWs, '创建后的备考工作区不在快照中');
      examWorkspaceId = examWs.id;
      const chat = await chatSnapshotSummary(client, { mode: 'exam', workspaceId: examWorkspaceId });
      examThreadId = chat.threads[0]?.id ?? null;
      assert(examThreadId, '备考线程未持久化到快照');
      evidence.snapshots.initial = snapshot;
      evidence.snapshots.examBefore = chat;
      return { examWorkspaceId, examThreadId };
    });

    await record('切到探索模式：空状态「探索模式 · 即将上线」、探索工作区列表独立、含右栏壳且无对话/预设/策略入口', async () => {
      assert(await setMode(client, 'exploration'), '切换模式失败');
      await waitForEval(
        client,
        "document.querySelector('select.mode-select')?.value === 'exploration' && document.querySelector('main h1')?.textContent?.trim() === '工作区'",
        { timeoutMs: 12000, description: '探索模式空状态标题' }
      );
      await waitForText(client, '探索模式暂无工作区');
      await waitForEval(client, "Boolean(document.querySelector('[aria-label=\"侧边栏\"] .workspace-empty'))", {
        timeoutMs: 10000,
        description: '探索模式侧边栏显示暂无工作区'
      });
      const ui = await uiSummary(client);
      assertEqual(ui.activeMode, 'exploration', 'activeMode');
      assertEqual(ui.title, '工作区', '空状态主标题');
      assertEqual(ui.meta, '探索模式 · 工作区', '探索模式顶栏元信息');
      assert(ui.mainText.includes('探索模式暂无工作区'), '缺少探索模式暂无工作区空态');
      assert(ui.mainText.includes(EXPLORATION_TITLE), '缺少探索模式 · 即将上线空态文案');
      assertEqual(ui.sidebarNames.length, 0, '探索模式工作区列表应为空');
      assertEqual(ui.sidebarEmpty, '暂无工作区', '侧边栏空态');
      assert(ui.rightPanelPresent && ui.rightPanelVisible, '探索空状态缺少右栏壳');
      assertEqual(ui.rightPanelId, 'chat-right-panel', '右栏 id');
      assertEqual(ui.rightPanelLabel, '右侧栏', '右栏 aria-label');
      assertEqual(ui.rightToggleLabel, '收起右侧栏', '右栏折叠按钮');
      assertEqual(ui.rightToggleExpanded, 'true', '右栏展开状态');
      assert(!ui.hasComposerInput && !ui.hasComposerForm && !ui.hasChatLog && !ui.hasSendButton, '探索模式不应渲染对话输入/发送/消息区');
      assert(!ui.hasPresetControl && !ui.hasModelSelect && !ui.hasAttachmentControl && !ui.hasStrategyControl, '探索模式不应出现预设/模型/附件/策略控件');

      assert(await clickByAriaLabel(client, '收起右侧栏'), '点击收起右侧栏失败');
      await waitForEval(
        client,
        "document.querySelector('main .chat-right-panel-toggle')?.getAttribute('aria-label') === '展开右侧栏' && document.querySelector('#chat-right-panel')?.hidden === true",
        { timeoutMs: 6000, description: '右栏收起' }
      );
      assert(await clickByAriaLabel(client, '展开右侧栏'), '点击展开右侧栏失败');
      await waitForEval(
        client,
        "document.querySelector('main .chat-right-panel-toggle')?.getAttribute('aria-label') === '收起右侧栏' && document.querySelector('#chat-right-panel')?.hidden === false",
        { timeoutMs: 6000, description: '右栏展开' }
      );

      await capture(client, {
        directory: options.outDir,
        width: options.width,
        height: options.height,
        name: `exploration-empty-dark-${options.width}x${options.height}.png`,
        theme: 'dark',
        screenshots
      });
      evidence.snapshots.explorationEmpty = await snapshotSummary(client);
      return { ui };
    });

    await record('探索工作区 CRUD：新建两个、切换、重命名、删除一个，界面保持空状态与右栏壳', async () => {
      await createWorkspaceThroughUi(client, EXPLORATION_ONE);
      await waitForText(client, EXPLORATION_TITLE);
      await createWorkspaceThroughUi(client, EXPLORATION_TWO);
      let ui = await uiSummary(client);
      assert(ui.sidebarNames.includes(EXPLORATION_ONE) && ui.sidebarNames.includes(EXPLORATION_TWO), `探索工作区列表不完整：${JSON.stringify(ui.sidebarNames)}`);
      assert(!ui.sidebarNames.includes(DEFAULT_WORKSPACE_NAME) && !ui.sidebarNames.includes(EXAM_WORKSPACE_NAME), '探索列表不应包含备考工作区');
      assertEqual(ui.title, EXPLORATION_TWO, '新工作区自动选中');

      assert(await clickSidebarWorkspace(client, EXPLORATION_ONE), '切换到探索工作区一失败');
      await waitForHeading(client, EXPLORATION_ONE);
      assert(await clickByAriaLabel(client, `重命名工作区 ${EXPLORATION_ONE}`), '点击重命名探索工作区失败');
      await waitForEval(client, "Boolean(document.querySelector('input[aria-label=\"重命名工作区\"]'))", {
        timeoutMs: 6000,
        description: '重命名表单出现'
      });
      assert(await setInputValue(client, 'input[aria-label="重命名工作区"]', EXPLORATION_RENAMED), '填写重命名失败');
      assert(await clickButtonText(client, '保存'), '保存探索工作区名称失败');
      await waitForHeading(client, EXPLORATION_RENAMED);
      await waitForSidebarWorkspace(client, EXPLORATION_RENAMED);
      await waitForSidebarNoWorkspace(client, EXPLORATION_ONE);

      ui = await uiSummary(client);
      assertEqual(ui.title, EXPLORATION_RENAMED, '重命名后标题');
      assertEqual(ui.meta, '探索模式 · 工作区', '探索工作区顶栏元信息');
      assert(ui.mainText.includes(EXPLORATION_TITLE), '探索工作区缺少即将上线空状态');
      assert(ui.mainText.includes('右侧栏内容占位'), '探索工作区缺少右栏壳内容');
      assert(ui.rightPanelPresent && ui.rightPanelVisible, '探索工作区缺少右栏壳');
      assert(ui.sidebarNames.includes(EXPLORATION_TWO), '第二个探索工作区应保留');
      assert(!ui.hasComposerInput && !ui.hasComposerForm && !ui.hasChatLog && !ui.hasSendButton, '探索工作区不应渲染可用对话');
      assert(!ui.hasPresetControl && !ui.hasModelSelect && !ui.hasAttachmentControl && !ui.hasStrategyControl, '探索工作区不应出现预设/模型/附件/策略控件');
      evidence.snapshots.explorationWorkspaces = await snapshotSummary(client);

      await capture(client, {
        directory: options.outDir,
        width: options.width,
        height: options.height,
        name: `exploration-workspace-dark-${options.width}x${options.height}.png`,
        theme: 'dark',
        screenshots
      });

      assert(await clickByAriaLabel(client, '切换到浅色主题'), '切换到浅色主题失败');
      await waitForEval(client, "document.documentElement.dataset.theme === 'light'", {
        timeoutMs: 6000,
        description: '浅色主题生效'
      });
      await capture(client, {
        directory: options.outDir,
        width: options.width,
        height: options.height,
        name: `exploration-workspace-light-${options.width}x${options.height}.png`,
        theme: 'light',
        screenshots
      });
      assert(await clickByAriaLabel(client, '切换到深色主题'), '切回深色主题失败');
      await waitForEval(client, "document.documentElement.dataset.theme === 'dark'", {
        timeoutMs: 6000,
        description: '深色主题恢复'
      });

      assert(await clickByAriaLabel(client, `删除工作区 ${EXPLORATION_TWO}`), '点击删除探索工作区失败');
      await waitForEval(client, "Boolean(document.querySelector('[role=\"dialog\"]'))", {
        timeoutMs: 6000,
        description: '删除确认弹窗出现'
      });
      assert(await clickDialogButtonText(client, '删除'), '确认删除探索工作区失败');
      await waitForSidebarNoWorkspace(client, EXPLORATION_TWO);
      await waitForHeading(client, EXPLORATION_RENAMED);

      const snapshot = await snapshotSummary(client);
      const exploration = snapshot.workspaces.filter((ws) => ws.mode === 'exploration');
      assertEqual(exploration.length, 1, '删除后探索工作区数量');
      assertEqual(exploration[0]?.name, EXPLORATION_RENAMED, '保留的探索工作区');
      explorationWorkspaceId = exploration[0]?.id ?? null;
      assert(explorationWorkspaceId, '缺少探索工作区 id');
      evidence.snapshots.explorationAfterDelete = snapshot;
      return { explorationWorkspaceId };
    });

    await record('后端边界：经真实 preload/IPC 在探索模式发起对话相关请求全部被拒绝，不产生线程数据', async () => {
      assert(explorationWorkspaceId, '前置失败：探索工作区 id 缺失');
      const workspaceId = explorationWorkspaceId;
      const result = await evalPage(
        client,
        `(async () => {
          const workspaceId = ${jsString(workspaceId)};
          const results = {};
          const attempt = async (name, fn) => {
            try {
              await fn();
              results[name] = { blocked: false };
            } catch (error) {
              results[name] = { blocked: true, message: error && error.message ? error.message : String(error) };
            }
          };
          await attempt('getChatSnapshot', () => window.workbench.getChatSnapshot({ mode: 'exploration', workspaceId }));
          await attempt('createChatThread', () => window.workbench.createChatThread({ mode: 'exploration', workspaceId }));
          await attempt('renameChatThread', () => window.workbench.renameChatThread({ mode: 'exploration', workspaceId, threadId: 'thread-x', title: '越权' }));
          await attempt('selectChatThread', () => window.workbench.selectChatThread({ mode: 'exploration', workspaceId, threadId: 'thread-x' }));
          await attempt('deleteChatThread', () => window.workbench.deleteChatThread({ mode: 'exploration', workspaceId, threadId: 'thread-x' }));
          await attempt('selectChatModel', () => window.workbench.selectChatModel({ mode: 'exploration', workspaceId, threadId: 'thread-x', modelConfigId: null }));
          await attempt('sendChatMessage', () => window.workbench.sendChatMessage({ mode: 'exploration', workspaceId, threadId: 'thread-x', content: '测试探索对话' }));
          await attempt('stopChatMessage', () => window.workbench.stopChatMessage({ mode: 'exploration', workspaceId, threadId: 'thread-x' }));
          await attempt('retryChatMessage', () => window.workbench.retryChatMessage({ mode: 'exploration', workspaceId, threadId: 'thread-x', messageId: 'message-x' }));
          return { workspaceId, results };
        })()`
      );
      for (const [operation, outcome] of Object.entries(result.results)) {
        assert(outcome.blocked, `${operation} 在探索模式未被拒绝`);
        assert(outcome.message.includes(EXPLORATION_UNAVAILABLE), `${operation} 拒绝原因不明确：${outcome.message}`);
      }
      evidence.boundary = result;
      // 工作区初始化时会写入空的 threads.json 骨架，这里核对它保持为空且没有被写入任何线程。
      const threadsFile = path.join(dataRoot, 'workspaces', 'exploration', workspaceId, 'threads', 'threads.json');
      const exists = await pathExists(threadsFile);
      evidence.files.explorationThreadsFileExists = exists;
      let persisted = null;
      if (exists) {
        persisted = JSON.parse(await readFile(threadsFile, 'utf8'));
        assertEqual(persisted.threads.length, 0, '探索模式线程列表应保持为空');
        assertEqual(persisted.activeThreadId ?? null, null, '探索模式 activeThreadId 应保持为空');
      }
      evidence.files.explorationThreadsPersisted = persisted;
      const ui = await uiSummary(client);
      assertEqual(ui.sidebarThreadTitles.length, 0, '探索模式侧边栏不应出现线程');
      return { blockedOperations: Object.keys(result.results).length };
    });

    await record('删光探索工作区回到探索空状态，切回备考模式后原工作区与对话线程完整、输入框恢复', async () => {
      assert(await clickByAriaLabel(client, `删除工作区 ${EXPLORATION_RENAMED}`), '点击删除最后一个探索工作区失败');
      await waitForEval(client, "Boolean(document.querySelector('[role=\"dialog\"]'))", {
        timeoutMs: 6000,
        description: '删除最后工作区确认弹窗出现'
      });
      assert(await clickDialogButtonText(client, '删除'), '确认删除最后探索工作区失败');
      await waitForHeading(client, '工作区');
      await waitForText(client, '探索模式暂无工作区');
      const emptySnapshot = await snapshotSummary(client);
      assertEqual(emptySnapshot.workspaces.filter((ws) => ws.mode === 'exploration').length, 0, '探索模式删空后不应自动重建默认工作区');

      assert(await setMode(client, 'exam'), '切回备考模式失败');
      await waitForHeading(client, EXAM_WORKSPACE_NAME);
      await waitForEval(
        client,
        "Boolean(document.querySelector('textarea[aria-label=\"输入消息\"]')) && [...document.querySelectorAll('[aria-label=\"侧边栏\"] .thread-item-title')].some((el) => (el.textContent || '').trim() === '新对话')",
        { timeoutMs: 12000, description: '切回备考后输入框与线程恢复' }
      );
      const ui = await uiSummary(client);
      assertEqual(ui.activeMode, 'exam', '切回后 activeMode');
      assertEqual(ui.meta, '备考模式 · 工作区', '备考顶栏元信息');
      assert(ui.sidebarNames.includes(DEFAULT_WORKSPACE_NAME) && ui.sidebarNames.includes(EXAM_WORKSPACE_NAME), `备考工作区列表不完整：${JSON.stringify(ui.sidebarNames)}`);
      assert(!ui.sidebarNames.includes(EXPLORATION_RENAMED), '备考列表不应包含探索工作区');
      assert(ui.hasComposerInput && ui.hasComposerForm && ui.hasChatLog, '切回备考后对话界面应恢复');
      assert(!ui.mainText.includes(EXPLORATION_TITLE), '切回备考后不应显示探索占位');

      const snapshot = await snapshotSummary(client);
      const examWorkspaces = snapshot.workspaces.filter((ws) => ws.mode === 'exam');
      assertEqual(examWorkspaces.length, 2, '备考工作区数量');
      assertEqual(examWorkspaces.find((ws) => ws.id === examWorkspaceId)?.name, EXAM_WORKSPACE_NAME, '备考工作区未被改名/删除');
      assertEqual(snapshot.selectedWorkspaceByMode.exam, examWorkspaceId, '备考选中工作区保持不变');
      const chat = await chatSnapshotSummary(client, { mode: 'exam', workspaceId: examWorkspaceId });
      assertEqual(chat.threads.length, 1, '备考线程数量');
      assertEqual(chat.threads[0]?.id, examThreadId, '备考线程 id 不变');
      assertEqual(chat.threads[0]?.title, '新对话', '备考线程标题不变');
      evidence.snapshots.examAfter = chat;
      evidence.snapshots.final = snapshot;

      await capture(client, {
        directory: options.outDir,
        width: options.width,
        height: options.height,
        name: `exam-restored-dark-${options.width}x${options.height}.png`,
        theme: 'dark',
        screenshots
      });
      return { examWorkspaceId, examThreadId };
    });

    const isExternalUrl = (url) =>
      /^https?:\/\//i.test(url) && !/^https?:\/\/(127\.0\.0\.1|localhost)(:|\/|$)/i.test(url);
    const externalRequests = [...new Set(requests.filter(isExternalUrl))];
    const diagnosticErrors = Array.isArray(diagnostics?.errors) ? diagnostics.errors : [];
    evidence.network = {
      totalRequests: requests.length,
      externalRequests,
      urlsSample: requests.slice(0, 20)
    };
    evidence.diagnostics = {
      runtimeExceptionCount: runtimeExceptions.length,
      runtimeExceptions: runtimeExceptions.slice(0, 10),
      diagnosticErrorCount: diagnosticErrors.length,
      diagnosticErrors: diagnosticErrors.slice(0, 10),
      launch: { exited: launch?.exited ?? false, code: launch?.code ?? null }
    };
    assert(requests.length > 0, '未观测到页面网络请求记录');
    assertEqual(externalRequests.length, 0, '真机验收不应产生外部网络请求');
    assertEqual(runtimeExceptions.length, 0, '真机验收期间不应出现未捕获页面异常');
    assertEqual(diagnosticErrors.length, 0, '真机验收期间不应出现页面诊断错误');
    evidence.ok = !failed;
    process.stdout.write(`\n${evidence.ok ? '通过' : '失败'}：${checks.filter((c) => c.ok).length}/${checks.length} 项检查，${screenshots.length} 张截图\n`);
    process.stdout.write(`证据：${toRepoRelativePosixPath(options.evidencePath)}\n`);
    return evidence.ok ? 0 : 1;
  } catch (error) {
    evidence.error = errorMessage(error);
    evidence.ok = false;
    process.stderr.write(`\n[verify] 验收失败：${errorMessage(error)}\n`);
    if (launch?.outputTail) {
      process.stderr.write(`--- Electron 输出末尾 ---\n${launch.outputTail}\n`);
    }
    return 1;
  } finally {
    await writeFile(options.evidencePath, `${JSON.stringify(evidence, null, 2)}\n`, 'utf8').catch(() => {});
    await closeSession(state);
    if (tempRoot && !options.keepData) {
      await rm(tempRoot, { recursive: true, force: true }).catch(() => {});
    }
  }
}

if (isMainModule(import.meta.url)) {
  process.exitCode = await main();
}
