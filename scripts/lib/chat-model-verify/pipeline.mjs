// Ticket 03c 真机验收主流程：模型配置清单、Composer 模型切换、上下文保留、重启持久化与暗/亮截图。
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  assert,
  captureScreenshot,
  createCheckRunner,
  errorMessage,
  evaluate,
  readPngDimensions,
  removeDirectory,
  runBuild,
  sleep,
  verifyBuildOutputs
} from '../electron-harness.mjs';
import {
  applyViewport,
  cleanupRuntime,
  connectPageSession,
  createAliveChecker,
  createState,
  spawnElectronInstance,
  waitForCondition,
  waitForPageReady
} from '../digest-verify/runtime.mjs';
import { navigateToWorkspace, reloadPage } from '../chat-markdown-verify/browser.mjs';
import { createMonitor, isExternalUrl, sha256Hex, toRepoRelativePosixPath, uniqueSorted } from '../chat-markdown-verify/helpers.mjs';
import { startMockOpenAiServer } from './mock-openai-server.mjs';
import {
  assistantFinishedExpression,
  clickButtonByTextExpression,
  COLLECT_CHAT_MODEL_EVIDENCE_EXPRESSION,
  composeReadyExpression,
  CHAT_SHELL_READY_EXPRESSION,
  GUIDANCE_EXPRESSION,
  selectModelExpression,
  selectOptionsExpression,
  setTextareaExpression,
  setThemeExpression
} from './probes.mjs';
import { ev, openAppSession, navigateAndWait, reloadAndOpenWorkspace, getChatSnapshot, sendUiMessage, captureEvidenceScreenshot, createVerificationContext, TEMP_PREFIX, EVIDENCE_RELATIVE_PATH, MODEL_A_NAME, MODEL_B_NAME, MODEL_A_ID, MODEL_B_ID } from './support.mjs';

