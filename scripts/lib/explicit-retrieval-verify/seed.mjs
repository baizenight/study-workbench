import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { importFixturesViaIpc } from '../digest-verify/ipc.mjs';
import { assert, sleep } from '../electron-harness.mjs';
import {
  INJECTION_BODY,
  INJECTION_TITLE,
  MOCK_MODEL_ID,
  MODEL_NAME,
  NO_SEARCH_PRESET_NAME,
  TITLES,
  WORKSPACE_NAME
} from './config.mjs';
import { callOk, extractLocators, waitLibraryEntries } from './support.mjs';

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

const ALL_TITLES = [
  TITLES.notesTxt,
  TITLES.notesMd,
  TITLES.samplePdf,
  TITLES.samplePptx,
  INJECTION_TITLE
];

export async function seedWorkspaceAndModel(client, mockServer, options) {
  const { timeoutMs } = options;
  await callOk(client, 'setActiveMode', { mode: 'exam' }, timeoutMs);
  let snapshot = await callOk(client, 'getSnapshot', undefined, timeoutMs);
  let workspace =
    snapshot.workspaces.find((item) => item.mode === 'exam' && item.name === WORKSPACE_NAME) ??
    null;
  if (!workspace) {
    snapshot = await callOk(
      client,
      'createWorkspace',
      { mode: 'exam', name: WORKSPACE_NAME },
      timeoutMs
    );
    workspace =
      snapshot.workspaces.find((item) => item.mode === 'exam' && item.name === WORKSPACE_NAME) ??
      null;
  }
  if (!workspace) throw new Error('无法创建验收工作区');
  await callOk(client, 'selectWorkspace', { mode: 'exam', id: workspace.id }, timeoutMs);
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
  const modelConfig = snapshot.modelConfigs.find((item) => item.name === MODEL_NAME) ?? null;
  if (!modelConfig) throw new Error('无法创建本地 mock 模型配置');
  await callOk(client, 'setDefaultModel', { id: modelConfig.id }, timeoutMs);
  return { workspaceId: workspace.id, modelConfigId: modelConfig.id };
}

export async function seedLibrary(client, root, scope, options) {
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
    { mode: 'exam', workspaceId: scope.workspaceId, fixtures },
    timeoutMs
  );
  if (!imported.ok) throw new Error(`导入资料夹具失败：${imported.error}`);

  const expectedFiles = new Set(RENAME_BY_FILE.keys());
  const deadline = Date.now() + digestTimeoutMs;
  let entries = [];
  for (;;) {
    const snapshot = await callOk(client, 'getLibrary', scope, timeoutMs);
    entries = snapshot.entries;
    const matching = entries.filter((entry) => expectedFiles.has(entry.fileName));
    if (matching.length === fixtures.length) {
      const failed = matching.find((entry) => entry.digest.status === 'failed');
      if (failed) {
        throw new Error(
          `有资料消化失败：${failed.fileName}（${failed.digest.error ?? '未知原因'}）`
        );
      }
      if (matching.every((entry) => entry.digest.status === 'done')) break;
    }
    if (Date.now() >= deadline) {
      const pending = matching
        .filter((entry) => entry.digest.status !== 'done')
        .map((entry) => `${entry.fileName}:${entry.digest.status}`);
      throw new Error(`等待资料消化完成超时：${pending.join(', ') || '缺少夹具'}`);
    }
    await sleep(250);
  }

  for (const [fileName, title] of RENAME_BY_FILE) {
    const entry = entries.find((item) => item.fileName === fileName);
    if (!entry) throw new Error(`找不到夹具资料：${fileName}`);
    await callOk(
      client,
      'renameLibraryEntry',
      { mode: 'exam', workspaceId: scope.workspaceId, entryId: entry.id, title },
      timeoutMs
    );
  }
  entries = await waitLibraryEntries(
    client,
    scope,
    timeoutMs,
    (items) => ALL_TITLES.every((title) => items.some((item) => item.title === title && item.digest.status === 'done')),
    '资料重命名完成'
  );

  const details = [];
  for (const title of ALL_TITLES) {
    const entry = entries.find((item) => item.title === title);
    if (!entry) throw new Error(`找不到资料 ${title}`);
    const digest = await callOk(
      client,
      'readLibraryDigest',
      { mode: 'exam', workspaceId: scope.workspaceId, entryId: entry.id },
      timeoutMs
    );
    const locators = extractLocators(digest.markdown);
    details.push({
      entryId: entry.id,
      title,
      fileName: entry.fileName,
      type: entry.type,
      digestStatus: entry.digest.status,
      locatorCount: locators.length,
      locators: locators.slice(0, 8)
    });
  }
  return details;
}

export function assertDigestLocators(fixtures) {
  const byTitle = new Map(fixtures.map((item) => [item.title, item]));
  const pdf = byTitle.get(TITLES.samplePdf);
  assert(Boolean(pdf), '缺少 PDF 夹具');
  for (let page = 1; page <= 3; page += 1) {
    assert(
      pdf.locators.includes(`第 ${page} 页`),
      `PDF 消化产物缺少第 ${page} 页定位（实际：${pdf.locators.join('、')}）`
    );
  }
  const slides = byTitle.get(TITLES.samplePptx);
  assert(Boolean(slides), '缺少 PPTX 夹具');
  for (let page = 1; page <= 3; page += 1) {
    assert(
      slides.locators.includes(`## 第 ${page} 页幻灯片`),
      `PPTX 消化产物缺少第 ${page} 页幻灯片定位（实际：${slides.locators.join('、')}）`
    );
  }
}

export async function seedDisabledPreset(client, options) {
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
  const preset =
    snapshot.presets?.find((item) => item.name === NO_SEARCH_PRESET_NAME) ?? null;
  if (!preset) throw new Error('无法创建禁用资料检索的预设');
  return preset.id;
}
