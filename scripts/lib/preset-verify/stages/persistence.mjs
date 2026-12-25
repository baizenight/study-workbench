// 持久化阶段：重启 Electron 校验置顶/预设/主题/线程预设恢复，并继续第三轮对话校验历史与数学策略。
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { assert, sleep } from '../../electron-harness.mjs';
import { cleanupRuntime, waitForCondition } from '../../digest-verify/runtime.mjs';
import { sha256Hex } from '../../chat-markdown-verify/helpers.mjs';
import {
  CHAT_UI_STATE_EXPRESSION,
  HOME_PRESETS_EXPRESSION,
  HOME_READY_EXPRESSION,
  chatCountsExpression,
  workspacePresetReadyExpression
} from '../probes.mjs';
import {
  THEME_BODY_BACKGROUND,
  clickSelector,
  ensureTheme,
  ev,
  openAppSession
} from '../ui.mjs';
import {
  CUSTOM_PRESET,
  MODEL_ID,
  UPDATED_PINNED_IDS,
  UPDATED_PINNED_NAMES,
  assertPresetFieldsEqual,
  chatRequests,
  getChatSnapshot,
  getPresetSnapshotOf,
  presetFieldsOf,
  sendUiMessage,
  waitForJsonFile
} from '../context.mjs';

