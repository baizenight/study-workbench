import { mkdtemp, mkdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  assert,
  createCheckRunner,
  errorMessage,
  runBuild,
  verifyBuildOutputs
} from '../electron-harness.mjs';
import {
  applyViewport,
  cleanupRuntime,
  connectPageSession,
  createAliveChecker,
  createState,
  spawnElectronInstance,
  waitForPageReady
} from '../digest-verify/runtime.mjs';
import { reloadPage, navigateToWorkspace } from '../chat-markdown-verify/browser.mjs';
import {
  createMonitor,
  isExternalUrl,
  uniqueSorted
} from '../chat-markdown-verify/helpers.mjs';
import {
  DEFAULT_SCREENSHOT_DIR,
  EVIDENCE_RELATIVE_PATH,
  TEMP_PREFIX,
  WORKSPACE_NAME
} from './config.mjs';
import { startMockOpenAiServer } from './mock-openai-server.mjs';
import { WORKSPACE_READY_EXPRESSION } from './probes.mjs';
import {
  seedDisabledPreset,
  seedLibrary,
  seedWorkspaceAndModel,
  assertDigestLocators
} from './seed.mjs';
import { captureEvidenceScreenshot, pollEval } from './support.mjs';
import { evaluateElectronExit, finalizeVerificationEvidence } from './evidence.mjs';
import { formatSummary } from './report.mjs';
import { checkName as plainCheckName, run as runPlain } from './scenarios/plain.mjs';
import { checkName as nameCheckName, run as runName } from './scenarios/name.mjs';
import { checkName as selectorCheckName, run as runSelector } from './scenarios/selector.mjs';
import { checkName as libraryCheckName, run as runLibrary } from './scenarios/library.mjs';
import { checkName as injectionCheckName, run as runInjection } from './scenarios/injection.mjs';
import { checkName as disabledCheckName, run as runDisabled } from './scenarios/disabled.mjs';

const SEED_CHECK_NAME = '隔离工作区、本地 mock 模型与资料夹具就绪';
const GLOBAL_CHECK_NAME = '全程无外部网络请求、无页面异常/console.error/日志错误/弹窗';
const DEFAULT_VIEWPORT = { width: 1512, height: 982 };

