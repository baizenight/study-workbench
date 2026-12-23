#!/usr/bin/env node
// Ticket 05 真机验收：技巧管理页签（内置 10 个技巧、启停、新建/编辑/删除、导入导出）、
// 输入框手动技巧入口、对话运行时自动技巧工具调用与手动技巧注入、禁用技巧过滤、重启持久化，
// 以及暗/亮主题截图与 skills-evidence.json。
//
// 用法：
//   node scripts/verify-skills-ui.mjs [--out-dir docs/ui/screenshots]
//                                     [--width 1440] [--height 900]
//                                     [--timeout 60000] [--rebuild]
//                                     [--keep-data] [--json] [--help|-h]

import { mkdtemp, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  assert,
  createCheckRunner,
  errorMessage,
  evaluate,
  isMainModule,
  resolveRootFromMetaUrl,
  runBuild,
  sleep,
  verifyBuildOutputs
} from './lib/electron-harness.mjs';
import { parseArgv, parsePositiveInteger } from './lib/verify-cli.mjs';
import {
  cleanupRuntime,
  createLogger,
  createState,
  waitForCondition
} from './lib/digest-verify/runtime.mjs';
import {
  createMonitor,
  sha256Hex,
  toRepoRelativePosixPath
} from './lib/chat-markdown-verify/helpers.mjs';
import {
  captureEvidenceScreenshot,
  ev,
  openAppSession,
  reloadAndSync,
  setSelectControlExpression,
  setTextControlExpression,
  setupDownloadBehavior,
  waitForFile
} from './lib/preset-verify/ui.mjs';
import { startSkillMockOpenAiServer } from './lib/skill-verify/mock-openai-server.mjs';

const TEMP_PREFIX = 'study-workbench-skills-verify-';
const EVIDENCE_RELATIVE_PATH = 'docs/ui/skills-evidence.json';
const MODEL_NAME = '技巧验收模型';
const MODEL_ID = 'gpt-4o-mini';
const API_KEY = 'sk-skill-verify';
const SKILL_NAMES = [
  '讲解与推导',
  '苏格拉底提问',
  '费曼复述',
  '出题机（出题+批改）',
  '错题归因',
  '对比表',
  '思维导图',
  '一页纸速记',
  '双语精读',
  '作文批改'
];
const ENABLED_AUTO_SKILLS = [
  'builtin-explain',
  'builtin-socratic',
  'builtin-quiz',
  'builtin-error-analysis'
];
const MANUAL_OPTION_LABELS = [
  '不使用技巧',
  '思维导图',
  '思维导图（导入）',
  '一页纸速记',
  '双语精读',
  '作文批改'
];

const DEFAULT_OPTIONS = Object.freeze({
  rebuild: false,
  keepData: false,
  json: false,
  help: false,
  outDir: null,
  width: 1440,
  height: 900,
  timeoutMs: 60000
});

const SKILLS_PAGE_PROBE = String.raw`(() => {
  const textOf = (node) => String(node?.textContent || '').replace(/\s+/g, ' ').trim();
  const panel = document.querySelector('#preset-mgmt-panel-skills');
  const cards = panel
    ? Array.from(panel.querySelectorAll('.skill-mgmt-card')).map((card) => ({
        name: textOf(card.querySelector('.preset-mgmt-card-title')),
        badges: Array.from(card.querySelectorAll('.skill-mgmt-badges .badge')).map(textOf),
        trigger: textOf(card.querySelector('.skill-mgmt-trigger-badge')),
        state: textOf(card.querySelector('.skill-mgmt-state-badge')),
        enabled: Boolean(card.querySelector('input[type="checkbox"]')?.checked),
        buttons: Array.from(card.querySelectorAll('.preset-mgmt-actions button')).map(
          (button) => button.getAttribute('aria-label') || textOf(button)
        )
      }))
    : [];
  return {
    present: Boolean(panel),
    cards,
    summary: textOf(panel?.querySelector('.preset-mgmt-pin-summary')),
    notice: textOf(panel?.querySelector('.preset-mgmt-status')) || null,
    alert: textOf(panel?.querySelector('.preset-mgmt-alert')) || null,
    placeholder: textOf(panel?.querySelector('.preset-mgmt-placeholder')) || null,
    importInput: Boolean(panel?.querySelector('input[type="file"][aria-label="导入技巧文件"]')),
    formOpen: Boolean(panel?.querySelector('form'))
  };
})()`;

const COMPOSER_SKILLS_PROBE = String.raw`(() => {
  const select = document.querySelector('select[aria-label="技巧选择"]');
  return {
    present: Boolean(select),
    disabled: Boolean(select?.disabled),
    value: select?.value ?? null,
    title: select?.getAttribute('title') ?? null,
    options: select
      ? Array.from(select.options).map((option) => ({
          value: option.value,
          label: option.textContent.trim()
        }))
      : []
  };
})()`;

