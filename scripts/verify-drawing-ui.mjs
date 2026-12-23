#!/usr/bin/env node
// Ticket 16 真机验收：对话内 Mermaid / SVG / 函数图 / 几何图渲染、保存为产物、
// 产物面板重新打开渲染、Electron 重启后产物持久化与离线（无外部请求）验证。
//
// 用法：
//   node scripts/verify-drawing-ui.mjs [--skip-build] [--keep-data] [--json]
//                                      [--out-dir docs/ui/screenshots]
//                                      [--width 1512] [--height 982]
//                                      [--timeout 60000] [--help|-h]

import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  assert,
  captureScreenshot,
  errorMessage,
  evaluate,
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
  spawnElectronInstance,
  waitForCondition,
  waitForPageReady
} from './lib/digest-verify/runtime.mjs';
import { navigateToWorkspace, reloadPage } from './lib/chat-markdown-verify/browser.mjs';
import {
  createMonitor,
  isExternalUrl,
  sha256Hex,
  toRepoRelativePosixPath,
  uniqueSorted
} from './lib/chat-markdown-verify/helpers.mjs';

const WORKSPACE_HASH = '#/workspace';
const THREAD_ID = 'thread-drawing-16';
const FIXTURE_TIME = '2026-12-23T08:00:00.000Z';

