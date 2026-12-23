// chat-markdown-verify 主验证流程编排：创建上下文、顺序执行阶段、收尾并写出证据。
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createCheckRunner, errorMessage } from '../electron-harness.mjs';
import { createState } from '../digest-verify/runtime.mjs';
import { FIXTURE } from './fixture.mjs';
import {
  createMonitor,
  isExternalUrl,
  normalizeDevicePixelRatio,
  sha256Hex,
  uniqueSorted
} from './helpers.mjs';
import { createEvidenceDocument } from './report.mjs';
import { finalizeVerificationResources, installSignalHandlers, runCleanupStage } from './stages/cleanup.mjs';
import { runGlobalChecksStage } from './stages/global.mjs';
import {
  closeFirstStage,
  launchFirstStage,
  launchSecondStage,
  prepareTempWorkspace,
  runBuildStage,
  verifyFixtureReadyStage,
  writeFixtureStage
} from './stages/lifecycle.mjs';
import { runThemeStage } from './stages/theme.mjs';

function createVerificationContext(options, { root, log, markdownSha256 }) {
  const outDir =
    options.outDir === null
      ? path.join(root, 'docs', 'ui', 'screenshots')
      : path.resolve(process.cwd(), options.outDir);
  const evidencePath = path.join(root, 'docs', 'ui', 'chat-markdown-evidence.json');
  const runner = createCheckRunner({
    onResult: (record) => {
      log(record.ok ? `[verify] ✓ ${record.name}` : `[verify] ✗ ${record.name}：${record.error ?? '未知错误'}`);
    }
  });
  let stage = 'init';
  return {
    options,
    root,
    log,
    outDir,
    evidencePath,
    markdownSha256,
    runner,
    evidence: createEvidenceDocument({ options, markdownSha256 }),
    monitor1: createMonitor(),
    monitor2: createMonitor(),
    state1: createState(),
    state2: createState(),
    errors: [],
    tempRoot: null,
    tempRemoved: false,
    dataRoot: null,
    profileDir: null,
    workspaceId: null,
    assertAlive2: null,
    client2: null,
    cleanupCheckRan: false,
    themePerformanceResources: { dark: [], light: [] },
    screenshotAbsPaths: {},
    setStage(next) {
      stage = next;
    },
    getStage() {
      return stage;
    }
  };
}

function finalizeEvidenceDocument(ctx, startedAt) {
  const { evidence, monitor1, monitor2, themePerformanceResources, runner, errors } = ctx;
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
    width: ctx.options.width,
    height: ctx.options.height,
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
}

async function writeEvidenceDocument(ctx) {
  try {
    await mkdir(path.dirname(ctx.evidencePath), { recursive: true });
    await writeFile(ctx.evidencePath, `${JSON.stringify(ctx.evidence, null, 2)}\n`, 'utf8');
  } catch (error) {
    ctx.evidence.ok = false;
    ctx.errors.push({ stage: 'write-evidence', message: errorMessage(error) });
    ctx.evidence.diagnostics.errors = ctx.errors.slice();
    ctx.log(`[verify] 写入证据文件失败：${errorMessage(error)}`);
  }
}

export async function runVerification(options, { root, log }) {
  const startedAt = Date.now();
  const markdownSha256 = sha256Hex(FIXTURE);
  const ctx = createVerificationContext(options, { root, log, markdownSha256 });
  const disposeSignals = installSignalHandlers(ctx);

  log(`[verify] 工作树根目录：${root}`);
  log(`[verify] 截图输出目录：${ctx.outDir}`);
  log(`[verify] 证据输出文件：${ctx.evidencePath}`);
  log(`[verify] 视口 ${options.width}x${options.height} @1x；超时 ${options.timeoutMs}ms`);

  try {
    await runBuildStage(ctx);
    await prepareTempWorkspace(ctx);
    await launchFirstStage(ctx);
    await closeFirstStage(ctx);
    await writeFixtureStage(ctx);
    await launchSecondStage(ctx);
    await verifyFixtureReadyStage(ctx);
    await runThemeStage(ctx);
    await runGlobalChecksStage(ctx);
    await runCleanupStage(ctx);
  } catch (error) {
    ctx.errors.push({ stage: ctx.getStage(), message: errorMessage(error) });
    log(`[verify] 阶段「${ctx.getStage()}」失败：${errorMessage(error)}`);
  } finally {
    await finalizeVerificationResources(ctx);
    disposeSignals();
  }

  finalizeEvidenceDocument(ctx, startedAt);
  await writeEvidenceDocument(ctx);
  return { evidence: ctx.evidence, evidencePath: ctx.evidencePath, outDir: ctx.outDir };
}
