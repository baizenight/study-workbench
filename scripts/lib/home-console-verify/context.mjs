// Ticket 11 主页控制台真机验收共享上下文：常量、evidence 初始结构、检查步骤与等待辅助、
// 失败兜底清理与 evidence 收尾写出。
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { assert, createCheckRunner, errorMessage, sleep } from '../electron-harness.mjs';
import { createState, waitForCondition } from '../digest-verify/runtime.mjs';
import { createMonitor, isExternalUrl, uniqueSorted } from '../chat-markdown-verify/helpers.mjs';
import { ev, openAppSession } from '../preset-verify/ui.mjs';
import { cleanupIsolatedTemp } from './cleanup.mjs';

export const TEMP_PREFIX = 'study-workbench-11-home-console-';
export const EVIDENCE_RELATIVE_PATH = path.join('docs', 'ui', 'home-console-evidence.json');

export function createContext(options, { root, log }) {
  const outDir =
    options.outDir === null
      ? path.join(root, 'docs', 'ui', 'screenshots')
      : path.resolve(process.cwd(), options.outDir);
  const evidencePath = path.join(root, EVIDENCE_RELATIVE_PATH);
  const runner = createCheckRunner({
    onResult: (record) =>
      log(
        record.ok
          ? `[verify] ✓ ${record.name}`
          : `[verify] ✗ ${record.name}：${record.error ?? '未知错误'}`
      )
  });
  return {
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
    dataRoot: null,
    profileDir: null,
    session: null,
    tempRemoved: false,
    evidence: {
      ok: false,
      generatedAt: new Date().toISOString(),
      durationMs: 0,
      script: 'scripts/verify-home-console.mjs',
      command: options.command ?? 'node scripts/verify-home-console.mjs',
      viewport: { width: options.width, height: options.height, devicePixelRatio: 1 },
      home: {},
      todo: {},
      presets: {},
      timer: {},
      stats: {},
      inspiration: {},
      themes: { samples: [] },
      screenshots: [],
      network: { requestCount: 0, requests: [], externalRequests: [] },
      diagnostics: { exceptions: [], consoleErrors: [], logErrors: [], dialogs: [], errors: [] },
      cleanup: null,
      checks: []
    }
  };
}

export async function runStep(ctx, name, fn) {
  const result = await ctx.runner.check(name, fn);
  if (!result.ok) throw new Error(`${name}：${result.error}`);
  return result.value;
}

export async function waitExpression(ctx, session, expression, description) {
  await waitForCondition(session.client, expression, {
    timeoutMs: ctx.options.timeoutMs,
    description,
    beforePoll: session.assertAlive
  });
}

export async function waitHome(ctx, session) {
  await waitExpression(
    ctx,
    session,
    `(() => {
      const heading = document.querySelector('#page-heading');
      if (!heading || String(heading.textContent || '').trim() !== '主页') return false;
      return document.querySelectorAll('.hero-presets .preset-button').length === 3 &&
        Boolean(document.querySelector('.timer-card .timer-controls'));
    })()`,
    '主页就绪（三项置顶预设与四卡渲染）'
  );
}

export async function clickAndAssert(ctx, session, expression, description) {
  const result = await ev(session.client, expression, ctx.options.timeoutMs);
  assert(result?.clicked === true, `${description}失败：${JSON.stringify(result)}`);
  await sleep(120);
}

export async function startSession(ctx) {
  ctx.tempRoot = await mkdtemp(path.join(os.tmpdir(), TEMP_PREFIX));
  ctx.dataRoot = path.join(ctx.tempRoot, 'data');
  ctx.profileDir = path.join(ctx.tempRoot, 'profile');
  await mkdir(ctx.dataRoot, { recursive: true });
  await mkdir(ctx.profileDir, { recursive: true });
  ctx.state.dataRoot = ctx.dataRoot;
  ctx.state.profileDir = ctx.profileDir;
  ctx.state.keepData = ctx.options.keepData;
  ctx.state.tempRoot = ctx.tempRoot;
  ctx.session = await openAppSession(ctx, ctx.state);
}

export async function fallbackCleanup(ctx) {
  try {
    const result = await cleanupIsolatedTemp(ctx);
    ctx.tempRemoved = result.tempRemoved;
    ctx.evidence.cleanup = result;
    for (const item of result.errors) {
      ctx.errors.push({ stage: `cleanup:${item.stage}`, message: item.message });
    }
  } catch (error) {
    const result = {
      keptData: Boolean(ctx.options.keepData),
      tempRemoved: false,
      errors: [{ stage: 'cleanup', message: errorMessage(error) }]
    };
    ctx.evidence.cleanup = result;
    for (const item of result.errors) {
      ctx.errors.push({ stage: `cleanup:${item.stage}`, message: item.message });
    }
  }
}

export async function finalizeEvidence(ctx, startedAt) {
  const evidence = ctx.evidence;
  evidence.durationMs = Date.now() - startedAt;
  evidence.generatedAt = new Date().toISOString();
  evidence.network.requestCount = ctx.monitor.requests.length;
  evidence.network.requests = uniqueSorted(ctx.monitor.requests);
  evidence.network.externalRequests = uniqueSorted([
    ...ctx.monitor.externalRequests,
    ...ctx.monitor.requests.filter(isExternalUrl)
  ]);
  evidence.diagnostics = {
    exceptions: ctx.monitor.exceptions.slice(),
    consoleErrors: ctx.monitor.consoleErrors.slice(),
    logErrors: ctx.monitor.logErrors.slice(),
    dialogs: ctx.monitor.dialogs.slice(),
    errors: ctx.errors.slice()
  };
  evidence.checks = ctx.runner.checks.map((check) =>
    check.ok ? { name: check.name, ok: true } : { name: check.name, ok: false, error: check.error ?? '未知错误' }
  );
  evidence.ok =
    evidence.checks.length > 0 &&
    evidence.checks.every((check) => check.ok) &&
    evidence.diagnostics.errors.length === 0 &&
    evidence.diagnostics.exceptions.length === 0 &&
    evidence.diagnostics.consoleErrors.length === 0 &&
    evidence.diagnostics.logErrors.length === 0 &&
    evidence.diagnostics.dialogs.length === 0 &&
    evidence.network.externalRequests.length === 0;
  await mkdir(path.dirname(ctx.evidencePath), { recursive: true });
  await writeFile(ctx.evidencePath, `${JSON.stringify(evidence, null, 2)}\n`, 'utf8');
  return { evidence, evidencePath: ctx.evidencePath, outDir: ctx.outDir };
}
