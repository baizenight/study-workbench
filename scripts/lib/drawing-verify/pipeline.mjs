// drawing-verify 主验证流程编排：创建上下文、顺序执行阶段、收尾并写出证据。
import path from 'node:path';
import { errorMessage } from '../electron-harness.mjs';
import { createMonitor } from '../chat-markdown-verify/helpers.mjs';
import { EVIDENCE_RELATIVE_PATH } from './fixture.mjs';
import { createEvidenceDocument } from './report.mjs';
import { runArtifactsStage } from './stages/artifacts.mjs';
import { finalizeVerificationResources } from './stages/cleanup.mjs';
import {
  launchSecondSessionStage,
  prepareFirstSessionStage,
  runBuildStage,
  writeFixtureStage
} from './stages/lifecycle.mjs';
import {
  closeRestartSession,
  closeSecondSessionStage,
  launchRestartStage,
  verifyRestartNetworkStage
} from './stages/restart.mjs';
import { runThemeStage } from './stages/theme.mjs';

function createVerificationContext(options, { root, log }) {
  const outDir = path.resolve(root, options.outDir);
  const evidencePath = path.join(root, EVIDENCE_RELATIVE_PATH);
  const evidence = createEvidenceDocument({ options });
  const checks = evidence.checks;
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
  return {
    options,
    root,
    log,
    outDir,
    evidencePath,
    evidence,
    checks,
    check,
    states: [],
    tempRoot: null,
    dataRoot: null,
    profileDir: null,
    monitor2: createMonitor(),
    monitor3: createMonitor(),
    session2: null,
    session3: null
  };
}

export async function runVerification(options, { root, log }) {
  const ctx = createVerificationContext(options, { root, log });
  try {
    await runBuildStage(ctx);
    await prepareFirstSessionStage(ctx);
    await writeFixtureStage(ctx);
    await launchSecondSessionStage(ctx);
    await runThemeStage(ctx);
    await runArtifactsStage(ctx);
    await closeSecondSessionStage(ctx);
    await launchRestartStage(ctx);
    await verifyRestartNetworkStage(ctx);
    await closeRestartSession(ctx);
    ctx.evidence.ok = ctx.checks.every((entry) => entry.ok);
  } catch (error) {
    ctx.evidence.error = errorMessage(error);
  } finally {
    await finalizeVerificationResources(ctx);
  }
  return { evidence: ctx.evidence, evidencePath: ctx.evidencePath, outDir: ctx.outDir };
}
