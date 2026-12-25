// 主页阶段：默认置顶展示（ticket 11 起可点击进入对应预设线程）、主题切换、配置本地模拟模型、修改置顶后的主页展示。
import { assert } from '../../electron-harness.mjs';
import { waitForCondition } from '../../digest-verify/runtime.mjs';
import {
  HOME_PRESETS_EXPRESSION,
  HOME_READY_EXPRESSION
} from '../probes.mjs';
import {
  THEME_BODY_BACKGROUND,
  captureEvidenceScreenshot,
  clickNavLink,
  ensureTheme,
  ev,
  openAppSession,
  reloadAndSync,
  setupDownloadBehavior
} from '../ui.mjs';
import {
  API_KEY,
  BUILTIN_NAMES,
  DEFAULT_PINNED_IDS,
  MODEL_ID,
  MODEL_NAME,
  UPDATED_PINNED_IDS,
  UPDATED_PINNED_NAMES,
  getPresetSnapshotOf,
  isWithinViewport
} from '../context.mjs';

export async function runHomeInitialChecks(ctx) {
  const { log, options, runner } = ctx;

  await runner.check('首次启动：默认暗色主题与主页 3 个默认置顶按钮（数学/语言/计算机，可点击）', async () => {
    const opened = await openAppSession(ctx, ctx.state1);
    ctx.client1 = opened.client;
    ctx.assertAlive1 = opened.assertAlive;
    ctx.downloadBehaviorMethod = await setupDownloadBehavior(
      ctx.client1,
      ctx.downloadDir,
      options.timeoutMs
    );
    log(`[verify] 下载行为设置方式：${ctx.downloadBehaviorMethod}`);
    await waitForCondition(ctx.client1, HOME_READY_EXPRESSION, {
      timeoutMs: options.timeoutMs,
      description: '主页置顶预设按钮渲染完成',
      beforePoll: ctx.assertAlive1
    });
    const presetSnapshot = await getPresetSnapshotOf(ctx, ctx.client1);
    ctx.initialSnapshot = presetSnapshot;
    assert(
      JSON.stringify(presetSnapshot.pinnedPresetIds) === JSON.stringify(DEFAULT_PINNED_IDS),
      `默认置顶应为 ${JSON.stringify(DEFAULT_PINNED_IDS)}，实际 ${JSON.stringify(presetSnapshot.pinnedPresetIds)}`
    );
    assert(presetSnapshot.presets.length === 5, `默认应有 5 个内置预设，实际 ${presetSnapshot.presets.length}`);
    const names = presetSnapshot.presets.map((preset) => preset.name);
    assert(
      JSON.stringify(names) === JSON.stringify(BUILTIN_NAMES),
      `内置预设名称顺序应为 ${JSON.stringify(BUILTIN_NAMES)}，实际 ${JSON.stringify(names)}`
    );
    assert(
      presetSnapshot.presets.every((preset) => preset.builtin === true),
      '默认 5 个预设都应为内置'
    );
    ctx.initialMathPreset = presetSnapshot.presets.find((preset) => preset.id === 'builtin-math');
    assert(ctx.initialMathPreset, '未找到内置数学预设');

    await ensureTheme(ctx, ctx.client1, ctx.assertAlive1, 'dark', '主页（默认置顶）');
    const home = await ev(ctx.client1, HOME_PRESETS_EXPRESSION, options.timeoutMs);
    assert(home.heading === '主页', `主页标题应为「主页」，实际 ${JSON.stringify(home.heading)}`);
    assert(home.hash === '#/home', `初始路由应为 #/home，实际 ${home.hash}`);
    const buttonNames = home.buttons.map((button) => button.name);
    assert(
      JSON.stringify(buttonNames) === JSON.stringify(['数学', '语言', '计算机']),
      `默认主页置顶按钮应为 数学/语言/计算机，实际 ${JSON.stringify(buttonNames)}`
    );
    for (const button of home.buttons) {
      assert(button.disabled === false, `主页置顶按钮「${button.name}」应可点击`);
      assert(button.meta.length > 0, `主页置顶按钮「${button.name}」缺少描述`);
      assert(
        isWithinViewport(button.rect, options.width, options.height),
        `主页置顶按钮「${button.name}」超出视口：${JSON.stringify(button.rect)}`
      );
    }
    const darkShot = await captureEvidenceScreenshot(ctx, ctx.client1, {
      name: 'home-default-dark',
      view: '主页（默认置顶）暗色',
      theme: 'dark',
      fileName: `presets-home-dark-${options.width}x${options.height}.png`
    });
    ctx.evidence.home.initial = {
      presetSnapshotPinnedPresetIds: presetSnapshot.pinnedPresetIds,
      buttons: home.buttons,
      heading: home.heading,
      hash: home.hash,
      interactive: home.buttons.every((button) => button.disabled === false)
    };
    ctx.evidence.home.screenshots.dark = darkShot;
    ctx.evidence.presets.initial = {
      pinnedPresetIds: presetSnapshot.pinnedPresetIds,
      builtinNames: names,
      builtins: presetSnapshot.presets.map((preset) => ({
        id: preset.id,
        name: preset.name,
        builtin: preset.builtin,
        icon: preset.icon,
        description: preset.description,
        tools: preset.tools,
        outputConstraints: preset.outputConstraints
      }))
    };
  });

  await runner.check('通过 window.workbench.createModelConfig 配置本地模拟模型并刷新工作台快照', async () => {
    const createdSnapshot = await ev(
      ctx.client1,
      `(async () => {
        const snapshot = await window.workbench.createModelConfig({
          name: ${JSON.stringify(MODEL_NAME)},
          providerTemplateId: 'ollama',
          baseUrl: ${JSON.stringify(ctx.server.baseUrl)},
          model: ${JSON.stringify(MODEL_ID)},
          apiKey: ${JSON.stringify(API_KEY)}
        });
        return snapshot;
      })()`,
      options.timeoutMs,
      true
    );
    assert(
      Array.isArray(createdSnapshot.modelConfigs) && createdSnapshot.modelConfigs.length === 1,
      `应创建 1 个模型配置：${JSON.stringify(createdSnapshot.modelConfigs)}`
    );
    const config = createdSnapshot.modelConfigs[0];
    assert(config.name === MODEL_NAME, `模型配置名称不符：${config.name}`);
    assert(config.model === MODEL_ID, `模型标识不符：${config.model}`);
    assert(config.baseUrl === ctx.server.baseUrl, `Base URL 不符：${config.baseUrl}`);
    assert(config.hasApiKey === true, '快照应标记 hasApiKey=true');
    assert(createdSnapshot.defaultModelConfigId === config.id, '首个模型配置应成为默认模型');
    const serialized = JSON.stringify(createdSnapshot);
    assert(
      !serialized.includes(API_KEY) && !serialized.includes('sk-'),
      '工作台快照不得包含 API Key 明文'
    );
    ctx.model = { id: config.id, name: config.name, model: config.model };
    ctx.evidence.chat.modelConfig = {
      id: config.id,
      name: config.name,
      model: config.model,
      providerTemplateId: config.providerTemplateId,
      baseUrl: config.baseUrl,
      hasApiKey: config.hasApiKey,
      defaultModelConfigId: createdSnapshot.defaultModelConfigId,
      apiKeyProvided: true,
      apiKeyHiddenInSnapshot: true
    };

    await reloadAndSync(ctx, ctx.client1, ctx.assertAlive1);
    await waitForCondition(ctx.client1, HOME_READY_EXPRESSION, {
      timeoutMs: options.timeoutMs,
      description: '配置模型并重载后主页就绪',
      beforePoll: ctx.assertAlive1
    });
    await ensureTheme(ctx, ctx.client1, ctx.assertAlive1, 'dark', '主页（配置模型后重载）');
    const home = await ev(ctx.client1, HOME_PRESETS_EXPRESSION, options.timeoutMs);
    const names = home.buttons.map((button) => button.name);
    assert(
      JSON.stringify(names) === JSON.stringify(['数学', '语言', '计算机']),
      `重载后默认置顶应保持不变：${JSON.stringify(names)}`
    );
    assert(
      home.buttons.every((button) => button.disabled === false),
      '重载后主页置顶按钮仍应可点击'
    );
  });

  await runner.check('主题切换（侧边栏按钮）：主页亮色截图并切回暗色，data-theme 与背景一致', async () => {
    const lightTheme = await ensureTheme(ctx, ctx.client1, ctx.assertAlive1, 'light', '主页亮色');
    const homeLight = await ev(ctx.client1, HOME_PRESETS_EXPRESSION, options.timeoutMs);
    const lightNames = homeLight.buttons.map((button) => button.name);
    assert(
      JSON.stringify(lightNames) === JSON.stringify(['数学', '语言', '计算机']),
      `亮色主页置顶按钮应为 数学/语言/计算机，实际 ${JSON.stringify(lightNames)}`
    );
    assert(
      homeLight.buttons.every((button) => button.disabled === false),
      '亮色主页置顶按钮应可点击'
    );
    const lightShot = await captureEvidenceScreenshot(ctx, ctx.client1, {
      name: 'home-default-light',
      view: '主页（默认置顶）亮色',
      theme: 'light',
      fileName: `presets-home-light-${options.width}x${options.height}.png`
    });
    ctx.evidence.home.initial.lightButtons = homeLight.buttons;
    ctx.evidence.home.screenshots.light = lightShot;
    await ensureTheme(ctx, ctx.client1, ctx.assertAlive1, 'dark', '主页切回暗色');
    assert(
      lightTheme.bodyBackground === THEME_BODY_BACKGROUND.light &&
        lightTheme.snapshotTheme === 'light',
      `亮色主题状态不完整：${JSON.stringify(lightTheme)}`
    );
    assert(
      typeof lightTheme.toggleAriaLabel === 'string' &&
        lightTheme.toggleAriaLabel.includes('深色主题'),
      `亮色主题下切换按钮应提示切回深色主题：${JSON.stringify(lightTheme.toggleAriaLabel)}`
    );
  });
}