async function runChecks(ctx) {
  const { log, options, monitor, runner } = ctx;
  let server;
  try {
    await runner.check('构建并校验产物', async () => {
      if (!options.skipBuild) await runBuild(ctx.root, { log });
      await verifyBuildOutputs(ctx.root);
    });
    ctx.tempRoot = await mkdtemp(path.join(os.tmpdir(), TEMP_PREFIX));
    ctx.dataRoot = path.join(ctx.tempRoot, 'data');
    ctx.profileDir = path.join(ctx.tempRoot, 'profile');
    await mkdir(ctx.dataRoot, { recursive: true });
    await mkdir(ctx.profileDir, { recursive: true });
    for (const state of [ctx.state1, ctx.state2]) {
      state.dataRoot = ctx.dataRoot;
      state.profileDir = ctx.profileDir;
      state.keepData = options.keepData;
      state.tempRoot = null;
    }
    server = await startMockOpenAiServer();

    await runner.check('首次启动并验证无模型配置时的清晰指引', async () => {
      const opened = await openAppSession(ctx, ctx.state1);
      ctx.client1 = opened.client;
      ctx.assertAlive1 = opened.assertAlive;
      const snapshot = await ev(ctx.client1, 'window.workbench.getSnapshot()', options.timeoutMs, true);
      const workspaces = Array.isArray(snapshot?.workspaces) ? snapshot.workspaces : [];
      const selectedId = snapshot?.settings?.selectedWorkspaceByMode?.exam;
      const exam = workspaces.find((w) => w?.id === selectedId) ?? workspaces.find((w) => w?.mode === 'exam');
      assert(exam && typeof exam.id === 'string', '未找到默认备考工作区');
      ctx.workspaceId = exam.id;
      assert(snapshot.modelConfigs.length === 0, '初始不应存在模型配置');
      await ev(ctx.client1, setThemeExpression('dark'), options.timeoutMs, true);
      await ev(
        ctx.client1,
        `window.workbench.selectWorkspace({ mode: 'exam', id: ${JSON.stringify(exam.id)} })`,
        options.timeoutMs,
        true
      );
      await reloadAndOpenWorkspace(ctx, ctx.client1, ctx.assertAlive1);
      const guidance = await ev(ctx.client1, GUIDANCE_EXPRESSION, options.timeoutMs);
      assert(guidance, '未找到模型选择器或 Composer');
      assert(guidance.selectorDisabled === true, '无模型配置时模型选择器应禁用');
      assert(guidance.guidanceVisible === true, `无模型配置时应显示配置指引：${JSON.stringify(guidance)}`);
      ctx.evidence.guidance = guidance;
      await captureEvidenceScreenshot(
        ctx,
        ctx.client1,
        'dark',
        `chat-model-guidance-dark-${options.width}x${options.height}.png`,
        'guidanceScreenshot'
      );
    });

    await runner.check('创建 A/B 两个模型配置并刷新到模型选择器（默认项 + 两个已配置模型）', async () => {
      const created = await ev(
        ctx.client1,
        `(async () => {
          await window.workbench.createModelConfig({
            name: ${JSON.stringify(MODEL_A_NAME)},
            providerTemplateId: 'ollama',
            baseUrl: ${JSON.stringify(server.baseUrl)},
            model: ${JSON.stringify(MODEL_A_ID)}
          });
          await window.workbench.createModelConfig({
            name: ${JSON.stringify(MODEL_B_NAME)},
            providerTemplateId: 'ollama',
            baseUrl: ${JSON.stringify(server.baseUrl)},
            model: ${JSON.stringify(MODEL_B_ID)}
          });
          return window.workbench.getSnapshot();
        })()`,
        options.timeoutMs,
        true
      );
      assert(created.modelConfigs?.length === 2, `模型配置数量应为 2：${JSON.stringify(created.modelConfigs)}`);
      const modelA = created.modelConfigs.find((c) => c.model === MODEL_A_ID);
      const modelB = created.modelConfigs.find((c) => c.model === MODEL_B_ID);
      assert(modelA && modelB, '未找到 A/B 模型配置');
      assert(created.defaultModelConfigId === modelA.id, '首次配置应成为默认模型');
      assert(!JSON.stringify(created).includes('sk-'), '快照不应包含密钥');
      ctx.modelA = { id: modelA.id, name: modelA.name, model: modelA.model };
      ctx.modelB = { id: modelB.id, name: modelB.name, model: modelB.model };
      ctx.evidence.modelCatalog = { defaultModelConfigId: created.defaultModelConfigId, models: ctx.evidence.modelCatalog?.models ?? [ctx.modelA, ctx.modelB] };
      await reloadAndOpenWorkspace(ctx, ctx.client1, ctx.assertAlive1);
      const clicked = await ev(ctx.client1, clickButtonByTextExpression('新建对话'), options.timeoutMs);
      assert(clicked?.clicked === true, `新建对话失败：${JSON.stringify(clicked)}`);
      const expectedOptions = ['默认模型', MODEL_A_NAME, MODEL_B_NAME];
      await waitForCondition(
        ctx.client1,
        `(() => {
          const sel = document.querySelector('select[aria-label="模型选择"]');
          if (!sel || sel.disabled) return false;
          const labels = Array.from(sel.options).map((o) => String(o.textContent || '').trim());
          return ${JSON.stringify(expectedOptions)}.every((label) => labels.includes(label)) && sel.value === '';
        })()`,
        {
          timeoutMs: options.timeoutMs,
          description: '模型选择器列出默认项与两个已配置模型',
          beforePoll: ctx.assertAlive1
        }
      );
      const optionsNow = await ev(ctx.client1, selectOptionsExpression(), options.timeoutMs);
      const thread = (await getChatSnapshot(ctx, ctx.client1, ctx.workspaceId)).threads[0];
      assert(thread, '新建对话线程未创建');
      ctx.threadId = thread.id;
      ctx.evidence.modelCatalog = { ...ctx.evidence.modelCatalog, selectorOptions: optionsNow.options };
    });

    await runner.check('首轮发送使用默认模型 A，切换模型 B 后次轮使用 B 且保留完整上下文', async () => {
      const firstText = '第一问：请解释牛顿第一定律';
      await sendUiMessage(ctx, ctx.client1, ctx.assertAlive1, firstText, `模型 ${MODEL_A_ID} 已收到第 1 轮请求`);
      assert(server.requests.length === 1, `模拟服务应收到 1 次请求，实际 ${server.requests.length}`);
      const req1 = server.requests[0];
      assert(req1.model === MODEL_A_ID, `首轮请求模型应为 ${MODEL_A_ID}，实际 ${req1.model}`);
      assert(req1.stream === true, '请求应启用流式输出');
      assert(req1.messages.some((m) => m.role === 'system' && m.content.includes('备考学习助手')), '系统提示词未进入模型请求');
      assert(req1.messages.some((m) => m.role === 'user' && m.content.includes(firstText)), '首轮用户消息缺失');
      assert(req1.path === '/v1/chat/completions', `OpenAI 兼容路径异常：${req1.path}`);

      const switched = await ev(ctx.client1, selectModelExpression(ctx.modelB.id), options.timeoutMs);
      assert(switched === true, '切换模型 B 失败');
      await waitForCondition(
        ctx.client1,
        `document.querySelector('select[aria-label="模型选择"]')?.value === ${JSON.stringify(ctx.modelB.id)}`,
        { timeoutMs: options.timeoutMs, description: '选择器值更新为模型 B', beforePoll: ctx.assertAlive1 }
      );
      const snapshotB = await getChatSnapshot(ctx, ctx.client1, ctx.workspaceId);
      assert(snapshotB.threads[0]?.modelConfigId === ctx.modelB.id, '线程未持久化模型 B 选择');

      const secondText = '第二问：继续讲惯性';
      await sendUiMessage(ctx, ctx.client1, ctx.assertAlive1, secondText, `模型 ${MODEL_B_ID} 已收到第 2 轮请求`);
      assert(server.requests.length === 2, `模拟服务应收到 2 次请求，实际 ${server.requests.length}`);
      const req2 = server.requests[1];
      assert(req2.model === MODEL_B_ID, `切换后请求模型应为 ${MODEL_B_ID}，实际 ${req2.model}`);
      const contents = req2.messages.map((m) => m.content);
      assert(req2.messages.length >= 4, `第二轮应携带历史上下文，实际消息数 ${req2.messages.length}`);
      assert(contents.some((c) => c.includes(firstText)), '第二轮请求缺少首轮用户消息');
      assert(contents.some((c) => c.includes(`模型 ${MODEL_A_ID} 已收到第 1 轮请求`)), '第二轮请求缺少首轮助手回答');
      assert(contents.some((c) => c.includes(secondText)), '第二轮请求缺少第二轮用户消息');

      await ev(ctx.client1, selectModelExpression(''), options.timeoutMs);
      await waitForCondition(
        ctx.client1,
        `document.querySelector('select[aria-label="模型选择"]')?.value === ''`,
        { timeoutMs: options.timeoutMs, description: '切回默认模型项', beforePoll: ctx.assertAlive1 }
      );
      const cleared = await getChatSnapshot(ctx, ctx.client1, ctx.workspaceId);
      assert(cleared.threads[0]?.modelConfigId === undefined, '切回默认项应移除线程 modelConfigId');
      await ev(ctx.client1, selectModelExpression(ctx.modelB.id), options.timeoutMs);
      await waitForCondition(
        ctx.client1,
        `document.querySelector('select[aria-label="模型选择"]')?.value === ${JSON.stringify(ctx.modelB.id)}`,
        { timeoutMs: options.timeoutMs, description: '重新选择模型 B 以验证持久化', beforePoll: ctx.assertAlive1 }
      );
      ctx.evidence.conversation = {
        firstRequest: { model: req1.model, path: req1.path, messageCount: req1.messages.length, stream: req1.stream },
        secondRequest: {
          model: req2.model,
          path: req2.path,
          messageCount: req2.messages.length,
          containsFirstUser: contents.some((c) => c.includes(firstText)),
          containsFirstAssistant: contents.some((c) => c.includes(`模型 ${MODEL_A_ID} 已收到第 1 轮请求`))
        }
      };
    });

    for (const theme of ['dark', 'light']) {
      await runner.check(`${theme === 'dark' ? '暗色' : '亮色'}主题：模型选择器布局、对话内容与 ${options.width}x${options.height} 截图`, async () => {
        await ev(ctx.client1, setThemeExpression(theme), options.timeoutMs, true);
        await reloadAndOpenWorkspace(
          ctx,
          ctx.client1,
          ctx.assertAlive1,
          `(() => {
            const sel = document.querySelector('select[aria-label="模型选择"]');
            if (!sel || sel.value !== ${JSON.stringify(ctx.modelB.id)}) return false;
            const assistants = document.querySelectorAll('.chat-message-assistant');
            return assistants.length >= 2 && document.documentElement.dataset.theme === ${JSON.stringify(theme)};
          })()`,
          `${theme} 主题重载后对话与模型选择恢复`
        );
        const report = await ev(ctx.client1, COLLECT_CHAT_MODEL_EVIDENCE_EXPRESSION, options.timeoutMs);
        assert(report, '模型选择证据采集返回空');
        assert(report.theme === theme, `dataset.theme 应为 ${theme}，实际 ${report.theme}`);
        assert(report.selector && report.selector.value === ctx.modelB.id, '重载后模型选择值应保持模型 B');
        assert(report.selector.options.length === 3, `选择器应有 3 个选项，实际 ${report.selector.options.length}`);
        assert(report.assistantMessages.length >= 2, '重载后应恢复两条助手回答');
        const r = report.selector.rect;
        assert(r && r.width > 0 && r.height > 0, '模型选择器尺寸非法');
        assert(r.left >= -0.5 && r.right <= options.width + 0.5 && r.top >= -0.5 && r.bottom <= options.height + 0.5, '模型选择器超出视口');
        assert(report.overflowX === false && report.overflowY === false, `页面出现滚动溢出：${JSON.stringify(report)}`);
        assert(report.composerOverflowX === false, 'Composer 出现横向溢出');
        await captureEvidenceScreenshot(
          ctx,
          ctx.client1,
          theme,
          `chat-model-${theme}-${options.width}x${options.height}.png`,
          theme
        );
        ctx.evidence[theme] = { ...report, screenshot: ctx.evidence[theme] };
      });
    }

    await runner.check('重启 Electron 后线程模型选择仍为 B，后续消息继续使用 B 并携带历史', async () => {
      ctx.state1.tempRoot = null;
      await cleanupRuntime(ctx.state1, { log });
      await sleep(400);
      const opened = await openAppSession(ctx, ctx.state2);
      ctx.client2 = opened.client;
      ctx.assertAlive2 = opened.assertAlive;
      await navigateAndWait(
        ctx,
        ctx.client2,
        ctx.assertAlive2,
        `(() => {
          const sel = document.querySelector('select[aria-label="模型选择"]');
          const assistants = document.querySelectorAll('.chat-message-assistant');
          return Boolean(sel && sel.value === ${JSON.stringify(ctx.modelB.id)} && assistants.length >= 2);
        })()`,
        '重启后模型选择器与历史消息恢复'
      );
      const snapshot = await getChatSnapshot(ctx, ctx.client2, ctx.workspaceId);
      const thread = snapshot.threads.find((t) => t.id === ctx.threadId);
      assert(thread, '重启后对话线程丢失');
      assert(thread.modelConfigId === ctx.modelB.id, `重启后线程模型选择应为 B，实际 ${thread.modelConfigId}`);
      const requestCountBefore = server.requests.length;
      const thirdText = '重启后第三问：继续解释';
      await sendUiMessage(ctx, ctx.client2, ctx.assertAlive2, thirdText, `模型 ${MODEL_B_ID} 已收到第 ${requestCountBefore + 1} 轮请求`);
      const req = server.requests.at(-1);
      assert(req.model === MODEL_B_ID, `重启后请求模型应为 ${MODEL_B_ID}，实际 ${req.model}`);
      assert(req.messages.some((m) => m.content.includes('第一问')), '重启后上下文缺少第一问');
      assert(req.messages.some((m) => m.content.includes('第二问')), '重启后上下文缺少第二问');
      assert(req.messages.some((m) => m.content.includes(thirdText)), '重启后上下文缺少第三问');
      ctx.evidence.restart = {
        persistedModelConfigId: thread.modelConfigId,
        requestModel: req.model,
        messageCount: req.messages.length,
        hasHistory: true
      };
    });

    await runner.check('页面仅请求本地资源，无外部网络、异常或控制台错误', async () => {
      const requests = monitor.requests;
      const external = uniqueSorted([...monitor.externalRequests, ...requests.filter(isExternalUrl)]);
      assert(external.length === 0, `出现外部请求：${external.join(', ')}`);
      assert(monitor.exceptions.length === 0, `页面异常：${JSON.stringify(monitor.exceptions)}`);
      assert(monitor.consoleErrors.length === 0, `控制台错误：${JSON.stringify(monitor.consoleErrors)}`);
      assert(monitor.logErrors.length === 0, `日志错误：${JSON.stringify(monitor.logErrors)}`);
      assert(monitor.dialogs.length === 0, `出现弹窗：${JSON.stringify(monitor.dialogs)}`);
      ctx.evidence.network = {
        requestCount: requests.length,
        requests: uniqueSorted(requests),
        externalRequests: external,
        mockModelRequests: server.requests.length
      };
    });
  } catch (error) {
    ctx.errors.push({ stage: 'pipeline', message: errorMessage(error) });
  } finally {
    try {
      await cleanupRuntime(ctx.state2, { log });
      await cleanupRuntime(ctx.state1, { log });
    } catch (error) {
      ctx.errors.push({ stage: 'cleanup-runtime', message: errorMessage(error) });
    }
    if (server) await server.close().catch(() => undefined);
    if (!options.keepData && ctx.tempRoot && !ctx.tempRemoved) {
      await removeDirectory(ctx.tempRoot).catch(() => undefined);
      ctx.tempRemoved = true;
    }
  }
}

