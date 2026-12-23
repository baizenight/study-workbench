// 验证流水线编排：串联准备、启动、工作区/导入、消化产物、详情、失败态与全局检查。
import path from 'node:path';
import { createCheckRunner, errorMessage } from '../electron-harness.mjs';
import { cleanupRuntime } from './runtime.mjs';
import { buildApplication, createRuntimeDirs, loadFixtures } from './stages/prepare.mjs';
import { launchAndVerifyReadiness } from './stages/launch.mjs';
import {
  importFixtures,
  prepareWorkspace,
  verifyDigestStates,
  waitForDigests
} from './stages/library-setup.mjs';
import {
  verifyDigestMarkdown,
  verifyIndex,
  verifyLibraryPage,
  verifySourceIntegrity
} from './stages/digest-outputs.mjs';
import { verifyDoneDetails } from './stages/detail.mjs';
import { verifyFailedDetail } from './stages/failure.mjs';
import { verifyGlobalChecks } from './stages/global.mjs';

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

function createContext({ options, root, fixturesDir, outDir, log, state, runner }) {
  let currentStage = 'prepare';
  const monitor = createMonitor();
  const screenshots = [];
  const warnings = [];
  const errors = [];
  const securityFindings = [];
  return {
    options,
    root,
    fixturesDir,
    outDir,
    log,
    state,
    runner,
    monitor,
    screenshots,
    warnings,
    errors,
    securityFindings,
    fixtures: [],
    records: [],
    scope: null,
    imports: null,
    client: null,
    assertAlive: null,
    setStage(stage) {
      currentStage = stage;
    },
    getStage() {
      return currentStage;
    },
    warn(message) {
      warnings.push(message);
    }
  };
}

export async function runVerification(options, { root, state, log }) {
  const startedAt = Date.now();
  const fixturesDir = path.join(root, 'tests', 'fixtures', 'digest');
  const outDir = path.resolve(
    process.cwd(),
    options.outDir ?? path.join(root, 'docs', 'ui', 'screenshots')
  );
  const { width, height, timeoutMs, digestTimeoutMs } = options;
  const runner = createCheckRunner({
    onResult: (record) => {
      log(record.ok ? `✓ ${record.name}` : `✗ ${record.name}：${record.error}`);
    }
  });
  const ctx = createContext({ options, root, fixturesDir, outDir, log, state, runner });
  const { monitor, screenshots, warnings, errors, securityFindings } = ctx;

  log(`[verify] 工作树根目录：${root}`);
  log(`[verify] 夹具目录：${fixturesDir}`);
  log(`[verify] 截图输出目录：${outDir}`);
  log(`[verify] 视口 ${width}x${height} @1x；超时 ${timeoutMs}ms；消化等待 ${digestTimeoutMs}ms`);

  try {
    await loadFixtures(ctx);
    await buildApplication(ctx);
    await createRuntimeDirs(ctx);
    await launchAndVerifyReadiness(ctx);
    await prepareWorkspace(ctx);
    await importFixtures(ctx);
    await waitForDigests(ctx);
    await verifyDigestStates(ctx);
    await verifySourceIntegrity(ctx);
    await verifyDigestMarkdown(ctx);
    await verifyIndex(ctx);
    await verifyLibraryPage(ctx);
    await verifyDoneDetails(ctx);
    await verifyFailedDetail(ctx);
    await verifyGlobalChecks(ctx);
  } catch (error) {
    const stage = ctx.getStage();
    errors.push({ stage, message: errorMessage(error) });
    log(`[verify] 阶段「${stage}」失败：${errorMessage(error)}`);
  } finally {
    ctx.setStage('cleanup');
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

export function createFailureResult(error, { root, options, state }) {
  return {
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
