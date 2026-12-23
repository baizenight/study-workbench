// Ticket 03c 真机验收主流程：模型配置清单、Composer 模型切换、上下文保留、重启持久化与暗/亮截图。
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  assert,
  captureScreenshot,
  createCheckRunner,
  errorMessage,
  evaluate,
  readPngDimensions,
  removeDirectory,
  runBuild,
  sleep,
  verifyBuildOutputs
} from '../electron-harness.mjs';
import {
  applyViewport,
  cleanupRuntime,
  connectPageSession,
  createAliveChecker,
  createState,
  spawnElectronInstance,
  waitForCondition,
  waitForPageReady
} from '../digest-verify/runtime.mjs';
import { navigateToWorkspace, reloadPage } from '../chat-markdown-verify/browser.mjs';
import { createMonitor, isExternalUrl, sha256Hex, toRepoRelativePosixPath, uniqueSorted } from '../chat-markdown-verify/helpers.mjs';
import { startMockOpenAiServer } from './mock-openai-server.mjs';
import {
  assistantFinishedExpression,
  clickButtonByTextExpression,
  COLLECT_CHAT_MODEL_EVIDENCE_EXPRESSION,
  composeReadyExpression,
  CHAT_SHELL_READY_EXPRESSION,
  GUIDANCE_EXPRESSION,
  selectModelExpression,
  selectOptionsExpression,
  setTextareaExpression,
  setThemeExpression
} from './probes.mjs';

const TEMP_PREFIX = 'study-workbench-03c-chat-model-';
const EVIDENCE_RELATIVE_PATH = 'docs/ui/chat-model-evidence.json';
const MODEL_A_NAME = '本地模拟模型 A';
const MODEL_B_NAME = '本地模拟模型 B';
const MODEL_A_ID = 'mock-model-a';
const MODEL_B_ID = 'mock-model-b';

function ev(client, expression, timeoutMs, awaitPromise = false) {
  return evaluate(client, expression, {
    awaitPromise,
    returnByValue: true,
    timeoutMs
  });
}

async function openAppSession(ctx, state) {
  const launch = await spawnElectronInstance({
    root: ctx.root,
    dataRoot: ctx.dataRoot,
    profileDir: ctx.profileDir,
    log: ctx.log,
    state
  });
  const assertAlive = createAliveChecker({ launchState: launch.launchState, getClient: () => state.client });
  const { client } = await connectPageSession({
    port: launch.port,
    timeoutMs: ctx.options.timeoutMs,
    assertAlive,
    state,
    monitor: ctx.monitor,
    log: ctx.log
  });
  await waitForPageReady(client, { timeoutMs: ctx.options.timeoutMs, beforePoll: assertAlive });
  await applyViewport(client, {
    width: ctx.options.width,
    height: ctx.options.height,
    timeoutMs: ctx.options.timeoutMs
  });
  return { client, assertAlive };
}

async function navigateAndWait(ctx, client, assertAlive, extraWaitExpression, description) {
  await navigateToWorkspace(client, ctx.options.timeoutMs);
  await waitForCondition(client, CHAT_SHELL_READY_EXPRESSION, {
    timeoutMs: ctx.options.timeoutMs,
    description: description ?? '备考对话工作区与模型选择器就绪',
    beforePoll: assertAlive
  });
  if (extraWaitExpression) {
    await waitForCondition(client, extraWaitExpression, {
      timeoutMs: ctx.options.timeoutMs,
      description: description ?? '等待对话附加条件',
      beforePoll: assertAlive
    });
  }
}

async function reloadAndOpenWorkspace(ctx, client, assertAlive, extraWaitExpression, description) {
  await reloadPage(client, { timeoutMs: ctx.options.timeoutMs });
  await waitForPageReady(client, { timeoutMs: ctx.options.timeoutMs, beforePoll: assertAlive });
  await applyViewport(client, {
    width: ctx.options.width,
    height: ctx.options.height,
    timeoutMs: ctx.options.timeoutMs
  });
  await navigateAndWait(ctx, client, assertAlive, extraWaitExpression, description);
}

async function getChatSnapshot(ctx, client, workspaceId) {
  return ev(
    client,
    `window.workbench.getChatSnapshot({ mode: 'exam', workspaceId: ${JSON.stringify(workspaceId)} })`,
    ctx.options.timeoutMs,
    true
  );
}

