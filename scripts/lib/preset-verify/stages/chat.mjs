// 对话阶段：从侧边栏进入默认备考工作区新建线程、默认通用预设首轮、Composer 切换数学预设保留上下文、
// 第二轮请求系统提示词校验与暗/亮截图。
import path from 'node:path';
import { assert, sleep } from '../../electron-harness.mjs';
import { waitForCondition } from '../../digest-verify/runtime.mjs';
import { sha256Hex } from '../../chat-markdown-verify/helpers.mjs';
import { clickButtonByTextExpression } from '../../chat-model-verify/probes.mjs';
import {
  CHAT_UI_STATE_EXPRESSION,
  SCROLL_CHAT_BOTTOM_EXPRESSION,
  presetReadyForInputExpression
} from '../probes.mjs';
import {
  captureEvidenceScreenshot,
  clickSelector,
  ensureTheme,
  ev,
  setSelectControlExpression
} from '../ui.mjs';
import {
  MODEL_ID,
  MODEL_NAME,
  chatRequests,
  getChatSnapshot,
  getSettingSnapshot,
  sendUiMessage,
  waitForChatSnapshot,
  waitForJsonFile
} from '../context.mjs';

export async function runChatChecks(ctx) {
  const { options, runner } = ctx;

  await runner.check('工作区新建对话线程：默认通用预设发送第一条消息并完成助手回答', async () => {
    await clickSelector(ctx, ctx.client1, '.workspace-name-button');
    await waitForCondition(
      ctx.client1,
      `(() => window.location.hash === '#/workspace' && Boolean(document.querySelector('.thread-new-button')))()`,
      {
        timeoutMs: options.timeoutMs,
        description: '通过侧边栏进入默认备考工作区',
        beforePoll: ctx.assertAlive1
      }
    );
    const workbenchSnapshot = await getSettingSnapshot(ctx, ctx.client1);
    const examWorkspace =
      workbenchSnapshot.workspaces.find(
        (workspace) => workspace.id === workbenchSnapshot.settings.selectedWorkspaceByMode?.exam
      ) ?? workbenchSnapshot.workspaces.find((workspace) => workspace.mode === 'exam');
    assert(examWorkspace && typeof examWorkspace.id === 'string', '未找到默认备考工作区');
    ctx.workspaceId = examWorkspace.id;
    const chatBefore = await getChatSnapshot(ctx, ctx.client1, ctx.workspaceId);
    assert(chatBefore.threads.length === 0, `新建对话前不应已有对话线程，实际 ${chatBefore.threads.length}`);

    const clicked = await ev(ctx.client1, clickButtonByTextExpression('新建对话'), options.timeoutMs);
    assert(clicked?.clicked === true, `点击新建对话失败：${JSON.stringify(clicked)}`);
    const chatAfterCreate = await waitForChatSnapshot(
      ctx,
      ctx.client1,
      ctx.assertAlive1,
      ctx.workspaceId,
      (chat) =>
        chat.threads.length === 1 &&
        chat.activeThreadId !== null &&
        (chat.threads.find((thread) => thread.id === chat.activeThreadId)?.messages.length ?? -1) === 0,
      '新建首个对话线程并选中'
    );
    ctx.threadB = chatAfterCreate.activeThreadId;
    assert(ctx.threadB, '新建线程后 activeThreadId 为空');
    await waitForCondition(ctx.client1, presetReadyForInputExpression('builtin-general'), {
      timeoutMs: options.timeoutMs,
      description: '新线程输入区就绪且预设选择默认为通用（builtin-general）',
      beforePoll: ctx.assertAlive1
    });
    await sleep(150);
    let ui = await ev(ctx.client1, CHAT_UI_STATE_EXPRESSION, options.timeoutMs);
    const presetOptions = ui.presetSelect.options;
    assert(
      presetOptions.map((option) => option.label).join(',') ===
        '通用,数学,语言,计算机,水课,物理专项,物理专项（导入）',
      `预设选项应包含 7 个预设：${JSON.stringify(presetOptions)}`
    );
    assert(ui.presetSelect.value === 'builtin-general', `新线程默认预设应为 builtin-general，实际 ${ui.presetSelect.value}`);
    assert(ui.threadItems.length === 1, `侧边栏应显示新建的 1 个线程，实际 ${JSON.stringify(ui.threadItems)}`);
    assert(ui.modelSelect && ui.modelSelect.disabled === false, '工作区模型选择器应可用');
    assert(ui.modelSelect.value === '', `模型选择器默认值应为空（跟随默认模型），实际 ${JSON.stringify(ui.modelSelect.value)}`);
    assert(
      ui.modelSelect.options.some((option) => option.label === MODEL_NAME),
      `模型选择器应包含 ${MODEL_NAME}：${JSON.stringify(ui.modelSelect.options)}`
    );
    ctx.evidence.chat.threads = {
      workspaceId: ctx.workspaceId,
      createdFromSidebarButton: true,
      threadsBeforeCreate: chatBefore.threads.length,
      threadB: ctx.threadB,
      threadsAfterCreate: chatAfterCreate.threads.map((thread) => ({
        id: thread.id,
        title: thread.title,
        presetId: thread.presetId ?? null,
        messageCount: thread.messages.length
      })),
      presetOptions,
      modelOptions: ui.modelSelect.options
    };

    const firstText = '第一问：请用通用预设解释牛顿第一定律';
    ctx.firstText = firstText;
    await sendUiMessage(ctx, ctx.client1, ctx.assertAlive1, firstText, '已收到第 1 轮请求');
    ui = await ev(ctx.client1, CHAT_UI_STATE_EXPRESSION, options.timeoutMs);
    const chatAfterFirst = await getChatSnapshot(ctx, ctx.client1, ctx.workspaceId);
    const threadAfterFirst = chatAfterFirst.threads.find((thread) => thread.id === ctx.threadB);
    assert(threadAfterFirst, '第一条消息后未找到线程 B');
    assert(threadAfterFirst.messages.length === 2, `第一轮后线程消息数应为 2，实际 ${threadAfterFirst.messages.length}`);
    assert(threadAfterFirst.presetId === undefined, `新线程未切换预设前不应写入 presetId，实际 ${JSON.stringify(threadAfterFirst.presetId)}`);
    assert(ui.counts.users === 1 && ui.counts.assistants === 1, `第一轮 DOM 消息数应为 1/1，实际 ${JSON.stringify(ui.counts)}`);
    assert(ui.userMessages[0].includes(firstText), '第一轮 DOM 用户消息缺失');
    assert(ui.assistantMessages[0].includes('已收到第 1 轮请求'), '第一轮 DOM 助手回答缺失');
    assert(ui.assistantMessages[0].includes('本地模拟流式回答完成'), '第一轮助手回答未完整结束');
    const chatRequestsAfterFirst = chatRequests(ctx);
    assert(chatRequestsAfterFirst.length === 1, `模拟模型服务应收到 1 次对话请求，实际 ${chatRequestsAfterFirst.length}`);
    const req1 = chatRequestsAfterFirst[0];
    const systemPrompt1 = req1.messages.find((message) => message.role === 'system')?.content ?? '';
    assert(req1.path === '/v1/chat/completions', `首轮请求路径不符：${req1.path}`);
    assert(req1.model === MODEL_ID, `首轮请求模型应为 ${MODEL_ID}，实际 ${req1.model}`);
    assert(req1.stream === true, '首轮请求应启用流式输出');
    assert(req1.authorizationPresent === true, '首轮请求应携带 API Key 认证头');
    assert(req1.messageCount >= 2, `首轮请求消息数应 >=2，实际 ${req1.messageCount}`);
    assert(systemPrompt1.includes('备考学习助手'), '首轮系统提示词缺少基础备考助手提示');
    assert(systemPrompt1.includes('当前预设：通用'), '首轮系统提示词应包含「当前预设：通用」');
    assert(!systemPrompt1.includes('当前预设：数学'), '未切换前系统提示词不应包含数学预设');
    assert(
      req1.messages.some((message) => message.role === 'user' && message.content.includes(firstText)),
      '首轮请求缺少第一条用户消息'
    );
    ctx.evidence.chat.firstRound = {
      firstText,
      domCounts: ui.counts,
      domUserMessages: ui.userMessages,
      domAssistantMessages: ui.assistantMessages,
      snapshotMessageCount: threadAfterFirst.messages.length,
      snapshotPresetId: threadAfterFirst.presetId ?? null,
      request: {
        index: req1.index,
        path: req1.path,
        model: req1.model,
        stream: req1.stream,
        authorizationPresent: req1.authorizationPresent,
        messageCount: req1.messageCount,
        roles: req1.messages.map((message) => message.role),
        systemPromptLength: systemPrompt1.length,
        systemHasBasePrompt: true,
        systemHasGeneralPreset: true,
        systemHasMathPreset: false,
        hasFirstUser: true
      }
    };
  });

  await runner.check('在对话 Composer 切换预设为数学：选择器更新且已有用户/助手消息仍保留', async () => {
    const beforeUi = await ev(ctx.client1, CHAT_UI_STATE_EXPRESSION, options.timeoutMs);
    const beforeChat = await getChatSnapshot(ctx, ctx.client1, ctx.workspaceId);
    const threadBefore = beforeChat.threads.find((thread) => thread.id === ctx.threadB);
    assert(threadBefore.messages.length === 2, '切换前线程应保留 2 条消息');

    const switched = await ev(
      ctx.client1,
      setSelectControlExpression('select[aria-label="预设选择"]', 'builtin-math'),
      options.timeoutMs
    );
    assert(switched?.ok === true, `切换预设选择器失败：${JSON.stringify(switched)}`);
    await waitForCondition(ctx.client1, presetReadyForInputExpression('builtin-math'), {
      timeoutMs: options.timeoutMs,
      description: '预设选择器切换为数学（builtin-math）并恢复可用',
      beforePoll: ctx.assertAlive1
    });
    const chatAfterSwitch = await waitForChatSnapshot(
      ctx,
      ctx.client1,
      ctx.assertAlive1,
      ctx.workspaceId,
      (chat) => chat.threads.find((thread) => thread.id === ctx.threadB)?.presetId === 'builtin-math',
      '对话线程持久化 presetId=builtin-math'
    );
    await sleep(200);
    const afterUi = await ev(ctx.client1, CHAT_UI_STATE_EXPRESSION, options.timeoutMs);
    const threadAfter = chatAfterSwitch.threads.find((thread) => thread.id === ctx.threadB);
    const mathLabel = afterUi.presetSelect.options.find((option) => option.value === 'builtin-math')?.label;
    assert(afterUi.presetSelect.value === 'builtin-math', `切换后选择器值应为 builtin-math，实际 ${afterUi.presetSelect.value}`);
    assert(mathLabel === '数学', `builtin-math 选项标签应为数学，实际 ${mathLabel}`);
    assert(afterUi.presetSelect.disabled === false, '切换后预设选择器应可用');
    assert(afterUi.counts.users === beforeUi.counts.users, `切换后用户消息数应保留：${beforeUi.counts.users} -> ${afterUi.counts.users}`);
    assert(afterUi.counts.assistants === beforeUi.counts.assistants, `切换后助手消息数应保留：${beforeUi.counts.assistants} -> ${afterUi.counts.assistants}`);
    assert(afterUi.counts.users === 1 && afterUi.counts.assistants === 1, '切换后应仍显示 1 条用户消息和 1 条助手消息');
    assert(afterUi.userMessages[0].includes(ctx.firstText), '切换后第一条用户消息内容丢失');
    assert(afterUi.assistantMessages[0].includes('已收到第 1 轮请求'), '切换后第一条助手回答内容丢失');
    assert(afterUi.assistantMessages[0].includes('本地模拟流式回答完成'), '切换后第一条助手回答不完整');
    assert(threadAfter.messages.length === 2, `切换预设不应改变线程消息数，实际 ${threadAfter.messages.length}`);
    assert(threadAfter.presetId === 'builtin-math', `线程 presetId 应为 builtin-math，实际 ${threadAfter.presetId}`);
    ctx.evidence.chat.presetSwitch = {
      fromPresetId: 'builtin-general',
      toPresetId: 'builtin-math',
      selectedLabel: mathLabel,
      domCountsBefore: beforeUi.counts,
      domCountsAfter: afterUi.counts,
      snapshotMessageCountBefore: threadBefore.messages.length,
      snapshotMessageCountAfter: threadAfter.messages.length,
      firstUserRetained: afterUi.userMessages[0].includes(ctx.firstText),
      firstAssistantRetained: afterUi.assistantMessages[0].includes('已收到第 1 轮请求'),
      backendPresetId: threadAfter.presetId
    };
  });

  await runner.check('切换后发送第二条消息：同一线程 messages>=4、presetId=builtin-math，第二轮请求携带数学策略/约束/工具与历史', async () => {
    const secondText = '第二问：继续用数学预设推导公式';
    ctx.secondText = secondText;
    await sendUiMessage(ctx, ctx.client1, ctx.assertAlive1, secondText, '已收到第 2 轮请求');
    const ui = await ev(ctx.client1, CHAT_UI_STATE_EXPRESSION, options.timeoutMs);
    assert(ui.counts.users === 2 && ui.counts.assistants === 2, `第二轮后 DOM 消息数应为 2/2，实际 ${JSON.stringify(ui.counts)}`);
    assert(ui.userMessages[0].includes(ctx.firstText) && ui.userMessages[1].includes(secondText), '第二轮 DOM 用户消息不完整');
    assert(
      ui.assistantMessages[0].includes('已收到第 1 轮请求') &&
        ui.assistantMessages[1].includes('已收到第 2 轮请求') &&
        ui.assistantMessages[1].includes('本地模拟流式回答完成'),
      '第二轮 DOM 助手消息不完整'
    );
    assert(ui.presetSelect.value === 'builtin-math', '第二轮发送后预设选择器应保持数学');
    const chat = await getChatSnapshot(ctx, ctx.client1, ctx.workspaceId);
    const thread = chat.threads.find((item) => item.id === ctx.threadB);
    assert(thread, '第二轮后未找到线程 B');
    assert(thread.presetId === 'builtin-math', `线程 presetId 应为 builtin-math，实际 ${thread.presetId}`);
    assert(thread.messages.length >= 4, `切换预设并发送第二条后线程消息数应 >=4，实际 ${thread.messages.length}`);
    assert(thread.messages.length === 4, `两轮问答后线程消息数应为 4，实际 ${thread.messages.length}`);
    assert(chat.activeThreadId === ctx.threadB, '线程 B 应保持为当前激活线程');
    const chatRequestsAfterSecond = chatRequests(ctx);
    assert(chatRequestsAfterSecond.length === 2, `模拟模型服务应收到 2 次对话请求，实际 ${chatRequestsAfterSecond.length}`);

    const req2 = chatRequestsAfterSecond[1];
    assert(req2.path === '/v1/chat/completions', `第二轮请求路径不符：${req2.path}`);
    assert(req2.model === MODEL_ID, `第二轮请求模型应为 ${MODEL_ID}，实际 ${req2.model}`);
    assert(req2.stream === true, '第二轮请求应启用流式输出');
    assert(req2.authorizationPresent === true, '第二轮请求应携带 API Key 认证头');
    assert(req2.messages[0]?.role === 'system', '第二轮请求第一个消息应为 system');
    assert(req2.messageCount >= 4, `第二轮请求应携带历史上下文，消息数 ${req2.messageCount}`);
    const systemPrompt2 = req2.messages[0].content;
    const systemChecks = {
      systemHasBasePrompt: systemPrompt2.includes('备考学习助手'),
      systemHasCurrentPresetMath: systemPrompt2.includes('当前预设：数学'),
      systemHasDefinition: systemPrompt2.includes('定义'),
      systemHasFormula: systemPrompt2.includes('公式'),
      systemHasDerivation: systemPrompt2.includes('推导'),
      systemHasCompleteExample: systemPrompt2.includes('完整例题'),
      systemHasOutputConstraints:
        systemPrompt2.includes('输出约束') &&
        systemPrompt2.includes('定义或公式') &&
        systemPrompt2.includes('跳过关键推导步骤'),
      systemHasStyle: systemPrompt2.includes('回答风格：严谨、条理清晰，使用规范数学记号'),
      systemHasTools:
        systemPrompt2.includes('工具权限') &&
        systemPrompt2.includes('资料检索') &&
        systemPrompt2.includes('绘图') &&
        systemPrompt2.includes('产物文件写入'),
      hasFirstUserHistory: req2.messages.some(
        (message) => message.role === 'user' && message.content.includes(ctx.firstText)
      ),
      hasFirstAssistantHistory: req2.messages.some(
        (message) => message.role === 'assistant' && message.content.includes('已收到第 1 轮请求')
      ),
      hasSecondUser: req2.messages.some(
        (message) => message.role === 'user' && message.content.includes(secondText)
      )
    };
    for (const [key, value] of Object.entries(systemChecks)) {
      assert(value === true, `第二轮系统提示词/请求校验失败：${key}=${value}；systemPrompt=${JSON.stringify(
        systemPrompt2
      ).slice(0, 1500)}`);
    }

    const threadsRelativePath = `workspaces/exam/${ctx.workspaceId}/threads/threads.json`;
    const threadsPath = path.join(ctx.dataRoot, 'workspaces', 'exam', ctx.workspaceId, 'threads', 'threads.json');
    const disk = await waitForJsonFile(
      ctx,
      threadsPath,
      (parsed) => {
        const diskThread = Array.isArray(parsed.threads)
          ? parsed.threads.find((item) => item.id === ctx.threadB)
          : null;
        return (
          parsed.activeThreadId === ctx.threadB &&
          diskThread?.presetId === 'builtin-math' &&
          Array.isArray(diskThread.messages) &&
          diskThread.messages.length >= 4 &&
          diskThread.messages.some(
            (message) =>
              message.role === 'assistant' &&
              String(message.content || '').includes('本地模拟流式回答完成')
          )
        );
      },
      'threads.json 持久化 presetId=builtin-math 与两轮消息'
    );
    const diskThreadB = disk.parsed.threads.find((item) => item.id === ctx.threadB);
    assert(disk.parsed.threads.length === 1, `threads.json 应仅有 1 个线程，实际 ${disk.parsed.threads.length}`);
    assert(disk.parsed.activeThreadId === ctx.threadB, `threads.json activeThreadId 应为线程 B，实际 ${disk.parsed.activeThreadId}`);
    assert(diskThreadB.presetId === 'builtin-math', `threads.json 线程 B presetId 应为 builtin-math，实际 ${diskThreadB.presetId}`);
    assert(diskThreadB.messages.length >= 4, 'threads.json 线程 B 消息数应 >=4');

    ctx.evidence.chat.secondRound = {
      secondText,
      domCounts: ui.counts,
      domUserMessages: ui.userMessages,
      domAssistantMessages: ui.assistantMessages,
      snapshotMessageCount: thread.messages.length,
      snapshotPresetId: thread.presetId,
      activeThreadId: chat.activeThreadId,
      request: {
        index: req2.index,
        path: req2.path,
        model: req2.model,
        stream: req2.stream,
        authorizationPresent: req2.authorizationPresent,
        messageCount: req2.messageCount,
        roles: req2.messages.map((message) => message.role),
        systemPromptLength: systemPrompt2.length,
        systemChecks
      }
    };
    ctx.evidence.chat.persistence = {
      threadsJson: {
        relativePath: threadsRelativePath,
        bytes: disk.raw.length,
        sha256: sha256Hex(disk.raw),
        activeThreadId: disk.parsed.activeThreadId,
        threadCount: disk.parsed.threads.length,
        threadB: {
          id: diskThreadB.id,
          presetId: diskThreadB.presetId,
          messageCount: diskThreadB.messages.length,
          messageRoles: diskThreadB.messages.map((message) => message.role)
        }
      }
    };
  });

  await runner.check('对话切换预设后暗色与亮色关键视图截图（保留两轮历史消息）', async () => {
    await ensureTheme(ctx, ctx.client1, ctx.assertAlive1, 'dark', '对话切换预设后（暗色）');
    await ev(ctx.client1, SCROLL_CHAT_BOTTOM_EXPRESSION, options.timeoutMs);
    const darkUi = await ev(ctx.client1, CHAT_UI_STATE_EXPRESSION, options.timeoutMs);
    assert(darkUi.theme === 'dark', `对话暗色截图前 data-theme 应为 dark，实际 ${darkUi.theme}`);
    assert(darkUi.hash === '#/workspace', `对话应在工作区路由，实际 ${darkUi.hash}`);
    assert(darkUi.presetSelect.value === 'builtin-math' && !darkUi.presetSelect.disabled, '对话暗色视图预设选择器应为数学且可用');
    assert(darkUi.counts.users === 2 && darkUi.counts.assistants === 2, '对话暗色视图应保留 2 条用户与 2 条助手消息');
    assert(
      darkUi.userMessages[0].includes(ctx.firstText) && darkUi.userMessages[1].includes(ctx.secondText),
      '对话暗色视图两条用户消息应保留'
    );
    assert(
      darkUi.assistantMessages[0].includes('已收到第 1 轮请求') &&
        darkUi.assistantMessages[1].includes('已收到第 2 轮请求'),
      '对话暗色视图两条助手回答应保留'
    );
    const darkShot = await captureEvidenceScreenshot(ctx, ctx.client1, {
      name: 'chat-preset-dark',
      view: '对话切换预设后保留两轮历史消息（暗色）',
      theme: 'dark',
      fileName: `presets-chat-dark-${options.width}x${options.height}.png`
    });
    ctx.evidence.chat.screenshots.dark = darkShot;
    ctx.evidence.chat.dark = {
      theme: darkUi.theme,
      counts: darkUi.counts,
      presetSelectValue: darkUi.presetSelect.value,
      userMessages: darkUi.userMessages,
      assistantMessages: darkUi.assistantMessages,
      threadItems: darkUi.threadItems
    };

    await ensureTheme(ctx, ctx.client1, ctx.assertAlive1, 'light', '对话切换预设后（亮色）');
    await ev(ctx.client1, SCROLL_CHAT_BOTTOM_EXPRESSION, options.timeoutMs);
    const lightUi = await ev(ctx.client1, CHAT_UI_STATE_EXPRESSION, options.timeoutMs);
    assert(lightUi.theme === 'light', `对话亮色截图前 data-theme 应为 light，实际 ${lightUi.theme}`);
    assert(lightUi.hash === '#/workspace', `对话亮色视图应在工作区路由，实际 ${lightUi.hash}`);
    assert(lightUi.presetSelect.value === 'builtin-math' && !lightUi.presetSelect.disabled, '对话亮色视图预设选择器应为数学且可用');
    assert(lightUi.counts.users === 2 && lightUi.counts.assistants === 2, '主题切换后对话消息应保留 2/2');
    assert(
      lightUi.userMessages[0].includes(ctx.firstText) && lightUi.userMessages[1].includes(ctx.secondText),
      '主题切换后两条用户消息应保留'
    );
    assert(
      lightUi.assistantMessages[0].includes('已收到第 1 轮请求') &&
        lightUi.assistantMessages[1].includes('已收到第 2 轮请求'),
      '主题切换后两条助手回答应保留'
    );
    const lightShot = await captureEvidenceScreenshot(ctx, ctx.client1, {
      name: 'chat-preset-light',
      view: '对话切换预设后保留两轮历史消息（亮色）',
      theme: 'light',
      fileName: `presets-chat-light-${options.width}x${options.height}.png`
    });
    ctx.evidence.chat.screenshots.light = lightShot;
    ctx.evidence.chat.light = {
      theme: lightUi.theme,
      counts: lightUi.counts,
      presetSelectValue: lightUi.presetSelect.value,
      userMessages: lightUi.userMessages,
      assistantMessages: lightUi.assistantMessages,
      threadItems: lightUi.threadItems
    };
    const chat = await getChatSnapshot(ctx, ctx.client1, ctx.workspaceId);
    const thread = chat.threads.find((item) => item.id === ctx.threadB);
    assert(thread && thread.presetId === 'builtin-math' && thread.messages.length >= 4, '主题切换后线程预设与消息不应变化');
  });
}
