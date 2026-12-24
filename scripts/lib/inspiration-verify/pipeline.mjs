// Ticket 10 真机验收编排：真实 Electron + 隔离数据目录 + 本地 mock 模型，覆盖每日灵感全部验收项。
import { access, mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  assert,
  createCheckRunner,
  errorMessage,
  removeDirectory,
  runBuild,
  sleep,
  verifyBuildOutputs
} from '../electron-harness.mjs';
import {
  applyViewport,
  cleanupRuntime,
  createAliveChecker,
  createState,
  waitForCondition,
  waitForPageReady
} from '../digest-verify/runtime.mjs';
import { isExternalUrl, toRepoRelativePosixPath, uniqueSorted } from '../chat-markdown-verify/helpers.mjs';
import {
  captureEvidenceScreenshot,
  clickButtonExact,
  ensureTheme,
  ev,
  openAppSession,
  reloadAndSync
} from '../preset-verify/ui.mjs';
import { MOCK_BATCHES, startMockInspirationServer } from './mock-server.mjs';

export const TEMP_PREFIX = 'study-workbench-10-inspiration-';
export const EVIDENCE_RELATIVE_PATH = path.join('docs', 'ui', 'inspiration-evidence.json');

const MODEL_NAME = '本地灵感验收模型';
const MODEL_ID = 'mock-inspiration-model';

function nowIso() {
  return new Date().toISOString();
}

function localDateKey(date = new Date()) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function createContext(options, { root, log }) {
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
    monitor: {
      requests: [],
      externalRequests: [],
      exceptions: [],
      consoleErrors: [],
      logErrors: [],
      dialogs: []
    },
    state1: createState(),
    state2: createState(),
    errors: [],
    tempRoot: null,
    dataRoot: null,
    profileDir: null,
    server: null,
    serverRequests: [],
    session1: null,
    session2: null,
    tempRemoved: false,
    evidence: {
      ok: false,
      generatedAt: nowIso(),
      durationMs: 0,
      script: 'scripts/verify-inspiration-ui.mjs',
      command: options.command ?? 'node scripts/verify-inspiration-ui.mjs',
      viewport: { width: options.width, height: options.height, devicePixelRatio: 1 },
      inspiration: {},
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
      cleanup: null,
      checks: []
    }
  };
}

async function fileExists(filePath) {
  try {
    await access(filePath);
    return true;
  } catch {
    return false;
  }
}

function cacheFile(ctx) {
  return path.join(ctx.dataRoot, 'inspiration.json');
}

async function readCache(ctx) {
  return JSON.parse(await readFile(cacheFile(ctx), 'utf8'));
}

async function waitForCache(ctx, predicate, description) {
  const deadline = Date.now() + ctx.options.timeoutMs;
  let last = null;
  for (;;) {
    try {
      const parsed = await readCache(ctx);
      last = parsed;
      if (predicate(parsed)) return parsed;
    } catch {
      // 缓存尚未写入
    }
    if (Date.now() >= deadline) {
      throw new Error(
        `等待${description}超时（${ctx.options.timeoutMs}ms）；最后缓存：${JSON.stringify(last)?.slice(0, 500)}`
      );
    }
    await sleep(120);
  }
}

async function waitForTerm(ctx, client, scopeSelector, term) {
  const expression = `Boolean(Array.from(document.querySelectorAll(${JSON.stringify(`${scopeSelector} .inspiration-title`)})).some((el) => String(el.textContent || '').trim() === ${JSON.stringify(term)}))`;
  await waitForCondition(client, expression, {
    timeoutMs: ctx.options.timeoutMs,
    description: `出现灵感条目「${term}」`,
    beforePoll: ctx.session1?.assertAlive ?? ctx.session2?.assertAlive
  });
}

async function navigateTo(ctx, client, assertAlive, hash, heading) {
  await ev(client, `(() => { window.location.hash = ${JSON.stringify(hash)}; return window.location.hash; })()`, ctx.options.timeoutMs);
  await waitForCondition(
    client,
    `Boolean(Array.from(document.querySelectorAll('h1')).some((el) => String(el.textContent || '').trim() === ${JSON.stringify(heading)}))`,
    { timeoutMs: ctx.options.timeoutMs, description: `切换到 ${hash}（${heading}）`, beforePoll: assertAlive }
  );
  await sleep(120);
}

async function waitForRequestCount(ctx, expected, description) {
  const deadline = Date.now() + ctx.options.timeoutMs;
  for (;;) {
    if (ctx.server.requests.length >= expected) return;
    if (Date.now() >= deadline) {
      throw new Error(`等待${description}超时：期望至少 ${expected} 次模型请求，实际 ${ctx.server.requests.length}`);
    }
    await sleep(100);
  }
}

