// 预设管理页基础阶段：标题与页签、技巧占位、5 个内置预设卡片与新建自定义预设。
import { assert } from '../../electron-harness.mjs';
import { waitForCondition } from '../../digest-verify/runtime.mjs';
import {
  MANAGEMENT_PAGE_EXPRESSION,
  MANAGEMENT_READY_EXPRESSION
} from '../probes.mjs';
import {
  clickButtonExact,
  clickNavLink,
  ev,
  fillPresetForm,
  getFormState
} from '../ui.mjs';
import {
  BUILTIN_NAMES,
  CUSTOM_PRESET,
  MODEL_NAME,
  expectedCustomDraftFromFields,
  getPresetSnapshotOf,
  presetFieldsOf
} from '../context.mjs';

export async function runManagementCardsChecks(ctx) {
  const { options, runner } = ctx;

  await runner.check('预设管理页：标题「预设与技巧管理」、预设/技巧页签与技巧页签', async () => {
    await clickNavLink(ctx, ctx.client1, ctx.assertAlive1, '预设与技巧管理');
    await waitForCondition(ctx.client1, MANAGEMENT_READY_EXPRESSION, {
      timeoutMs: options.timeoutMs,
      description: '预设管理页载入 5 个预设卡片',
      beforePoll: ctx.assertAlive1
    });
    const page = await ev(ctx.client1, MANAGEMENT_PAGE_EXPRESSION, options.timeoutMs);
    assert(page.heading === '预设与技巧管理', `管理页标题不符：${JSON.stringify(page.heading)}`);
    assert(page.hash === '#/management', `管理页路由应为 #/management，实际 ${page.hash}`);
    const tabLabels = page.tabs.map((tab) => tab.label);
    assert(
      JSON.stringify(tabLabels) === JSON.stringify(['预设', '技巧']),
      `页签应为 预设/技巧，实际 ${JSON.stringify(tabLabels)}`
    );
    assert(
      page.tabs.find((tab) => tab.label === '预设')?.selected === true &&
        page.tabs.find((tab) => tab.label === '技巧')?.selected === false,
      `默认应选中预设页签：${JSON.stringify(page.tabs)}`
    );
    assert(page.cards.length === 5, `预设页签应显示 5 个内置预设卡片，实际 ${page.cards.length}`);
    assert(page.hasImportInput === true, '预设页签应显示导入预设文件输入框');

    await clickButtonExact(ctx, ctx.client1, '技巧');
    await waitForCondition(
      ctx.client1,
      `(() => {
        const panel = document.querySelector('#preset-mgmt-panel-skills');
        if (!panel || document.querySelector('.preset-mgmt-loading')) return false;
        return panel.querySelectorAll('.skill-mgmt-card').length === 10;
      })()`,
      {
        timeoutMs: options.timeoutMs,
        description: '技巧页签载入 10 个内置技巧',
        beforePoll: ctx.assertAlive1
      }
    );
    const skillsPage = await ev(ctx.client1, MANAGEMENT_PAGE_EXPRESSION, options.timeoutMs);
    const expectedSkillNames = [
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
    assert(
      skillsPage.skillCards.length === 10,
      `技巧页签应显示 10 个内置技巧，实际 ${skillsPage.skillCards.length}`
    );
    assert(
      JSON.stringify(skillsPage.skillCards.map((card) => card.name)) ===
        JSON.stringify(expectedSkillNames),
      `内置技巧名称不符：${JSON.stringify(skillsPage.skillCards.map((card) => card.name))}`
    );
    assert(skillsPage.cards.length === 0, '技巧页签不应显示预设卡片');
    assert(
      skillsPage.skillsPlaceholder === null,
      `技巧页签不应再显示占位文本：${JSON.stringify(skillsPage.skillsPlaceholder)}`
    );
    assert(skillsPage.skillsHasImportInput === true, '技巧页签应显示导入技巧文件输入框');
    assert(
      skillsPage.skillCards.every(
        (card) => card.badges.includes('内置') && card.enabled && card.state === '已启用'
      ),
      '内置技巧应全部启用并显示内置徽标'
    );
    assert(
      skillsPage.skillCards.every(
        (card) =>
          card.buttons.includes(`编辑 ${card.name}`) &&
          card.buttons.includes(`恢复默认 ${card.name}`) &&
          card.buttons.includes(`导出 ${card.name}`) &&
          !card.buttons.includes(`删除 ${card.name}`)
      ),
      '内置技巧操作按钮不符'
    );
    assert(
      skillsPage.tabs.find((tab) => tab.label === '技巧')?.selected === true,
      '点击后技巧页签应选中'
    );
    ctx.evidence.management.tabs = {
      labels: tabLabels,
      initialSelected: '预设',
      skillsPlaceholder: skillsPage.skillsPlaceholder,
      skillsCards: skillsPage.skillCards.length,
      skillNames: skillsPage.skillCards.map((card) => card.name),
      skillsHasImportInput: skillsPage.skillsHasImportInput,
      skillsSummary: skillsPage.skillsStatus
    };

    await clickButtonExact(ctx, ctx.client1, '预设');
    await waitForCondition(ctx.client1, MANAGEMENT_READY_EXPRESSION, {
      timeoutMs: options.timeoutMs,
      description: '切回预设页签恢复卡片列表',
      beforePoll: ctx.assertAlive1
    });
    const restored = await ev(ctx.client1, MANAGEMENT_PAGE_EXPRESSION, options.timeoutMs);
    assert(restored.cards.length === 5, '切回预设页签后应恢复 5 个卡片');
    ctx.evidence.management.tabs.restoredPresetCards = restored.cards.length;
    ctx.evidence.management.initialPage = {
      heading: page.heading,
      hash: page.hash,
      tabs: page.tabs,
      pinSummary: page.pinSummary,
      cardNames: page.cards.map((card) => card.name)
    };
  });

  await runner.check('5 个内置预设卡片完整、不可删除，具备编辑/复制/恢复默认/导出', async () => {
    const page = await ev(ctx.client1, MANAGEMENT_PAGE_EXPRESSION, options.timeoutMs);
    const names = page.cards.map((card) => card.name);
    assert(
      JSON.stringify(names) === JSON.stringify(BUILTIN_NAMES),
      `卡片名称顺序应为 ${JSON.stringify(BUILTIN_NAMES)}，实际 ${JSON.stringify(names)}`
    );
    assert(
      page.cards.every((card) => card.badge === '内置'),
      `5 个卡片徽标都应为内置：${JSON.stringify(page.cards.map((card) => card.badge))}`
    );
    for (const card of page.cards) {
      const labels = card.buttons.map((button) => button.ariaLabel ?? button.label);
      for (const expected of [
        `编辑 ${card.name}`,
        `复制 ${card.name}`,
        `恢复默认 ${card.name}`,
        `导出 ${card.name}`
      ]) {
        assert(labels.includes(expected), `内置预设「${card.name}」缺少按钮 ${expected}：${JSON.stringify(labels)}`);
      }
      assert(
        !labels.some((label) => label.includes(`删除 ${card.name}`)) &&
          !card.buttons.some((button) => button.label === '删除'),
        `内置预设「${card.name}」不应出现删除按钮：${JSON.stringify(labels)}`
      );
      assert(card.pin && card.pin.ariaLabel === `置顶 ${card.name}`, `内置预设「${card.name}」缺少置顶复选框`);
    }
    const math = page.cards.find((card) => card.name === '数学');
    assert(math.icon === '∫', `数学图标应为 ∫，实际 ${JSON.stringify(math.icon)}`);
    assert(
      JSON.stringify(math.tools) === JSON.stringify(['资料检索', '绘图', '产物文件写入']),
      `数学工具权限展示不符：${JSON.stringify(math.tools)}`
    );
    assert(math.meta['回答长度上限'] === '不限', `数学回答长度上限应为不限：${JSON.stringify(math.meta)}`);
    assert(
      math.meta['默认模型覆盖'] === '跟随全局/对话选择',
      `数学默认模型覆盖展示不符：${JSON.stringify(math.meta)}`
    );
    assert(
      math.meta['必含项'] === '定义或公式；关键推导步骤；完整例题及解答',
      `数学必含项展示不符：${JSON.stringify(math.meta['必含项'])}`
    );
    assert(
      math.meta['禁止项'] === '跳过关键推导步骤；使用未说明的记号',
      `数学禁止项展示不符：${JSON.stringify(math.meta['禁止项'])}`
    );
    const water = page.cards.find((card) => card.name === '水课');
    assert(water.meta['回答长度上限'] === '800 字符', `水课回答长度上限应为 800 字符：${JSON.stringify(water.meta)}`);
    assert(page.pinSummary === '已置顶 3/3', `初始置顶摘要应为已置顶 3/3，实际 ${JSON.stringify(page.pinSummary)}`);
    const pinByName = Object.fromEntries(page.cards.map((card) => [card.name, card.pin]));
    assert(
      pinByName['数学'].checked &&
        pinByName['语言'].checked &&
        pinByName['计算机'].checked &&
        !pinByName['通用'].checked &&
        !pinByName['水课'].checked,
      `默认置顶勾选状态不符：${JSON.stringify(pinByName)}`
    );
    assert(
      pinByName['通用'].disabled === true && pinByName['水课'].disabled === true,
      '已置顶 3 个时未置顶卡片的置顶复选框应禁用'
    );

    const deleteAttempt = await ev(
      ctx.client1,
      `(async () => {
        try {
          await window.workbench.deletePreset({ id: 'builtin-math' });
          return { ok: true };
        } catch (error) {
          return { ok: false, error: String(error && error.message ? error.message : error) };
        }
      })()`,
      options.timeoutMs,
      true
    );
    assert(deleteAttempt.ok === false, '后端应拒绝删除内置预设');
    assert(
      deleteAttempt.error.includes('内置预设不可删除'),
      `删除内置预设错误信息不符：${JSON.stringify(deleteAttempt.error)}`
    );
    const afterAttempt = await getPresetSnapshotOf(ctx, ctx.client1);
    assert(
      afterAttempt.presets.some((preset) => preset.id === 'builtin-math'),
      '拒绝删除后内置数学预设仍应存在'
    );

    ctx.evidence.management.builtinCards = {
      names,
      cardCount: page.cards.length,
      pinSummary: page.pinSummary,
      mathCard: math,
      waterCard: water,
      deleteBuiltinAttempt: deleteAttempt
    };
  });

  await runner.check('新建自定义预设（名称/描述/图标/学习策略/工具权限/输出约束/必含禁止项）保存成功', async () => {
    await clickButtonExact(ctx, ctx.client1, '新建预设');
    await waitForCondition(
      ctx.client1,
      `(() => {
        const form = document.querySelector('form.preset-mgmt-form');
        const title = document.querySelector('#preset-mgmt-form-title');
        return Boolean(form && title && String(title.textContent || '').trim() === '新建预设');
      })()`,
      {
        timeoutMs: options.timeoutMs,
        description: '新建预设表单打开',
        beforePoll: ctx.assertAlive1
      }
    );
    await fillPresetForm(ctx, ctx.client1, {
      name: CUSTOM_PRESET.name,
      icon: CUSTOM_PRESET.icon,
      description: CUSTOM_PRESET.description,
      prompt: CUSTOM_PRESET.prompt,
      tools: CUSTOM_PRESET.tools,
      maxCharacters: CUSTOM_PRESET.maxCharacters,
      defaultModelValue: '',
      contentLimits: CUSTOM_PRESET.contentLimits,
      style: CUSTOM_PRESET.style,
      mustInclude: CUSTOM_PRESET.mustInclude,
      mustAvoid: CUSTOM_PRESET.mustAvoid
    });
    const form = await getFormState(ctx, ctx.client1);
    assert(form && form.title === '新建预设', `新建表单标题不符：${JSON.stringify(form?.title)}`);
    assert(form.name === CUSTOM_PRESET.name, `表单名称不符：${form.name}`);
    assert(form.icon === CUSTOM_PRESET.icon, `表单图标不符：${form.icon}`);
    assert(form.description === CUSTOM_PRESET.description, `表单描述不符：${form.description}`);
    assert(form.prompt === CUSTOM_PRESET.prompt, '表单学习策略不符');
    assert(form.maxCharacters === CUSTOM_PRESET.maxCharacters, `表单长度上限不符：${form.maxCharacters}`);
    assert(form.contentLimits === CUSTOM_PRESET.contentLimits, '表单输出内容限制不符');
    assert(form.style === CUSTOM_PRESET.style, '表单回答风格不符');
    assert(form.mustInclude === CUSTOM_PRESET.mustInclude.join('\n'), '表单必含项不符');
    assert(form.mustAvoid === CUSTOM_PRESET.mustAvoid.join('\n'), '表单禁止项不符');
    assert(form.defaultModel.value === '', `默认模型覆盖应留空，实际 ${form.defaultModel.value}`);
    const toolChecked = Object.fromEntries(form.tools.map((tool) => [tool.label, tool.checked]));
    assert(
      toolChecked['工具权限：资料检索'] === true &&
        toolChecked['工具权限：绘图'] === true &&
        toolChecked['工具权限：产物文件写入'] === false,
      `工具权限勾选不符：${JSON.stringify(toolChecked)}`
    );
    const modelOptionLabels = form.defaultModel.options.map((option) => option.label);
    assert(
      modelOptionLabels.includes(MODEL_NAME),
      `默认模型覆盖下拉应包含已配置模型 ${MODEL_NAME}：${JSON.stringify(modelOptionLabels)}`
    );

    await clickButtonExact(ctx, ctx.client1, '创建预设', 'form.preset-mgmt-form');
    await waitForCondition(
      ctx.client1,
      `(() => {
        const title = Array.from(document.querySelectorAll('.preset-mgmt-card-title')).find(
          (el) => String(el.textContent || '').trim() === ${JSON.stringify(CUSTOM_PRESET.name)}
        );
        const notice = document.querySelector('.preset-mgmt-status');
        return Boolean(
          title &&
            !document.querySelector('form.preset-mgmt-form') &&
            notice &&
            String(notice.textContent || '').includes('预设已创建')
        );
      })()`,
      {
        timeoutMs: options.timeoutMs,
        description: '自定义预设创建成功并出现卡片',
        beforePoll: ctx.assertAlive1
      }
    );
    const page = await ev(ctx.client1, MANAGEMENT_PAGE_EXPRESSION, options.timeoutMs);
    const card = page.cards.find((item) => item.name === CUSTOM_PRESET.name);
    assert(card, '未找到新建的物理专项卡片');
    assert(card.badge === '自定义', `新建卡片徽标应为自定义，实际 ${card.badge}`);
    assert(card.icon === CUSTOM_PRESET.icon, `新建卡片图标不符：${card.icon}`);
    assert(card.description === CUSTOM_PRESET.description, `新建卡片描述不符：${card.description}`);
    assert(
      JSON.stringify(card.tools) === JSON.stringify(['资料检索', '绘图']),
      `新建卡片工具标签不符：${JSON.stringify(card.tools)}`
    );
    assert(card.meta['回答长度上限'] === '1200 字符', `新建卡片长度上限不符：${card.meta['回答长度上限']}`);
    assert(
      card.meta['默认模型覆盖'] === '跟随全局/对话选择',
      `新建卡片默认模型覆盖不符：${card.meta['默认模型覆盖']}`
    );
    assert(card.meta['输出内容限制'] === CUSTOM_PRESET.contentLimits, '新建卡片输出内容限制不符');
    assert(card.meta['回答风格'] === CUSTOM_PRESET.style, '新建卡片回答风格不符');
    assert(card.meta['必含项'] === CUSTOM_PRESET.mustInclude.join('；'), '新建卡片必含项不符');
    assert(card.meta['禁止项'] === CUSTOM_PRESET.mustAvoid.join('；'), '新建卡片禁止项不符');
    const cardButtons = card.buttons.map((button) => button.ariaLabel ?? button.label);
    for (const expected of [`编辑 ${CUSTOM_PRESET.name}`, `复制 ${CUSTOM_PRESET.name}`, `删除 ${CUSTOM_PRESET.name}`, `导出 ${CUSTOM_PRESET.name}`]) {
      assert(cardButtons.includes(expected), `自定义预设缺少按钮 ${expected}：${JSON.stringify(cardButtons)}`);
    }
    assert(
      !cardButtons.includes(`恢复默认 ${CUSTOM_PRESET.name}`),
      '自定义预设不应出现恢复默认按钮'
    );

    const snapshot = await getPresetSnapshotOf(ctx, ctx.client1);
    const created = snapshot.presets.find((preset) => preset.name === CUSTOM_PRESET.name);
    assert(created, '预设快照中未找到新建自定义预设');
    assert(created.builtin === false, '新建预设 builtin 应为 false');
    assert(
      JSON.stringify(presetFieldsOf(created)) ===
        JSON.stringify(expectedCustomDraftFromFields(CUSTOM_PRESET)),
      `新建预设持久化字段不符：${JSON.stringify(presetFieldsOf(created))}`
    );
    ctx.customPreset = created;
    ctx.evidence.management.customPreset = {
      id: created.id,
      builtin: created.builtin,
      fields: presetFieldsOf(created),
      card,
      formValues: {
        title: form.title,
        tools: form.tools,
        modelOptions: form.defaultModel.options,
        submitLabel: form.submitLabel
      },
      notice: page.notice
    };
  });
}
