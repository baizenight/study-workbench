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
export async function runSetupChecks(ctx, runner) {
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
}