function summarizeRequests(requests) {
  return requests.map((request) => ({
    index: request.index,
    model: request.model,
    stream: request.stream,
    path: request.path,
    userPrompt: request.userPrompt,
    systemPromptLength: request.systemPrompt.length,
    authorizationPresent: request.authorizationPresent,
    failedStatus: request.failedStatus,
    batchIndex: request.batchIndex,
    userPromptHasTimerSubjects: request.userPrompt.includes('最近 7 天计时科目：'),
    userPromptHasPreset: request.userPrompt.includes('最近使用的备考预设：')
  }));
}

async function runSetupCheck(ctx) {
  const { options, log, runner } = ctx;
  await runner.check('校验构建产物并启动隔离的真实 Electron 窗口与本地 mock 模型服务', async () => {
    if (options.rebuild) await runBuild(ctx.root, { log });
    await verifyBuildOutputs(ctx.root);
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
    ctx.server = await startMockInspirationServer();
    ctx.session1 = await openAppSession(ctx, ctx.state1);
  });
  if (ctx.session1) {
    ctx.evidence.inspiration.dataRoot = toRepoRelativePosixPath(ctx.root, ctx.dataRoot);
  }
}

async function runGuidanceChecks(ctx) {
  const { runner, options } = ctx;
  ctx.log(`[verify] 隔离数据目录：${ctx.dataRoot}`);

  await runner.check('未配置可用模型时首页显示配置引导，无模型请求且不写缓存', async () => {
    const { client, assertAlive } = ctx.session1;
    await navigateTo(ctx, client, assertAlive, '#/home', '主页');
    await waitForCondition(client, `Boolean(document.querySelector('.inspiration-guidance'))`, {
      timeoutMs: options.timeoutMs,
      description: '主页灵感卡显示模型配置引导',
      beforePoll: assertAlive
    });
    const guidance = await ev(
      client,
      `(() => {
        const el = document.querySelector('.inspiration-guidance');
        const refresh = document.querySelector('.inspiration-card .inspiration-refresh');
        return {
          text: String(el?.textContent || '').replace(/\\s+/g, ' ').trim(),
          link: el?.querySelector('a')?.getAttribute('href') || null,
          refreshDisabled: Boolean(refresh?.disabled),
          alertPresent: Boolean(document.querySelector('[role="alert"]'))
        };
      })()`,
      options.timeoutMs
    );
    assert(guidance.link === '#/profile', `配置引导链接应为 #/profile，实际 ${guidance.link}`);
    assert(guidance.refreshDisabled === true, '无模型且无内容时换一批应禁用');
    assert(guidance.alertPresent === false, '无模型引导不应使用 alert');
    assert(ctx.server.requests.length === 0, `尚无模型请求，实际 ${ctx.server.requests.length}`);
    assert(!(await fileExists(cacheFile(ctx))), '无模型时不应写入灵感缓存');
    await captureEvidenceScreenshot(ctx, client, {
      name: 'inspiration-guidance-home-dark',
      view: 'home-guidance',
      theme: 'dark',
      fileName: `inspiration-guidance-home-dark-${options.width}x${options.height}.png`
    });

    await navigateTo(ctx, client, assertAlive, '#/inspiration', '每日灵感');
    await waitForCondition(client, `Boolean(document.querySelector('.inspiration-guidance-card'))`, {
      timeoutMs: options.timeoutMs,
      description: '每日灵感页显示模型配置引导',
      beforePoll: assertAlive
    });
    const pageGuidance = await ev(
      client,
      `(() => {
        const card = document.querySelector('.inspiration-guidance-card');
        const refresh = document.querySelector('.inspiration-page-actions .button-primary');
        return {
          heading: String(card?.querySelector('.inspiration-section-title')?.textContent || '').trim(),
          text: String(card?.textContent || '').replace(/\\s+/g, ' ').trim(),
          link: card?.querySelector('a')?.getAttribute('href') || null,
          refreshDisabled: Boolean(refresh?.disabled)
        };
      })()`,
      options.timeoutMs
    );
    assert(pageGuidance.heading === '尚未配置可用模型', `引导标题异常：${pageGuidance.heading}`);
    assert(pageGuidance.link === '#/profile', `页面引导链接应为 #/profile，实际 ${pageGuidance.link}`);
    assert(pageGuidance.refreshDisabled === true, '无模型时页面换一批应禁用');
    assert(ctx.server.requests.length === 0, '页面引导阶段不应调用模型');
    await captureEvidenceScreenshot(ctx, client, {
      name: 'inspiration-guidance-page-dark',
      view: 'inspiration-page-guidance',
      theme: 'dark',
      fileName: `inspiration-guidance-page-dark-${options.width}x${options.height}.png`
    });
    ctx.evidence.inspiration.guidance = {
      homeText: guidance.text,
      homeLink: guidance.link,
      pageHeading: pageGuidance.heading,
      pageText: pageGuidance.text,
      pageLink: pageGuidance.link,
      modelRequestCount: 0,
      cacheFileExists: false
    };
  });

  await runner.check('配置模型后停留在个人页不生成灵感（无后台任务/无请求），回到主页才首次生成', async () => {
    const { client, assertAlive } = ctx.session1;
    const config = await ev(
      client,
      `window.workbench.createModelConfig(${JSON.stringify({
        name: MODEL_NAME,
        providerTemplateId: 'ollama',
        baseUrl: ctx.server.baseUrl,
        model: MODEL_ID
      })})`,
      options.timeoutMs,
      true
    );
    const model = config?.modelConfigs?.find((item) => item.name === MODEL_NAME);
    assert(model, '模型配置创建失败');
    assert(config.defaultModelConfigId === model.id, '首个模型应成为默认模型');
    ctx.evidence.inspiration.modelConfig = {
      id: model.id,
      name: model.name,
      providerTemplateId: model.providerTemplateId,
      baseUrl: model.baseUrl,
      model: model.model,
      hasApiKey: model.hasApiKey,
      defaultModelConfigId: config.defaultModelConfigId
    };
    await navigateTo(ctx, client, assertAlive, '#/profile', '个人');
    await sleep(500);
    assert(ctx.server.requests.length === 0, `个人页不应触发灵感生成，实际请求 ${ctx.server.requests.length}`);
    assert(!(await fileExists(cacheFile(ctx))), '个人页停留期间不应写入灵感缓存');

    await navigateTo(ctx, client, assertAlive, '#/home', '主页');
    const batch = MOCK_BATCHES[0];
    await waitForTerm(ctx, client, '.inspiration-card', batch[0].term);
    await waitForRequestCount(ctx, 1, '首次生成每日灵感');
    const cache = await waitForCache(ctx, (value) => value.items?.[0]?.term === batch[0].term, '首次灵感写入缓存');
    const request = ctx.server.requests[0];
    assert(request.stream === false, '每日灵感应使用非流式请求');
    assert(request.userPrompt.includes('最近使用的备考预设：通用'), `请求取材应为默认预设：${request.userPrompt}`);
    assert(request.userPrompt.includes('JSON') === false, '取材信息不应包含提示词注入内容');
    assert(!request.userPrompt.includes('最近 7 天计时科目：'), '没有计时记录时不应使用计时科目取材');
    assert(request.systemPrompt.includes('JSON'), '系统提示词应约束 JSON 输出');
    assert(cache.items.length === 4, `缓存应有 4 条，实际 ${cache.items.length}`);
    assert(cache.source?.kind === 'default-preset', `首次来源应为 default-preset，实际 ${cache.source?.kind}`);
    assert(cache.modelName === MODEL_NAME, `缓存模型名应为 ${MODEL_NAME}，实际 ${cache.modelName}`);
    const cardState = await ev(
      client,
      `(() => {
        const card = document.querySelector('.inspiration-card');
        return {
          pill: String(card?.querySelector('.card-pill')?.textContent || '').trim(),
          footer: String(card?.querySelector('.inspiration-footer')?.textContent || '').replace(/\\s+/g, ' ').trim(),
          titles: Array.from(card?.querySelectorAll('.inspiration-title') || []).map((el) => String(el.textContent || '').trim()),
          refreshDisabled: Boolean(card?.querySelector('.inspiration-refresh')?.disabled)
        };
      })()`,
      options.timeoutMs
    );
    assert(cardState.pill === '每日 4 条', `主页条数标签异常：${cardState.pill}`);
    assert(cardState.titles.length === 2, `主页卡片应预览 2 条，实际 ${cardState.titles.length}`);
    assert(cardState.refreshDisabled === false, '生成后换一批应可用');
    assert(cardState.footer.includes('已缓存本地'), `主页脚注应提示已缓存：${cardState.footer}`);
    await captureEvidenceScreenshot(ctx, client, {
      name: 'inspiration-home-dark',
      view: 'home',
      theme: 'dark',
      fileName: `inspiration-home-dark-${options.width}x${options.height}.png`
    });
    ctx.evidence.inspiration.background = {
      requestCountOnProfile: 0,
      cacheFileExistsOnProfile: false,
      modelRequestCountAfterHomeOpen: ctx.server.requests.length
    };
    ctx.evidence.inspiration.firstGeneration = {
      dateKey: cache.dateKey,
      generatedAt: cache.generatedAt,
      modelRequestCount: ctx.server.requests.length,
      requestUserPrompt: request.userPrompt,
      requestSystemPromptLength: request.systemPrompt.length,
      cacheItems: cache.items,
      cacheSource: cache.source,
      cacheModelName: cache.modelName,
      cardState
    };
  });

  await runner.check('同日重载页面复用本地缓存，不重复调用模型', async () => {
    const { client, assertAlive } = ctx.session1;
    await reloadAndSync(ctx, client, assertAlive);
    await navigateTo(ctx, client, assertAlive, '#/home', '主页');
    const batch = MOCK_BATCHES[0];
    await waitForTerm(ctx, client, '.inspiration-card', batch[0].term);
    await sleep(450);
    assert(ctx.server.requests.length === 1, `同日重载后不应重复请求模型，实际 ${ctx.server.requests.length}`);
    const cache = await readCache(ctx);
    assert(cache.items[0].term === batch[0].term, '重载后缓存内容应保持不变');
    ctx.evidence.inspiration.sameDayReload = {
      modelRequestCount: ctx.server.requests.length,
      firstTerm: batch[0].term,
      cacheDateKey: cache.dateKey
    };
  });
}