export async function runHomeUpdatedChecks(ctx) {
  const { options, runner } = ctx;

  await runner.check('修改后的主页置顶（数学/语言/水课）可点击，留存亮/暗截图', async () => {
    await clickNavLink(ctx, ctx.client1, ctx.assertAlive1, '主页');
    await waitForCondition(ctx.client1, HOME_READY_EXPRESSION, {
      timeoutMs: options.timeoutMs,
      description: '返回主页查看更新后的置顶预设',
      beforePoll: ctx.assertAlive1
    });
    await ensureTheme(ctx, ctx.client1, ctx.assertAlive1, 'light', '主页（更新置顶）亮色');
    const lightHome = await ev(ctx.client1, HOME_PRESETS_EXPRESSION, options.timeoutMs);
    const lightNames = lightHome.buttons.map((button) => button.name);
    assert(
      JSON.stringify(lightNames) === JSON.stringify(UPDATED_PINNED_NAMES),
      `更新后的主页置顶应为 数学/语言/水课，实际 ${JSON.stringify(lightNames)}`
    );
    assert(
      lightHome.buttons.every(
        (button) => button.disabled === false && isWithinViewport(button.rect, options.width, options.height)
      ),
      '更新后的主页置顶按钮都应可点击且在视口内'
    );
    const lightShot = await captureEvidenceScreenshot(ctx, ctx.client1, {
      name: 'home-updated-light',
      view: '主页（更新置顶）亮色',
      theme: 'light',
      fileName: `presets-home-updated-light-${options.width}x${options.height}.png`
    });

    await ensureTheme(ctx, ctx.client1, ctx.assertAlive1, 'dark', '主页（更新置顶）暗色');
    const darkHome = await ev(ctx.client1, HOME_PRESETS_EXPRESSION, options.timeoutMs);
    const darkNames = darkHome.buttons.map((button) => button.name);
    assert(
      JSON.stringify(darkNames) === JSON.stringify(UPDATED_PINNED_NAMES),
      `暗色主页置顶应为 数学/语言/水课，实际 ${JSON.stringify(darkNames)}`
    );
    assert(
      darkHome.buttons.every((button) => button.disabled === false),
      '暗色主页置顶按钮应可点击'
    );
    const darkShot = await captureEvidenceScreenshot(ctx, ctx.client1, {
      name: 'home-updated-dark',
      view: '主页（更新置顶）暗色',
      theme: 'dark',
      fileName: `presets-home-updated-dark-${options.width}x${options.height}.png`
    });
    const snapshot = await getPresetSnapshotOf(ctx, ctx.client1);
    assert(
      JSON.stringify(snapshot.pinnedPresetIds) === JSON.stringify(UPDATED_PINNED_IDS),
      `主页刷新后的置顶应持久化为 ${JSON.stringify(UPDATED_PINNED_IDS)}，实际 ${JSON.stringify(snapshot.pinnedPresetIds)}`
    );
    ctx.evidence.home.updated = {
      pinnedPresetIds: snapshot.pinnedPresetIds,
      lightButtons: lightHome.buttons,
      darkButtons: darkHome.buttons,
      interactive: lightHome.buttons.every((button) => button.disabled === false) &&
        darkHome.buttons.every((button) => button.disabled === false),
      screenshots: { light: lightShot, dark: darkShot }
    };
  });
}
