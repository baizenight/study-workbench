// 预设管理页编辑阶段：复制/删除自定义预设、编辑自定义预设、编辑内置预设并恢复默认（暗色表单截图）。
import { assert, sleep } from '../../electron-harness.mjs';
import { waitForCondition } from '../../digest-verify/runtime.mjs';
import {
  MANAGEMENT_PAGE_EXPRESSION,
  SCROLL_MAIN_TOP_EXPRESSION
} from '../probes.mjs';
import {
  captureEvidenceScreenshot,
  clickAria,
  clickButtonExact,
  ensureTheme,
  ev,
  getFormState,
  setTextControlExpression
} from '../ui.mjs';
import {
  CUSTOM_DESCRIPTION_EDITED,
  CUSTOM_PRESET,
  assertPresetFieldsEqual,
  getPresetSnapshotOf,
  presetFieldsOf
} from '../context.mjs';

export async function runManagementEditingChecks(ctx) {
  const { options, runner } = ctx;

  await runner.check('复制与删除自定义预设', async () => {
    const copyName = `${CUSTOM_PRESET.name}（副本）`;
    await clickAria(ctx, ctx.client1, `复制 ${CUSTOM_PRESET.name}`);
    await waitForCondition(
      ctx.client1,
      `(() => {
        const title = Array.from(document.querySelectorAll('.preset-mgmt-card-title')).find(
          (el) => String(el.textContent || '').trim() === ${JSON.stringify(copyName)}
        );
        const notice = document.querySelector('.preset-mgmt-status');
        return Boolean(title && notice && String(notice.textContent || '').includes('已复制预设「物理专项」'));
      })()`,
      {
        timeoutMs: options.timeoutMs,
        description: '复制自定义预设出现副本卡片与提示',
        beforePoll: ctx.assertAlive1
      }
    );
    const afterCopy = await getPresetSnapshotOf(ctx, ctx.client1);
    const copy = afterCopy.presets.find((preset) => preset.name === copyName);
    assert(copy, '快照中未找到复制出的副本预设');
    assert(copy.builtin === false, '副本应为自定义预设');
    assert(copy.id !== ctx.customPreset.id, '副本应有独立 id');
    const copyFields = presetFieldsOf(copy);
    assertPresetFieldsEqual(copy, { ...presetFieldsOf(ctx.customPreset), name: copyName }, '复制预设');
    const copyPage = await ev(ctx.client1, MANAGEMENT_PAGE_EXPRESSION, options.timeoutMs);
    const copyCard = copyPage.cards.find((card) => card.name === copyName);
    assert(copyCard && copyCard.badge === '自定义', '副本卡片应出现且标记自定义');
    assert(copyPage.notice === '已复制预设「物理专项」', `复制提示不符：${copyPage.notice}`);

    await clickAria(ctx, ctx.client1, `删除 ${copyName}`);
    await waitForCondition(
      ctx.client1,
      `(() => {
        const exists = Array.from(document.querySelectorAll('.preset-mgmt-card-title')).some(
          (el) => String(el.textContent || '').trim() === ${JSON.stringify(copyName)}
        );
        const notice = document.querySelector('.preset-mgmt-status');
        return Boolean(!exists && notice && String(notice.textContent || '').includes(${JSON.stringify(`已删除预设「${copyName}」`)}));
      })()`,
      {
        timeoutMs: options.timeoutMs,
        description: '删除副本卡片并出现删除提示',
        beforePoll: ctx.assertAlive1
      }
    );
    const afterDelete = await getPresetSnapshotOf(ctx, ctx.client1);
    assert(!afterDelete.presets.some((preset) => preset.id === copy.id), '删除后快照不应继续包含副本');
    assert(
      afterDelete.presets.some((preset) => preset.id === ctx.customPreset.id),
      '删除副本后原自定义预设应保留'
    );
    const deletePage = await ev(ctx.client1, MANAGEMENT_PAGE_EXPRESSION, options.timeoutMs);
    ctx.evidence.management.copyDelete = {
      copyId: copy.id,
      copyName,
      copyBadge: copyCard.badge,
      copiedFieldsMatch: JSON.stringify(copyFields) === JSON.stringify({ ...presetFieldsOf(ctx.customPreset), name: copyName }),
      copyNotice: copyPage.notice,
      deleteNotice: deletePage.notice,
      deleted: true,
      remainingPresetCount: afterDelete.presets.length
    };
  });

  await runner.check('编辑自定义预设：表单预填、保存后卡片与快照更新', async () => {
    const before = ctx.customPreset;
    await clickAria(ctx, ctx.client1, `编辑 ${CUSTOM_PRESET.name}`);
    await waitForCondition(
      ctx.client1,
      `(() => {
        const form = document.querySelector('form.preset-mgmt-form');
        const title = document.querySelector('#preset-mgmt-form-title');
        return Boolean(form && title && String(title.textContent || '').trim() === '编辑预设');
      })()`,
      {
        timeoutMs: options.timeoutMs,
        description: '编辑自定义预设表单打开',
        beforePoll: ctx.assertAlive1
      }
    );
    const form = await getFormState(ctx, ctx.client1);
    assert(form, '编辑表单状态为空');
    assert(form.name === before.name, `编辑表单名称预填不符：${form.name}`);
    assert(form.icon === before.icon, `编辑表单图标预填不符：${form.icon}`);
    assert(form.description === before.description, `编辑表单描述预填不符：${form.description}`);
    assert(form.prompt === before.prompt, '编辑表单学习策略预填不符');
    assert(form.maxCharacters === '1200', `编辑表单长度上限预填不符：${form.maxCharacters}`);
    assert(form.contentLimits === before.outputConstraints.contentLimits, '编辑表单输出内容限制预填不符');
    assert(form.style === before.outputConstraints.style, '编辑表单回答风格预填不符');
    assert(form.mustInclude === before.outputConstraints.mustInclude.join('\n'), '编辑表单必含项预填不符');
    assert(form.mustAvoid === before.outputConstraints.mustAvoid.join('\n'), '编辑表单禁止项预填不符');
    assert(form.defaultModel.value === '', '编辑表单默认模型覆盖预填应留空');
    const prefillTools = Object.fromEntries(form.tools.map((tool) => [tool.label, tool.checked]));
    assert(
      prefillTools['工具权限：资料检索'] === true &&
        prefillTools['工具权限：绘图'] === true &&
        prefillTools['工具权限：产物文件写入'] === false,
      `编辑表单工具权限预填不符：${JSON.stringify(prefillTools)}`
    );

    const setDesc = await ev(
      ctx.client1,
      setTextControlExpression('#preset-mgmt-description', CUSTOM_DESCRIPTION_EDITED),
      options.timeoutMs
    );
    assert(setDesc?.ok === true, `修改描述失败：${JSON.stringify(setDesc)}`);
    await sleep(40);
    await clickButtonExact(ctx, ctx.client1, '保存预设', 'form.preset-mgmt-form');
    await waitForCondition(
      ctx.client1,
      `(() => {
        const notice = document.querySelector('.preset-mgmt-status');
        const card = Array.from(document.querySelectorAll('.preset-mgmt-card')).find(
          (el) => String(el.querySelector('.preset-mgmt-card-title')?.textContent || '').trim() === ${JSON.stringify(CUSTOM_PRESET.name)}
        );
        const desc = String(card?.querySelector('.preset-mgmt-description')?.textContent || '').trim();
        return Boolean(
          !document.querySelector('form.preset-mgmt-form') &&
            notice && String(notice.textContent || '').includes('预设已更新') &&
            desc === ${JSON.stringify(CUSTOM_DESCRIPTION_EDITED)}
        );
      })()`,
      {
        timeoutMs: options.timeoutMs,
        description: '保存编辑后的自定义预设并更新卡片描述',
        beforePoll: ctx.assertAlive1
      }
    );
    const snapshot = await getPresetSnapshotOf(ctx, ctx.client1);
    const updated = snapshot.presets.find((preset) => preset.id === before.id);
    assert(updated, '编辑后快照中未找到原自定义预设');
    const expectedAfterEdit = {
      ...presetFieldsOf(before),
      description: CUSTOM_DESCRIPTION_EDITED
    };
    assertPresetFieldsEqual(updated, expectedAfterEdit, '编辑自定义预设');
    ctx.customPreset = updated;
    const page = await ev(ctx.client1, MANAGEMENT_PAGE_EXPRESSION, options.timeoutMs);
    const card = page.cards.find((item) => item.name === CUSTOM_PRESET.name);
    assert(card.description === CUSTOM_DESCRIPTION_EDITED, '编辑后卡片描述未更新');
    assert(card.meta['回答长度上限'] === '1200 字符', '编辑后长度上限展示不应变化');
    assert(
      JSON.stringify(card.tools) === JSON.stringify(['资料检索', '绘图']),
      '编辑后工具标签不应变化'
    );
    ctx.evidence.management.editCustom = {
      presetId: updated.id,
      before: presetFieldsOf(before),
      after: presetFieldsOf(updated),
      onlyDescriptionChanged: true,
      prefillVerified: true,
      notice: page.notice,
      cardDescription: card.description
    };
  });

  await runner.check('编辑内置预设并恢复默认（暗色编辑表单截图）', async () => {
    await ensureTheme(ctx, ctx.client1, ctx.assertAlive1, 'dark', '管理页编辑表单');
    const original = ctx.initialMathPreset;
    await clickAria(ctx, ctx.client1, '编辑 数学');
    await waitForCondition(
      ctx.client1,
      `(() => {
        const form = document.querySelector('form.preset-mgmt-form');
        const title = document.querySelector('#preset-mgmt-form-title');
        const hint = document.querySelector('.preset-mgmt-form-heading .preset-mgmt-field-hint');
        return Boolean(
          form &&
            title && String(title.textContent || '').trim() === '编辑预设' &&
            hint && String(hint.textContent || '').includes('数学')
        );
      })()`,
      {
        timeoutMs: options.timeoutMs,
        description: '内置数学预设编辑表单打开',
        beforePoll: ctx.assertAlive1
      }
    );
    const form = await getFormState(ctx, ctx.client1);
    assert(form.name === '数学', `数学编辑表单名称不符：${form.name}`);
    assert(form.icon === '∫', `数学编辑表单图标不符：${form.icon}`);
    assert(form.description === original.description, '数学编辑表单描述预填不符');
    assert(form.prompt === original.prompt, '数学编辑表单学习策略预填不符');
    assert(form.maxCharacters === '', '数学回答长度上限应留空（不限）');
    assert(form.contentLimits === original.outputConstraints.contentLimits, '数学输出内容限制预填不符');
    assert(form.style === original.outputConstraints.style, '数学回答风格预填不符');
    assert(form.mustInclude === original.outputConstraints.mustInclude.join('\n'), '数学必含项预填不符');
    assert(form.mustAvoid === original.outputConstraints.mustAvoid.join('\n'), '数学禁止项预填不符');
    assert(
      form.tools.every((tool) => tool.checked === true),
      `数学编辑表单应勾选全部 3 个工具权限：${JSON.stringify(form.tools)}`
    );
    assert(form.defaultModel.value === '', '数学默认模型覆盖应留空');
    assert(form.hint.includes('正在编辑「数学」'), `编辑提示不符：${form.hint}`);

    await ev(ctx.client1, SCROLL_MAIN_TOP_EXPRESSION, options.timeoutMs);
    const editShot = await captureEvidenceScreenshot(ctx, ctx.client1, {
      name: 'management-edit-dark',
      view: '预设管理页编辑内置数学表单暗色',
      theme: 'dark',
      fileName: `presets-management-edit-dark-${options.width}x${options.height}.png`
    });
    ctx.evidence.management.screenshots.editDark = editShot;

    const modifiedDescription = '临时修改数学描述（恢复默认测试）';
    const modifiedPrompt = `${original.prompt}\n- 临时修改验证恢复默认。`;
    let result = await ev(
      ctx.client1,
      setTextControlExpression('#preset-mgmt-description', modifiedDescription),
      options.timeoutMs
    );
    assert(result?.ok === true, `修改数学描述失败：${JSON.stringify(result)}`);
    result = await ev(
      ctx.client1,
      setTextControlExpression('#preset-mgmt-prompt', modifiedPrompt),
      options.timeoutMs
    );
    assert(result?.ok === true, `修改数学提示词失败：${JSON.stringify(result)}`);
    await sleep(40);
    await clickButtonExact(ctx, ctx.client1, '保存预设', 'form.preset-mgmt-form');
    await waitForCondition(
      ctx.client1,
      `(() => {
        const notice = document.querySelector('.preset-mgmt-status');
        const card = Array.from(document.querySelectorAll('.preset-mgmt-card')).find(
          (el) => String(el.querySelector('.preset-mgmt-card-title')?.textContent || '').trim() === '数学'
        );
        const desc = String(card?.querySelector('.preset-mgmt-description')?.textContent || '').trim();
        return Boolean(
          !document.querySelector('form.preset-mgmt-form') &&
            notice && String(notice.textContent || '').includes('预设已更新') &&
            desc === ${JSON.stringify(modifiedDescription)}
        );
      })()`,
      {
        timeoutMs: options.timeoutMs,
        description: '保存内置数学预设修改',
        beforePoll: ctx.assertAlive1
      }
    );
    let snapshot = await getPresetSnapshotOf(ctx, ctx.client1);
    const modified = snapshot.presets.find((preset) => preset.id === 'builtin-math');
    assert(modified.description === modifiedDescription, '数学修改后描述未持久化');
    assert(modified.prompt === modifiedPrompt, '数学修改后学习策略未持久化');
    assert(modified.builtin === true, '修改后数学仍应为内置预设');

    await clickAria(ctx, ctx.client1, '恢复默认 数学');
    await waitForCondition(
      ctx.client1,
      `(() => {
        const notice = document.querySelector('.preset-mgmt-status');
        const card = Array.from(document.querySelectorAll('.preset-mgmt-card')).find(
          (el) => String(el.querySelector('.preset-mgmt-card-title')?.textContent || '').trim() === '数学'
        );
        const desc = String(card?.querySelector('.preset-mgmt-description')?.textContent || '').trim();
        return Boolean(
          notice && String(notice.textContent || '').includes('已恢复默认预设「数学」') &&
            desc === ${JSON.stringify(original.description)}
        );
      })()`,
      {
        timeoutMs: options.timeoutMs,
        description: '恢复数学预设默认内容',
        beforePoll: ctx.assertAlive1
      }
    );
    snapshot = await getPresetSnapshotOf(ctx, ctx.client1);
    const restored = snapshot.presets.find((preset) => preset.id === 'builtin-math');
    assertPresetFieldsEqual(restored, presetFieldsOf(original), '恢复默认后的数学预设');
    assert(restored.builtin === true, '恢复后数学应为内置预设');
    assert(restored.createdAt === original.createdAt, '恢复默认不应改变 createdAt');
    const page = await ev(ctx.client1, MANAGEMENT_PAGE_EXPRESSION, options.timeoutMs);
    assert(page.notice === '已恢复默认预设「数学」', `恢复提示不符：${page.notice}`);
    ctx.evidence.management.builtinEditRestore = {
      presetId: 'builtin-math',
      formPrefill: {
        name: form.name,
        icon: form.icon,
        promptMatchesDefault: form.prompt === original.prompt,
        toolsChecked: form.tools.filter((tool) => tool.checked).length,
        defaultModelValue: form.defaultModel.value
      },
      modified: {
        description: modified.description,
        promptIncludesTempLine: modified.prompt.includes('临时修改验证恢复默认。')
      },
      restored: {
        matchesDefaultFields: true,
        description: restored.description,
        promptMatchesDefault: restored.prompt === original.prompt,
        createdAtUnchanged: restored.createdAt === original.createdAt
      },
      notice: page.notice
    };
  });
}