async function sendUiMessage(ctx, client, assertAlive, text, expectedReply) {
  const set = await ev(client, setTextareaExpression(text), ctx.options.timeoutMs);
  assert(set === true, `无法写入输入框：${text}`);
  await waitForCondition(client, composeReadyExpression(text), {
    timeoutMs: ctx.options.timeoutMs,
    description: `输入内容 ${text} 并等待发送按钮可用`,
    beforePoll: assertAlive
  });
  const clicked = await ev(client, clickButtonByTextExpression('发送'), ctx.options.timeoutMs);
  assert(clicked?.clicked === true, `点击发送失败：${JSON.stringify(clicked)}`);
  await waitForCondition(client, assistantFinishedExpression(expectedReply), {
    timeoutMs: ctx.options.timeoutMs,
    description: `助手回答完成（包含「${expectedReply}」）`,
    beforePoll: assertAlive
  });
}

async function captureEvidenceScreenshot(ctx, client, theme, fileName, reportKey) {
  await sleep(200);
  const filePath = path.join(ctx.outDir, fileName);
  const shot = await captureScreenshot(client, {
    filePath,
    width: ctx.options.width,
    height: ctx.options.height,
    timeoutMs: ctx.options.timeoutMs,
    log: ctx.log
  });
  const buffer = await readFile(filePath);
  const dims = readPngDimensions(buffer);
  assert(
    dims.width === ctx.options.width && dims.height === ctx.options.height,
    `截图尺寸不符：期望 ${ctx.options.width}x${ctx.options.height}，实际 ${dims.width}x${dims.height}`
  );
  assert(buffer.length > 0 && buffer.length === shot.bytes, `截图字节数异常：${buffer.length}/${shot.bytes}`);
  const summary = {
    theme,
    path: toRepoRelativePosixPath(ctx.root, filePath),
    width: dims.width,
    height: dims.height,
    bytes: buffer.length,
    sha256: sha256Hex(buffer)
  };
  if (reportKey) ctx.evidence[reportKey] = summary;
  ctx.evidence.screenshots.push(summary);
  return summary;
}

function createVerificationContext(options, { root, log }) {
  const outDir =
    options.outDir === null
      ? path.join(root, 'docs', 'ui', 'screenshots')
      : path.resolve(process.cwd(), options.outDir);
  const evidencePath = path.join(root, EVIDENCE_RELATIVE_PATH);
  const runner = createCheckRunner({
    onResult: (record) =>
      log(record.ok ? `[verify] ✓ ${record.name}` : `[verify] ✗ ${record.name}：${record.error ?? '未知错误'}`)
  });
  return {
    options,
    root,
    log,
    outDir,
    evidencePath,
    runner,
    monitor: createMonitor(),
    state1: createState(),
    state2: createState(),
    errors: [],
    tempRoot: null,
    tempRemoved: false,
    workspaceId: null,
    modelA: null,
    modelB: null,
    threadId: null,
    client1: null,
    client2: null,
    assertAlive1: null,
    assertAlive2: null,
    logErrors: [],
    evidence: {
      ok: false,
      generatedAt: new Date().toISOString(),
      durationMs: 0,
      script: 'scripts/verify-chat-model-ui.mjs',
      command: 'node scripts/verify-chat-model-ui.mjs',
      viewport: { width: options.width, height: options.height, devicePixelRatio: 1 },
      guidance: null,
      modelCatalog: null,
      conversation: null,
      restart: null,
      dark: null,
      light: null,
      screenshots: [],
      network: { requestCount: 0, requests: [], externalRequests: [] },
      diagnostics: { exceptions: [], consoleErrors: [], logErrors: [], dialogs: [], errors: [] },
      checks: []
    }
  };
}

export { ev, openAppSession, navigateAndWait, reloadAndOpenWorkspace, getChatSnapshot, sendUiMessage, captureEvidenceScreenshot, createVerificationContext, TEMP_PREFIX, EVIDENCE_RELATIVE_PATH, MODEL_A_NAME, MODEL_B_NAME, MODEL_A_ID, MODEL_B_ID };
