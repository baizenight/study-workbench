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
export async function runManagementChecks(ctx, runner) {
  const { options, log } = ctx;
  const client = ctx.client1;
  const assertAlive = ctx.assertAlive1;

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
    await clickButtonExact(ctx, client, '新建技巧');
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
    await clickButtonExact(ctx, client, '创建技巧');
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

    await clickAria(ctx, client, '编辑 自定义手动技巧');
    await waitForCondition(
      client,
      `Boolean(document.querySelector('#skill-mgmt-name') && document.querySelector('#skill-mgmt-name').value === '自定义手动技巧')`,
      { timeoutMs: options.timeoutMs, description: '技巧编辑表单载入', beforePoll: assertAlive }
    );
    await setFormValue(client, '#skill-mgmt-name', '自定义自动技巧', options.timeoutMs);
    await setFormSelect(client, '#skill-mgmt-trigger', 'auto', options.timeoutMs);
    await clickButtonExact(ctx, client, '保存技巧');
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

    await clickAria(ctx, client, '删除 自定义自动技巧');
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
    await clickAria(ctx, client, '导出 思维导图');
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

    await clickSelector(ctx, client, 'button.theme-toggle');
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
    await clickSelector(ctx, client, 'button.theme-toggle');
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
}
