// Ticket 04 真机验收编排：按阶段调用主页、管理页、对话、持久化与收尾模块；各阶段共享 context 与 evidence。
import { errorMessage } from '../electron-harness.mjs';
import { createVerificationContext } from './context.mjs';
import { runSetup } from './stages/setup.mjs';
import { runHomeInitialChecks, runHomeUpdatedChecks } from './stages/home.mjs';
import { runManagementCardsChecks } from './stages/management-cards.mjs';
import { runManagementPinningChecks } from './stages/management-pinning.mjs';
import { runManagementEditingChecks } from './stages/management-editing.mjs';
import { runManagementTransferChecks } from './stages/management-transfer.mjs';
import { runChatChecks } from './stages/chat.mjs';
import { runPersistenceChecks } from './stages/persistence.mjs';
import {
  fallbackCleanup,
  finalizeEvidence,
  runFinalizeChecks
} from './stages/finalize.mjs';

async function runChecks(ctx) {
  try {
    await runSetup(ctx);
    await runHomeInitialChecks(ctx);
    await runManagementCardsChecks(ctx);
    await runManagementPinningChecks(ctx);
    await runManagementEditingChecks(ctx);
    await runManagementTransferChecks(ctx);
    await runHomeUpdatedChecks(ctx);
    await runChatChecks(ctx);
    await runPersistenceChecks(ctx);
    await runFinalizeChecks(ctx);
  } catch (error) {
    ctx.errors.push({ stage: 'pipeline', message: errorMessage(error) });
  } finally {
    await fallbackCleanup(ctx);
  }
}

export async function runVerification(options, { root, log }) {
  const startedAt = Date.now();
  const ctx = createVerificationContext(options, { root, log });
  await runChecks(ctx);
  return finalizeEvidence(ctx, startedAt);
}
