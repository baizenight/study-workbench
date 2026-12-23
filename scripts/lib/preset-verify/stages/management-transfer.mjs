// 预设管理页导入导出阶段：真实 UI 导出下载、真实文件输入导入，以及管理页暗/亮截图。
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { assert, errorMessage } from '../../electron-harness.mjs';
import { waitForCondition } from '../../digest-verify/runtime.mjs';
import { sha256Hex } from '../../chat-markdown-verify/helpers.mjs';
import {
  HOME_READY_EXPRESSION,
  MANAGEMENT_PAGE_EXPRESSION,
  MANAGEMENT_READY_EXPRESSION,
  SCROLL_MAIN_TOP_EXPRESSION
} from '../probes.mjs';
import {
  captureEvidenceScreenshot,
  clickAria,
  clickNavLink,
  ensureTheme,
  ev,
  setFileInputViaCdp,
  setFileInputViaDataTransfer,
  waitForFile
} from '../ui.mjs';
import {
  CUSTOM_DESCRIPTION_EDITED,
  CUSTOM_PRESET,
  assertPresetFieldsEqual,
  getPresetSnapshotOf,
  presetFieldsOf
} from '../context.mjs';

export async function runManagementTransferChecks(ctx) {
  const { options, runner } = ctx;

  await runner.check('导出自定义预设：真实 UI 点击触发本地下载，文件内容与导出 IPC 一致', async () => {
    const exportIpc = await ev(
      ctx.client1,
      `window.workbench.exportPreset({ id: ${JSON.stringify(ctx.customPreset.id)} })`,
      options.timeoutMs,
      true
    );
    assert(exportIpc && typeof exportIpc.fileName === 'string' && typeof exportIpc.content === 'string', '导出 IPC 返回结构异常');
    assert(exportIpc.fileName === `${CUSTOM_PRESET.name}.preset.json`, `导出文件名不符：${exportIpc.fileName}`);
    const expectedPath = path.join(ctx.downloadDir, exportIpc.fileName);
    await clickAria(ctx, ctx.client1, `导出 ${CUSTOM_PRESET.name}`);
    await waitForCondition(
      ctx.client1,
      `(() => {
        const notice = document.querySelector('.preset-mgmt-status');
        return Boolean(notice && String(notice.textContent || '').includes(${JSON.stringify(`已导出预设「${CUSTOM_PRESET.name}」`)}));
      })()`,
      {
        timeoutMs: options.timeoutMs,
        description: '点击导出后显示已导出提示',
        beforePoll: ctx.assertAlive1
      }
    );
    const info = await waitForFile(expectedPath, options.timeoutMs, { requireStable: true });
    assert(info.isFile() && info.size > 0, '下载文件应存在且非空');
    const buffer = await readFile(expectedPath);
    const content = buffer.toString('utf8');
    assert(content === exportIpc.content, '下载文件内容应与导出 IPC 返回内容完全一致');
    const parsed = JSON.parse(content);
    assert(parsed.format === 'study-workbench-preset', `导出格式不符：${parsed.format}`);
    assert(parsed.version === 1, `导出版本不符：${parsed.version}`);
    assert(parsed.preset && typeof parsed.preset === 'object', '导出文件缺少 preset');
    const expectedFields = { ...presetFieldsOf(ctx.customPreset), name: CUSTOM_PRESET.name };
    assert(
      JSON.stringify(parsed.preset) === JSON.stringify(expectedFields),
      `导出文件预设字段不符：${JSON.stringify(parsed.preset)}`
    );
    ctx.downloadedFile = {
      fileName: exportIpc.fileName,
      filePath: expectedPath,
      content,
      bytes: buffer.length,
      sha256: sha256Hex(buffer)
    };
    const page = await ev(ctx.client1, MANAGEMENT_PAGE_EXPRESSION, options.timeoutMs);
    ctx.evidence.management.export = {
      trigger: 'ui-click-export-button',
      downloadBehaviorMethod: ctx.downloadBehaviorMethod,
      fileName: exportIpc.fileName,
      pathInDownloadDir: exportIpc.fileName,
      bytes: buffer.length,
      sha256: sha256Hex(buffer),
      notice: page.notice,
      format: parsed.format,
      version: parsed.version,
      matchesExportIpc: true,
      exportedPresetFields: parsed.preset
    };
  });

  await runner.check('通过真实文件输入导入刚导出的本地文件，重名自动生成（导入）并持久化', async () => {
    const importedName = `${CUSTOM_PRESET.name}（导入）`;
    const waitImported = (waitMs) =>
      waitForCondition(
        ctx.client1,
        `(() => {
          const names = Array.from(document.querySelectorAll('.preset-mgmt-card-title')).map(
            (el) => String(el.textContent || '').trim()
          );
          const notice = document.querySelector('.preset-mgmt-status');
          return (
            names.includes(${JSON.stringify(importedName)}) &&
            notice && String(notice.textContent || '').includes('预设已导入')
          );
        })()`,
        {
          timeoutMs: waitMs,
          description: `导入本地预设文件后出现「${importedName}」卡片与成功提示`,
          beforePoll: ctx.assertAlive1
        }
      );
    const attempts = [];
    let methodUsed = null;
    let imported = false;
    try {
      await setFileInputViaCdp(ctx.client1, ctx.downloadedFile.filePath, options.timeoutMs);
      attempts.push({ method: 'cdp-DOM.setFileInputFiles', issued: true });
      try {
        await waitImported(Math.min(options.timeoutMs, 4000));
        methodUsed = 'cdp-DOM.setFileInputFiles';
        imported = true;
        attempts[0].applied = true;
      } catch (waitError) {
        attempts[0].applied = false;
        attempts[0].waitError = errorMessage(waitError);
      }
    } catch (error) {
      attempts.push({ method: 'cdp-DOM.setFileInputFiles', issued: false, error: errorMessage(error) });
    }
    if (!imported) {
      await setFileInputViaDataTransfer(
        ctx.client1,
        ctx.downloadedFile.fileName,
        ctx.downloadedFile.content,
        options.timeoutMs
      );
      attempts.push({ method: 'ui-file-input-DataTransfer', issued: true });
      await waitImported(options.timeoutMs);
      attempts[attempts.length - 1].applied = true;
      methodUsed = 'ui-file-input-DataTransfer';
    }

    const snapshot = await getPresetSnapshotOf(ctx, ctx.client1);
    const created = snapshot.presets.find((preset) => preset.name === importedName);
    assert(created, '导入后快照中未找到物理专项（导入）');
    assert(created.builtin === false, '导入预设应为自定义预设');
    assert(!snapshot.presets.some((preset) => preset.id === created.id && preset.id === ctx.customPreset.id), '导入预设应有独立 id');
    assertPresetFieldsEqual(
      created,
      { ...presetFieldsOf(ctx.customPreset), name: importedName },
      '导入预设'
    );
    const page = await ev(ctx.client1, MANAGEMENT_PAGE_EXPRESSION, options.timeoutMs);
    const card = page.cards.find((item) => item.name === importedName);
    assert(card, '未找到导入预设卡片');
    assert(card.badge === '自定义', `导入卡片徽标应为自定义，实际 ${card.badge}`);
    assert(card.meta['回答长度上限'] === '1200 字符', '导入卡片长度上限展示不符');
    assert(JSON.stringify(card.tools) === JSON.stringify(['资料检索', '绘图']), '导入卡片工具标签不符');
    assert(card.description === CUSTOM_DESCRIPTION_EDITED, '导入卡片描述应与导出时一致');
    assert(page.notice === '预设已导入', `导入提示不符：${page.notice}`);
    ctx.importedPreset = created;
    ctx.evidence.management.import = {
      methodUsed,
      attempts,
      sourceFile: ctx.downloadedFile.fileName,
      sourceBytes: ctx.downloadedFile.bytes,
      sourceSha256: ctx.downloadedFile.sha256,
      importedPresetId: created.id,
      importedPresetName: created.name,
      duplicateNameSuffixApplied: created.name === importedName,
      fieldsMatchExportedPreset: true,
      cardBadge: card.badge,
      notice: page.notice
    };
  });

  await runner.check('预设管理页暗色与亮色关键视图截图（含自定义与导入预设卡片）', async () => {
    await ensureTheme(ctx, ctx.client1, ctx.assertAlive1, 'dark', '管理页暗色');
    await ev(ctx.client1, SCROLL_MAIN_TOP_EXPRESSION, options.timeoutMs);
    const darkPage = await ev(ctx.client1, MANAGEMENT_PAGE_EXPRESSION, options.timeoutMs);
    assert(darkPage.heading === '预设与技巧管理', '暗色管理页标题不符');
    assert(darkPage.cards.length === 7, `管理页应显示 7 张卡片（5 内置 + 2 自定义），实际 ${darkPage.cards.length}`);
    assert(darkPage.cards.filter((card) => card.badge === '内置').length === 5, '管理页内置卡片数应为 5');
    assert(darkPage.cards.filter((card) => card.badge === '自定义').length === 2, '管理页自定义卡片数应为 2');
    assert(darkPage.theme === 'dark', `管理页 data-theme 应为 dark，实际 ${darkPage.theme}`);
    assert(darkPage.alert === null, `管理页不应出现错误提示：${darkPage.alert}`);
    const darkShot = await captureEvidenceScreenshot(ctx, ctx.client1, {
      name: 'management-dark',
      view: '预设管理页暗色',
      theme: 'dark',
      fileName: `presets-management-dark-${options.width}x${options.height}.png`
    });
    ctx.evidence.management.screenshots.dark = darkShot;

    await ensureTheme(ctx, ctx.client1, ctx.assertAlive1, 'light', '管理页亮色');
    await clickNavLink(ctx, ctx.client1, ctx.assertAlive1, '主页');
    await waitForCondition(ctx.client1, HOME_READY_EXPRESSION, {
      timeoutMs: options.timeoutMs,
      description: '亮色主题返回主页',
      beforePoll: ctx.assertAlive1
    });
    await clickNavLink(ctx, ctx.client1, ctx.assertAlive1, '预设与技巧管理');
    await waitForCondition(ctx.client1, MANAGEMENT_READY_EXPRESSION, {
      timeoutMs: options.timeoutMs,
      description: '亮色主题重新进入管理页',
      beforePoll: ctx.assertAlive1
    });
    await ensureTheme(ctx, ctx.client1, ctx.assertAlive1, 'light', '管理页亮色（重新进入）');
    await ev(ctx.client1, SCROLL_MAIN_TOP_EXPRESSION, options.timeoutMs);
    const lightPage = await ev(ctx.client1, MANAGEMENT_PAGE_EXPRESSION, options.timeoutMs);
    assert(lightPage.cards.length === 7, `亮色管理页卡片数应为 7，实际 ${lightPage.cards.length}`);
    assert(lightPage.theme === 'light', `亮色管理页 data-theme 应为 light，实际 ${lightPage.theme}`);
    assert(lightPage.alert === null, `亮色管理页不应出现错误提示：${lightPage.alert}`);
    const lightShot = await captureEvidenceScreenshot(ctx, ctx.client1, {
      name: 'management-light',
      view: '预设管理页亮色',
      theme: 'light',
      fileName: `presets-management-light-${options.width}x${options.height}.png`
    });
    ctx.evidence.management.screenshots.light = lightShot;
    ctx.evidence.management.lightPage = {
      heading: lightPage.heading,
      cardCount: lightPage.cards.length,
      cardNames: lightPage.cards.map((card) => card.name),
      notice: lightPage.notice,
      alert: lightPage.alert,
      pinSummary: lightPage.pinSummary
    };
  });
}
