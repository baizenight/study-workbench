import {
  assert,
  sleep } from '../../electron-harness.mjs';
import { waitForCondition } from '../../digest-verify/runtime.mjs';
import { sha256Hex,
  toRepoRelativePosixPath } from '../../chat-markdown-verify/helpers.mjs';
import {
  captureEvidenceScreenshot,
  ev,
  reloadAndSync,
  setSelectControlExpression,
  setTextControlExpression,
  setupDownloadBehavior,
  waitForFile,
  clickAria,
  clickButtonExact,
  clickSelector
} from '../../preset-verify/ui.mjs';
import { readFile,
  stat,
  writeFile } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {
  API_KEY,
  COMPOSER_SKILLS_PROBE,
  ENABLED_AUTO_SKILLS,
  COMPOSER_OPTION_LABELS,
  MODEL_ID,
  MODEL_NAME,
  SKILL_NAMES,
  SKILLS_PAGE_PROBE
} from '../constants.mjs';
import { pollUntil,
  waitForChatSnapshot,
  waitForSkillSnapshot } from '../context.mjs';
import {
  openSkillsTab,
  probeSkillsPage,
  setFormSelect,
  setFormValue,
  setSkillFileInput,
  toggleSkill
} from '../ui.mjs';
export async function runChatChecks(ctx, runner) {
  const { options, log } = ctx;
  const client = ctx.client1;
  const assertAlive = ctx.assertAlive1;

  await runner.check('输入框技巧入口列出全部已启用技巧，自动技巧也可手动调用并注入本次请求系统提示词', async () => {
    await clickSelector(ctx, client, '.workspace-name-button');
    await waitForCondition(
      client,
      `window.location.hash === '#/workspace' && Boolean(document.querySelector('.chat-panel'))`,
      { timeoutMs: options.timeoutMs, description: '进入备考工作区对话页', beforePoll: assertAlive }
    );
    await clickButtonExact(ctx, client, '新建对话');
    await waitForChatSnapshot(
      ctx,
      client,
      ctx.workspaceId,
      (snapshot) => Boolean(snapshot.activeThreadId) && snapshot.threads.length >= 1,
      '创建对话线程'
    );
    await waitForCondition(
      client,
      `(() => {
        const select = document.querySelector('select[aria-label="技巧选择"]');
        return Boolean(select && !select.disabled);
      })()`,
      { timeoutMs: options.timeoutMs, description: '技巧入口可用', beforePoll: assertAlive }
    );
    const composer = await ev(client, COMPOSER_SKILLS_PROBE, options.timeoutMs);
    const optionLabels = composer.options.map((option) => option.label);
    assert(composer.title === '选择本次调用的技巧', `技巧入口标题不符：${composer.title}`);
    assert(
      JSON.stringify([...optionLabels].sort()) === JSON.stringify([...COMPOSER_OPTION_LABELS].sort()),
      `技巧入口选项不符：${JSON.stringify(optionLabels)}`
    );
    const forbiddenLabels = ['对比表', '费曼复述'];
    for (const label of forbiddenLabels) {
      assert(!optionLabels.includes(label), `停用或自动技巧不应出现在手动入口：${label}`);
    }
    ctx.evidence.chat.composer = {
      title: composer.title,
      optionLabels,
      disabled: composer.disabled,
      excluded: forbiddenLabels
    };

    ctx.server.setMode('manual');
    const requestStart = ctx.server.requests.length;
    const selected = await ev(
      client,
      setSelectControlExpression('select[aria-label="技巧选择"]', 'builtin-socratic'),
      options.timeoutMs
    );
    assert(selected?.ok === true, '无法选择自动技巧苏格拉底提问');
    await waitForCondition(
      client,
      `document.querySelector('select[aria-label="技巧选择"]')?.value === 'builtin-socratic'`,
      { timeoutMs: options.timeoutMs, description: '手动技巧选中', beforePoll: assertAlive }
    );
    const filled = await ev(
      client,
      setTextControlExpression('textarea[aria-label="输入消息"]', '请用苏格拉底提问引导我理解导数。'),
      options.timeoutMs
    );
    assert(filled?.ok === true, '无法填写对话输入框');
    await waitForCondition(client, `Boolean(document.querySelector('.chat-send-button') && !document.querySelector('.chat-send-button').disabled)`, {
      timeoutMs: options.timeoutMs,
      description: '发送按钮可用',
      beforePoll: assertAlive
    });
    await clickSelector(ctx, client, '.chat-send-button');
    await waitForChatSnapshot(
      ctx,
      client,
      ctx.workspaceId,
      (snapshot) => {
        const thread = snapshot.threads.find((item) => item.id === snapshot.activeThreadId);
        return snapshot.threads.length >= 1 && Boolean(thread?.messages.some((m) => m.role === 'assistant' && m.status === 'complete'));
      },
      '手动技巧回答完成'
    );
    assert(ctx.server.requests.length > requestStart, '手动技巧请求未发送到模型服务');
    const request = ctx.server.requests[requestStart];
    const systemPrompt = request.systemPrompt ?? '';
    const toolNames = (request.tools ?? []).map((tool) => tool.function?.name ?? tool.name).sort();
    assert(systemPrompt.includes('## 当前调用技巧：苏格拉底提问'), '系统提示词未注入手动技巧段');
    assert(
      systemPrompt.includes('你正在使用「苏格拉底提问」技巧。'),
      '系统提示词未注入手动技巧指令内容'
    );
    assert(systemPrompt.includes('必须优先服从预设'), '系统提示词缺少预设优先规则');
    assert(systemPrompt.includes('## 当前预设：通用'), '系统提示词应保留当前预设');
    for (const skillId of ENABLED_AUTO_SKILLS) {
      assert(
        toolNames.includes(skillId),
        `已启用自动技巧应作为工具提供：${skillId}（实际 ${JSON.stringify(toolNames)}）`
      );
    }
    assert(
      toolNames.includes('draw_svg') && toolNames.includes('save_artifact'),
      `预设允许的内置工具应保留在工具列表：${JSON.stringify(toolNames)}`
    );
    const manualNames = ['builtin-compare', 'builtin-mindmap', 'builtin-bilingual', 'builtin-essay', 'builtin-cheatsheet'];
    assert(
      manualNames.every((name) => !toolNames.includes(name)),
      '手动技巧不得出现在自动触发工具列表'
    );
    assert(!toolNames.includes('builtin-feynman'), '停用的自动技巧不得进入运行时请求');
    const chatSnapshot = await ev(
      client,
      `window.workbench.getChatSnapshot({ mode: 'exam', workspaceId: ${JSON.stringify(ctx.workspaceId)} })`,
      options.timeoutMs,
      true
    );
    const activeThread = chatSnapshot.threads.find((item) => item.id === chatSnapshot.activeThreadId);
    const lastAssistant = activeThread?.messages.filter((m) => m.role === 'assistant').at(-1);
    assert(
      lastAssistant?.content.includes('已按手动技巧完成回答。'),
      `手动技巧回答内容不符：${JSON.stringify(lastAssistant?.content)}`
    );
    await waitForCondition(
      client,
      `document.querySelector('select[aria-label="技巧选择"]')?.value === ''`,
      { timeoutMs: options.timeoutMs, description: '手动技巧发送后重置', beforePoll: assertAlive }
    );
    ctx.evidence.chat.manualSkill = {
      selectedSkillId: 'builtin-socratic',
      optionLabels,
      systemPromptHasSkillSection: true,
      systemPromptHasSkillInstruction: true,
      systemPromptHasPrecedenceRule: true,
      systemPromptHasPreset: true,
      toolNames,
      assistantText: lastAssistant.content
    };
  });

  await runner.check('自动触发技巧作为工具提供给模型，调用后指令生效；预设约束优先', async () => {
    ctx.server.setMode('auto-tool');
    await waitForCondition(
      client,
      `Boolean(
        document.querySelector('textarea[aria-label="输入消息"]') &&
        !document.querySelector('textarea[aria-label="输入消息"]').disabled
      )`,
      { timeoutMs: options.timeoutMs, description: '第二条消息输入框恢复可用', beforePoll: assertAlive }
    );
    const requestStart = ctx.server.requests.length;
    const filled = await ev(
      client,
      setTextControlExpression('textarea[aria-label="输入消息"]', '请讲解一下导数的几何意义。'),
      options.timeoutMs
    );
    assert(filled?.ok === true, '无法填写第二条对话输入框');
    await waitForCondition(
      client,
      `Boolean(document.querySelector('.chat-send-button') && !document.querySelector('.chat-send-button').disabled)`,
      { timeoutMs: options.timeoutMs, description: '第二次发送按钮可用', beforePoll: assertAlive }
    );
    await clickSelector(ctx, client, '.chat-send-button');
    await waitForChatSnapshot(
      ctx,
      client,
      ctx.workspaceId,
      (snapshot) => {
        const thread = snapshot.threads.find((item) => item.id === snapshot.activeThreadId);
        return Boolean(thread && thread.messages.filter((m) => m.role === 'assistant' && m.status === 'complete').length >= 2);
      },
      '自动技巧工具调用回答完成'
    );
    await pollUntil(
      () => Promise.resolve(ctx.server.requests.length),
      (count) => count >= requestStart + 2,
      { timeoutMs: options.timeoutMs, description: '自动技巧工具调用产生两轮模型请求' }
    );
    const first = ctx.server.requests[requestStart];
    const second = ctx.server.requests[requestStart + 1];
    const firstSystem = first.systemPrompt ?? '';
    const firstTools = first.tools ?? [];
    const firstToolNames = firstTools.map((tool) => tool.function?.name ?? tool.name).sort();
    assert(!firstSystem.includes('## 当前调用技巧：'), '未手动调用时不应注入手动技巧段');
    for (const skillId of ENABLED_AUTO_SKILLS) {
      assert(
        firstToolNames.includes(skillId),
        `已启用自动技巧应作为工具提供：${skillId}（实际 ${JSON.stringify(firstToolNames)}）`
      );
    }
    assert(
      firstToolNames.includes('draw_svg') && firstToolNames.includes('save_artifact'),
      `预设允许的内置工具应保留：${JSON.stringify(firstToolNames)}`
    );
    assert(
      ['builtin-feynman', 'builtin-compare', 'builtin-mindmap', 'builtin-bilingual', 'builtin-essay', 'builtin-cheatsheet'].every(
        (name) => !firstToolNames.includes(name)
      ),
      `停用或手动技巧不得进入自动工具列表：${JSON.stringify(firstToolNames)}`
    );
    const explainTool = firstTools.find(
      (tool) => (tool.function?.name ?? tool.name) === 'builtin-explain'
    );
    const explainDescription = explainTool?.function?.description ?? explainTool?.description ?? '';
    assert(explainDescription.includes('讲解与推导'), '自动技巧工具描述应包含技巧名称');
    assert(explainDescription.includes('必须优先服从预设'), '自动技巧工具描述应包含预设优先规则');
    assert(
      !first.messages.some((message) => message.role === 'tool'),
      '首次请求不应包含工具结果'
    );
    const toolMessage = second.messages.find((message) => message.role === 'tool');
    assert(Boolean(toolMessage), '第二轮模型请求应包含工具结果消息');
    const toolContent = String(toolMessage.content ?? '');
    assert(toolContent.includes('【技巧指令：讲解与推导】'), '工具结果应返回技巧指令');
    assert(toolContent.includes('你正在使用「讲解与推导」技巧。'), '工具结果应包含技巧指令正文');
    assert(toolContent.includes('当前预设「通用」优先'), '工具结果应强调预设输出约束优先');
    assert(second.hasToolResult === true, '第二轮请求应标记包含工具结果');
    const chatSnapshot = await ev(
      client,
      `window.workbench.getChatSnapshot({ mode: 'exam', workspaceId: ${JSON.stringify(ctx.workspaceId)} })`,
      options.timeoutMs,
      true
    );
    const activeThread = chatSnapshot.threads.find((item) => item.id === chatSnapshot.activeThreadId);
    const lastAssistant = activeThread?.messages.filter((m) => m.role === 'assistant').at(-1);
    assert(
      lastAssistant?.content.includes('已按讲解与推导技巧完成回答。'),
      `自动技巧回答内容不符：${JSON.stringify(lastAssistant?.content)}`
    );
    ctx.evidence.chat.autoTool = {
      firstRequestToolNames: firstToolNames,
      explainToolDescriptionHasNameAndPrecedence: true,
      manualSkillNotExposedAsTool: true,
      disabledSkillExcludedFromTools: true,
      toolResult: {
        toolName: 'builtin-explain',
        hasInstruction: true,
        hasPrecedenceRule: true,
        hasPresetPriority: true
      },
      followUpHasToolResult: second.hasToolResult === true,
      assistantText: lastAssistant.content
    };
    const shot = await captureEvidenceScreenshot(ctx, client, {
      name: 'skills-chat-dark',
      view: 'chat',
      theme: 'dark',
      fileName: 'skills-chat-dark-1440x900.png'
    });
    ctx.evidence.chat.screenshots.dark = shot;
  });
}
