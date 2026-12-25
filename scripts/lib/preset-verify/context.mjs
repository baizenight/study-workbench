// Ticket 04 真机验收共享上下文：常量、evidence 初始结构与跨阶段辅助函数。
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { assert, createCheckRunner, errorMessage, sleep } from '../electron-harness.mjs';
import { createState, waitForCondition } from '../digest-verify/runtime.mjs';
import { createMonitor } from '../chat-markdown-verify/helpers.mjs';
import {
  clickButtonByTextExpression,
  composeReadyExpression,
  setTextareaExpression
} from '../chat-model-verify/probes.mjs';
import { assistantDoneExpression, PIN_STATE_EXPRESSION } from './probes.mjs';
import { ev } from './ui.mjs';

export const TEMP_PREFIX = 'study-workbench-04-presets-';
export const EVIDENCE_RELATIVE_PATH = path.join('docs', 'ui', 'presets-evidence.json');
export const MODEL_NAME = '本地预设验收模型';
export const MODEL_ID = 'mock-preset-model';
export const API_KEY = 'sk-preset-verify-test-key';

export const BUILTIN_NAMES = ['通用', '数学', '语言', '计算机', '水课'];
export const DEFAULT_PINNED_IDS = ['builtin-math', 'builtin-language', 'builtin-computer'];
export const UPDATED_PINNED_IDS = ['builtin-math', 'builtin-language', 'builtin-water'];
export const UPDATED_PINNED_NAMES = ['数学', '语言', '水课'];

export const CUSTOM_PRESET = Object.freeze({
  name: '物理专项',
  icon: '物',
  description: '物理专项预设：公式推导与错题复盘',
  prompt: [
    '## 学习策略',
    '- 先列出物理量定义与适用条件。',
    '- 再分步推导关键公式并说明依据。',
    '- 最后给出典型例题与易错点。'
  ].join('\n'),
  tools: ['library-search', 'drawing'],
  maxCharacters: '1200',
  contentLimits: '只保留关键推导与例题，不展开无关背景',
  style: '严谨、分步、物理量单位规范',
  mustInclude: ['物理量定义', '关键公式推导', '典型例题'],
  mustAvoid: ['跳步推导', '编造实验数据']
});
export const CUSTOM_DESCRIPTION_EDITED = `${CUSTOM_PRESET.description}（已编辑）`;

export function nowIso() {
  return new Date().toISOString();
}

export function createVerificationContext(options, { root, log }) {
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
    state1: createState(),
    state2: createState(),
    errors: [],
    bugs: [],
    tempRoot: null,
    dataRoot: null,
    profileDir: null,
    downloadDir: null,
    downloadBehaviorMethod: null,
    server: null,
    serverRequests: [],
    tempRemoved: false,
    client1: null,
    client2: null,
    assertAlive1: null,
    assertAlive2: null,
    workspaceId: null,
    model: null,
    initialSnapshot: null,
    initialMathPreset: null,
    customPreset: null,
    threadB: null,
    firstText: null,
    secondText: null,
    downloadedFile: null,
    evidence: {
      ok: false,
      generatedAt: nowIso(),
      durationMs: 0,
      script: 'scripts/verify-presets-ui.mjs',
      command: options.command ?? 'node scripts/verify-presets-ui.mjs',
      viewport: { width: options.width, height: options.height, devicePixelRatio: 1 },
      presets: { initial: null, persisted: null },
      home: { initial: null, updated: null, launch: null, screenshots: {} },
      management: {
        initialPage: null,
        tabs: null,
        builtinCards: null,
        customPreset: null,
        pinning: null,
        copyDelete: null,
        editCustom: null,
        builtinEditRestore: null,
        export: null,
        import: null,
        screenshots: {}
      },
      chat: {
        modelConfig: null,
        threads: null,
        firstRound: null,
        presetSwitch: null,
        secondRound: null,
        persistence: null,
        dark: null,
        light: null,
        screenshots: {}
      },
      restart: { boot: null, workspace: null, thirdRound: null },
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
    }
  };
}

export function getPresetSnapshotOf(ctx, client) {
  return ev(client, 'window.workbench.getPresetSnapshot()', ctx.options.timeoutMs, true);
}

export function getChatSnapshot(ctx, client, workspaceId) {
  return ev(
    client,
    `window.workbench.getChatSnapshot({ mode: 'exam', workspaceId: ${JSON.stringify(workspaceId)} })`,
    ctx.options.timeoutMs,
    true
  );
}

export function getSettingSnapshot(ctx, client) {
  return ev(client, 'window.workbench.getSnapshot()', ctx.options.timeoutMs, true);
}

export async function waitForChatSnapshot(ctx, client, assertAlive, workspaceId, predicate, description) {
  const deadline = Date.now() + ctx.options.timeoutMs;
  let last = null;
  for (;;) {
    assertAlive();
    last = await getChatSnapshot(ctx, client, workspaceId);
    if (predicate(last)) return last;
    if (Date.now() >= deadline) {
      throw new Error(`等待${description}超时（${ctx.options.timeoutMs}ms）；最后快照：${JSON.stringify(last)?.slice(0, 600)}`);
    }
    await sleep(150);
  }
}