async function runGenerationChecks(ctx) {
  const { runner, options } = ctx;

  await runner.check('换一批手动重新生成并更新缓存', async () => {
    const { client, assertAlive } = ctx.session1;
    await clickButtonExact(ctx, client, '换一批', '.inspiration-card');
    const batch = MOCK_BATCHES[1];
    await waitForTerm(ctx, client, '.inspiration-card', batch[0].term);
    await waitForRequestCount(ctx, 2, '换一批模型请求');
    const cache = await waitForCache(ctx, (value) => value.items?.[0]?.term === batch[0].term, '换一批更新缓存');
    assert(cache.items.length === 4, `换一批后应保持 4 条，实际 ${cache.items.length}`);
    assert(ctx.server.requests.length === 2, `换一批应只增加一次请求，实际 ${ctx.server.requests.length}`);
    ctx.evidence.inspiration.refresh = {
      modelRequestCount: ctx.server.requests.length,
      items: cache.items,
      cacheGeneratedAt: cache.generatedAt
    };
  });

  await runner.check('取材规则：有考试对话线程时取最近使用的备考预设，并在请求中可验证', async () => {
    const { client, assertAlive } = ctx.session1;
    const chat = await ev(
      client,
      `(async () => {
        const snapshot = await window.workbench.getSnapshot();
        const workspace = snapshot.workspaces.find((item) => item.mode === 'exam');
        const withThread = await window.workbench.createChatThread({ mode: 'exam', workspaceId: workspace.id });
        const threadId = withThread.activeThreadId;
        await window.workbench.selectChatPreset({ mode: 'exam', workspaceId: workspace.id, threadId, presetId: 'builtin-math' });
        return { workspaceId: workspace.id, threadId };
      })()`,
      options.timeoutMs,
      true
    );
    assert(chat?.threadId, '创建备考对话线程失败');
    await sleep(150);
    await clickButtonExact(ctx, client, '换一批', '.inspiration-card');
    const batch = MOCK_BATCHES[2];
    await waitForTerm(ctx, client, '.inspiration-card', batch[0].term);
    await waitForRequestCount(ctx, 3, '最近预设取材请求');
    const request = ctx.server.requests[2];
    const cache = await waitForCache(ctx, (value) => value.items?.[0]?.term === batch[0].term, '最近预设取材写入缓存');
    assert(request.userPrompt.includes('最近使用的备考预设：数学'), `请求未使用最近预设取材：${request.userPrompt}`);
    assert(cache.source?.kind === 'recent-preset', `来源应为 recent-preset，实际 ${cache.source?.kind}`);
    assert(cache.source?.labels?.[0] === '数学', `来源标签应为 数学，实际 ${JSON.stringify(cache.source?.labels)}`);
    ctx.evidence.inspiration.recentPreset = {
      threadSetup: chat,
      modelRequestCount: ctx.server.requests.length,
      requestUserPrompt: request.userPrompt,
      cacheSource: cache.source
    };
  });

  await runner.check('取材规则：最近 7 天计时科目优先于备考预设，并在请求/页面/缓存中可验证', async () => {
    const { client, assertAlive } = ctx.session1;
    const subjectSnapshot = await ev(
      client,
      `window.workbench.addSubject({ name: '高等数学' })`,
      options.timeoutMs,
      true
    );
    const subject = subjectSnapshot?.subjects?.find((item) => item.name === '高等数学');
    assert(subject, '添加计时节科目失败');
    const nowMs = Date.now();
    const record = {
      id: 'rec-inspiration-verify-1',
      subjectId: subject.id,
      subjectName: subject.name,
      mode: 'stopwatch',
      startedAt: new Date(nowMs - 600_000).toISOString(),
      endedAt: new Date(nowMs).toISOString(),
      effectiveSeconds: 600,
      date: localDateKey(new Date(nowMs))
    };
    await ev(
      client,
      `window.workbench.commitTimerRecords({ records: [${JSON.stringify(record)}], session: null })`,
      options.timeoutMs,
      true
    );
    await clickButtonExact(ctx, client, '换一批', '.inspiration-card');
    const batch = MOCK_BATCHES[3];
    await waitForTerm(ctx, client, '.inspiration-card', batch[0].term);
    await waitForRequestCount(ctx, 4, '计时科目取材请求');
    const request = ctx.server.requests[3];
    const cache = await waitForCache(ctx, (value) => value.items?.[0]?.term === batch[0].term, '计时科目取材写入缓存');
    assert(request.userPrompt.includes('最近 7 天计时科目：高等数学'), `请求未使用计时科目取材：${request.userPrompt}`);
    assert(!request.userPrompt.includes('最近使用的备考预设：数学'), '计时科目应优先于最近预设');
    assert(cache.source?.kind === 'timer-subjects', `来源应为 timer-subjects，实际 ${cache.source?.kind}`);
    assert(cache.source?.labels?.includes('高等数学'), `来源标签应含 高等数学：${JSON.stringify(cache.source?.labels)}`);
    assert(cache.dateKey === localDateKey(new Date()), `缓存日期应为今天：${cache.dateKey}`);

    await navigateTo(ctx, client, assertAlive, '#/inspiration', '每日灵感');
    await waitForCondition(
      client,
      `document.querySelectorAll('.inspiration-page-list .inspiration-title').length === 4`,
      { timeoutMs: options.timeoutMs, description: '每日灵感页展示全部 4 条灵感', beforePoll: assertAlive }
    );
    await sleep(300);
    assert(ctx.server.requests.length === 4, '进入每日灵感页复用当日缓存，不应新增模型请求');
    const pageState = await ev(
      client,
      `(() => ({
        titles: Array.from(document.querySelectorAll('.inspiration-page-list .inspiration-title')).map((el) => String(el.textContent || '').trim()),
        texts: Array.from(document.querySelectorAll('.inspiration-page-list .inspiration-text')).map((el) => String(el.textContent || '').trim()),
        footer: String(document.querySelector('.inspiration-page-footer')?.textContent || '').replace(/\\s+/g, ' ').trim()
      }))()`,
      options.timeoutMs
    );
    assert(pageState.titles.length === 4, `每日灵感页应显示 4 条，实际 ${pageState.titles.length}`);
    assert(pageState.footer.includes('取自最近 7 天计时科目：高等数学'), `页面脚注未展示取材来源：${pageState.footer}`);
    assert(pageState.footer.includes('已缓存本地'), `页面脚注应提示已缓存：${pageState.footer}`);
    await captureEvidenceScreenshot(ctx, client, {
      name: 'inspiration-page-dark',
      view: 'inspiration-page',
      theme: 'dark',
      fileName: `inspiration-page-dark-${options.width}x${options.height}.png`
    });
    ctx.evidence.inspiration.timerSubjects = {
      subject,
      record,
      modelRequestCount: ctx.server.requests.length,
      requestUserPrompt: request.userPrompt,
      cacheSource: cache.source,
      cacheDateKey: cache.dateKey,
      pageState
    };
  });
}

