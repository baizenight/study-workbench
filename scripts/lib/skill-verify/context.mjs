import { sleep } from '../electron-harness.mjs';
import { waitForCondition } from '../digest-verify/runtime.mjs';
import { ev } from '../preset-verify/ui.mjs';
import {
  API_KEY,
  ENABLED_AUTO_SKILLS,
  COMPOSER_OPTION_LABELS,
  MODEL_ID,
  MODEL_NAME,
  SKILL_NAMES
} from './constants.mjs';

export function createEvidence(options) {
  return {
    ok: false,
    generatedAt: new Date().toISOString(),
    durationMs: 0,
    script: 'scripts/verify-skills-ui.mjs',
    command: options.command ?? 'node scripts/verify-skills-ui.mjs',
    viewport: { width: options.width, height: options.height, devicePixelRatio: 1 },
    skills: { initial: null, toggles: null, customSkill: null, export: null, import: null },
    management: { page: null, screenshots: {} },
    chat: { manualSkill: null, autoTool: null, composer: null, screenshots: {} },
    restart: null,
    themes: { samples: [] },
    screenshots: [],
    network: {
      requestCount: 0,
      requests: [],
      externalRequests: [],
      mockModelRequestCount: 0,
      mockRequests: []
    },
    diagnostics: { exceptions: [], consoleErrors: [], logErrors: [], dialogs: [], errors: [] },
    bugs: [],
    cleanup: null,
    checks: []
  };
}

export async function pollUntil(task, predicate, { timeoutMs, description }) {
  const deadline = Date.now() + timeoutMs;
  let lastError;
  while (Date.now() < deadline) {
    try {
      const value = await task();
      if (predicate(value)) return value;
    } catch (error) {
      lastError = error;
    }
    await sleep(120);
  }
  throw new Error(
    `等待超时：${description}${lastError ? `（${errorMessage(lastError)}）` : ''}`
  );
}

export async function waitForSkillSnapshot(ctx, client, predicate, description) {
  return pollUntil(
    () => ev(client, 'window.workbench.getSkillSnapshot()', ctx.options.timeoutMs, true),
    predicate,
    { timeoutMs: ctx.options.timeoutMs, description }
  );
}

export async function waitForChatSnapshot(ctx, client, workspaceId, predicate, description) {
  return pollUntil(
    () =>
      ev(
        client,
        `window.workbench.getChatSnapshot({ mode: 'exam', workspaceId: ${JSON.stringify(workspaceId)} })`,
        ctx.options.timeoutMs,
        true
      ),
    predicate,
    { timeoutMs: ctx.options.timeoutMs, description }
  );
}