export async function waitForJsonFile(ctx, filePath, predicate, description) {
  const deadline = Date.now() + ctx.options.timeoutMs;
  let lastError = null;
  for (;;) {
    try {
      const raw = await readFile(filePath);
      const parsed = JSON.parse(raw.toString('utf8'));
      if (predicate(parsed)) return { parsed, raw };
    } catch (error) {
      lastError = errorMessage(error);
    }
    if (Date.now() >= deadline) {
      throw new Error(`等待${description}超时（${ctx.options.timeoutMs}ms）${lastError ? `；最后错误：${lastError}` : ''}`);
    }
    await sleep(150);
  }
}

export async function waitForPinState(ctx, client, expectedIds, expectedSummary, description) {
  const deadline = Date.now() + ctx.options.timeoutMs;
  let lastState = null;
  let lastSnapshotIds = null;
  for (;;) {
    const state = await ev(client, PIN_STATE_EXPRESSION, ctx.options.timeoutMs);
    const snapshot = await getPresetSnapshotOf(ctx, client);
    lastState = state;
    lastSnapshotIds = snapshot?.pinnedPresetIds ?? null;
    const checkedNames = (state?.pins ?? []).filter((pin) => pin.checked).map((pin) => pin.name);
    if (
      state?.summary === expectedSummary &&
      JSON.stringify(lastSnapshotIds) === JSON.stringify(expectedIds) &&
      checkedNames.length === expectedIds.length
    ) {
      return { state, snapshot };
    }
    if (Date.now() >= deadline) {
      throw new Error(
        `等待${description}超时：期望 ${expectedSummary} / ${JSON.stringify(expectedIds)}，实际 ${JSON.stringify(
          state?.summary
        )} / ${JSON.stringify(lastSnapshotIds)}（${JSON.stringify(checkedNames)}）`
      );
    }
    await sleep(120);
  }
}

export async function sendUiMessage(ctx, client, assertAlive, text, expectedMarker) {
  const set = await ev(client, setTextareaExpression(text), ctx.options.timeoutMs);
  assert(set === true, `无法写入输入框：${text}`);
  await waitForCondition(client, composeReadyExpression(text), {
    timeoutMs: ctx.options.timeoutMs,
    description: `输入内容 ${text} 并等待发送按钮可用`,
    beforePoll: assertAlive
  });
  const clicked = await ev(client, clickButtonByTextExpression('发送'), ctx.options.timeoutMs);
  assert(clicked?.clicked === true, `点击发送失败：${JSON.stringify(clicked)}`);
  await waitForCondition(client, assistantDoneExpression(expectedMarker), {
    timeoutMs: ctx.options.timeoutMs,
    description: `助手回答完成（包含「${expectedMarker}」与「本地模拟流式回答完成」）`,
    beforePoll: assertAlive
  });
  await sleep(180);
}

/** 只取对话请求；每日灵感等其它模型请求不含聊天系统提示中的「当前预设：」。 */
export function chatRequests(ctx) {
  return ctx.server.requests.filter((request) =>
    (request.messages ?? []).some(
      (message) => message.role === 'system' && message.content.includes('当前预设：')
    )
  );
}

export function presetFieldsOf(preset) {
  return {
    name: preset.name,
    description: preset.description,
    icon: preset.icon,
    prompt: preset.prompt,
    tools: [...preset.tools],
    outputConstraints: {
      maxCharacters: preset.outputConstraints.maxCharacters,
      contentLimits: preset.outputConstraints.contentLimits,
      style: preset.outputConstraints.style,
      mustInclude: [...preset.outputConstraints.mustInclude],
      mustAvoid: [...preset.outputConstraints.mustAvoid]
    },
    defaultModelConfigId: preset.defaultModelConfigId ?? null
  };
}

export function expectedCustomDraftFromFields(fields) {
  return {
    name: fields.name,
    description: fields.description,
    icon: fields.icon,
    prompt: fields.prompt,
    tools: [...fields.tools],
    outputConstraints: {
      maxCharacters: Number(fields.maxCharacters),
      contentLimits: fields.contentLimits,
      style: fields.style,
      mustInclude: [...fields.mustInclude],
      mustAvoid: [...fields.mustAvoid]
    },
    defaultModelConfigId: null
  };
}

export function assertPresetFieldsEqual(actual, expected, label) {
  assert(
    JSON.stringify(presetFieldsOf(actual)) === JSON.stringify(expected),
    `${label}字段不符：期望 ${JSON.stringify(expected)}，实际 ${JSON.stringify(presetFieldsOf(actual))}`
  );
}

export function isWithinViewport(rect, width, height) {
  return (
    rect &&
    rect.width > 0 &&
    rect.height > 0 &&
    rect.left >= -0.5 &&
    rect.right <= width + 0.5 &&
    rect.top >= -0.5 &&
    rect.bottom <= height + 0.5
  );
}