async function runThemeAndFailureChecks(ctx) {
  const { runner, options } = ctx;

  await runner.check('暗/亮主题下每日灵感页与主页正常渲染并截图', async () => {
    const { client, assertAlive } = ctx.session1;
    await navigateTo(ctx, client, assertAlive, '#/home', '主页');
    const batch = MOCK_BATCHES[3];
    await waitForTerm(ctx, client, '.inspiration-card', batch[0].term);
    await ensureTheme(ctx, client, assertAlive, 'light', 'home-inspiration');
    await captureEvidenceScreenshot(ctx, client, {
      name: 'inspiration-home-light',
      view: 'home',
      theme: 'light',
      fileName: `inspiration-home-light-${options.width}x${options.height}.png`
    });
    await navigateTo(ctx, client, assertAlive, '#/inspiration', '每日灵感');
    await waitForCondition(
      client,
      `document.querySelectorAll('.inspiration-page-list .inspiration-title').length === 4`,
      { timeoutMs: options.timeoutMs, description: '亮色主题下展示灵感页', beforePoll: assertAlive }
    );
    await captureEvidenceScreenshot(ctx, client, {
      name: 'inspiration-page-light',
      view: 'inspiration-page',
      theme: 'light',
      fileName: `inspiration-page-light-${options.width}x${options.height}.png`
    });
    await ensureTheme(ctx, client, assertAlive, 'dark', 'inspiration-page');
    assert(ctx.server.requests.length === 4, '主题切换不应触发模型请求');
  });

  await runner.check('模型服务失败时显示可读原因并保留旧缓存，重试后成功更新缓存', async () => {
    const { client, assertAlive } = ctx.session1;
    const beforeCache = await readCache(ctx);
    const previousBatch = MOCK_BATCHES[3];
    ctx.server.failNext(503);
    await clickButtonExact(ctx, client, '换一批', '.inspiration-page');
    await waitForRequestCount(ctx, 5, '失败请求');
    await waitForCondition(client, `Boolean(document.querySelector('.inspiration-error-page'))`, {
      timeoutMs: options.timeoutMs,
      description: '每日灵感页显示错误提示',
      beforePoll: assertAlive
    });
    const errorState = await ev(
      client,
      `(() => {
        const box = document.querySelector('.inspiration-error-page');
        const retry = box?.querySelector('button');
        return {
          text: String(box?.textContent || '').replace(/\\s+/g, ' ').trim(),
          retryText: String(retry?.textContent || '').trim(),
          titles: Array.from(document.querySelectorAll('.inspiration-page-list .inspiration-title')).map((el) => String(el.textContent || '').trim())
        };
      })()`,
      options.timeoutMs
    );
    assert(errorState.text.includes('模型服务暂时不可用，请稍后重试'), `错误提示不可读：${errorState.text}`);
    assert(errorState.retryText === '重试', `错误区应提供重试按钮：${errorState.retryText}`);
    assert(
      errorState.titles[0] === previousBatch[0].term,
      `失败后应保留旧内容：${JSON.stringify(errorState.titles)}`
    );
    assert(ctx.server.requests.length === 5, `失败后只应有 5 次请求，实际 ${ctx.server.requests.length}`);
    assert(ctx.server.requests[4]?.failedStatus === 503, '第 5 次请求应被注入 503 失败');
    const cacheAfterFailure = await readCache(ctx);
    assert(
      JSON.stringify(cacheAfterFailure.items) === JSON.stringify(beforeCache.items),
      '失败后本地缓存不应被破坏'
    );
    await captureEvidenceScreenshot(ctx, client, {
      name: 'inspiration-error-dark',
      view: 'inspiration-page-error',
      theme: 'dark',
      fileName: `inspiration-error-dark-${options.width}x${options.height}.png`
    });

    await clickButtonExact(ctx, client, '重试', '.inspiration-error-page');
    const retryBatch = MOCK_BATCHES[4];
    await waitForTerm(ctx, client, '.inspiration-page-list', retryBatch[0].term);
    await waitForRequestCount(ctx, 6, '重试成功请求');
    await waitForCache(ctx, (value) => value.items?.[0]?.term === retryBatch[0].term, '重试成功更新缓存');
    await waitForCondition(client, `!document.querySelector('.inspiration-error-page')`, {
      timeoutMs: options.timeoutMs,
      description: '重试成功后错误提示消失',
      beforePoll: assertAlive
    });
    const cacheAfterRetry = await readCache(ctx);
    assert(cacheAfterRetry.items.length === 4, '重试成功后缓存应有 4 条');
    await captureEvidenceScreenshot(ctx, client, {
      name: 'inspiration-retry-dark',
      view: 'inspiration-page',
      theme: 'dark',
      fileName: `inspiration-retry-dark-${options.width}x${options.height}.png`
    });
    ctx.evidence.inspiration.failureRetry = {
      failureStatus: 503,
      errorText: errorState.text,
      cachePreservedOnFailure: true,
      modelRequestCountAfterFailure: 5,
      retryModelRequestCount: 6,
      retryItems: cacheAfterRetry.items,
      retryItemsVisible: true
    };
  });
}

