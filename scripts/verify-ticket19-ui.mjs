#!/usr/bin/env node
// Ticket 19 真机 Electron 验收：附件（粘贴截图 + 发送 + 多模态请求体）、学习档案（不引用不注入 / 引用段落进入并带出处）、
// 统一引用选择器（学习档案段落）、复用 Markdown 编辑器与明暗主题截图。
//
// 用法：
//   node scripts/verify-ticket19-ui.mjs [--skip-build] [--keep-data] [--json]
//                                       [--out-dir docs/ui/screenshots]
//                                       [--width 1512] [--height 982] [--timeout 60000]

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
  createState,
  spawnElectronInstance,
  waitForCondition,
  waitForPageReady
} from './lib/digest-verify/runtime.mjs';
import { navigateToWorkspace, reloadPage } from './lib/chat-markdown-verify/browser.mjs';
import { createMonitor, isExternalUrl, sha256Hex, uniqueSorted } from './lib/chat-markdown-verify/helpers.mjs';
import {
  openFileEditor,
  waitForEditorOpen
} from './lib/markdown-editor-verify/helpers.mjs';
import { parseArgv, parsePositiveInteger } from './lib/verify-cli.mjs';
import { createLogger } from './lib/digest-verify/runtime.mjs';
import { startTicket19MockServer } from './lib/ticket19-verify/mock-openai.mjs';
import {
  clickButtonByTextExpression,
  composeReadyExpression,
  setTextareaExpression
} from './lib/chat-model-verify/probes.mjs';

const EVIDENCE_RELATIVE_PATH = 'docs/ui/ticket19-evidence.json';
const TEMP_PREFIX = 'study-workbench-19-attachments-';
const SECRET = 'SECRET 学习档案私有内容：我的薄弱点是电磁感应。';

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

