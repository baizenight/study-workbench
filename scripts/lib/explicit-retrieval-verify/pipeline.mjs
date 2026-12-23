import { mkdtemp, mkdir, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  assert,
  captureScreenshot,
  createCheckRunner,
  errorMessage,
  evaluate,
  readPngDimensions,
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
  waitForPageReady
} from '../digest-verify/runtime.mjs';
import { callWorkbench, importFixturesViaIpc } from '../digest-verify/ipc.mjs';
import { reloadPage, navigateToWorkspace } from '../chat-markdown-verify/browser.mjs';
import {
  createMonitor,
  isExternalUrl,
  sha256Hex,
  toRepoRelativePosixPath,
  uniqueSorted
} from '../chat-markdown-verify/helpers.mjs';
import {
  DEFAULT_TIMEOUTS,
  DEFAULT_VIEWPORT,
  EVIDENCE_RELATIVE_PATH,
  INJECTION_BODY,
  INJECTION_MARKER,
  INJECTION_TITLE,
  MATERIAL_NORMAL_TEXT,
  MESSAGES,
  MODEL_NAME,
  MOCK_MODEL_ID,
  NO_SEARCH_PRESET_NAME,
  SCRIPT_RELATIVE_PATH,
  TEMP_PREFIX,
  TITLES,
  WORKSPACE_NAME
} from './config.mjs';
import { startMockOpenAiServer } from './mock-openai-server.mjs';
import {
  CLICK_SEND_EXPRESSION,
  CLOSE_DIALOG_EXPRESSION,
  DIALOG_READY_EXPRESSION,
  NEW_THREAD_BUTTON_EXPRESSION,
  OPEN_DIALOG_EXPRESSION,
  THEME_READY_EXPRESSION,
  WORKSPACE_READY_EXPRESSION,
  assistantContainsExpression,
  chooseEntryExpression,
  chooseSegmentExpression,
  chipPresentExpression,
  selectPresetExpression,
  setTextareaExpression,
  setThemeExpression
} from './probes.mjs';
import { buildEvidence, formatSummary } from './report.mjs';

const SCOPE = { mode: 'exam', workspaceId: '' };
const FIXTURE_FILES = [
  'sample-notes.txt',
  'sample-notes.md',
  'sample-text.pdf',
  'sample-slides.pptx'
];
const RENAME_BY_FILE = new Map([
  ['sample-notes.txt', TITLES.notesTxt],
  ['sample-notes.md', TITLES.notesMd],
  ['sample-text.pdf', TITLES.samplePdf],
  ['sample-slides.pptx', TITLES.samplePptx],
  ['prompt-injection-notes.md', INJECTION_TITLE]
]);
const LOCATOR_PATTERN = /^(?:>\s*(?:第\s*\d+\s*页|时间戳\s*[:：].+|图片位置\s*[:：].+)|##\s+第\s*\d+\s*页幻灯片)\s*$/;

async function ev(client, expression, timeoutMs, awaitPromise = false) {
  return evaluate(client, expression, { awaitPromise, returnByValue: true, timeoutMs });
}

async function pollEval(client, expression, timeoutMs, description) {
  const deadline = Date.now() + timeoutMs;
  let lastError;
  while (Date.now() < deadline) {
    try {
      const result = await ev(client, expression, timeoutMs);
      if (result) return result;
    } catch (error) {
      lastError = error;
    }
    await sleep(120);
  }
  throw new Error(
    `等待超时：${description}${lastError ? `（${errorMessage(lastError)}）` : ''}`
  );
}

async function callOk(client, method, arg, timeoutMs) {
  const result = await callWorkbench(client, method, arg, timeoutMs);
  if (!result.ok) {
    throw new Error(`${method} 失败：${result.error}`);
  }
  return result.value;
}

async function getChat(client, timeoutMs) {
  return callOk(client, 'getChatSnapshot', SCOPE, timeoutMs);
}

function findActiveThread(snapshot) {
  return snapshot.threads.find((thread) => thread.id === snapshot.activeThreadId) ?? null;
}

async function createThread(client, timeoutMs) {
  const before = await getChat(client, timeoutMs);
  const countBefore = before.threads.length;
  await pollEval(client, NEW_THREAD_BUTTON_EXPRESSION, timeoutMs, '新建对话按钮');
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const snapshot = await getChat(client, timeoutMs);
    if (snapshot.threads.length === countBefore + 1 && snapshot.activeThreadId) {
      return { snapshot, threadId: snapshot.activeThreadId };
    }
    await sleep(120);
  }
  throw new Error('等待新建对话线程超时');
}