export async function runPersistenceChecks(ctx) {
  const { log, options, runner } = ctx;

  await runner.check('重启 Electron（同一隔离数据目录）：置顶、自定义与导入预设、主题与对话预设持久化', async () => {
    await cleanupRuntime(ctx.state1, { log });
    await sleep(500);
    const opened = await openAppSession(ctx, ctx.state2);
    ctx.client2 = opened.client;
    ctx.assertAlive2 = opened.assertAlive;
    await waitForCondition(ctx.client2, HOME_READY_EXPRESSION, {
      timeoutMs: options.timeoutMs,
      description: '重启后主页置顶按钮渲染完成',
      beforePoll: ctx.assertAlive2
    });
    const bootTheme = await ensureTheme(ctx, ctx.client2, ctx.assertAlive2, 'light', '重启后主页（亮色主题持久化）');
    const home = await ev(ctx.client2, HOME_PRESETS_EXPRESSION, options.timeoutMs);
    const homeNames = home.buttons.map((button) => button.name);
    assert(
      JSON.stringify(homeNames) === JSON.stringify(UPDATED_PINNED_NAMES),
      `重启后主页置顶应保持 数学/语言/水课，实际 ${JSON.stringify(homeNames)}`
    );
    assert(home.buttons.every((button) => button.disabled === false), '重启后主页置顶按钮应保持可点击');
    const snapshot = await getPresetSnapshotOf(ctx, ctx.client2);
    assert(
      JSON.stringify(snapshot.pinnedPresetIds) === JSON.stringify(UPDATED_PINNED_IDS),
      `重启后置顶应持久化为 ${JSON.stringify(UPDATED_PINNED_IDS)}，实际 ${JSON.stringify(snapshot.pinnedPresetIds)}`
    );
    assert(snapshot.presets.length === 7, `重启后应有 7 个预设，实际 ${snapshot.presets.length}`);
    const custom = snapshot.presets.find((preset) => preset.name === CUSTOM_PRESET.name);
    const imported = snapshot.presets.find((preset) => preset.name === `${CUSTOM_PRESET.name}（导入）`);
    const math = snapshot.presets.find((preset) => preset.id === 'builtin-math');
    assert(custom && imported && math, '重启后自定义/导入/数学预设应全部存在');
    assertPresetFieldsEqual(custom, presetFieldsOf(ctx.customPreset), '重启后自定义预设');
    assertPresetFieldsEqual(
      imported,
      { ...presetFieldsOf(ctx.customPreset), name: `${CUSTOM_PRESET.name}（导入）` },
      '重启后导入预设'
    );
    assertPresetFieldsEqual(math, presetFieldsOf(ctx.initialMathPreset), '重启后恢复默认的数学预设');
    assert(snapshot.presets.filter((preset) => preset.builtin).length === 5, '重启后内置预设应仍为 5 个');

    const presetsPath = path.join(ctx.dataRoot, 'presets.json');
    const presetsRaw = await readFile(presetsPath);
    const presetsParsed = JSON.parse(presetsRaw.toString('utf8'));
    assert(presetsParsed.version === 1, `presets.json version 应为 1，实际 ${presetsParsed.version}`);
    assert(
      JSON.stringify(presetsParsed.pinnedPresetIds) === JSON.stringify(UPDATED_PINNED_IDS),
      `presets.json pinnedPresetIds 应为 ${JSON.stringify(UPDATED_PINNED_IDS)}，实际 ${JSON.stringify(presetsParsed.pinnedPresetIds)}`
    );
    assert(Array.isArray(presetsParsed.presets) && presetsParsed.presets.length === 7, 'presets.json 应有 7 个预设');
    const diskCustom = presetsParsed.presets.find((preset) => preset.name === CUSTOM_PRESET.name);
    const diskImported = presetsParsed.presets.find((preset) => preset.name === `${CUSTOM_PRESET.name}（导入）`);
    assert(diskCustom && diskImported, 'presets.json 中应包含自定义与导入预设');
    assertPresetFieldsEqual(diskCustom, presetFieldsOf(ctx.customPreset), 'presets.json 自定义预设');
    assertPresetFieldsEqual(
      diskImported,
      { ...presetFieldsOf(ctx.customPreset), name: `${CUSTOM_PRESET.name}（导入）` },
      'presets.json 导入预设'
    );

    ctx.evidence.restart.boot = {
      theme: bootTheme.dataTheme,
      snapshotTheme: bootTheme.snapshotTheme,
      bodyBackground: bootTheme.bodyBackground,
      expectedBodyBackground: THEME_BODY_BACKGROUND.light,
      homeButtons: home.buttons
    };
    ctx.evidence.presets.persisted = {
      presetsJson: {
        relativePath: 'presets.json',
        bytes: presetsRaw.length,
        sha256: sha256Hex(presetsRaw),
        version: presetsParsed.version,
        pinnedPresetIds: presetsParsed.pinnedPresetIds,
        presetCount: presetsParsed.presets.length
      },
      snapshotPinnedPresetIds: snapshot.pinnedPresetIds,
      presetNames: snapshot.presets.map((preset) => preset.name),
      customPersisted: true,
      importedPersisted: true,
      customFields: presetFieldsOf(custom),
      importedFields: presetFieldsOf(imported),
      mathRestoredMatchesDefault: true
    };

    await clickSelector(ctx, ctx.client2, '.workspace-name-button');
    await waitForCondition(ctx.client2, workspacePresetReadyExpression('builtin-math'), {
      timeoutMs: options.timeoutMs,
      description: '重启后进入工作区预设选择恢复为数学（builtin-math）',
      beforePoll: ctx.assertAlive2
    });
    await waitForCondition(ctx.client2, chatCountsExpression(2, 2, 'builtin-math'), {
      timeoutMs: options.timeoutMs,
      description: '重启后工作区恢复两轮历史消息（2 用户 / 2 助手）',
      beforePoll: ctx.assertAlive2
    });
    await sleep(200);
    const ui = await ev(ctx.client2, CHAT_UI_STATE_EXPRESSION, options.timeoutMs);
    assert(ui.hash === '#/workspace', `重启后进入工作区路由应为 #/workspace，实际 ${ui.hash}`);
    assert(ui.presetSelect && !ui.presetSelect.disabled && ui.presetSelect.value === 'builtin-math', '重启后预设选择器应选中数学');
    assert(ui.counts.users === 2 && ui.counts.assistants === 2, '重启后 DOM 应恢复 2 条用户与 2 条助手消息');
    assert(
      ui.userMessages[0].includes(ctx.firstText) && ui.userMessages[1].includes(ctx.secondText),
      '重启后 DOM 用户消息内容不完整'
    );
    assert(
      ui.assistantMessages[0].includes('已收到第 1 轮请求') &&
        ui.assistantMessages[1].includes('已收到第 2 轮请求'),
      '重启后 DOM 助手消息内容不完整'
    );
    assert(ui.noThreadEmptyVisible === false, '重启后工作区不应显示无线程空状态');
    assert(ui.threadItems.length === 1, `重启后侧边栏应恢复 1 个线程，实际 ${JSON.stringify(ui.threadItems)}`);
    const chat = await getChatSnapshot(ctx, ctx.client2, ctx.workspaceId);
    const thread = chat.threads.find((item) => item.id === ctx.threadB);
    assert(chat.activeThreadId === ctx.threadB, `重启后 activeThreadId 应保持线程 B，实际 ${chat.activeThreadId}`);
    assert(thread, '重启后未找到线程 B');
    assert(thread.presetId === 'builtin-math', `重启后线程 B presetId 应为 builtin-math，实际 ${thread.presetId}`);
    assert(thread.messages.length >= 4, `重启后线程 B 消息数应 >=4，实际 ${thread.messages.length}`);
    ctx.evidence.restart.workspace = {
      activeThreadId: chat.activeThreadId,
      threadId: thread.id,
      presetId: thread.presetId,
      messageCount: thread.messages.length,
      domCounts: ui.counts,
      presetSelectValue: ui.presetSelect.value,
      modelSelect: ui.modelSelect,
      threadItems: ui.threadItems,
      userMessages: ui.userMessages,
      assistantMessages: ui.assistantMessages,
      restoredFromDisk: true
    };
  });

  await runner.check('重启后继续第三轮对话：仍使用数学预设与同一线程，携带完整历史', async () => {
    const thirdText = '第三问：重启后继续用数学预设推导';
    await sendUiMessage(ctx, ctx.client2, ctx.assertAlive2, thirdText, '已收到第 3 轮请求');
    const ui = await ev(ctx.client2, CHAT_UI_STATE_EXPRESSION, options.timeoutMs);
    assert(ui.counts.users === 3 && ui.counts.assistants === 3, `第三轮后 DOM 消息数应为 3/3，实际 ${JSON.stringify(ui.counts)}`);
    assert(ui.presetSelect.value === 'builtin-math', '第三轮后预设选择器应保持数学');
    assert(
      ui.userMessages[0].includes(ctx.firstText) &&
        ui.userMessages[1].includes(ctx.secondText) &&
        ui.userMessages[2].includes(thirdText),
      '第三轮 DOM 用户消息不完整'
    );
    assert(
      ui.assistantMessages[0].includes('已收到第 1 轮请求') &&
        ui.assistantMessages[1].includes('已收到第 2 轮请求') &&
        ui.assistantMessages[2].includes('已收到第 3 轮请求'),
      '第三轮 DOM 助手消息不完整'
    );
    const chat = await getChatSnapshot(ctx, ctx.client2, ctx.workspaceId);
    const thread = chat.threads.find((item) => item.id === ctx.threadB);
    assert(thread, '第三轮后未找到线程 B');
    assert(thread.presetId === 'builtin-math', `第三轮后线程 presetId 应为 builtin-math，实际 ${thread.presetId}`);
    assert(thread.messages.length >= 6, `第三轮后线程消息数应 >=6，实际 ${thread.messages.length}`);
    const chatRequestsAfterThird = chatRequests(ctx);
    assert(chatRequestsAfterThird.length === 3, `模拟模型服务应累计收到 3 次对话请求，实际 ${chatRequestsAfterThird.length}`);
    const req3 = chatRequestsAfterThird[2];
    assert(req3.model === MODEL_ID, `第三轮请求模型应为 ${MODEL_ID}，实际 ${req3.model}`);
    assert(req3.authorizationPresent === true, '第三轮请求应携带 API Key 认证头');
    assert(req3.messages[0]?.role === 'system', '第三轮请求第一项应为 system');
    assert(req3.messageCount >= 6, `第三轮请求消息数应 >=6，实际 ${req3.messageCount}`);
    const systemPrompt3 = req3.messages[0].content;
    const checks = {
      systemHasCurrentPresetMath: systemPrompt3.includes('当前预设：数学'),
      systemHasDefinition: systemPrompt3.includes('定义'),
      systemHasFormula: systemPrompt3.includes('公式'),
      systemHasDerivation: systemPrompt3.includes('推导'),
      historyHasFirstQuestion: req3.messages.some(
        (message) => message.role === 'user' && message.content.includes(ctx.firstText)
      ),
      historyHasSecondQuestion: req3.messages.some(
        (message) => message.role === 'user' && message.content.includes(ctx.secondText)
      ),
      historyHasThirdQuestion: req3.messages.some(
        (message) => message.role === 'user' && message.content.includes(thirdText)
      ),
      historyHasTwoAssistantReplies: req3.messages.filter((message) => message.role === 'assistant').length >= 2
    };
    for (const [key, value] of Object.entries(checks)) {
      assert(value === true, `第三轮请求校验失败：${key}=${value}`);
    }
    const threadsPath = path.join(ctx.dataRoot, 'workspaces', 'exam', ctx.workspaceId, 'threads', 'threads.json');
    const disk = await waitForJsonFile(
      ctx,
      threadsPath,
      (parsed) => {
        const diskThread = Array.isArray(parsed.threads)
          ? parsed.threads.find((item) => item.id === ctx.threadB)
          : null;
        return (
          diskThread?.presetId === 'builtin-math' &&
          Array.isArray(diskThread.messages) &&
          diskThread.messages.length >= 6
        );
      },
      '重启后第三轮消息落盘 threads.json'
    );
    const diskThread = disk.parsed.threads.find((item) => item.id === ctx.threadB);
    ctx.evidence.restart.thirdRound = {
      thirdText,
      domCounts: ui.counts,
      snapshotMessageCount: thread.messages.length,
      snapshotPresetId: thread.presetId,
      request: {
        index: req3.index,
        model: req3.model,
        authorizationPresent: req3.authorizationPresent,
        messageCount: req3.messageCount,
        roles: req3.messages.map((message) => message.role),
        systemPromptLength: systemPrompt3.length,
        checks
      },
      threadsJson: {
        relativePath: `workspaces/exam/${ctx.workspaceId}/threads/threads.json`,
        activeThreadId: disk.parsed.activeThreadId,
        threadBPresetId: diskThread.presetId,
        threadBMessageCount: diskThread.messages.length,
        bytes: disk.raw.length,
        sha256: sha256Hex(disk.raw)
      }
    };
  });
}