function parseArgs(argv) {
  const options = {
    skipBuild: false,
    keepData: false,
    json: false,
    outDir: 'docs/ui/screenshots',
    width: 1512,
    height: 982,
    timeoutMs: 60000,
    help: false
  };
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

function helpText() {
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

const DRAWINGS_READY_EXPRESSION = `(() => {
  const mermaid = document.querySelector('[data-drawing-view="mermaid"] img.drawing-mermaid-image');
  const svg = document.querySelector('[data-drawing-view="svg"] img.drawing-svg-image');
  const fn = document.querySelector('[data-drawing-view="function"] svg');
  const geometry = document.querySelector('[data-drawing-view="geometry"] svg');
  const errors = document.querySelectorAll('.drawing-error');
  const loading = document.querySelectorAll('.drawing-loading');
  return Boolean(
    mermaid && mermaid.complete && mermaid.naturalWidth > 0 &&
    svg && svg.complete && svg.naturalWidth > 0 &&
    fn && fn.querySelector('path, polyline, line, circle') &&
    geometry && geometry.querySelector('path, polyline, line, circle, polygon') &&
    errors.length === 0 && loading.length === 0
  );
})()`;

const PANEL_READY_EXPRESSION = `(() => {
  const dialog = document.querySelector('.artifact-dialog[role="dialog"]');
  if (!dialog) return false;
  const items = dialog.querySelectorAll('.artifact-list-item');
  return items.length >= 4;
})()`;

async function readFixtureSource(root, fileName) {
  return (await readFile(path.join(root, 'tests', 'fixtures', 'drawings', fileName), 'utf8')).trim();
}

function buildDrawingMessage(fixtures) {
  return [
    '## 对话绘图样例',
    '以下四类图形均在对话内由本地依赖离线渲染。',
    '```mermaid',
    fixtures.mermaid,
    '```',
    '```svg',
    fixtures.svg,
    '```',
    '```function',
    fixtures.functionJson,
    '```',
    '```geometry',
    fixtures.geometryJson,
    '```'
  ].join('\n');
}

async function main() {
  const log = createLogger();
  let options;
  try {
    options = parseArgs(process.argv.slice(2));
  } catch (error) {
    process.stderr.write(`参数错误：${errorMessage(error)}\n\n${helpText()}\n`);
    process.exitCode = 2;
    return;
  }
  if (options.help) {
    process.stdout.write(`${helpText()}\n`);
    return;
  }

  const root = resolveRootFromMetaUrl(import.meta.url);
  const outDir = path.resolve(root, options.outDir);
  const evidencePath = path.join(root, 'docs', 'ui', 'drawing-evidence.json');
  const evidence = {
    ok: false,
    ticket: '16-drawing-and-artifacts',
    generatedAt: new Date().toISOString(),
    viewport: { width: options.width, height: options.height, devicePixelRatio: 1 },
    checks: [],
    screenshots: [],
    fixtures: { threadId: THREAD_ID, workspaceId: null, kinds: [] },
    artifacts: { savedByUi: [], afterRestart: [] },
    network: { requests: [], externalRequests: [] },
    console: { exceptions: [], consoleErrors: [], logErrors: [] }
  };
  const checks = evidence.checks;
  const states = [];
  let tempRoot = null;
  let dataRoot = null;
  let profileDir = null;

  const check = async (name, fn) => {
    try {
      const detail = await fn();
      checks.push({ name, ok: true, ...(detail ? { detail } : {}) });
      log(`[verify] ✓ ${name}`);
      return detail;
    } catch (error) {
      checks.push({ name, ok: false, error: errorMessage(error) });
      log(`[verify] ✗ ${name}：${errorMessage(error)}`);
      throw error;
    }
  };

  const launch = async (label, monitor) => {
    const state = {
      child: null,
      client: null,
      tempRoot: null,
      dataRoot: null,
      profileDir: null,
      cleanupPromise: null
    };
    states.push(state);
    const launchResult = await spawnElectronInstance({
      root,
      dataRoot,
      profileDir,
      log,
      state
    });
    const assertAlive = createAliveChecker({
      launchState: launchResult.launchState,
      getClient: () => state.client
    });
    const { client } = await connectPageSession({
      port: launchResult.port,
      timeoutMs: options.timeoutMs,
      assertAlive,
      state,
      monitor,
      log
    });
    await waitForPageReady(client, { timeoutMs: options.timeoutMs, beforePoll: assertAlive });
    const viewport = await applyViewport(client, {
      width: options.width,
      height: options.height,
      timeoutMs: options.timeoutMs
    });
    evidence.viewport.devicePixelRatio =
      Math.round((Number(viewport?.devicePixelRatio) || 1) * 100) / 100;
    log(`[verify] ${label} 启动完成`);
    return { state, client, assertAlive };
  };

  const close = async (session, { keepData = false } = {}) => {
    if (!session) return;
    // 共享 tempRoot 统一在 finally 清理，单个 Electron 实例退出只关闭进程。
    session.state.tempRoot = null;
    const cleanupErrors = await cleanupRuntime(session.state, { log });
    if (Array.isArray(cleanupErrors) && cleanupErrors.length > 0) {
      throw new Error(`Electron 清理异常：${JSON.stringify(cleanupErrors)}`);
    }
    await sleep(350);
  };

  const capture = async (client, fileName, meta = {}) => {
    await mkdir(outDir, { recursive: true });
    const filePath = path.join(outDir, fileName);
    const shot = await captureScreenshot(client, {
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
    assert(buffer.length > 0 && buffer.length === shot.bytes, '截图字节数异常');
    const summary = {
      ...meta,
      path: toRepoRelativePosixPath(root, filePath),
      width: dims.width,
      height: dims.height,
      bytes: buffer.length,
      sha256: sha256Hex(buffer)
    };
    evidence.screenshots.push(summary);
    return summary;
  };

  const waitDrawings = async (client, assertAlive, description) => {
    await waitForCondition(client, DRAWINGS_READY_EXPRESSION, {
      timeoutMs: options.timeoutMs,
      description,
      beforePoll: assertAlive
    });
  };

  const openWorkspace = async (client, assertAlive) => {
    await evaluate(
      client,
      `(() => {
        if (window.location.hash !== ${JSON.stringify(WORKSPACE_HASH)}) {
          window.location.hash = ${JSON.stringify(WORKSPACE_HASH)};
        }
        window.dispatchEvent(new HashChangeEvent('hashchange'));
        return window.location.hash;
      })()`,
      { awaitPromise: false, returnByValue: true, timeoutMs: options.timeoutMs }
    );
    await waitDrawings(client, assertAlive, '对话内四类绘图渲染完成');
  };

  const readArtifacts = async (client) =>
    evaluate(
      client,
      `window.workbench.listArtifacts({ mode: 'exam', workspaceId: ${JSON.stringify(evidence.fixtures.workspaceId)} })`,
      { awaitPromise: true, returnByValue: true, timeoutMs: options.timeoutMs }
    );

  const describeDrawings = async (client) =>
    evaluate(
      client,
      `(() => {
        const collect = (view) => {
          const node = document.querySelector('[data-drawing-view="' + view + '"]');
          if (!node) return null;
          const img = node.querySelector('img');
          const svg = node.querySelector('svg');
          const rect = node.getBoundingClientRect();
          return {
            present: true,
            width: Math.round(rect.width),
            height: Math.round(rect.height),
            dataUrl: Boolean(img && /^data:image\\/svg\\+xml/.test(img.getAttribute('src') || '')),
            imageComplete: Boolean(img && img.complete && img.naturalWidth > 0),
            imageNaturalWidth: img ? img.naturalWidth : 0,
            svgShapes: svg ? svg.querySelectorAll('path, polyline, line, circle, polygon, rect, text').length : 0
          };
        };
        const views = ['mermaid', 'svg', 'function', 'geometry'];
        return {
          views: views.map((view) => ({ kind: view, ...collect(view) })),
          saveButtons: [...document.querySelectorAll('button')].filter((button) =>
            (button.textContent || '').includes('保存为产物')
          ).length,
          drawingErrors: document.querySelectorAll('.drawing-error').length,
          loading: document.querySelectorAll('.drawing-loading').length,
          panelOpen: Boolean(document.querySelector('.artifact-dialog[role="dialog"]')),
          imageSources: [...document.images]
            .map((img) => img.getAttribute('src') || '')
            .filter((src) => src.length > 0 && !src.startsWith('data:'))
        };
      })()`,
      { awaitPromise: false, returnByValue: true, timeoutMs: options.timeoutMs }
    );

  try {
    // 1. 构建
    await check('构建主进程与渲染层并校验产物', async () => {
      if (!options.skipBuild) await runBuild(root, { log });
      await verifyBuildOutputs(root);
    });

    // 2. 隔离环境 + 首次启动解析工作区
    await check('准备隔离数据目录，首次启动 Electron 并解析备考工作区', async () => {
      tempRoot = await mkdtemp(path.join(os.tmpdir(), 'study-workbench-16-drawing-'));
      dataRoot = path.join(tempRoot, 'data');
      profileDir = path.join(tempRoot, 'profile');
      await mkdir(dataRoot, { recursive: true });
      await mkdir(profileDir, { recursive: true });
      const monitor = createMonitor();
      const session = await launch('首次启动', monitor);
      const snapshot = await evaluate(session.client, 'window.workbench.getSnapshot()', {
        awaitPromise: true,
        returnByValue: true,
        timeoutMs: options.timeoutMs
      });
      const workspaces = Array.isArray(snapshot?.workspaces) ? snapshot.workspaces : [];
      const exam = workspaces.find((workspace) => workspace?.mode === 'exam');
      assert(exam && typeof exam.id === 'string' && exam.id.length > 0, '未找到备考工作区');
      evidence.fixtures.workspaceId = exam.id;
      await close(session);
      return { workspaceId: exam.id, workspaceName: exam.name ?? null };
    });

    // 3. 写入绘图对话夹具
    await check('写入包含 Mermaid / SVG / 函数图 / 几何图的 threads.json 夹具', async () => {
      const fixtures = {
        mermaid: await readFixtureSource(root, 'mermaid.mmd'),
        svg: await readFixtureSource(root, 'sample.svg'),
        functionJson: await readFixtureSource(root, 'function.json'),
        geometryJson: await readFixtureSource(root, 'geometry.json')
      };
      evidence.fixtures.files = ['mermaid.mmd', 'sample.svg', 'function.json', 'geometry.json'];
      const message = buildDrawingMessage(fixtures);
      const threadsPath = path.join(
        dataRoot,
        'workspaces',
        'exam',
        evidence.fixtures.workspaceId,
        'threads',
        'threads.json'
      );
      await mkdir(path.dirname(threadsPath), { recursive: true });
      await writeFile(
        threadsPath,
        `${JSON.stringify(
          {
            activeThreadId: THREAD_ID,
            threads: [
              {
                id: THREAD_ID,
                title: '四类绘图样例',
                createdAt: FIXTURE_TIME,
                updatedAt: FIXTURE_TIME,
                messages: [
                  {
                    id: 'msg-user-16',
                    role: 'user',
                    content: '请展示 Mermaid、SVG、函数图和几何图。',
                    status: 'complete',
                    createdAt: FIXTURE_TIME
                  },
                  {
                    id: 'msg-assistant-16',
                    role: 'assistant',
                    content: message,
                    status: 'complete',
                    createdAt: FIXTURE_TIME
                  }
                ]
              }
            ]
          },
          null,
          2
        )}\n`,
        'utf8'
      );
      return { threadsPath: toRepoRelativePosixPath(root, threadsPath) };
    });

    // 4. 第二次启动：离屏渲染证据 + 暗/亮主题截图
    const monitor2 = createMonitor();
    let session2 = null;
    let panelOpenForSave = false;
    await check('二次启动 Electron 并等待四类绘图在对话内完成渲染', async () => {
      session2 = await launch('绘图渲染启动', monitor2);
      await navigateToWorkspace(session2.client, options.timeoutMs);
      await openWorkspace(session2.client, session2.assertAlive);
      const info = await describeDrawings(session2.client);
      evidence.drawingDom = { chat: info };
      const kinds = info.views.map((view) => view.kind);
      evidence.fixtures.kinds = kinds;
      for (const view of info.views) {
        assert(view?.present, `缺少 ${view.kind} 绘图视图`);
        if (view.kind === 'mermaid' || view.kind === 'svg') {
          assert(view.dataUrl && view.imageComplete, `${view.kind} 未渲染为本地 data URL 图像`);
        } else {
          assert(view.svgShapes > 0, `${view.kind} 未生成 SVG 图形`);
        }
      }
      assert(info.saveButtons >= 4, `保存为产物按钮数量不足：${info.saveButtons}`);
      assert(info.drawingErrors === 0, `存在绘图错误：${info.drawingErrors}`);
      assert(info.imageSources.length === 0, `存在非 data URL 图像：${info.imageSources.join(', ')}`);
      return { kinds, views: info.views, saveButtons: info.saveButtons };
    });

    for (const theme of ['dark', 'light']) {
      await check(`切换 ${theme} 主题并截取对话绘图 ${options.width}x${options.height} 截图`, async () => {
        assert(session2, '绘图渲染实例不存在');
        const snapshot = await evaluate(
          session2.client,
          `window.workbench.setTheme({ theme: ${JSON.stringify(theme)} })`,
          { awaitPromise: true, returnByValue: true, timeoutMs: options.timeoutMs }
        );
        assert(snapshot?.settings?.theme === theme, `setTheme 未生效：${theme}`);
        await reloadPage(session2.client, { timeoutMs: options.timeoutMs });
        await waitForPageReady(session2.client, {
          timeoutMs: options.timeoutMs,
          beforePoll: session2.assertAlive
        });
        await applyViewport(session2.client, {
          width: options.width,
          height: options.height,
          timeoutMs: options.timeoutMs
        });
        await openWorkspace(session2.client, session2.assertAlive);
        await waitForCondition(
          session2.client,
          `document.documentElement.dataset.theme === ${JSON.stringify(theme)}`,
          {
            timeoutMs: options.timeoutMs,
            description: `dataset.theme=${theme}`,
            beforePoll: session2.assertAlive
          }
        );
        await evaluate(
          session2.client,
          `(() => {
            const el = document.querySelector('.chat-messages');
            if (el) el.scrollTop = 0;
            return true;
          })()`,
          { awaitPromise: false, returnByValue: true, timeoutMs: options.timeoutMs }
        );
        await evaluate(
          session2.client,
          'new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))',
          { awaitPromise: true, returnByValue: true, timeoutMs: options.timeoutMs }
        );
        await sleep(250);
        const dom = await describeDrawings(session2.client);
        evidence.drawingDom[theme] = dom;
        assert(
          dom.views.every((view) => view && view.present),
          `${theme} 主题下四类绘图未同时渲染`
        );
        return capture(session2.client, `drawing-${theme}-${options.width}x${options.height}.png`, {
          theme,
          kind: 'chat-drawings'
        });
      });
    }

    // 5. 点击每个绘图的「保存为产物」，验证真实 IPC 写入
    await check('通过对话绘图按钮将四类绘图保存为工作区产物文件', async () => {
      assert(session2, '绘图渲染实例不存在');
      await evaluate(
        session2.client,
        `window.workbench.setTheme({ theme: 'dark' })`,
        { awaitPromise: true, returnByValue: true, timeoutMs: options.timeoutMs }
      );
      await reloadPage(session2.client, { timeoutMs: options.timeoutMs });
      await waitForPageReady(session2.client, {
        timeoutMs: options.timeoutMs,
        beforePoll: session2.assertAlive
      });
      await applyViewport(session2.client, {
        width: options.width,
        height: options.height,
        timeoutMs: options.timeoutMs
      });
      await openWorkspace(session2.client, session2.assertAlive);
      await waitForCondition(
        session2.client,
        `document.documentElement.dataset.theme === 'dark'`,
        {
          timeoutMs: options.timeoutMs,
          description: '保存前主题为 dark',
          beforePoll: session2.assertAlive
        }
      );
      const totalButtons = await evaluate(
        session2.client,
        `[...document.querySelectorAll('button')].filter((b) => (b.textContent || '').includes('保存为产物')).length`,
        { awaitPromise: false, returnByValue: true, timeoutMs: options.timeoutMs }
      );
      assert(totalButtons >= 4, `保存按钮数量不足：${totalButtons}`);
      for (let index = 0; index < 4; index += 1) {
        const clicked = await evaluate(
          session2.client,
          `(() => {
            const btn = [...document.querySelectorAll('button')].filter((b) =>
              (b.textContent || '').includes('保存为产物')
            )[${index}];
            if (!btn) return false;
            btn.click();
            return true;
          })()`,
          { awaitPromise: false, returnByValue: true, timeoutMs: options.timeoutMs }
        );
        assert(clicked, `第 ${index + 1} 个保存按钮不存在`);
        await waitForCondition(
          session2.client,
          `(async () => {
            const snap = await window.workbench.listArtifacts({
              mode: 'exam',
              workspaceId: ${JSON.stringify(evidence.fixtures.workspaceId)}
            });
            return snap.artifacts.length >= ${index + 1};
          })()`,
          {
            timeoutMs: options.timeoutMs,
            description: `第 ${index + 1} 个绘图保存为产物`,
            beforePoll: session2.assertAlive
          }
        );
      }
      const snapshot = await readArtifacts(session2.client);
      evidence.artifacts.savedByUi = snapshot.artifacts;
      const kinds = snapshot.artifacts.map((artifact) => artifact.kind).sort();
      assert(
        JSON.stringify(kinds) === JSON.stringify(['function', 'geometry', 'mermaid', 'svg']),
        `保存后的产物类型不符：${kinds.join(', ')}`
      );
      return { artifacts: snapshot.artifacts.map((a) => a.fileName) };
    });

    // 6. 打开产物面板，重新读取并渲染函数图产物
    await check('打开产物文件面板并从磁盘重新读取渲染函数图产物', async () => {
      assert(session2, '绘图渲染实例不存在');
      await evaluate(
        session2.client,
        `(() => {
          const btn = [...document.querySelectorAll('button')].find((b) =>
            (b.getAttribute('aria-label') || '') === '查看产物文件' ||
            (b.textContent || '').trim() === '产物文件'
          );
          if (!btn) return false;
          btn.click();
          return true;
        })()`,
        { awaitPromise: false, returnByValue: true, timeoutMs: options.timeoutMs }
      );
      await waitForCondition(session2.client, PANEL_READY_EXPRESSION, {
        timeoutMs: options.timeoutMs,
        description: '产物文件面板列出 4 个产物',
        beforePoll: session2.assertAlive
      });
      const selected = await evaluate(
        session2.client,
        `(() => {
          const btn = [...document.querySelectorAll('.artifact-list-item')].find((b) =>
            (b.getAttribute('aria-label') || '').includes('函数图')
          );
          if (!btn) return false;
          btn.click();
          return true;
        })()`,
        { awaitPromise: false, returnByValue: true, timeoutMs: options.timeoutMs }
      );
      assert(selected, '产物列表缺少函数图产物');
      await waitForCondition(
        session2.client,
        `(() => {
          const node = document.querySelector('.artifact-preview-content [data-drawing-view="function"] svg');
          return Boolean(node && node.querySelector('path, polyline, line'));
        })()`,
        {
          timeoutMs: options.timeoutMs,
          description: '函数图产物重新渲染完成',
          beforePoll: session2.assertAlive
        }
      );
      const panelDom = await evaluate(
        session2.client,
        `(() => {
          const dialog = document.querySelector('.artifact-dialog[role="dialog"]');
          return {
            open: Boolean(dialog),
            label: dialog?.getAttribute('aria-label') ?? null,
            items: [...dialog.querySelectorAll('.artifact-list-item')].map((item) =>
              item.getAttribute('aria-label')
            ),
            previewView: document.querySelector('.artifact-preview-content [data-drawing-view]')?.getAttribute('data-drawing-view') ?? null
          };
        })()`,
        { awaitPromise: false, returnByValue: true, timeoutMs: options.timeoutMs }
      );
      evidence.artifactPanel = panelDom;
      assert(panelDom.open && panelDom.label === '产物文件', '产物面板未打开');
      await sleep(250);
      return capture(
        session2.client,
        `drawing-artifacts-panel-dark-${options.width}x${options.height}.png`,
        { theme: 'dark', kind: 'artifact-panel', preview: panelDom.previewView }
      );
    });

    await check('联网边界：渲染与产物预览期间无外部网络请求', async () => {
      evidence.network.requests = uniqueSorted(monitor2.requests);
      evidence.network.externalRequests = uniqueSorted(monitor2.externalRequests);
      evidence.network.requestCount = monitor2.requests.length;
      evidence.console = {
        exceptions: monitor2.exceptions.slice(0, 20),
        consoleErrors: monitor2.consoleErrors.slice(0, 20),
        logErrors: monitor2.logErrors.slice(0, 20)
      };
      const externalPerf = await evaluate(
        session2.client,
        `performance.getEntriesByType('resource').map((e) => e.name).filter((name) => /^(https?|wss?):/i.test(name))`,
        { awaitPromise: false, returnByValue: true, timeoutMs: options.timeoutMs }
      );
      evidence.network.externalResources = uniqueSorted(
        (Array.isArray(externalPerf) ? externalPerf : []).filter(isExternalUrl)
      );
      assert(monitor2.requests.length > 0, '未观测到任何资源请求');
      assert(evidence.network.externalRequests.length === 0, '渲染期间出现外部网络请求');
      assert(evidence.network.externalResources.length === 0, '运行时资源包含外部 URL');
      assert(monitor2.exceptions.length === 0, `渲染期间有异常：${monitor2.exceptions.join(' | ')}`);
      return {
        requestCount: monitor2.requests.length,
        externalRequests: 0,
        externalResources: 0
      };
    });

    // 7. 关闭后三次启动，验证重启持久化与重新打开渲染
    await check('关闭 Electron 后复用同一数据目录重启', async () => {
      assert(session2, '绘图渲染实例不存在');
      await close(session2, { keepData: true });
      session2 = null;
    });

    const monitor3 = createMonitor();
    let session3 = null;
    await check('重启后产物仍存在且可重新打开渲染（暗色截图）', async () => {
      session3 = await launch('重启验证启动', monitor3);
      await navigateToWorkspace(session3.client, options.timeoutMs);
      await openWorkspace(session3.client, session3.assertAlive);
      const snapshot = await readArtifacts(session3.client);
      evidence.artifacts.afterRestart = snapshot.artifacts;
      assert(snapshot.artifacts.length === 4, `重启后产物数量不符：${snapshot.artifacts.length}`);
      await evaluate(
        session3.client,
        `window.workbench.setTheme({ theme: 'dark' })`,
        { awaitPromise: true, returnByValue: true, timeoutMs: options.timeoutMs }
      );
      await evaluate(
        session3.client,
        `(() => {
          const btn = [...document.querySelectorAll('button')].find((b) =>
            (b.getAttribute('aria-label') || '') === '查看产物文件' ||
            (b.textContent || '').trim() === '产物文件'
          );
          if (!btn) return false;
          btn.click();
          return true;
        })()`,
        { awaitPromise: false, returnByValue: true, timeoutMs: options.timeoutMs }
      );
      await waitForCondition(session3.client, PANEL_READY_EXPRESSION, {
        timeoutMs: options.timeoutMs,
        description: '重启后产物面板列出 4 个产物',
        beforePoll: session3.assertAlive
      });
      const selected = await evaluate(
        session3.client,
        `(() => {
          const btn = [...document.querySelectorAll('.artifact-list-item')].find((b) =>
            (b.getAttribute('aria-label') || '').includes('函数图')
          );
          if (!btn) return false;
          btn.click();
          return true;
        })()`,
        { awaitPromise: false, returnByValue: true, timeoutMs: options.timeoutMs }
      );
      assert(selected, '重启后产物列表缺少函数图产物');
      await waitForCondition(
        session3.client,
        `(() => {
          const node = document.querySelector('.artifact-preview-content [data-drawing-view="function"] svg');
          return Boolean(node && node.querySelector('path, polyline, line'));
        })()`,
        {
          timeoutMs: options.timeoutMs,
          description: '重启后函数图产物重新渲染完成',
          beforePoll: session3.assertAlive
        }
      );
      await sleep(300);
      return capture(
        session3.client,
        `drawing-artifact-restart-dark-${options.width}x${options.height}.png`,
        { theme: 'dark', kind: 'artifact-restart', preview: 'function' }
      );
    });

    await check('重启后渲染无外部网络请求', async () => {
      assert(session3, '重启验证实例不存在');
      const externalPerf = await evaluate(
        session3.client,
        `performance.getEntriesByType('resource').map((e) => e.name).filter((name) => /^(https?|wss?):/i.test(name))`,
        { awaitPromise: false, returnByValue: true, timeoutMs: options.timeoutMs }
      );
      assert(monitor3.externalRequests.length === 0, '重启后出现外部网络请求');
      assert(
        (Array.isArray(externalPerf) ? externalPerf : []).every((url) => !isExternalUrl(url)),
        '重启后运行时资源包含外部 URL'
      );
      evidence.restartNetwork = {
        requestCount: monitor3.requests.length,
        externalRequests: 0
      };
      return evidence.restartNetwork;
    });

    await close(session3, { keepData: true });
    session3 = null;
    evidence.ok = checks.every((entry) => entry.ok);
  } catch (error) {
    evidence.error = errorMessage(error);
  } finally {
    for (const state of states) {
      if (state.child && !state.exited) {
        try {
          await cleanupRuntime(state, { log });
        } catch {
          // 清理错误不覆盖主错误
        }
      }
    }
    if (tempRoot && !options.keepData) {
      await removeDirectory(tempRoot).catch(async () => {
        await rm(tempRoot, { recursive: true, force: true }).catch(() => undefined);
      });
    } else if (tempRoot) {
      evidence.tempRoot = tempRoot;
    }
    await mkdir(path.dirname(evidencePath), { recursive: true });
    await writeFile(evidencePath, `${JSON.stringify(evidence, null, 2)}\n`, 'utf8');
    log(`[verify] 证据已写入：${toRepoRelativePosixPath(root, evidencePath)}`);
  }

  if (options.json) {
    process.stdout.write(`${JSON.stringify(evidence, null, 2)}\n`);
  } else {
    const failed = checks.filter((entry) => !entry.ok);
    process.stdout.write(
      `[verify] ${evidence.ok ? '全部通过' : '未通过'}：${checks.length - failed.length}/${checks.length} 项检查通过，截图 ${evidence.screenshots.length} 张\n`
    );
    for (const shot of evidence.screenshots) {
      process.stdout.write(`  - ${shot.path} (${shot.width}x${shot.height}, ${shot.bytes} bytes, sha256=${shot.sha256.slice(0, 12)}…)\n`);
    }
    if (evidence.error) process.stdout.write(`  错误：${evidence.error}\n`);
  }
  process.exitCode = evidence.ok ? 0 : 1;
}

main().catch((error) => {
  process.stderr.write(`验证脚本异常：${errorMessage(error)}\n`);
  process.exitCode = 1;
});