async function runRestartCheck(ctx) {
  const { runner, options, log } = ctx;
  await runner.check('重启应用后同日再次打开复用本地缓存，不重复调用模型', async () => {
    await cleanupRuntime(ctx.state1, { log });
    ctx.session1 = null;
    ctx.session2 = await openAppSession(ctx, ctx.state2);
    const { client, assertAlive } = ctx.session2;
    await waitForCondition(
      client,
      `Boolean(Array.from(document.querySelectorAll('h1')).some((el) => String(el.textContent || '').trim() === '主页'))`,
      { timeoutMs: options.timeoutMs, description: '重启后进入主页', beforePoll: assertAlive }
    );
    const batch = MOCK_BATCHES[4];
    await waitForTerm(ctx, client, '.inspiration-card', batch[0].term);
    await sleep(450);
    assert(ctx.server.requests.length === 6, `重启后同日不应新增模型请求，实际 ${ctx.server.requests.length}`);
    const cache = await readCache(ctx);
    assert(cache.items[0].term === batch[0].term, '重启后应读取同一份缓存');
    await captureEvidenceScreenshot(ctx, client, {
      name: 'inspiration-home-restart-dark',
      view: 'home',
      theme: 'dark',
      fileName: `inspiration-home-restart-dark-${options.width}x${options.height}.png`
    });
    ctx.evidence.inspiration.restart = {
      modelRequestCount: ctx.server.requests.length,
      cacheItems: cache.items,
      cacheSource: cache.source,
      sameDateKey: cache.dateKey === localDateKey(new Date())
    };
  });
}