function parseCliArgs(argv = []) {
  return parseArgv(argv, {
    defaults: DEFAULT_OPTIONS,
    aliases: { '-h': '--help' },
    booleanOptions: {
      '--rebuild': 'rebuild',
      '--keep-data': 'keepData',
      '--json': 'json',
      '--help': 'help'
    },
    valueOptions: {
      '--out-dir': { key: 'outDir' },
      '--width': { key: 'width', parse: parsePositiveInteger },
      '--height': { key: 'height', parse: parsePositiveInteger },
      '--timeout': { key: 'timeoutMs', parse: parsePositiveInteger }
    }
  });
}

function formatHelp() {
  return [
    'Ticket 05 技巧系统真机验收（Node 22+，复用 scripts/lib/electron-harness.mjs）',
    '',
    '用法：',
    '  node scripts/verify-skills-ui.mjs [选项]',
    '',
    '选项：',
    '  --out-dir <dir>       截图输出目录（默认 docs/ui/screenshots）',
    '  --width <px>          视口宽度（默认 1440）',
    '  --height <px>         视口高度（默认 900）',
    '  --timeout <ms>        等待与操作超时（默认 60000）',
    '  --rebuild             运行前重新构建主进程与渲染层',
    '  --keep-data           保留隔离的临时数据目录与 Chromium profile',
    '  --json                仅向 stdout 输出完整证据 JSON（日志走 stderr）',
    '  -h, --help            显示本帮助',
    '',
    '输出：',
    '  证据文件：docs/ui/skills-evidence.json',
    '  截图：    docs/ui/screenshots/skills-<view>-<theme?>-<width>x<height>.png',
    '',
    '说明：',
    '  使用隔离数据目录启动真实 Electron 窗口并启用 CDP；启动本机 127.0.0.1 临时 OpenAI',
    '  兼容模拟服务（无真实网络、无真实 API Key）。覆盖：技巧管理页签 10 个内置技巧与',
    '  启停/新建/编辑/删除/导入导出、输入框手动技巧入口、自动技巧工具调用与手动技巧注入、',
    '  禁用技巧过滤、暗/亮主题、重启持久化。'
  ].join('\n');
}

