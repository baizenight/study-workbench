// Ticket 11 主页控制台真机验收编排：按阶段顺序执行检查，失败时兜底清理并写出 evidence JSON。
import { errorMessage } from '../electron-harness.mjs';
import {
  createContext,
  fallbackCleanup,
  finalizeEvidence
} from './context.mjs';
import { runSetupChecks } from './stages/setup.mjs';
import { runHomeChecks } from './stages/home.mjs';
import { runTodoChecks } from './stages/todo.mjs';
import { runPresetsChecks } from './stages/presets.mjs';
import { runTimerStatsChecks } from './stages/timer-stats.mjs';
import { runInspirationChecks } from './stages/inspiration.mjs';
import { runScreenshotChecks } from './stages/screenshots.mjs';
import { runFinalizeChecks } from './stages/finalize.mjs';

async function runChecks(ctx) {
  await runSetupChecks(ctx);
  await runHomeChecks(ctx);
  await runTodoChecks(ctx);
  await runPresetsChecks(ctx);
  await runTimerStatsChecks(ctx);
  await runInspirationChecks(ctx);
  await runScreenshotChecks(ctx);
  await runFinalizeChecks(ctx);
}

export async function runVerification(options, { root, log }) {
  const startedAt = Date.now();
  const ctx = createContext(options, { root, log });
  try {
    await runChecks(ctx);
  } catch (error) {
    ctx.errors.push({ stage: 'pipeline', message: errorMessage(error) });
  } finally {
    if (!ctx.evidence.cleanup) await fallbackCleanup(ctx);
  }
  return finalizeEvidence(ctx, startedAt);
}