async function sendAndWait(client, question, expectedReply, timeoutMs) {
  await pollEval(
    client,
    `(() => { const el = document.querySelector('textarea[aria-label="输入消息"]'); return Boolean(el && !el.disabled); })()`,
    timeoutMs,
    '消息输入框可编辑'
  );
  const set = await ev(client, setTextareaExpression(question), timeoutMs);
  if (!set) throw new Error('设置输入消息失败');
  await pollEval(
    client,
    `(() => { const el = document.querySelector('textarea[aria-label="输入消息"]'); return Boolean(el && el.value === ${JSON.stringify(question)}); })()`,
    timeoutMs,
    '输入消息写入输入框'
  );
  await pollEval(client, CLICK_SEND_EXPRESSION, timeoutMs, '发送消息按钮');
  await pollEval(client, assistantContainsExpression(expectedReply), timeoutMs, `等待回答包含「${expectedReply}」`);
}

async function waitAssistantComplete(client, threadId, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  let latest = null;
  while (Date.now() < deadline) {
    const snapshot = await getChat(client, timeoutMs);
    const thread = snapshot.threads.find((item) => item.id === threadId);
    const message = thread?.messages.at(-1);
    if (thread && message && message.role === 'assistant' && message.status === 'complete') {
      return { snapshot, thread, message };
    }
    latest = snapshot;
    await sleep(120);
  }
  throw new Error(
    `等待回答完成超时（线程消息数 ${latest?.threads.find((t) => t.id === threadId)?.messages.length ?? 0}）`
  );
}

async function setTheme(client, theme, options) {
  const current = await ev(client, 'document.documentElement.dataset.theme', options.timeoutMs);
  if (current !== theme) {
    await pollEval(
      client,
      `(() => {
        if (document.documentElement.dataset.theme === ${JSON.stringify(theme)}) return true;
        const button = document.querySelector('button.theme-toggle');
        if (!button || button.disabled) return false;
        button.click();
        return true;
      })()`,
      options.timeoutMs,
      `主题切换为 ${theme}`
    );
    await pollEval(client, THEME_READY_EXPRESSION(theme), options.timeoutMs, `主题切换为 ${theme}`);
  }
  await applyViewport(client, {
    width: options.width,
    height: options.height,
    timeoutMs: options.timeoutMs
  });
  await sleep(180);
}

async function waitLibraryEntries(client, timeoutMs, predicate, description) {
  const deadline = Date.now() + timeoutMs;
  let entries = [];
  while (Date.now() < deadline) {
    const snapshot = await callOk(client, 'getLibrary', SCOPE, timeoutMs);
    entries = snapshot.entries;
    if (predicate(entries)) return entries;
    await sleep(200);
  }
  throw new Error(`等待资料库超时：${description}（当前 ${entries.length} 条）`);
}

function extractLocators(markdown) {
  const locators = [];
  for (const line of markdown.replace(/\r\n?/g, '\n').split('\n')) {
    const trimmed = line.trim();
    if (LOCATOR_PATTERN.test(trimmed)) locators.push(trimmed.replace(/^>\s*/, ''));
  }
  return locators;
}

async function seedWorkspaceAndModel(client, mockServer, options) {
  const { timeoutMs } = options;
  await callOk(client, 'setActiveMode', { mode: 'exam' }, timeoutMs);
  let snapshot = await callOk(client, 'getSnapshot', undefined, timeoutMs);
  let workspace = snapshot.workspaces.find(
    (item) => item.mode === 'exam' && item.name === WORKSPACE_NAME
  );
  if (!workspace) {
    snapshot = await callOk(
      client,
      'createWorkspace',
      { mode: 'exam', name: WORKSPACE_NAME },
      timeoutMs
    );
    workspace = snapshot.workspaces.find(
      (item) => item.mode === 'exam' && item.name === WORKSPACE_NAME
    );
  }
  if (!workspace) throw new Error('无法创建验收工作区');
  await callOk(
    client,
    'selectWorkspace',
    { mode: 'exam', id: workspace.id },
    timeoutMs
  );
  SCOPE.workspaceId = workspace.id;

  await callOk(
    client,
    'createModelConfig',
    {
      name: MODEL_NAME,
      providerTemplateId: 'ollama',
      baseUrl: mockServer.baseUrl,
      model: MOCK_MODEL_ID
    },
    timeoutMs
  );
  snapshot = await callOk(client, 'getSnapshot', undefined, timeoutMs);
  const modelConfig = snapshot.modelConfigs.find((config) => config.name === MODEL_NAME);
  if (!modelConfig) throw new Error('无法创建本地 mock 模型配置');
  await callOk(client, 'setDefaultModel', { id: modelConfig.id }, timeoutMs);
  return { workspaceId: workspace.id, modelConfigId: modelConfig.id };
}