function createEvidence(options) {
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

function formatSummary(evidence, { evidencePath }) {
  const lines = [];
  lines.push('超级备考学习系统 · 技巧系统与管理页真机验收');
  lines.push(`结论：${evidence.ok ? '通过' : '失败'}`);
  lines.push(`耗时：${((evidence.durationMs ?? 0) / 1000).toFixed(1)}s`);
  lines.push(`视口：${evidence.viewport.width}x${evidence.viewport.height}`);
  lines.push(`证据：${evidencePath}`);
  lines.push('');
  for (const check of evidence.checks) {
    lines.push(`${check.ok ? '✓' : '✗'} ${check.name}${check.ok ? '' : `：${check.error}`}`);
  }
  lines.push('');
  lines.push(`截图：${evidence.screenshots.length} 张`);
  for (const shot of evidence.screenshots) {
    lines.push(`  - [${shot.theme}] ${shot.path}（${shot.width}x${shot.height}，${shot.bytes} 字节）`);
  }
  lines.push(
    `外部请求：${evidence.network.externalRequests?.length ?? 0} 条；模拟模型请求：${evidence.network.mockModelRequestCount ?? 0} 条`
  );
  return lines.join('\n');
}

async function pollUntil(task, predicate, { timeoutMs, description }) {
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

async function waitForSkillSnapshot(ctx, client, predicate, description) {
  return pollUntil(
    () => ev(client, 'window.workbench.getSkillSnapshot()', ctx.options.timeoutMs, true),
    predicate,
    { timeoutMs: ctx.options.timeoutMs, description }
  );
}

async function waitForChatSnapshot(ctx, client, workspaceId, predicate, description) {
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

async function clickNavLinkTo(client, label) {
  const clicked = await ev(
    client,
    `(() => {
      const link = Array.from(document.querySelectorAll('.nav-link')).find(
        (item) => String(item.textContent || '').trim() === ${JSON.stringify(label)}
      );
      if (!link) return false;
      link.click();
      return true;
    })()`
  );
  assert(clicked === true, `未找到导航入口：${label}`);
}

async function clickButtonText(client, text) {
  const clicked = await ev(
    client,
    `(() => {
      const button = Array.from(document.querySelectorAll('button')).find(
        (item) => String(item.textContent || '').trim() === ${JSON.stringify(text)}
      );
      if (!button || button.disabled) return false;
      button.click();
      return true;
    })()`
  );
  assert(clicked === true, `未找到可点击按钮：${text}`);
}

async function clickSelector(client, selector) {
  const clicked = await ev(
    client,
    `(() => {
      const element = document.querySelector(${JSON.stringify(selector)});
      if (!element) return false;
      element.click();
      return true;
    })()`
  );
  assert(clicked === true, `未找到可点击元素：${selector}`);
}

async function clickAriaLabel(client, label) {
  const clicked = await ev(
    client,
    `(() => {
      const element = Array.from(document.querySelectorAll('[aria-label]')).find(
        (item) => item.getAttribute('aria-label') === ${JSON.stringify(label)}
      );
      if (!element) return false;
      element.click();
      return true;
    })()`
  );
  assert(clicked === true, `未找到 aria-label 控件：${label}`);
}

async function setFormValue(client, selector, value, timeoutMs) {
  const result = await ev(client, setTextControlExpression(selector, value), timeoutMs);
  assert(result?.ok === true, `无法填写表单控件 ${selector}`);
}

async function setFormSelect(client, selector, value, timeoutMs) {
  const result = await ev(client, setSelectControlExpression(selector, value), timeoutMs);
  assert(result?.ok === true, `无法选择表单控件 ${selector}`);
}

async function openSkillsTab(ctx, client, assertAlive) {
  await clickNavLinkTo(client, '预设与技巧管理');
  await waitForCondition(
    client,
    `(() => {
      const heading = document.querySelector('#page-heading');
      return Boolean(heading && String(heading.textContent || '').trim() === '预设与技巧管理' && !document.querySelector('.preset-mgmt-loading'));
    })()`,
    {
      timeoutMs: ctx.options.timeoutMs,
      description: '进入预设与技巧管理页',
      beforePoll: assertAlive
    }
  );
  await clickButtonText(client, '技巧');
  await waitForCondition(
    client,
    `(() => {
      const panel = document.querySelector('#preset-mgmt-panel-skills');
      if (!panel || document.querySelector('.preset-mgmt-loading')) return false;
      return panel.querySelectorAll('.skill-mgmt-card').length >= 10;
    })()`,
    {
      timeoutMs: ctx.options.timeoutMs,
      description: '技巧页签载入内置技巧',
      beforePoll: assertAlive
    }
  );
}

async function toggleSkill(client, name, timeoutMs) {
  const result = await ev(
    client,
    `(() => {
      const checkbox = Array.from(
        document.querySelectorAll('#preset-mgmt-panel-skills input[type="checkbox"]')
      ).find((input) => input.getAttribute('aria-label') === ${JSON.stringify(`启用 ${name}`)});
      if (!checkbox) return { clicked: false };
      const before = Boolean(checkbox.checked);
      checkbox.click();
      return { clicked: true, before };
    })()`,
    timeoutMs
  );
  assert(result?.clicked === true, `未找到技巧启用开关：${name}`);
}

async function probeSkillsPage(ctx, client) {
  return ev(client, SKILLS_PAGE_PROBE, ctx.options.timeoutMs);
}

async function setSkillFileInput(client, filePath, timeoutMs) {
  await client.send('DOM.enable', {}, { timeoutMs });
  const { root } = await client.send('DOM.getDocument', { depth: 0 }, { timeoutMs });
  const { nodeId } = await client.send(
    'DOM.querySelector',
    { nodeId: root.nodeId, selector: 'input[type="file"][aria-label="导入技巧文件"]' },
    { timeoutMs }
  );
  assert(Boolean(nodeId), '未找到导入技巧文件输入框');
  await client.send('DOM.setFileInputFiles', { nodeId, files: [filePath] }, { timeoutMs });
  return { nodeId };
}

async function runChecks(ctx, runner) {
  const { options, log } = ctx;
  const client = ctx.client1;
  const assertAlive = ctx.assertAlive1;

  await runner.check('启动后创建隔离模型配置并载入应用', async () => {
    const created = await ev(
      client,
      `window.workbench.createModelConfig({
        name: ${JSON.stringify(MODEL_NAME)},
        providerTemplateId: 'openai',
        baseUrl: ${JSON.stringify(ctx.server.baseUrl)},
        model: ${JSON.stringify(MODEL_ID)},
        apiKey: ${JSON.stringify(API_KEY)}
      })`,
      options.timeoutMs,
      true
    );
    const model = created.modelConfigs.find((item) => item.name === MODEL_NAME);
    assert(Boolean(model), '模型配置创建失败');
    assert(model.hasApiKey === true, '模型配置应保存 API Key 标记');
    assert(!JSON.stringify(created).includes(API_KEY), '快照不得泄露 API Key');
    await reloadAndSync(ctx, client, assertAlive);
    ctx.downloadBehaviorMethod = await setupDownloadBehavior(
      client,
      ctx.downloadDir,
      options.timeoutMs
    );
    const snapshot = await ev(client, 'window.workbench.getSnapshot()', options.timeoutMs, true);
    const workspace = snapshot.workspaces.find((item) => item.mode === 'exam');
    assert(Boolean(workspace), '缺少备考工作区');
    ctx.workspaceId = workspace.id;
    ctx.model = { id: model.id, name: model.name, model: model.model, baseUrl: ctx.server.baseUrl };
  });

  await runner.check('技巧页签展示 10 个内置技巧（覆盖自动/手动触发）与导入入口', async () => {
    await openSkillsTab(ctx, client, assertAlive);
    const page = await probeSkillsPage(ctx, client);
    assert(page.cards.length === 10, `应展示 10 个内置技巧，实际 ${page.cards.length}`);
    assert(
      JSON.stringify(page.cards.map((card) => card.name)) === JSON.stringify(SKILL_NAMES),
      `内置技巧名称或顺序不符：${JSON.stringify(page.cards.map((card) => card.name))}`
    );
    assert(page.placeholder === null, '技巧页签不应再显示占位文本');
    assert(page.importInput === true, '技巧页签应显示导入技巧文件输入框');
    assert(page.summary === '共 10 个技巧 · 已启用 10 个', `摘要不符：${page.summary}`);
    const autoCards = page.cards.filter((card) => card.trigger === '自动触发');
    const manualCards = page.cards.filter((card) => card.trigger === '手动触发');
    assert(autoCards.length === 5 && manualCards.length === 5, '内置技巧应覆盖 5 个自动与 5 个手动');
    assert(
      page.cards.every(
        (card) =>
          card.badges.includes('内置') &&
          card.badges.includes('已启用') &&
          card.enabled === true &&
          card.buttons.includes(`编辑 ${card.name}`) &&
          card.buttons.includes(`恢复默认 ${card.name}`) &&
          card.buttons.includes(`导出 ${card.name}`) &&
          !card.buttons.includes(`删除 ${card.name}`)
      ),
      '内置技巧徽标或操作按钮不符'
    );
    ctx.evidence.skills.initial = {
      count: page.cards.length,
      names: page.cards.map((card) => card.name),
      triggers: Object.fromEntries(page.cards.map((card) => [card.name, card.trigger])),
      summary: page.summary
    };
    ctx.evidence.management.page = page;
    const shot = await captureEvidenceScreenshot(ctx, client, {
      name: 'skills-management-dark',
      view: 'management',
      theme: 'dark',
      fileName: 'skills-management-dark-1440x900.png'
    });
    ctx.evidence.management.screenshots.dark = shot;
  });

  await runner.check('技巧可启停，停用与启用状态持久化到快照', async () => {
    await toggleSkill(client, '对比表', options.timeoutMs);
    await waitForSkillSnapshot(
      ctx,
      client,
      (snapshot) => snapshot.skills.find((skill) => skill.id === 'builtin-compare')?.enabled === false,
      '对比表停用'
    );
    let page = await probeSkillsPage(ctx, client);
    assert(page.summary === '共 10 个技巧 · 已启用 9 个', `停用后摘要不符：${page.summary}`);
    const disabledCard = page.cards.find((card) => card.name === '对比表');
    assert(disabledCard?.state === '已停用' && disabledCard.enabled === false, '停用卡片状态不符');

    await toggleSkill(client, '对比表', options.timeoutMs);
    await waitForSkillSnapshot(
      ctx,
      client,
      (snapshot) => snapshot.skills.find((skill) => skill.id === 'builtin-compare')?.enabled === true,
      '对比表重新启用'
    );
    page = await probeSkillsPage(ctx, client);
    assert(page.summary === '共 10 个技巧 · 已启用 10 个', `重新启用后摘要不符：${page.summary}`);
    ctx.evidence.skills.toggles = { firstDisabledSummary: '共 10 个技巧 · 已启用 9 个', restoredSummary: page.summary };

    await toggleSkill(client, '对比表', options.timeoutMs);
    await toggleSkill(client, '费曼复述', options.timeoutMs);
    await waitForSkillSnapshot(
      ctx,
      client,
      (snapshot) =>
        snapshot.skills.find((skill) => skill.id === 'builtin-compare')?.enabled === false &&
        snapshot.skills.find((skill) => skill.id === 'builtin-feynman')?.enabled === false,
      '停用对比表与费曼复述'
    );
    page = await probeSkillsPage(ctx, client);
    assert(page.summary === '共 10 个技巧 · 已启用 8 个', `停用两项后摘要不符：${page.summary}`);
    ctx.evidence.skills.toggles.finalDisabled = ['对比表', '费曼复述'];
  });

  await runner.check('可新建、编辑（切换触发方式）并删除自定义技巧', async () => {
    await clickButtonText(client, '新建技巧');
    await waitForCondition(client, `Boolean(document.querySelector('#skill-mgmt-name'))`, {
      timeoutMs: options.timeoutMs,
      description: '技巧新建表单打开',
      beforePoll: assertAlive
    });
    await setFormValue(client, '#skill-mgmt-name', '自定义手动技巧', options.timeoutMs);
    await setFormValue(
      client,
      '#skill-mgmt-description',
      '用于真机验收的手动触发技巧描述',
      options.timeoutMs
    );
    await setFormValue(
      client,
      '#skill-mgmt-instruction',
      '先总结用户问题，再用三步讲解给出结论。',
      options.timeoutMs
    );
    await setFormSelect(client, '#skill-mgmt-trigger', 'manual', options.timeoutMs);
    await clickButtonText(client, '创建技巧');
    await waitForCondition(
      client,
      `(() => {
        const card = Array.from(document.querySelectorAll('#preset-mgmt-panel-skills .skill-mgmt-card')).find(
          (item) => item.querySelector('.preset-mgmt-card-title')?.textContent.trim() === '自定义手动技巧'
        );
        return Boolean(card && card.querySelector('.skill-mgmt-trigger-badge')?.textContent.includes('手动触发'));
      })()`,
      { timeoutMs: options.timeoutMs, description: '自定义技巧创建完成', beforePoll: assertAlive }
    );
    let snapshot = await waitForSkillSnapshot(
      ctx,
      client,
      (value) => value.skills.some((skill) => skill.name === '自定义手动技巧'),
      '自定义技巧写入快照'
    );
    const created = snapshot.skills.find((skill) => skill.name === '自定义手动技巧');
    assert(created && created.builtin === false && created.trigger === 'manual' && created.enabled, '自定义技巧字段不符');

    await clickAriaLabel(client, '编辑 自定义手动技巧');
    await waitForCondition(
      client,
      `Boolean(document.querySelector('#skill-mgmt-name') && document.querySelector('#skill-mgmt-name').value === '自定义手动技巧')`,
      { timeoutMs: options.timeoutMs, description: '技巧编辑表单载入', beforePoll: assertAlive }
    );
    await setFormValue(client, '#skill-mgmt-name', '自定义自动技巧', options.timeoutMs);
    await setFormSelect(client, '#skill-mgmt-trigger', 'auto', options.timeoutMs);
    await clickButtonText(client, '保存技巧');
    await waitForCondition(
      client,
      `(() => {
        const card = Array.from(document.querySelectorAll('#preset-mgmt-panel-skills .skill-mgmt-card')).find(
          (item) => item.querySelector('.preset-mgmt-card-title')?.textContent.trim() === '自定义自动技巧'
        );
        return Boolean(card && card.querySelector('.skill-mgmt-trigger-badge')?.textContent.includes('自动触发'));
      })()`,
      { timeoutMs: options.timeoutMs, description: '自定义技巧编辑完成', beforePoll: assertAlive }
    );
    snapshot = await waitForSkillSnapshot(
      ctx,
      client,
      (value) => value.skills.some((skill) => skill.name === '自定义自动技巧' && skill.trigger === 'auto'),
      '编辑后的自定义技巧写入快照'
    );
    assert(!snapshot.skills.some((skill) => skill.name === '自定义手动技巧'), '旧名称应被更新');
    ctx.evidence.skills.customSkill = {
      created: { id: created.id, name: '自定义手动技巧', trigger: 'manual' },
      edited: { id: created.id, name: '自定义自动技巧', trigger: 'auto' }
    };

    await clickAriaLabel(client, '删除 自定义自动技巧');
    await waitForCondition(
      client,
      `(() => {
        const names = Array.from(document.querySelectorAll('#preset-mgmt-panel-skills .preset-mgmt-card-title')).map(
          (item) => String(item.textContent || '').trim()
        );
        return !names.includes('自定义自动技巧');
      })()`,
      { timeoutMs: options.timeoutMs, description: '自定义技巧删除完成', beforePoll: assertAlive }
    );
    snapshot = await waitForSkillSnapshot(
      ctx,
      client,
      (value) => !value.skills.some((skill) => skill.name === '自定义自动技巧'),
      '删除后的自定义技巧从快照移除'
    );
    assert(snapshot.skills.length === 10, `删除自定义技巧后应剩 10 个，实际 ${snapshot.skills.length}`);
    assert(snapshot.skills.find((skill) => skill.id === created.id) === undefined, '自定义技巧应已删除');
    ctx.evidence.skills.customSkill.deleted = true;
  });

  await runner.check('可导出技巧文件并通过文件输入导入（重名自动加导入后缀）', async () => {
    const exportIpc = await ev(
      client,
      `window.workbench.exportSkill({ id: 'builtin-mindmap' })`,
      options.timeoutMs,
      true
    );
    assert(exportIpc.fileName === '思维导图.skill.json', `导出文件名不符：${exportIpc.fileName}`);
    const exportPath = path.join(ctx.downloadDir, exportIpc.fileName);
    await clickAriaLabel(client, '导出 思维导图');
    await waitForCondition(
      client,
      `String(document.querySelector('#preset-mgmt-panel-skills .preset-mgmt-status')?.textContent || '').includes(${JSON.stringify('已导出技巧「思维导图」')})`,
      { timeoutMs: options.timeoutMs, description: '导出技巧状态提示', beforePoll: assertAlive }
    );
    await waitForFile(exportPath, options.timeoutMs, { requireStable: true });
    const exportedContent = (await readFile(exportPath)).toString('utf8');
    assert(exportedContent === exportIpc.content, '下载的技巧文件内容应与导出接口一致');
    const payload = JSON.parse(exportedContent);
    assert(payload.format === 'study-workbench-skill' && payload.version === 1, '导出文件格式不符');
    assert(payload.skill.name === '思维导图' && payload.skill.trigger === 'manual', '导出技巧字段不符');
    ctx.evidence.skills.export = {
      fileName: exportIpc.fileName,
      pathInDownloadDir: exportIpc.fileName,
      bytes: Buffer.byteLength(exportedContent),
      sha256: sha256Hex(exportedContent),
      format: payload.format,
      version: payload.version,
      matchesExportIpc: true,
      downloadBehaviorMethod: ctx.downloadBehaviorMethod
    };

    await setSkillFileInput(client, exportPath, options.timeoutMs);
    await waitForCondition(
      client,
      `(() => {
        const cards = Array.from(document.querySelectorAll('#preset-mgmt-panel-skills .skill-mgmt-card'));
        return cards.some(
          (item) => item.querySelector('.preset-mgmt-card-title')?.textContent.trim() === '思维导图（导入）'
        );
      })()`,
      { timeoutMs: options.timeoutMs, description: '导入技巧卡片出现', beforePoll: assertAlive }
    );
    const snapshot = await waitForSkillSnapshot(
      ctx,
      client,
      (value) => value.skills.some((skill) => skill.name === '思维导图（导入）'),
      '导入技巧写入快照'
    );
    const imported = snapshot.skills.find((skill) => skill.name === '思维导图（导入）');
    assert(imported && imported.builtin === false && imported.trigger === 'manual' && imported.enabled, '导入技巧字段不符');
    assert(snapshot.skills.length === 11, '导入后应有 11 个技巧');
    const page = await probeSkillsPage(ctx, client);
    assert(
      page.cards.some(
        (card) =>
          card.name === '思维导图（导入）' &&
          card.badges.includes('自定义') &&
          card.badges.includes('手动触发') &&
          card.buttons.includes('删除 思维导图（导入）')
      ),
      '导入技巧卡片展示不符'
    );
    assert(page.summary === '共 11 个技巧 · 已启用 9 个', `导入后摘要不符：${page.summary}`);
    ctx.evidence.skills.import = {
      sourceFile: exportIpc.fileName,
      importedId: imported.id,
      importedName: imported.name,
      duplicateNameSuffixApplied: true,
      trigger: imported.trigger,
      enabled: imported.enabled,
      summary: page.summary
    };

    await clickSelector(client, 'button.theme-toggle');
    await waitForCondition(
      client,
      `document.documentElement.dataset.theme === 'light' && getComputedStyle(document.body).backgroundColor === 'rgb(243, 240, 232)'`,
      { timeoutMs: options.timeoutMs, description: '切换浅色主题', beforePoll: assertAlive }
    );
    const lightShot = await captureEvidenceScreenshot(ctx, client, {
      name: 'skills-management-light',
      view: 'management',
      theme: 'light',
      fileName: 'skills-management-light-1440x900.png'
    });
    ctx.evidence.management.screenshots.light = lightShot;
    ctx.evidence.themes.samples.push({
      view: 'management',
      expectedTheme: 'light',
      dataTheme: 'light',
      bodyBackground: 'rgb(243, 240, 232)',
      ok: true
    });
    await clickSelector(client, 'button.theme-toggle');
    await waitForCondition(
      client,
      `document.documentElement.dataset.theme === 'dark' && getComputedStyle(document.body).backgroundColor === 'rgb(23, 21, 31)'`,
      { timeoutMs: options.timeoutMs, description: '切回深色主题', beforePoll: assertAlive }
    );
    ctx.evidence.themes.samples.push({
      view: 'management',
      expectedTheme: 'dark',
      dataTheme: 'dark',
      bodyBackground: 'rgb(23, 21, 31)',
      ok: true
    });
  });

  await runner.check('输入框技巧入口仅列出已启用手动技巧，手动调用注入本次请求系统提示词', async () => {
    await clickSelector(client, '.workspace-name-button');
    await waitForCondition(
      client,
      `window.location.hash === '#/workspace' && Boolean(document.querySelector('.chat-panel'))`,
      { timeoutMs: options.timeoutMs, description: '进入备考工作区对话页', beforePoll: assertAlive }
    );
    await clickButtonText(client, '新建对话');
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
    assert(composer.title === '选择手动触发技巧', `技巧入口标题不符：${composer.title}`);
    assert(
      JSON.stringify([...optionLabels].sort()) === JSON.stringify([...MANUAL_OPTION_LABELS].sort()),
      `手动技巧入口选项不符：${JSON.stringify(optionLabels)}`
    );
    const forbiddenLabels = ['对比表', '讲解与推导', '苏格拉底提问', '费曼复述', '出题机（出题+批改）', '错题归因'];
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
      setSelectControlExpression('select[aria-label="技巧选择"]', 'builtin-bilingual'),
      options.timeoutMs
    );
    assert(selected?.ok === true, '无法选择手动技巧双语精读');
    await waitForCondition(
      client,
      `document.querySelector('select[aria-label="技巧选择"]')?.value === 'builtin-bilingual'`,
      { timeoutMs: options.timeoutMs, description: '手动技巧选中', beforePoll: assertAlive }
    );
    const filled = await ev(
      client,
      setTextControlExpression('textarea[aria-label="输入消息"]', '请用双语精读讲解这段英文。'),
      options.timeoutMs
    );
    assert(filled?.ok === true, '无法填写对话输入框');
    await waitForCondition(client, `Boolean(document.querySelector('.chat-send-button') && !document.querySelector('.chat-send-button').disabled)`, {
      timeoutMs: options.timeoutMs,
      description: '发送按钮可用',
      beforePoll: assertAlive
    });
    await clickSelector(client, '.chat-send-button');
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
    assert(systemPrompt.includes('## 当前调用技巧：双语精读'), '系统提示词未注入手动技巧段');
    assert(
      systemPrompt.includes('你正在使用「双语精读」技巧。'),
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
      selectedSkillId: 'builtin-bilingual',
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
    await clickSelector(client, '.chat-send-button');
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

  await runner.check('重启后技巧数据、禁用状态与导入技巧持久化', async () => {
    const skillsJsonPath = path.join(ctx.dataRoot, 'skills.json');
    const raw = await readFile(skillsJsonPath);
    const parsed = JSON.parse(raw.toString('utf8'));
    assert(parsed.version === 1 && Array.isArray(parsed.skills), 'skills.json 结构不符');
    assert(parsed.skills.length === 11, `skills.json 应有 11 个技巧，实际 ${parsed.skills.length}`);
    const state1 = ctx.state2 ?? ctx.state1;
    await cleanupRuntime(ctx.stateRestartSource ?? ctx.state1, { log });
    await sleep(500);
    const state2 = createState();
    state2.dataRoot = ctx.dataRoot;
    state2.profileDir = ctx.profileDir;
    state2.keepData = options.keepData;
    state2.tempRoot = null;
    ctx.state2 = state2;
    const opened = await openAppSession(ctx, state2);
    const client2 = opened.client;
    const assertAlive2 = opened.assertAlive;
    ctx.client1 = client2;
    ctx.assertAlive1 = assertAlive2;
    await openSkillsTab(ctx, client2, assertAlive2);
    const page = await probeSkillsPage(ctx, client2);
    assert(page.cards.length === 11, `重启后应展示 11 个技巧，实际 ${page.cards.length}`);
    assert(page.summary === '共 11 个技巧 · 已启用 9 个', `重启后摘要不符：${page.summary}`);
    const importedCard = page.cards.find((card) => card.name === '思维导图（导入）');
    assert(
      importedCard && importedCard.badges.includes('自定义') && importedCard.enabled && importedCard.trigger === '手动触发',
      '重启后导入技巧展示不符'
    );
    assert(
      page.cards.find((card) => card.name === '对比表')?.enabled === false &&
        page.cards.find((card) => card.name === '费曼复述')?.enabled === false,
      '重启后禁用状态未保留'
    );
    assert(
      page.cards.find((card) => card.name === '思维导图')?.badges.includes('内置') === true,
      '重启后内置技巧徽标丢失'
    );
    const snapshot = await ev(client2, 'window.workbench.getSkillSnapshot()', options.timeoutMs, true);
    assert(snapshot.skills.length === 11, '重启后快照技巧数量不符');
    ctx.evidence.restart = {
      skillsJson: {
        relativePath: toRepoRelativePosixPath(ctx.root, skillsJsonPath),
        bytes: raw.length,
        sha256: sha256Hex(raw),
        version: parsed.version,
        skillCount: parsed.skills.length
      },
      snapshotSkillCount: snapshot.skills.length,
      summary: page.summary,
      importedSkillPersisted: true,
      disabledFlagsPersisted: ['对比表', '费曼复述']
    };
    // 保留最新客户端供 finalize 引用
    ctx.state1 = state2;
    ctx.assertAlive1 = assertAlive2;
    ctx.finalClient = client2;
  });
}

async function runVerification(options, { root, log }) {
  const startedAt = Date.now();
  const outDir =
    options.outDir === null
      ? path.join(root, 'docs', 'ui', 'screenshots')
      : path.resolve(process.cwd(), options.outDir);
  const evidencePath = path.join(root, EVIDENCE_RELATIVE_PATH);
  await mkdir(outDir, { recursive: true });

  const runner = createCheckRunner({
    onResult: (record) =>
      log(record.ok ? `[verify] ✓ ${record.name}` : `[verify] ✗ ${record.name}：${record.error ?? '未知错误'}`)
  });
  const ctx = {
    options,
    root,
    log,
    outDir,
    evidencePath,
    runner,
    monitor: createMonitor(),
    state1: createState(),
    state2: null,
    errors: [],
    bugs: [],
    tempRoot: null,
    dataRoot: null,
    profileDir: null,
    downloadDir: null,
    server: null,
    evidence: createEvidence(options)
  };

  try {
    if (options.rebuild) {
      await runBuild(root, { log, env: process.env });
    } else {
      await verifyBuildOutputs(root);
    }
    ctx.tempRoot = await mkdtemp(path.join(os.tmpdir(), TEMP_PREFIX));
    ctx.dataRoot = path.join(ctx.tempRoot, 'data');
    ctx.profileDir = path.join(ctx.tempRoot, 'profile');
    ctx.downloadDir = path.join(ctx.tempRoot, 'downloads');
    await mkdir(ctx.dataRoot, { recursive: true });
    await mkdir(ctx.profileDir, { recursive: true });
    await mkdir(ctx.downloadDir, { recursive: true });
    ctx.state1.dataRoot = ctx.dataRoot;
    ctx.state1.profileDir = ctx.profileDir;
    ctx.state1.keepData = options.keepData;
    ctx.state1.tempRoot = null;
    ctx.server = await startSkillMockOpenAiServer();
    const opened = await openAppSession(ctx, ctx.state1);
    ctx.client1 = opened.client;
    ctx.assertAlive1 = opened.assertAlive;
    await runChecks(ctx, runner);
  } catch (error) {
    ctx.errors.push({ stage: 'pipeline', message: errorMessage(error) });
    log(`[verify] 未预期异常：${errorMessage(error)}`);
  } finally {
    const cleanupErrors = [];
    try {
      if (ctx.server) await ctx.server.close();
    } catch (error) {
      cleanupErrors.push(`mock server: ${errorMessage(error)}`);
    }
    try {
      if (ctx.state2) await cleanupRuntime(ctx.state2, { log });
      else if (ctx.state1 && ctx.client1) await cleanupRuntime(ctx.state1, { log });
    } catch (error) {
      cleanupErrors.push(`runtime cleanup: ${errorMessage(error)}`);
    }
    let tempRemoved = false;
    if (ctx.tempRoot && !options.keepData) {
      try {
        await rm(ctx.tempRoot, { recursive: true, force: true });
        tempRemoved = true;
      } catch (error) {
        cleanupErrors.push(`temp dir: ${errorMessage(error)}`);
      }
    }
    const cx = ctx.state2 ?? ctx.state1;
    const evidence = ctx.evidence;
    evidence.checks = runner.checks;
    evidence.durationMs = Date.now() - startedAt;
    evidence.generatedAt = new Date().toISOString();
    evidence.network = {
      requestCount: ctx.monitor.requests.length,
      requests: ctx.monitor.requests,
      externalRequests: ctx.monitor.externalRequests,
      mockModelRequestCount: ctx.server ? ctx.server.requests.length : 0,
      mockRequests: ctx.server
        ? ctx.server.requests.map((request) => ({
            index: request.index,
            path: request.path,
            model: request.model,
            stream: request.stream,
            messageCount: request.messages.length,
            roles: request.messages.map((message) => message.role),
            toolNames: (request.tools ?? []).map((tool) => tool.function?.name ?? tool.name),
            authorizationPresent: Boolean(request.authorizationPresent),
            systemPromptLength: (request.systemPrompt ?? '').length,
            systemHasPresetSection: (request.systemPrompt ?? '').includes('## 当前预设：'),
            systemHasManualSkill: (request.systemPrompt ?? '').includes('## 当前调用技巧：'),
            hasToolResult: request.hasToolResult === true
          }))
        : []
    };
    evidence.diagnostics = {
      exceptions: ctx.monitor.exceptions,
      consoleErrors: ctx.monitor.consoleErrors,
      logErrors: ctx.monitor.logErrors,
      dialogs: ctx.monitor.dialogs,
      errors: ctx.errors
    };
    evidence.bugs = ctx.bugs;
    evidence.cleanup = {
      keptData: options.keepData,
      tempRemoved,
      state1Cleaned: true,
      state2Cleaned: Boolean(ctx.state2),
      mockServerClosed: Boolean(ctx.server),
      errors: cleanupErrors
    };
    const diagnosticsClean =
      evidence.diagnostics.exceptions.length === 0 &&
      evidence.diagnostics.consoleErrors.length === 0 &&
      evidence.diagnostics.logErrors.length === 0 &&
      evidence.diagnostics.dialogs.length === 0 &&
      ctx.errors.length === 0;
    evidence.ok =
      evidence.checks.length > 0 &&
      evidence.checks.every((check) => check.ok) &&
      diagnosticsClean &&
      evidence.network.externalRequests.length === 0 &&
      cleanupErrors.length === 0 &&
      ctx.bugs.length === 0;
    await writeFile(evidencePath, `${JSON.stringify(evidence, null, 2)}\n`, 'utf8');
    ctx.log(`[verify] 证据已写入 ${evidencePath}`);
  }
  return { evidence: ctx.evidence, evidencePath, outDir };
}

async function cliMain() {
  const log = createLogger();
  let options;
  try {
    options = parseCliArgs(process.argv.slice(2));
  } catch (error) {
    process.stderr.write(`参数错误：${errorMessage(error)}\n\n${formatHelp()}\n`);
    process.exitCode = 2;
    return;
  }
  if (options.help) {
    process.stdout.write(`${formatHelp()}\n`);
    return;
  }
  options.command = ['node scripts/verify-skills-ui.mjs', ...process.argv.slice(2)].join(' ').trim();
  const root = resolveRootFromMetaUrl(import.meta.url);
  try {
    const { evidence, evidencePath } = await runVerification(options, { root, log });
    if (options.json) {
      process.stdout.write(`${JSON.stringify(evidence, null, 2)}\n`);
    } else {
      process.stdout.write(`${formatSummary(evidence, { evidencePath })}\n`);
    }
    process.exitCode = evidence.ok ? 0 : 1;
  } catch (error) {
    log(`[verify] 未预期异常：${errorMessage(error)}`);
    process.exitCode = 1;
  }
}

if (isMainModule(import.meta.url)) {
  await cliMain();
}
