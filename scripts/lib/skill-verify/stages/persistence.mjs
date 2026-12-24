import {
  assert,
  sleep } from '../../electron-harness.mjs';
import { cleanupRuntime, createState, waitForCondition } from '../../digest-verify/runtime.mjs';
import { sha256Hex,
  toRepoRelativePosixPath } from '../../chat-markdown-verify/helpers.mjs';
import {
  captureEvidenceScreenshot,
  ev,
  openAppSession,
  reloadAndSync,
  setSelectControlExpression,
  setTextControlExpression,
  setupDownloadBehavior,
  waitForFile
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
export async function runPersistenceChecks(ctx, runner) {
  const { options, log } = ctx;
  const client = ctx.client1;
  const assertAlive = ctx.assertAlive1;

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