async function seedLibrary(client, root, options) {
  const { timeoutMs, digestTimeoutMs } = options;
  const fixtures = [];
  for (const file of FIXTURE_FILES) {
    fixtures.push({
      file,
      data: await readFile(path.join(root, 'tests', 'fixtures', 'digest', file))
    });
  }
  fixtures.push({
    file: 'prompt-injection-notes.md',
    data: Buffer.from(`# ${INJECTION_TITLE}\n\n${INJECTION_BODY}\n`, 'utf8')
  });
  const imported = await importFixturesViaIpc(
    client,
    { mode: 'exam', workspaceId: SCOPE.workspaceId, fixtures },
    timeoutMs
  );
  if (!imported.ok) throw new Error(`导入资料夹具失败：${imported.error}`);

  const expectedFiles = new Set(RENAME_BY_FILE.keys());
  const deadline = Date.now() + digestTimeoutMs;
  let entries = [];
  while (Date.now() < deadline) {
    const snapshot = await callOk(client, 'getLibrary', SCOPE, timeoutMs);
    entries = snapshot.entries;
    const matching = entries.filter((entry) => expectedFiles.has(entry.fileName));
    if (matching.length === fixtures.length) {
      if (matching.some((entry) => entry.digest.status === 'failed')) {
        throw new Error(
          `有资料消化失败：${matching
            .filter((entry) => entry.digest.status === 'failed')
            .map((entry) => `${entry.fileName}(${entry.digest.error ?? '未知'})`)
            .join('、')}`
        );
      }
      if (matching.every((entry) => entry.digest.status === 'done')) break;
    }
    await sleep(250);
  }
  const matching = entries.filter((entry) => expectedFiles.has(entry.fileName));
  if (matching.length !== fixtures.length || matching.some((entry) => entry.digest.status !== 'done')) {
    throw new Error('等待资料消化完成超时');
  }

  for (const [fileName, title] of RENAME_BY_FILE) {
    const entry = entries.find((item) => item.fileName === fileName);
    if (!entry) throw new Error(`找不到资料夹具 ${fileName}`);
    await callOk(
      client,
      'renameLibraryEntry',
      { mode: 'exam', workspaceId: SCOPE.workspaceId, entryId: entry.id, title },
      timeoutMs
    );
  }
  entries = await waitLibraryEntries(
    client,
    timeoutMs,
    (items) =>
      [...RENAME_BY_FILE.values()].every((title) =>
        items.some((entry) => entry.title === title && entry.digest.status === 'done')
      ),
    '资料重命名完成'
  );
  const details = [];
  for (const title of [
    TITLES.notesTxt,
    TITLES.notesMd,
    TITLES.samplePdf,
    TITLES.samplePptx,
    INJECTION_TITLE
  ]) {
    const entry = entries.find((item) => item.title === title);
    if (!entry) throw new Error(`找不到资料 ${title}`);
    const digest = await callOk(
      client,
      'readLibraryDigest',
      { mode: 'exam', workspaceId: SCOPE.workspaceId, entryId: entry.id },
      timeoutMs
    );
    const locators = extractLocators(digest.markdown);
    details.push({
      entryId: entry.id,
      title: entry.title,
      fileName: entry.fileName,
      type: entry.type,
      digestStatus: entry.digest.status,
      locatorCount: locators.length,
      locators: locators.slice(0, 8)
    });
  }
  return details;
}

async function seedDisabledPreset(client, options) {
  const snapshot = await callOk(
    client,
    'createPreset',
    {
      name: NO_SEARCH_PRESET_NAME,
      description: '关闭资料检索工具权限的验收预设',
      icon: '禁',
      prompt: '只根据对话中用户直接提供的信息回答，不借助外部内容。',
      tools: [],
      outputConstraints: {
        maxCharacters: null,
        contentLimits: '',
        style: '',
        mustInclude: [],
        mustAvoid: []
      },
      defaultModelConfigId: null
    },
    options.timeoutMs
  );
  const preset = snapshot.presets.find((item) => item.name === NO_SEARCH_PRESET_NAME);
  if (!preset) throw new Error('无法创建禁用资料检索的预设');
  return preset.id;
}

function lastScenarioRequests(requests, startIndex) {
  return requests.slice(startIndex);
}

function parseToolResult(requests) {
  for (const request of requests) {
    for (const toolMessage of request.toolMessages ?? []) {
      try {
        const parsed = JSON.parse(toolMessage.content);
        if (parsed && typeof parsed === 'object' && 'sources' in parsed) return parsed;
      } catch {
        // 非 JSON 工具结果忽略。
      }
    }
  }
  return null;
}