export async function runVerification(options, { root, log }) {
  const startedAt = Date.now();
  const ctx = createVerificationContext(options, { root, log });
  await runChecks(ctx);
  const evidence = ctx.evidence;
  evidence.durationMs = Date.now() - startedAt;
  evidence.generatedAt = new Date().toISOString();
  evidence.diagnostics = {
    exceptions: ctx.monitor.exceptions,
    consoleErrors: ctx.monitor.consoleErrors,
    logErrors: ctx.monitor.logErrors,
    dialogs: ctx.monitor.dialogs,
    errors: ctx.errors.slice()
  };
  evidence.checks = ctx.runner.checks.map((check) =>
    check.ok ? { name: check.name, ok: true } : { name: check.name, ok: false, error: check.error ?? '未知错误' }
  );
  evidence.ok =
    evidence.checks.length > 0 &&
    evidence.checks.every((c) => c.ok) &&
    evidence.diagnostics.errors.length === 0 &&
    evidence.network.externalRequests.length === 0;
  await mkdir(path.dirname(ctx.evidencePath), { recursive: true });
  await writeFile(ctx.evidencePath, `${JSON.stringify(evidence, null, 2)}\n`, 'utf8');
  return { evidence, evidencePath: ctx.evidencePath, outDir: ctx.outDir };
}