async function runFinalizeCheck(ctx) {
  const { runner, options, log } = ctx;
  await runner.check('清理隔离进程与临时目录；无外部请求、无页面异常/控制台错误/弹窗', async () => {
    const cleanupErrors = [];
    if (ctx.session2) {
      const errors = await cleanupRuntime(ctx.state2, { log });
      cleanupErrors.push(...errors.map((item) => ({ stage: `state2:${item.stage}`, message: item.message })));
    }
    if (ctx.session1) {
      const errors = await cleanupRuntime(ctx.state1, { log });
      cleanupErrors.push(...errors.map((item) => ({ stage: `state1:${item.stage}`, message: item.message })));
    }
    if (ctx.server) {
      ctx.serverRequests = ctx.server.requests.slice();
      try {
        await ctx.server.close();
      } catch (error) {
        cleanupErrors.push({ stage: 'mock-server', message: errorMessage(error) });
      }
      ctx.server = null;
    }
    let tempRemoved = false;
    if (!options.keepData && ctx.tempRoot) {
      try {
        await removeDirectory(ctx.tempRoot);
        tempRemoved = true;
        ctx.tempRemoved = true;
      } catch (error) {
        cleanupErrors.push({ stage: 'remove-temp', message: errorMessage(error) });
      }
    }
    ctx.evidence.cleanup = {
      keptData: options.keepData,
      tempRemoved,
      mockServerClosed: true,
      errors: cleanupErrors
    };
    assert(cleanupErrors.length === 0, `清理出现错误：${JSON.stringify(cleanupErrors)}`);

    const external = uniqueSorted([
      ...ctx.monitor.externalRequests,
      ...ctx.monitor.requests.filter(isExternalUrl)
    ]);
    assert(external.length === 0, `出现外部网络请求：${external.join(', ')}`);
    assert(ctx.monitor.exceptions.length === 0, `页面异常：${JSON.stringify(ctx.monitor.exceptions)}`);
    assert(ctx.monitor.consoleErrors.length === 0, `控制台错误：${JSON.stringify(ctx.monitor.consoleErrors)}`);
    assert(ctx.monitor.logErrors.length === 0, `日志错误：${JSON.stringify(ctx.monitor.logErrors)}`);
    assert(ctx.monitor.dialogs.length === 0, `出现弹窗：${JSON.stringify(ctx.monitor.dialogs)}`);
    assert(ctx.errors.length === 0, `流程存在未预期异常：${JSON.stringify(ctx.errors)}`);
    assert(ctx.serverRequests.length === 6, `模拟模型请求应共 6 次，实际 ${ctx.serverRequests.length}`);
    ctx.evidence.network = {
      requestCount: ctx.monitor.requests.length,
      requests: uniqueSorted(ctx.monitor.requests),
      externalRequests: external,
      mockModelRequestCount: ctx.serverRequests.length,
      mockRequests: summarizeRequests(ctx.serverRequests)
    };
    ctx.evidence.diagnostics = {
      exceptions: ctx.monitor.exceptions.slice(),
      consoleErrors: ctx.monitor.consoleErrors.slice(),
      logErrors: ctx.monitor.logErrors.slice(),
      dialogs: ctx.monitor.dialogs.slice(),
      errors: ctx.errors.slice()
    };
  });
}