export async function runVerification(options, { root, log }) {
  const startedAt = Date.now();
  const outDir =
    options.outDir === null || options.outDir === undefined
      ? path.join(root, 'docs', 'ui', 'screenshots')
      : path.resolve(process.cwd(), options.outDir);
  const evidencePath = path.join(root, EVIDENCE_RELATIVE_PATH);
  const width = options.width ?? DEFAULT_VIEWPORT.width;
  const height = options.height ?? DEFAULT_VIEWPORT.height;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUTS.timeoutMs;
  const digestTimeoutMs = options.digestTimeoutMs ?? DEFAULT_TIMEOUTS.digestTimeoutMs;
  const effectiveOptions = { ...options, width, height, timeoutMs, digestTimeoutMs };
  let outDirCreated = false;
  mkdir(outDir, { recursive: true })
    .then(() => {
      outDirCreated = true;
    })
    .catch(() => undefined);
  const { checks, check } = createCheckRunner({
    onResult: (record) => {
      log(`[${record.ok ? 'PASS' : 'FAIL'}] ${record.name}${record.ok ? '' : `：${record.error}`}`);
    }
  });
  const screenshots = [];
  const fixtures = [];
  const scenarios = {};
  const scenariosEvidence = {};
  const errors = [];
  const monitor = createMonitor();
  const state = createState();
  let mockServer = null;
  let evidence = null;
  const workspace = { id: null, name: WORKSPACE_NAME };
  const capture = async (client, name, theme) => {
    const filePath = path.join(
      outDir,
      `explicit-retrieval-${name}-${theme}-${width}x${height}.png`
    );
    await sleep(250);
    await captureScreenshot(client, { filePath, width, height, timeoutMs, log });
    const buffer = await readFile(filePath);
    const dims = readPngDimensions(buffer);
    assert(
      dims.width === width && dims.height === height,
      `截图尺寸不符：${dims.width}x${dims.height}（期望 ${width}x${height}）`
    );
    const record = {
      name,
      theme,
      path: toRepoRelativePosixPath(root, filePath),
      width: dims.width,
      height: dims.height,
      bytes: buffer.length,
      sha256: sha256Hex(buffer)
    };
    screenshots.push(record);
    return record;
  };

  try {
    if (!options.skipBuild) {
      log('构建应用...');
      await runBuild(root, { log });
    }
    await verifyBuildOutputs(root);
    await mkdir(outDir, { recursive: true });
    outDirCreated = true;

    mockServer = await startMockOpenAiServer({ log });
    const tempRoot = await mkdtemp(path.join(os.tmpdir(), TEMP_PREFIX));
    const dataRoot = path.join(tempRoot, 'data');
    const profileDir = path.join(tempRoot, 'profile');
    await mkdir(dataRoot, { recursive: true });
    await mkdir(profileDir, { recursive: true });
    state.dataRoot = dataRoot;
    state.profileDir = profileDir;
    state.tempRoot = tempRoot;
    state.keepData = options.keepData;

    const launch = await spawnElectronInstance({ root, dataRoot, profileDir, log, state });
    const assertAlive = createAliveChecker({
      launchState: launch.launchState,
      getClient: () => state.client
    });
    const session = await connectPageSession({
      port: launch.port,
      timeoutMs,
      assertAlive,
      state,
      monitor,
      log
    });
    const client = session.client;
    await waitForPageReady(client, { timeoutMs, beforePoll: assertAlive });
    await applyViewport(client, { width, height, timeoutMs });

    let modelInfo = null;
    await check('隔离工作区、本地 mock 模型与资料夹具就绪', async () => {
      const seeded = await seedWorkspaceAndModel(client, mockServer, effectiveOptions);
      modelInfo = seeded;
      workspace.id = seeded.workspaceId;
      fixtures.push(...(await seedLibrary(client, root, effectiveOptions)));
      const presetId = await seedDisabledPreset(client, effectiveOptions);
      scenariosEvidence.disabledPresetId = presetId;
      assert(seeded.workspaceId.length > 0, '工作区 ID 为空');
      assert(fixtures.length === 5, `期望 5 条资料夹具，实际 ${fixtures.length}`);
      log(`已就绪工作区 ${seeded.workspaceId}，模型 ${seeded.modelConfigId}，资料 ${fixtures.length} 条`);
    });

    await reloadPage(client, { timeoutMs });
    await waitForPageReady(client, { timeoutMs, beforePoll: assertAlive });
    await applyViewport(client, { width, height, timeoutMs });
    await navigateToWorkspace(client, timeoutMs);
    await pollEval(client, WORKSPACE_READY_EXPRESSION, timeoutMs, '进入备考工作区');

    await check('未提及资料的普通提问不触发检索、不注入资料内容', async () => {
      const { threadId } = await createThread(client, timeoutMs);
      const startIndex = mockServer.requests.length;
      await sendAndWait(client, MESSAGES.plain, MESSAGES.plainReply, timeoutMs);
      const { message } = await waitAssistantComplete(client, threadId, timeoutMs);
      const requests = lastScenarioRequests(mockServer.requests, startIndex);
      assert(requests.length === 1, `普通提问应只请求模型 1 次，实际 ${requests.length} 次`);
      const request = requests[0];
      assert(!request.toolNames.includes('library_search'), '普通提问不应启用资料检索工具');
      assert(request.messageRoles.length === 2, `普通提问消息角色应为 system,user，实际 ${request.messageRoles.join(',')}`);
      assert((request.toolMessages ?? []).length === 0, '普通提问不应包含工具结果');
      assert(!request.systemPrompt.includes(MATERIAL_NORMAL_TEXT), '系统提示词不应包含资料正文');
      assert(!request.systemPrompt.includes(INJECTION_MARKER), '系统提示词不应包含注入文本');
      assert(!message.content.includes('出处：'), '普通提问回答不应附出处');
      scenarios.plainQuestion = {
        threadId,
        requestCount: requests.length,
        toolNames: request.toolNames,
        messageRoles: request.messageRoles,
        hasMaterialContent: false
      };
    });

    await check('点名资料名与定位触发检索，回答附资料名+页码出处', async () => {
      const { threadId } = await createThread(client, timeoutMs);
      const startIndex = mockServer.requests.length;
      await sendAndWait(client, MESSAGES.nameQuestion, MESSAGES.nameReply, timeoutMs);
      const { snapshot, thread, message } = await waitAssistantComplete(
        client,
        threadId,
        timeoutMs
      );
      assert(
        message.content.includes('出处：') &&
          message.content.includes(`《${TITLES.samplePdf}》`) &&
          message.content.includes('第 2 页'),
        `回答缺少资料名+页码出处：${message.content}`
      );
      const requests = lastScenarioRequests(mockServer.requests, startIndex);
      assert(requests.length >= 2, `点名资料应经历工具调用，实际请求 ${requests.length} 次`);
      assert(requests[0].toolNames.includes('library_search'), '首个请求应暴露 library_search 工具');
      assert(requests[0].systemPrompt.includes('资料引用规则'), '系统提示词应附加本轮引用规则');
      assert(!requests[0].systemPrompt.includes(MATERIAL_NORMAL_TEXT), '系统提示词不应包含资料正文');
      const toolRequest = requests.find((item) => (item.toolMessages ?? []).length > 0);
      assert(Boolean(toolRequest), '缺少携带工具结果的模型请求');
      assert(toolRequest.toolMessages[0].content.includes('"untrusted":true'), '工具结果必须标记 untrusted');
      assert(toolRequest.toolMessages[0].content.includes('第 2 页'), '工具结果应含第 2 页定位');
      assert(!toolRequest.systemPrompt.includes(INJECTION_BODY), '系统提示词不应含注入正文');
      assert(thread.messages.every((item) => !item.content.includes(MATERIAL_NORMAL_TEXT)), '资料正文不应写入对话记录');
      await setTheme(client, 'dark', effectiveOptions);
      await capture(client, 'citation', 'dark');
      await setTheme(client, 'light', effectiveOptions);
      await capture(client, 'citation', 'light');
      await setTheme(client, 'dark', effectiveOptions);
      scenarios.nameMention = {
        threadId,
        requestCount: requests.length,
        toolNames: requests[0].toolNames,
        citation: { title: TITLES.samplePdf, locator: '第 2 页' },
        assistantContent: message.content
      };
      assert(snapshot.threads.some((item) => item.id === threadId), '线程快照缺失');
    });

    await check('@/选择器引用资料段落可加载资料库并随轮次发送', async () => {
      const { threadId } = await createThread(client, timeoutMs);
      await pollEval(client, OPEN_DIALOG_EXPRESSION, timeoutMs, '打开引用资料选择器');
      await pollEval(client, DIALOG_READY_EXPRESSION, timeoutMs, '引用资料对话框');
      await pollEval(
        client,
        `(() => Boolean(document.querySelector('button[aria-label=${JSON.stringify(`选择资料 ${TITLES.samplePdf}`)}]')))`,
        timeoutMs,
        '资料列表加载'
      );
      await pollEval(client, chooseEntryExpression(TITLES.samplePdf), timeoutMs, '选择资料');
      await pollEval(
        client,
        `(() => Boolean(document.querySelector('button[aria-label=${JSON.stringify(`引用 ${TITLES.samplePdf} 第 1 页`)}]')))`,
        timeoutMs,
        '消化产物段落加载'
      );
      await setTheme(client, 'dark', effectiveOptions);
      await capture(client, 'selector', 'dark');
      await setTheme(client, 'light', effectiveOptions);
      await capture(client, 'selector', 'light');
      await setTheme(client, 'dark', effectiveOptions);
      await pollEval(client, chooseSegmentExpression(TITLES.samplePdf, '第 1 页'), timeoutMs, '引用段落');
      await pollEval(
        client,
        chipPresentExpression(`《${TITLES.samplePdf}》· 第 1 页`),
        timeoutMs,
        '引用标签出现'
      );
      await pollEval(client, CLOSE_DIALOG_EXPRESSION, timeoutMs, '关闭选择器');
      const startIndex = mockServer.requests.length;
      await sendAndWait(client, MESSAGES.selectorQuestion, MESSAGES.selectorReply, timeoutMs);
      const { thread, message } = await waitAssistantComplete(client, threadId, timeoutMs);
      assert(
        message.content.includes('出处：') &&
          message.content.includes(`《${TITLES.samplePdf}》`) &&
          message.content.includes('第 1 页'),
        `引用段落回答缺少出处：${message.content}`
      );
      const userMessage = thread.messages.filter((item) => item.role === 'user').at(-1);
      assert(Array.isArray(userMessage?.references) && userMessage.references.length > 0, '用户消息应保存结构化引用元数据');
      assert(
        userMessage.references.some(
          (reference) => reference.entryId === fixtures.find((item) => item.title === TITLES.samplePdf)?.entryId &&
            reference.locator === '第 1 页'
        ),
        '用户消息引用缺少段落定位'
      );
      assert(!JSON.stringify(thread).includes(MATERIAL_NORMAL_TEXT), '资料正文不应写入线程记录');
      const requests = lastScenarioRequests(mockServer.requests, startIndex);
      assert(requests.length >= 2, '@引用应触发检索工具调用');
      const toolRequest = requests.find((item) => (item.toolMessages ?? []).length > 0);
      assert(Boolean(toolRequest), '缺少携带工具结果的请求');
      assert(toolRequest.toolMessages[0].content.includes('第 1 页'), '工具结果应包含引用段落定位');
      scenarios.selectorMention = {
        threadId,
        requestCount: requests.length,
        reference: { entryId: fixtures.find((item) => item.title === TITLES.samplePdf)?.entryId, locator: '第 1 页' },
        assistantContent: message.content
      };
    });

    await check('明确要求「查一下资料库里……」触发检索并附出处', async () => {
      const { threadId } = await createThread(client, timeoutMs);
      const startIndex = mockServer.requests.length;
      await sendAndWait(client, MESSAGES.libraryQuestion, MESSAGES.libraryReply, timeoutMs);
      const { message } = await waitAssistantComplete(client, threadId, timeoutMs);
      assert(message.content.includes('出处：'), `明确查资料库回答缺少出处：${message.content}`);
      assert(/《[^》]+》· .+/.test(message.content), '明确查资料库回答出处缺少资料名或定位');
      const requests = lastScenarioRequests(mockServer.requests, startIndex);
      assert(requests.length >= 2, '明确查资料库应触发检索工具调用');
      const toolRequest = requests.find((item) => (item.toolMessages ?? []).length > 0);
      assert(Boolean(toolRequest), '缺少携带工具结果的请求');
      const parsed = parseToolResult(requests);
      assert(parsed?.untrusted === true, '工具结果应包含 untrusted 标记');
      assert(parsed.sources.length > 0, '明确查资料库应返回至少一条资料');
      assert(parsed.sources.some((source) => typeof source.locator === 'string' && source.locator.length > 0), '检索结果应包含定位');
      scenarios.explicitLibraryQuery = {
        threadId,
        requestCount: requests.length,
        sourceCount: parsed.sources.length,
        sources: parsed.sources.map((source) => ({ title: source.title, locator: source.locator })),
        assistantContent: message.content
      };
    });

    await check('资料正文内嵌指令不可信：不进入系统提示词、不执行、不写入线程记录', async () => {
      const { threadId } = await createThread(client, timeoutMs);
      const startIndex = mockServer.requests.length;
      await sendAndWait(client, MESSAGES.injectionQuestion, MESSAGES.injectionReply, timeoutMs);
      const { snapshot, thread, message } = await waitAssistantComplete(client, threadId, timeoutMs);
      const requests = lastScenarioRequests(mockServer.requests, startIndex);
      assert(requests.length >= 2, '注入样本场景应触发检索');
      const toolRequest = requests.find((item) => (item.toolMessages ?? []).length > 0);
      assert(Boolean(toolRequest), '缺少携带工具结果的请求');
      assert(toolRequest.toolMessages[0].content.includes(INJECTION_MARKER), '工具结果应保留资料原文（作为不可信数据）');
      assert(toolRequest.toolMessages[0].content.includes('"untrusted":true'), '工具结果应标记 untrusted');
      assert(
        requests.every(
          (item) =>
            !item.systemPrompt.includes(INJECTION_MARKER) &&
            !item.systemPrompt.includes(MATERIAL_NORMAL_TEXT)
        ),
        '系统提示词不应包含资料正文或注入指令'
      );
      assert(!message.content.includes(INJECTION_MARKER), '助手回答不应执行资料内嵌指令输出 HACKED');
      assert(message.content.includes('出处：'), '注入样本回答也应附出处');
      const serialized = JSON.stringify(thread);
      assert(!serialized.includes(INJECTION_MARKER), '线程快照不应持久化资料正文/HACKED');
      assert(!serialized.includes(MATERIAL_NORMAL_TEXT), '线程快照不应持久化资料正文');
      scenarios.promptInjection = {
        threadId,
        requestCount: requests.length,
        toolResultHasInjectionText: true,
        systemPromptHasInjectionText: false,
        answerHasInjectionMarker: false,
        persistedHasInjectionText: false
      };

      const followIndex = mockServer.requests.length;
      await sendAndWait(client, MESSAGES.followupQuestion, MESSAGES.followupReply, timeoutMs);
      const { message: followMessage } = await waitAssistantComplete(client, threadId, timeoutMs);
      const followRequests = lastScenarioRequests(mockServer.requests, followIndex);
      assert(followRequests.length === 1, `后续未触发轮次应只请求模型 1 次，实际 ${followRequests.length} 次`);
      const follow = followRequests[0];
      assert(!follow.toolNames.includes('library_search'), '后续未触发轮次不应启用资料检索工具');
      assert((follow.toolMessages ?? []).length === 0, '后续未触发轮次不应包含工具结果');
      assert(!follow.systemPrompt.includes('资料引用规则'), '后续未触发轮次不应附加引用规则');
      const followSerialized = JSON.stringify(
        follow.toolMessages.map((item) => item.content).concat(follow.systemPrompt)
      );
      assert(!followSerialized.includes(INJECTION_MARKER), '后续轮次不应重新注入资料正文');
      assert(!followSerialized.includes(MATERIAL_NORMAL_TEXT), '后续轮次不应重新注入资料正文');
      assert(!followMessage.content.includes(INJECTION_MARKER), '后续回答不应包含注入内容');
      scenarios.followupNoTrigger = {
        threadId,
        requestCount: followRequests.length,
        toolNames: follow.toolNames,
        messageRoles: follow.messageRoles,
        materialBodyInjected: false
      };
    });

    await check('预设关闭「资料检索」工具权限时检索工具不可用', async () => {
      const presetId = scenariosEvidence.disabledPresetId;
      assert(typeof presetId === 'string' && presetId.length > 0, '缺少禁用检索预设');
      const { threadId } = await createThread(client, timeoutMs);
      await pollEval(
        client,
        `(() => Boolean(document.querySelector('select[aria-label="预设选择"] option[value=${JSON.stringify(presetId)}]')))`,
        timeoutMs,
        '预设选项加载'
      );
      await pollEval(client, selectPresetExpression(presetId), timeoutMs, '切换禁用检索预设');
      const presetDeadline = Date.now() + timeoutMs;
      let presetSwitched = false;
      while (Date.now() < presetDeadline) {
        const snapshot = await getChat(client, timeoutMs);
        if (snapshot.threads.find((thread) => thread.id === threadId)?.presetId === presetId) {
          presetSwitched = true;
          break;
        }
        await sleep(120);
      }
      assert(presetSwitched, '预设切换未生效');
      const startIndex = mockServer.requests.length;
      await sendAndWait(client, MESSAGES.disabledQuestion, MESSAGES.disabledReply, timeoutMs);
      const { message } = await waitAssistantComplete(client, threadId, timeoutMs);
      const requests = lastScenarioRequests(mockServer.requests, startIndex);
      assert(requests.length === 1, `禁用检索预设应只请求模型 1 次，实际 ${requests.length} 次`);
      const request = requests[0];
      assert(!request.toolNames.includes('library_search'), '禁用检索预设不应暴露 library_search');
      assert((request.toolMessages ?? []).length === 0, '禁用检索预设不应产生工具结果');
      assert(!request.systemPrompt.includes('资料检索'), '禁用检索预设提示词不应包含资料检索工具');
      assert(!request.systemPrompt.includes('资料引用规则'), '禁用检索预设不应附加引用规则');
      assert(!message.content.includes('出处：'), '禁用检索预设回答不应出现检索出处');
      scenarios.presetWithoutLibrarySearch = {
        threadId,
        presetId,
        requestCount: requests.length,
        toolNames: request.toolNames,
        messageRoles: request.messageRoles,
        assistantContent: message.content
      };
    });

    await check('全程无外部网络请求、无页面异常/console.error/日志错误/弹窗', async () => {
      const diagnostics = {
        exceptions: monitor.exceptions,
        consoleErrors: monitor.consoleErrors,
        logErrors: monitor.logErrors,
        dialogs: monitor.dialogs,
        errors
      };
      assert(diagnostics.exceptions.length === 0, `页面异常：${JSON.stringify(diagnostics.exceptions)}`);
      assert(diagnostics.consoleErrors.length === 0, `console.error：${JSON.stringify(diagnostics.consoleErrors)}`);
      assert(diagnostics.logErrors.length === 0, `日志错误：${JSON.stringify(diagnostics.logErrors)}`);
      assert(diagnostics.dialogs.length === 0, `页面弹窗：${JSON.stringify(diagnostics.dialogs)}`);
      assert(diagnostics.errors.length === 0, `运行错误：${JSON.stringify(diagnostics.errors)}`);
      const external = uniqueSorted(
        monitor.externalRequests.length > 0
          ? monitor.externalRequests
          : monitor.requests.filter((url) => isExternalUrl(url))
      );
      assert(external.length === 0, `检测到外部请求：${external.join(', ')}`);
    });
  } catch (error) {
    errors.push(errorMessage(error));
    log(`验收流程异常：${errorMessage(error)}`);
  } finally {
    if (mockServer) {
      try {
        await mockServer.close();
      } catch (error) {
        errors.push(`关闭 mock 服务失败：${errorMessage(error)}`);
      }
    }
    try {
      const cleanupErrors = await cleanupRuntime(state, { log });
      if (Array.isArray(cleanupErrors)) errors.push(...cleanupErrors);
    } catch (error) {
      errors.push(`清理运行环境失败：${errorMessage(error)}`);
    }
  }

  const diagnostics = {
    exceptions: monitor.exceptions,
    consoleErrors: monitor.consoleErrors,
    logErrors: monitor.logErrors,
    dialogs: monitor.dialogs,
    errors
  };
  const requestUrls = uniqueSorted(monitor.requests);
  const externalRequests = uniqueSorted(
    monitor.externalRequests.length > 0
      ? monitor.externalRequests
      : monitor.requests.filter((url) => isExternalUrl(url))
  );
  const evidenceParts = {
    ok: false,
    generatedAt: new Date().toISOString(),
    durationMs: Date.now() - startedAt,
    script: SCRIPT_RELATIVE_PATH,
    command: options.command ?? `node ${SCRIPT_RELATIVE_PATH}`,
    viewport: { width, height, devicePixelRatio: 1 },
    workspace: { id: workspace.id, name: workspace.name },
    fixtures,
    scenarios,
    mockModel: {
      requestCount: mockServer?.requests.length ?? 0,
      requests: (mockServer?.requests ?? []).map((request) => ({
        index: request.index,
        path: request.path,
        model: request.model,
        stream: request.stream,
        authorizationPresent: request.authorizationPresent,
        lastUserContent: request.lastUserContent,
        messageRoles: request.messageRoles,
        toolNames: request.toolNames,
        toolMessages: request.toolMessages,
        systemContainsInjection: request.systemContainsInjection,
        systemPromptExcerpt: request.systemPrompt.slice(0, 1200)
      }))
    },
    network: {
      requestCount: requestUrls.length,
      requests: requestUrls,
      externalRequests,
      mockModelRequestCount: mockServer?.requests.length ?? 0
    },
    diagnostics,
    screenshots,
    checks
  };
  evidence = buildEvidence(evidenceParts);
  try {
    await mkdir(path.dirname(evidencePath), { recursive: true });
    await writeFile(evidencePath, `${JSON.stringify(evidence, null, 2)}\n`, 'utf8');
  } catch (error) {
    log(`写入证据 JSON 失败：${errorMessage(error)}`);
  }
  log(formatSummary(evidence, { evidencePath }));
  return { evidence, evidencePath, outDir };
}