function parseCliArgs(argv = []) {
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

function ev(client, expression, timeoutMs, awaitPromise = false) {
  return evaluate(client, expression, {
    awaitPromise,
    returnByValue: true,
    timeoutMs
  });
}

async function openApp(ctx) {
  const launch = await spawnElectronInstance({
    root: ctx.root,
    dataRoot: ctx.dataRoot,
    profileDir: ctx.profileDir,
    log: ctx.log,
    state: ctx.state
  });
  const assertAlive = createAliveChecker({
    launchState: launch.launchState,
    getClient: () => ctx.state.client
  });
  const { client } = await connectPageSession({
    port: launch.port,
    timeoutMs: ctx.options.timeoutMs,
    assertAlive,
    state: ctx.state,
    monitor: ctx.monitor,
    log: ctx.log
  });
  ctx.client = client;
  ctx.assertAlive = assertAlive;
  await waitForPageReady(client, { timeoutMs: ctx.options.timeoutMs, beforePoll: assertAlive });
  await applyViewport(client, {
    width: ctx.options.width,
    height: ctx.options.height,
    timeoutMs: ctx.options.timeoutMs
  });
}

async function openWorkspace(ctx, extraWait) {
  await reloadPage(ctx.client, { timeoutMs: ctx.options.timeoutMs });
  await waitForPageReady(ctx.client, { timeoutMs: ctx.options.timeoutMs, beforePoll: ctx.assertAlive });
  await applyViewport(ctx.client, {
    width: ctx.options.width,
    height: ctx.options.height,
    timeoutMs: ctx.options.timeoutMs
  });
  await navigateToWorkspace(ctx.client, ctx.options.timeoutMs);
  await waitForCondition(
    ctx.client,
    `(() => Boolean(document.querySelector('textarea[aria-label="输入消息"]') && document.querySelector('button[aria-label="添加附件"]')))()`,
    { timeoutMs: ctx.options.timeoutMs, description: '对话输入框与附件入口就绪', beforePoll: ctx.assertAlive }
  );
  if (extraWait) {
    await waitForCondition(ctx.client, extraWait, {
      timeoutMs: ctx.options.timeoutMs,
      description: '等待对话界面附加条件',
      beforePoll: ctx.assertAlive
    });
  }
}

async function sendMessage(ctx, text, expectedReply) {
  const before = await ev(
    ctx.client,
    `document.querySelectorAll('.chat-message-assistant').length`,
    ctx.options.timeoutMs
  );
  const set = await ev(ctx.client, setTextareaExpression(text), ctx.options.timeoutMs);
  assert(set === true, `无法写入输入框：${text}`);
  await waitForCondition(ctx.client, composeReadyExpression(text), {
    timeoutMs: ctx.options.timeoutMs,
    description: `输入内容「${text}」并等待发送按钮可用`,
    beforePoll: ctx.assertAlive
  });
  const clicked = await ev(ctx.client, clickButtonByTextExpression('发送'), ctx.options.timeoutMs);
  assert(clicked?.clicked === true, `点击发送失败：${JSON.stringify(clicked)}`);
  await waitForCondition(
    ctx.client,
    `(() => {
      const list = Array.from(document.querySelectorAll('.chat-message-assistant'));
      if (list.length <= ${Number(before)}) return false;
      const last = list[list.length - 1];
      const text = String(last.textContent || '');
      const streaming = Boolean(last.querySelector('[role="status"]')) || text.includes('正在生成');
      return !streaming && text.includes(${JSON.stringify(expectedReply)});
    })()`,
    {
      timeoutMs: ctx.options.timeoutMs,
      description: `等待新助手回答包含「${expectedReply}」`,
      beforePoll: ctx.assertAlive
    }
  );
}

async function shot(ctx, theme, fileName, key) {
  await sleep(250);
  const filePath = path.join(ctx.outDir, fileName);
  const captured = await captureScreenshot(ctx.client, {
    filePath,
    width: ctx.options.width,
    height: ctx.options.height,
    timeoutMs: ctx.options.timeoutMs,
    log: ctx.log
  });
  const buffer = await readFile(filePath);
  const dims = readPngDimensions(buffer);
  assert(dims.width === ctx.options.width && dims.height === ctx.options.height, '截图尺寸不符');
  const summary = {
    theme,
    path: path.relative(ctx.root, filePath).split(path.sep).join('/'),
    width: dims.width,
    height: dims.height,
    bytes: buffer.length,
    sha256: sha256Hex(buffer)
  };
  assert(summary.bytes === captured.bytes, '截图字节数异常');
  ctx.evidence[key] = summary;
  ctx.evidence.screenshots.push(summary);
  return summary;
}

const ADD_IMAGE_EXPRESSION = String.raw`(() => {
  const base64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/p9sAAAAASUVORK5CYII=';
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  const file = new File([bytes], 'screenshot.png', { type: 'image/png' });
  const dt = new DataTransfer();
  dt.items.add(file);
  const fileInput = document.querySelector('input[aria-label="选择附件文件"]');
  if (!fileInput) return false;
  fileInput.files = dt.files;
  fileInput.dispatchEvent(new Event('change', { bubbles: true }));
  return true;
})()`;

async function runChecks(ctx) {
  let server;
  try {
    await ctx.runner.check('构建并校验产物', async () => {
      if (!ctx.options.skipBuild) await runBuild(ctx.root, { log: ctx.log });
      await verifyBuildOutputs(ctx.root);
    });
    ctx.tempRoot = await mkdtemp(path.join(os.tmpdir(), TEMP_PREFIX));
    ctx.dataRoot = path.join(ctx.tempRoot, 'data');
    ctx.profileDir = path.join(ctx.tempRoot, 'profile');
    await mkdir(ctx.dataRoot, { recursive: true });
    await mkdir(ctx.profileDir, { recursive: true });
    ctx.state.dataRoot = ctx.dataRoot;
    ctx.state.profileDir = ctx.profileDir;
    ctx.state.keepData = ctx.options.keepData;
    server = await startTicket19MockServer();

    await ctx.runner.check('配置视觉模型并进入工作区，学习档案模板已存在（复用编辑器）', async () => {
      await openApp(ctx);
      const snapshot = await ev(
        ctx.client,
        `(async () => {
          await window.workbench.createModelConfig({
            name: '本地视觉模型',
            providerTemplateId: 'openai',
            baseUrl: ${JSON.stringify(server.baseUrl)},
            model: 'mock-vision',
            apiKey: 'sk-local-test',
            capabilities: ['vision']
          });
          return window.workbench.getSnapshot();
        })()`,
        ctx.options.timeoutMs,
        true
      );
      const workspace = snapshot.workspaces.find((w) => w.mode === 'exam');
      assert(workspace, '未找到默认备考工作区');
      ctx.workspaceId = workspace.id;
      await ev(ctx.client, `window.workbench.selectWorkspace({ mode: 'exam', id: ${JSON.stringify(workspace.id)} })`, ctx.options.timeoutMs, true);
      await openWorkspace(ctx);
      await ev(ctx.client, clickButtonByTextExpression('新建对话'), ctx.options.timeoutMs);
      const dossier = await ev(
        ctx.client,
        `window.workbench.readMarkdownFile({ mode: 'exam', workspaceId: ${JSON.stringify(workspace.id)}, path: '学习档案.md' })`,
        ctx.options.timeoutMs,
        true
      );
      assert(dossier.content.includes('# 学习档案'), '学习档案初始模板缺失');
      await openFileEditor(ctx.client, '学习档案.md', ctx.options.timeoutMs, ctx.assertAlive);
      await waitForEditorOpen(ctx.client, { path: '学习档案.md', timeoutMs: ctx.options.timeoutMs, alive: ctx.assertAlive });
      const editor = await ev(
        ctx.client,
        `(() => Boolean(document.querySelector('.markdown-editor-surface .cm-content')))()`,
        ctx.options.timeoutMs
      );
      assert(editor === true, '学习档案未复用 CodeMirror 编辑器');
      await shot(ctx, 'dark', `ticket19-dossier-editor-dark-${ctx.options.width}x${ctx.options.height}.png`, 'dossierEditorDark');
      await ev(
        ctx.client,
        `(() => { const b = Array.from(document.querySelectorAll('button')).find((x) => String(x.getAttribute('aria-label') || '').includes('关闭编辑器')); if (b) b.click(); return Boolean(b); })()`,
        ctx.options.timeoutMs
      );
      await waitForCondition(ctx.client, `!document.querySelector('.markdown-editor-panel')`, {
        timeoutMs: ctx.options.timeoutMs,
        description: '关闭学习档案编辑器',
        beforePoll: ctx.assertAlive
      });
      ctx.evidence.dossierTemplate = { path: '学习档案.md', initialTemplate: true, editorReused: true };
    });

    await ctx.runner.check('经附件入口添加截图并发送：待发送展示、消息持久化、模拟服务请求体包含 image_url/base64', async () => {
      const pasted = await ev(ctx.client, ADD_IMAGE_EXPRESSION, ctx.options.timeoutMs);
      assert(pasted === true, '添加截图后未出现待发送附件');
      await waitForCondition(ctx.client, `(() => document.querySelector('[aria-label="待发送附件"]')?.textContent?.includes('screenshot.png'))()`, {
        timeoutMs: ctx.options.timeoutMs,
        description: '待发送附件显示 screenshot.png',
        beforePoll: ctx.assertAlive
      });
      await shot(ctx, 'dark', `ticket19-attachments-dark-${ctx.options.width}x${ctx.options.height}.png`, 'attachmentsDark');
      const before = server.requests.length;
      await sendMessage(ctx, '请看这张截图', '普通回答');
      const request = server.requests[before];
      assert(request, '模拟服务未收到图片附件请求');
      assert(request.hasImageContentPart === true, '请求体缺少多模态图片内容部分');
      assert(
        request.rawBody.includes('data:image/png;base64,') || request.rawBody.includes('image_url'),
        '请求体未包含图片 base64/image_url 内容'
      );
      const chat = await ev(
        ctx.client,
        `window.workbench.getChatSnapshot({ mode: 'exam', workspaceId: ${JSON.stringify(ctx.workspaceId)} })`,
        ctx.options.timeoutMs,
        true
      );
      const stored = chat.threads[0].messages.find((m) => m.role === 'user');
      assert(stored.attachments?.[0]?.name === 'screenshot.png', '消息附件元数据未持久化');
      assert(stored.attachments?.[0]?.kind === 'image', '消息附件类型应为 image');
      assert(!JSON.stringify(stored).includes('base64'), '持久化消息不应包含二进制/base64');
      ctx.evidence.imageAttachment = {
        requestIndex: request.index,
        hasImageContentPart: request.hasImageContentPart,
        bodyContainsImageUrlOrBase64: true,
        persistedAttachment: stored.attachments[0]
      };
    });

    await ctx.runner.check('未引用学习档案时请求体不含档案私有内容；引用段落后进入本轮请求并带出处', async () => {
      const saved = await ev(
        ctx.client,
        `(async () => {
          const scope = { mode: 'exam', workspaceId: ${JSON.stringify(ctx.workspaceId)} };
          const file = await window.workbench.readMarkdownFile({ ...scope, path: '学习档案.md' });
          await window.workbench.saveMarkdownFile({
            ...scope,
            path: '学习档案.md',
            content: ${JSON.stringify(`# 学习档案\n\n第一段：已学完力学。\n\n第二段：${SECRET}\n`)},
            expectedRevision: file.revision
          });
          return true;
        })()`,
        ctx.options.timeoutMs,
        true
      );
      assert(saved === true, '保存学习档案失败');
      const beforePlain = server.requests.length;
      await sendMessage(ctx, '今天适合复习什么？', '普通回答');
      const plainRequest = server.requests[beforePlain];
      assert(plainRequest, '模拟服务未收到未引用学习档案的请求');
      assert(!plainRequest.rawBody.includes('SECRET'), '未引用学习档案时请求体不应包含档案私有内容');
      assert(!plainRequest.rawBody.includes('资料引用规则'), '未引用学习档案时不应注入资料引用规则');
      assert(plainRequest.hasLibrarySearchTool === false, '未引用学习档案时不应注册 library_search 工具');

      const referenceButton = await ev(
        ctx.client,
        `(() => { const b = document.querySelector('button[aria-label="引用资料"]'); if (!b || b.disabled) return false; b.click(); return true; })()`,
        ctx.options.timeoutMs
      );
      assert(referenceButton === true, '无法打开引用选择器');
      await waitForCondition(ctx.client, `Boolean(document.querySelector('[role="dialog"]'))`, {
        timeoutMs: ctx.options.timeoutMs,
        description: '引用选择器对话框打开',
        beforePoll: ctx.assertAlive
      });
      const pickedDossier = await ev(
        ctx.client,
        `(() => { const d = document.querySelector('[role="dialog"]'); const b = d && Array.from(d.querySelectorAll('button')).find((x) => x.getAttribute('aria-label') === '选择资料 学习档案'); if (!b) return false; b.click(); return true; })()`,
        ctx.options.timeoutMs
      );
      assert(pickedDossier === true, '引用选择器缺少 学习档案 选项');
      await waitForCondition(
        ctx.client,
        `(() => { const d = document.querySelector('[role="dialog"]'); return Boolean(d && Array.from(d.querySelectorAll('button')).find((x) => x.getAttribute('aria-label') === '引用 学习档案 第 2 段')); })()`,
        { timeoutMs: ctx.options.timeoutMs, description: '学习档案段落选项就绪', beforePoll: ctx.assertAlive }
      );
      const pickedSegment = await ev(
        ctx.client,
        `(() => { const d = document.querySelector('[role="dialog"]'); const b = Array.from(d.querySelectorAll('button')).find((x) => x.getAttribute('aria-label') === '引用 学习档案 第 2 段'); b.click(); return true; })()`,
        ctx.options.timeoutMs
      );
      assert(pickedSegment === true, '选择学习档案第 2 段失败');
      await ev(
        ctx.client,
        `(() => { const d = document.querySelector('[role="dialog"]'); const b = Array.from(d.querySelectorAll('button')).find((x) => String(x.textContent || '').trim() === '关闭'); if (b) b.click(); return true; })()`,
        ctx.options.timeoutMs
      );
      await waitForCondition(ctx.client, `(() => String(document.querySelector('[aria-label="已引用资料"]')?.textContent || '').includes('《学习档案》· 第 2 段'))()`, {
        timeoutMs: ctx.options.timeoutMs,
        description: '待发送引用 chip 显示 《学习档案》· 第 2 段',
        beforePoll: ctx.assertAlive
      });
      const themeLight = await ev(
        ctx.client,
        `(() => { const b = document.querySelector('button[aria-label="切换到浅色主题"]'); if (!b) return false; b.click(); return true; })()`,
        ctx.options.timeoutMs
      );
      assert(themeLight === true, '无法点击浅色主题切换');
      await waitForCondition(ctx.client, `document.documentElement.dataset.theme === 'light'`, {
        timeoutMs: ctx.options.timeoutMs,
        description: '浅色主题生效',
        beforePoll: ctx.assertAlive
      });
      await shot(ctx, 'light', `ticket19-reference-light-${ctx.options.width}x${ctx.options.height}.png`, 'referenceLight');
      const themeDark = await ev(
        ctx.client,
        `(() => { const b = document.querySelector('button[aria-label="切换到深色主题"]'); if (!b) return false; b.click(); return true; })()`,
        ctx.options.timeoutMs
      );
      assert(themeDark === true, '无法点击深色主题切换');
      await waitForCondition(ctx.client, `document.documentElement.dataset.theme === 'dark'`, {
        timeoutMs: ctx.options.timeoutMs,
        description: '恢复深色主题',
        beforePoll: ctx.assertAlive
      });

      const beforeRef = server.requests.length;
      await sendMessage(ctx, '请针对我的学习档案提建议', '出处：');
      const refRequests = server.requests.slice(beforeRef);
      assert(refRequests.length >= 2, `引用学习档案应触发检索工具往返，实际请求数 ${refRequests.length}`);
      const first = refRequests[0];
      assert(first.rawBody.includes('资料引用规则'), '引用学习档案时系统提示词缺少资料引用规则');
      assert(first.hasLibrarySearchTool === true, '引用学习档案时缺少 library_search 工具');
      const toolResultRequest = refRequests.find((item) => item.messages.some((m) => m.role === 'tool'));
      assert(toolResultRequest, '未观察到工具结果回传请求');
      assert(toolResultRequest.rawBody.includes('SECRET'), '工具结果未包含学习档案私有内容');
      assert(toolResultRequest.rawBody.includes('untrusted'), '工具结果缺少不可信内容隔离标记');
      const assistant = await ev(
        ctx.client,
        `(() => { const list = Array.from(document.querySelectorAll('.chat-message-assistant')); return list.length ? String(list[list.length - 1].textContent || '') : ''; })()`,
        ctx.options.timeoutMs
      );
      assert(assistant.includes('《学习档案》· 第 2 段'), '回答未带出学习档案出处');
      const chat = await ev(
        ctx.client,
        `window.workbench.getChatSnapshot({ mode: 'exam', workspaceId: ${JSON.stringify(ctx.workspaceId)} })`,
        ctx.options.timeoutMs,
        true
      );
      const refUser = chat.threads[0].messages.filter((m) => m.role === 'user').at(-1);
      assert(
        Array.isArray(refUser.references) &&
          refUser.references.length === 1 &&
          refUser.references[0].kind === 'dossier' &&
          refUser.references[0].entryId === 'dossier' &&
          refUser.references[0].locator === '第 2 段',
        `消息引用元数据未持久化：${JSON.stringify(refUser.references)}`
      );
      ctx.evidence.dossierInjectionBoundary = {
        unreferencedRequestContainsSecret: false,
        unreferencedRequestHasLibrarySearchTool: plainRequest.hasLibrarySearchTool,
        referencedRequestInjectsRules: true,
        referencedRequestHasLibrarySearchTool: first.hasLibrarySearchTool,
        toolResultContainsUntrustedNotice: true,
        assistantCitation: '《学习档案》· 第 2 段',
        persistedReferences: refUser.references
      };
    });

    await ctx.runner.check('页面无外部请求、异常、控制台错误或日志错误', async () => {
      const external = uniqueSorted([...ctx.monitor.externalRequests, ...ctx.monitor.requests.filter(isExternalUrl)]);
      assert(external.length === 0, `存在外部请求：${external.join(', ')}`);
      assert(ctx.monitor.exceptions.length === 0, `页面异常：${JSON.stringify(ctx.monitor.exceptions)}`);
      assert(ctx.monitor.consoleErrors.length === 0, `控制台错误：${JSON.stringify(ctx.monitor.consoleErrors)}`);
      assert(ctx.monitor.logErrors.length === 0, `日志错误：${JSON.stringify(ctx.monitor.logErrors)}`);
      assert(ctx.monitor.dialogs.length === 0, '出现意外对话框');
      ctx.evidence.network = {
        requests: uniqueSorted(ctx.monitor.requests),
        externalRequests: external,
        mockModelRequests: server.requests.length
      };
    });
  } catch (error) {
    ctx.errors.push({ stage: 'pipeline', message: errorMessage(error) });
  } finally {
    try {
      await cleanupRuntime(ctx.state, { log: ctx.log });
    } catch (error) {
      ctx.errors.push({ stage: 'cleanup-runtime', message: errorMessage(error) });
    }
    if (server) await server.close().catch(() => undefined);
    if (!ctx.options.keepData && ctx.tempRoot) {
      await removeDirectory(ctx.tempRoot).catch(() => undefined);
    }
  }
}

async function runVerification(options, { root, log }) {
  const startedAt = Date.now();
  const outDir = options.outDir === null ? path.join(root, 'docs', 'ui', 'screenshots') : path.resolve(process.cwd(), options.outDir);
  const evidencePath = path.join(root, EVIDENCE_RELATIVE_PATH);
  const runner = createCheckRunner({
    onResult: (record) => log(record.ok ? `[verify] 通过：${record.name}` : `[verify] 失败：${record.name}：${record.error ?? '未知错误'}`)
  });
  const ctx = {
    options,
    root,
    log,
    outDir,
    evidencePath,
    runner,
    monitor: createMonitor(),
    state: createState(),
    errors: [],
    tempRoot: null,
    workspaceId: null,
    client: null,
    assertAlive: null,
    evidence: {
      ok: false,
      generatedAt: new Date().toISOString(),
      durationMs: 0,
      script: 'scripts/verify-ticket19-ui.mjs',
      command: ['node scripts/verify-ticket19-ui.mjs', ...process.argv.slice(2)].join(' ').trim(),
      viewport: { width: options.width, height: options.height, devicePixelRatio: 1 },
      screenshots: [],
      checks: []
    }
  };
  await runChecks(ctx);
  const evidence = ctx.evidence;
  evidence.durationMs = Date.now() - startedAt;
  evidence.generatedAt = new Date().toISOString();
  evidence.diagnostics = {
    exceptions: ctx.monitor.exceptions,
    consoleErrors: ctx.monitor.consoleErrors,
    logErrors: ctx.monitor.logErrors,
    dialogs: ctx.monitor.dialogs,
    errors: ctx.errors.slice()
  };
  evidence.checks = ctx.runner.checks.map((check) =>
    check.ok ? { name: check.name, ok: true } : { name: check.name, ok: false, error: check.error ?? '未知错误' }
  );
  evidence.ok =
    evidence.checks.length > 0 &&
    evidence.checks.every((check) => check.ok) &&
    evidence.diagnostics.errors.length === 0 &&
    (evidence.network?.externalRequests?.length ?? 0) === 0;
  await mkdir(path.dirname(evidencePath), { recursive: true });
  await writeFile(evidencePath, `${JSON.stringify(evidence, null, 2)}\n`, 'utf8');
  return { evidence, evidencePath };
}

async function cliMain() {
  const log = createLogger();
  let options;
  try {
    options = parseCliArgs(process.argv.slice(2));
  } catch (error) {
    process.stderr.write(`参数错误：${errorMessage(error)}\n`);
    process.exitCode = 2;
    return;
  }
  if (options.help) {
    process.stdout.write('Ticket 19 附件、@ 引用与学习档案真机验收（node scripts/verify-ticket19-ui.mjs）\n');
    return;
  }
  const root = resolveRootFromMetaUrl(import.meta.url);
  try {
    const { evidence, evidencePath } = await runVerification(options, { root, log });
    if (options.json) process.stdout.write(`${JSON.stringify(evidence, null, 2)}\n`);
    else {
      const lines = [
        '超级备考学习系统 · Ticket 19 真机验收',
        `结论：${evidence.ok ? '通过' : '失败'}`,
        `证据：${evidencePath}`,
        `截图：${evidence.screenshots.length} 张`,
        ...evidence.checks.map((check) => `${check.ok ? '✓' : '✗'} ${check.name}${check.ok ? '' : `：${check.error}`}`)
      ];
      process.stdout.write(`${lines.join('\n')}\n`);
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