export async function runVerification(options, { root, log }) {
  const startedAt = Date.now();
  const width = options.width ?? DEFAULT_VIEWPORT.width;
  const height = options.height ?? DEFAULT_VIEWPORT.height;
  const timeoutMs = options.timeoutMs;
  const digestTimeoutMs = options.digestTimeoutMs;
  const outDir =
    options.outDir === null || options.outDir === undefined
      ? path.join(root, DEFAULT_SCREENSHOT_DIR)
      : path.resolve(process.cwd(), options.outDir);
  const evidencePath = path.join(root, EVIDENCE_RELATIVE_PATH);
  const effectiveOptions = { ...options, width, height, timeoutMs, digestTimeoutMs };

  const runner = createCheckRunner({
    onResult: (record) => {
      if (record.ok) log(`[PASS] ${record.name}`);
      else log(`[FAIL] ${record.name}：${record.error}`);
    }
  });
  const monitor = createMonitor();
  const state = createState();
  const errors = [];
  const screenshots = [];
  const fixtures = [];
  const scenarios = {};
  const workspace = { id: null, name: WORKSPACE_NAME };
  let mockServer = null;
  let launchState = null;

  const capture = async (client, name, theme) => {
    const record = await captureEvidenceScreenshot(
      client,
      { root, outDir, width, height, timeoutMs, log },
      name,
      theme
    );
    screenshots.push(record);
    return record;
  };

  try {
    if (!options.skipBuild) await runBuild(root, { log });
    await verifyBuildOutputs(root);
    await mkdir(outDir, { recursive: true });
    mockServer = await startMockOpenAiServer({ log });
    const tempRoot = await mkdtemp(path.join(os.tmpdir(), TEMP_PREFIX));
    const dataRoot = path.join(tempRoot, 'data');
    const profileDir = path.join(tempRoot, 'profile');
    await mkdir(dataRoot, { recursive: true });
    await mkdir(profileDir, { recursive: true });
    state.dataRoot = dataRoot;
    state.profileDir = profileDir;
    state.tempRoot = tempRoot;
    state.keepData = options.keepData === true;

    const launch = await spawnElectronInstance({
      root,
      dataRoot,
      profileDir,
      log,
      state
    });
    launchState = launch.launchState;
    const assertAlive = createAliveChecker({
      launchState: launch.launchState,
      getClient: () => state.client
    });
    const session = await connectPageSession({
      port: launch.port,
      timeoutMs,
      assertAlive,
      state,
      monitor,
      log
    });
    await waitForPageReady(session.client, { timeoutMs, beforePoll: assertAlive });
    await applyViewport(session.client, { width, height, timeoutMs });

    const seedResult = await runner.check(SEED_CHECK_NAME, async () => {
      const seeded = await seedWorkspaceAndModel(session.client, mockServer, effectiveOptions);
      const seededScope = { mode: 'exam', workspaceId: seeded.workspaceId };
      const details = await seedLibrary(session.client, root, seededScope, effectiveOptions);
      assertDigestLocators(details);
      const disabledPresetId = await seedDisabledPreset(session.client, effectiveOptions);
      assert(seeded.workspaceId.length > 0, '工作区 ID 为空');
      assert(details.length === 5, `资料夹具应为 5 份，实际 ${details.length}`);
      workspace.id = seeded.workspaceId;
      fixtures.push(...details);
      log(
        `已就绪工作区 ${seeded.workspaceId}，模型 ${seeded.modelConfigId}，资料 ${details.length} 份`
      );
      return { scope: seededScope, disabledPresetId };
    });

    const scenarioScope = seedResult.ok
      ? seedResult.value.scope
      : { mode: 'exam', workspaceId: '' };
    const disabledPresetId = seedResult.ok ? seedResult.value.disabledPresetId : '';

    await reloadPage(session.client, { timeoutMs });
    await waitForPageReady(session.client, { timeoutMs, beforePoll: assertAlive });
    await applyViewport(session.client, { width, height, timeoutMs });
    await navigateToWorkspace(session.client, timeoutMs);
    await pollEval(session.client, WORKSPACE_READY_EXPRESSION, timeoutMs, '进入备考工作区');

    const scenarioContext = {
      client: session.client,
      mockServer,
      scope: scenarioScope,
      timeoutMs,
      options: effectiveOptions,
      fixtures,
      capture: (name, theme) => capture(session.client, name, theme)
    };

    const plainResult = await runner.check(plainCheckName, () => runPlain(scenarioContext));
    if (plainResult.ok) scenarios.plainQuestion = plainResult.value;

    const nameResult = await runner.check(nameCheckName, () => runName(scenarioContext));
    if (nameResult.ok) scenarios.nameMention = nameResult.value;

    const selectorResult = await runner.check(selectorCheckName, () =>
      runSelector(scenarioContext)
    );
    if (selectorResult.ok) scenarios.selectorMention = selectorResult.value;

    const libraryResult = await runner.check(libraryCheckName, () =>
      runLibrary(scenarioContext)
    );
    if (libraryResult.ok) scenarios.explicitLibraryQuery = libraryResult.value;

    const injectionResult = await runner.check(injectionCheckName, () =>
      runInjection(scenarioContext)
    );
    if (injectionResult.ok) {
      scenarios.promptInjection = injectionResult.value.promptInjection;
      scenarios.followupNoTrigger = injectionResult.value.followupNoTrigger;
    }

    const disabledResult = await runner.check(disabledCheckName, () =>
      runDisabled({ ...scenarioContext, presetId: disabledPresetId })
    );
    if (disabledResult.ok) scenarios.presetWithoutLibrarySearch = disabledResult.value;

    await runner.check(GLOBAL_CHECK_NAME, async () => {
      assert(monitor.exceptions.length === 0, '页面存在未捕获异常');
      assert(monitor.consoleErrors.length === 0, '页面存在 console.error');
      assert(monitor.logErrors.length === 0, '页面存在日志错误');
      assert(monitor.dialogs.length === 0, '页面存在未处理弹窗');
      assert(errors.length === 0, `验证流程存在错误：${errors.join('；')}`);
      const externalRequests = uniqueSorted(
        monitor.externalRequests.length > 0
          ? monitor.externalRequests
          : monitor.requests.filter(isExternalUrl)
      );
      assert(externalRequests.length === 0, '页面存在外部网络请求');
    });
  } catch (error) {
    const message = errorMessage(error);
    errors.push(message);
    log(`[verify] 未预期异常：${message}`);
  } finally {
    if (mockServer) {
      try {
        await mockServer.close();
      } catch (error) {
        errors.push(`关闭 mock 模型服务失败：${errorMessage(error)}`);
      }
    }
    const cleanupErrors = await cleanupRuntime(state, { log });
    for (const item of cleanupErrors ?? []) {
      errors.push(typeof item === 'string' ? item : errorMessage(item));
    }
  }

  const electronExit = evaluateElectronExit(launchState);
  if (!electronExit.ok) {
    errors.push(electronExit.error);
    log(`[FAIL] Electron 正常退出检查：${electronExit.error}`);
  } else {
    log(`[verify] Electron 正常退出（code=${electronExit.code}）`);
  }

  const evidence = await finalizeVerificationEvidence({
    startedAt,
    options: effectiveOptions,
    evidencePath,
    log,
    monitor,
    mockServer,
    screenshots,
    fixtures,
    scenarios,
    workspace,
    checks: runner.checks,
    errors,
    electronExitCode: electronExit.code
  });
  log(formatSummary(evidence, { evidencePath }));
  return { evidence, evidencePath, outDir };
}
