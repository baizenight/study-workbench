import { assert, createCheckRunner, errorMessage, isMainModule, resolveRootFromMetaUrl, runBuild, sleep, verifyBuildOutputs } from '../electron-harness.mjs';
import { cleanupRuntime, createLogger, createState, waitForCondition } from '../digest-verify/runtime.mjs';
import { createMonitor, sha256Hex, toRepoRelativePosixPath } from '../chat-markdown-verify/helpers.mjs';
import {
  captureEvidenceScreenshot,
  ev,
  openAppSession,
  reloadAndSync,
  setSelectControlExpression,
  setTextControlExpression,
  setupDownloadBehavior,
  waitForFile
} from '../preset-verify/ui.mjs';
import { mkdtemp, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  API_KEY,
  COMPOSER_SKILLS_PROBE,
  DEFAULT_OPTIONS,
  ENABLED_AUTO_SKILLS,
  EVIDENCE_RELATIVE_PATH,
  COMPOSER_OPTION_LABELS,
  MODEL_ID,
  MODEL_NAME,
  SKILL_NAMES,
  SKILLS_PAGE_PROBE,
  TEMP_PREFIX
} from './constants.mjs';
import { createEvidence, pollUntil, waitForChatSnapshot, waitForSkillSnapshot } from './context.mjs';
import { formatSummary, formatHelp, parseCliArgs } from './cli.mjs';
import { startSkillMockOpenAiServer } from './mock-openai-server.mjs';
import { runSetupChecks } from './stages/setup.mjs';
import { runManagementChecks } from './stages/management.mjs';
import { runChatChecks } from './stages/chat.mjs';
import { runPersistenceChecks } from './stages/persistence.mjs';

export async function runVerification(options, { root, log }) {
  const startedAt = Date.now();
  const outDir =
    options.outDir === null
      ? path.join(root, 'docs', 'ui', 'screenshots')
      : path.resolve(process.cwd(), options.outDir);
  const evidencePath = path.join(root, EVIDENCE_RELATIVE_PATH);
  await mkdir(outDir, { recursive: true });

  const runner = createCheckRunner({
    onResult: (record) =>
      log(record.ok ? `[verify] ✓ ${record.name}` : `[verify] ✗ ${record.name}：${record.error ?? '未知错误'}`)
  });
  const ctx = {
    options,
    root,
    log,
    outDir,
    evidencePath,
    runner,
    monitor: createMonitor(),
    state1: createState(),
    state2: null,
    errors: [],
    bugs: [],
    tempRoot: null,
    dataRoot: null,
    profileDir: null,
    downloadDir: null,
    server: null,
    evidence: createEvidence(options)
  };

  try {
    if (options.rebuild) {
      await runBuild(root, { log, env: process.env });
    } else {
      await verifyBuildOutputs(root);
    }
    ctx.tempRoot = await mkdtemp(path.join(os.tmpdir(), TEMP_PREFIX));
    ctx.dataRoot = path.join(ctx.tempRoot, 'data');
    ctx.profileDir = path.join(ctx.tempRoot, 'profile');
    ctx.downloadDir = path.join(ctx.tempRoot, 'downloads');
    await mkdir(ctx.dataRoot, { recursive: true });
    await mkdir(ctx.profileDir, { recursive: true });
    await mkdir(ctx.downloadDir, { recursive: true });
    ctx.state1.dataRoot = ctx.dataRoot;
    ctx.state1.profileDir = ctx.profileDir;
    ctx.state1.keepData = options.keepData;
    ctx.state1.tempRoot = null;
    ctx.server = await startSkillMockOpenAiServer();
    const opened = await openAppSession(ctx, ctx.state1);
    ctx.client1 = opened.client;
    ctx.assertAlive1 = opened.assertAlive;
    await runSetupChecks(ctx, runner);
      await runManagementChecks(ctx, runner);
      await runChatChecks(ctx, runner);
      await runPersistenceChecks(ctx, runner);
  } catch (error) {
    ctx.errors.push({ stage: 'pipeline', message: errorMessage(error) });
    log(`[verify] 未预期异常：${errorMessage(error)}`);
  } finally {
    const cleanupErrors = [];
    try {
      if (ctx.server) await ctx.server.close();
    } catch (error) {
      cleanupErrors.push(`mock server: ${errorMessage(error)}`);
    }
    try {
      if (ctx.state2) await cleanupRuntime(ctx.state2, { log });
      else if (ctx.state1 && ctx.client1) await cleanupRuntime(ctx.state1, { log });
    } catch (error) {
      cleanupErrors.push(`runtime cleanup: ${errorMessage(error)}`);
    }
    let tempRemoved = false;
    if (ctx.tempRoot && !options.keepData) {
      try {
        await rm(ctx.tempRoot, { recursive: true, force: true });
        tempRemoved = true;
      } catch (error) {
        cleanupErrors.push(`temp dir: ${errorMessage(error)}`);
      }
    }
    const cx = ctx.state2 ?? ctx.state1;
    const evidence = ctx.evidence;
    evidence.checks = runner.checks;
    evidence.durationMs = Date.now() - startedAt;
    evidence.generatedAt = new Date().toISOString();
    evidence.network = {
      requestCount: ctx.monitor.requests.length,
      requests: ctx.monitor.requests,
      externalRequests: ctx.monitor.externalRequests,
      mockModelRequestCount: ctx.server ? ctx.server.requests.length : 0,
      mockRequests: ctx.server
        ? ctx.server.requests.map((request) => ({
            index: request.index,
            path: request.path,
            model: request.model,
            stream: request.stream,
            messageCount: request.messages.length,
            roles: request.messages.map((message) => message.role),
            toolNames: (request.tools ?? []).map((tool) => tool.function?.name ?? tool.name),
            authorizationPresent: Boolean(request.authorizationPresent),
            systemPromptLength: (request.systemPrompt ?? '').length,
            systemHasPresetSection: (request.systemPrompt ?? '').includes('## 当前预设：'),
            systemHasManualSkill: (request.systemPrompt ?? '').includes('## 当前调用技巧：'),
            hasToolResult: request.hasToolResult === true
          }))
        : []
    };
    evidence.diagnostics = {
      exceptions: ctx.monitor.exceptions,
      consoleErrors: ctx.monitor.consoleErrors,
      logErrors: ctx.monitor.logErrors,
      dialogs: ctx.monitor.dialogs,
      errors: ctx.errors
    };
    evidence.bugs = ctx.bugs;
    evidence.cleanup = {
      keptData: options.keepData,
      tempRemoved,
      state1Cleaned: true,
      state2Cleaned: Boolean(ctx.state2),
      mockServerClosed: Boolean(ctx.server),
      errors: cleanupErrors
    };
    const diagnosticsClean =
      evidence.diagnostics.exceptions.length === 0 &&
      evidence.diagnostics.consoleErrors.length === 0 &&
      evidence.diagnostics.logErrors.length === 0 &&
      evidence.diagnostics.dialogs.length === 0 &&
      ctx.errors.length === 0;
    evidence.ok =
      evidence.checks.length > 0 &&
      evidence.checks.every((check) => check.ok) &&
      diagnosticsClean &&
      evidence.network.externalRequests.length === 0 &&
      cleanupErrors.length === 0 &&
      ctx.bugs.length === 0;
    await writeFile(evidencePath, `${JSON.stringify(evidence, null, 2)}\n`, 'utf8');
    ctx.log(`[verify] 证据已写入 ${evidencePath}`);
  }
  return { evidence: ctx.evidence, evidencePath, outDir };
}