async function fallbackCleanup(ctx) {
  const { log, options } = ctx;
  for (const state of [ctx.state2, ctx.state1]) {
    if (!state?.child) continue;
    const errors = await cleanupRuntime(state, { log });
    for (const item of errors) ctx.errors.push({ stage: `fallback:${item.stage}`, message: item.message });
  }
  if (ctx.server) {
    ctx.serverRequests = ctx.server.requests.slice();
    try {
      await ctx.server.close();
    } catch {
      // 尽力关闭
    }
    ctx.server = null;
  }
  if (!options.keepData && ctx.tempRoot && !ctx.tempRemoved) {
    try {
      await removeDirectory(ctx.tempRoot);
      ctx.tempRemoved = true;
    } catch (error) {
      ctx.errors.push({ stage: 'fallback:remove-temp', message: errorMessage(error) });
    }
  }
  if (!ctx.evidence.cleanup) {
    ctx.evidence.cleanup = {
      keptData: options.keepData,
      tempRemoved: ctx.tempRemoved,
      mockServerClosed: true,
      errors: []
    };
  }
}

function finalizeEvidence(ctx, startedAt) {
  const evidence = ctx.evidence;
  evidence.durationMs = Date.now() - startedAt;
  evidence.generatedAt = nowIso();
  if (evidence.network.mockRequests.length === 0) {
    evidence.network.mockRequests = summarizeRequests(ctx.serverRequests);
    evidence.network.mockModelRequestCount = ctx.serverRequests.length;
  }
  evidence.network.requestCount = ctx.monitor.requests.length;
  evidence.network.requests = uniqueSorted(ctx.monitor.requests);
  evidence.network.externalRequests = uniqueSorted([
    ...ctx.monitor.externalRequests,
    ...ctx.monitor.requests.filter(isExternalUrl)
  ]);
  evidence.diagnostics = {
    exceptions: ctx.monitor.exceptions.slice(),
    consoleErrors: ctx.monitor.consoleErrors.slice(),
    logErrors: ctx.monitor.logErrors.slice(),
    dialogs: ctx.monitor.dialogs.slice(),
    errors: ctx.errors.slice()
  };
  evidence.checks = ctx.runner.checks.map((check) =>
    check.ok
      ? { name: check.name, ok: true }
      : { name: check.name, ok: false, error: check.error ?? '未知错误' }
  );
  const diagnosticsClean = [
    evidence.diagnostics.exceptions,
    evidence.diagnostics.consoleErrors,
    evidence.diagnostics.logErrors,
    evidence.diagnostics.dialogs,
    evidence.diagnostics.errors
  ].every((list) => list.length === 0);
  evidence.ok =
    evidence.checks.length > 0 &&
    evidence.checks.every((check) => check.ok) &&
    diagnosticsClean &&
    evidence.network.externalRequests.length === 0 &&
    evidence.cleanup?.errors?.length === 0;
  return { evidence };
}

export async function runVerification(options, { root, log }) {
  const startedAt = Date.now();
  const ctx = createContext(options, { root, log });
  try {
    await runSetupCheck(ctx);
    if (ctx.session1) {
      await runGuidanceChecks(ctx);
      await runGenerationChecks(ctx);
      await runThemeAndFailureChecks(ctx);
      await runRestartCheck(ctx);
    }
    await runFinalizeCheck(ctx);
  } catch (error) {
    ctx.errors.push({ stage: 'pipeline', message: errorMessage(error) });
  } finally {
    await fallbackCleanup(ctx);
  }
  const { evidence } = finalizeEvidence(ctx, startedAt);
  try {
    await mkdir(path.dirname(ctx.evidencePath), { recursive: true });
    await writeFile(ctx.evidencePath, `${JSON.stringify(evidence, null, 2)}\n`, 'utf8');
  } catch (error) {
    evidence.ok = false;
    evidence.diagnostics.errors.push({ stage: 'write-evidence', message: errorMessage(error) });
  }
  return { evidence, evidencePath: ctx.evidencePath, outDir: ctx.outDir };
}
