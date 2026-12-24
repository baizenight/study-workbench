// Ticket 04 真机验收交互辅助：Electron 启动、主题切换、截图、表单填写、文件下载/导入与通用等待。
import { access, mkdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import {
  assert,
  captureScreenshot,
  evaluate,
  readPngDimensions,
  sleep
} from '../electron-harness.mjs';

import {
  applyViewport,
  connectPageSession,
  createAliveChecker,
  spawnElectronInstance,
  waitForCondition,
  waitForPageReady
} from '../digest-verify/runtime.mjs';
import { reloadPage } from '../chat-markdown-verify/browser.mjs';
import { sha256Hex, toRepoRelativePosixPath } from '../chat-markdown-verify/helpers.mjs';
import {
  CLICK_THEME_TOGGLE_EXPRESSION,
  FORM_STATE_EXPRESSION,
  SCROLL_CHAT_BOTTOM_EXPRESSION,
  SCROLL_MAIN_TOP_EXPRESSION,
  THEME_STATE_EXPRESSION,
  clickAriaLabelExpression,
  clickButtonExactTextExpression,
  clickBySelectorExpression,
  clickNavLinkExpression,
  setFileInputViaDataTransferExpression,
  setFormToolExpression,
  setSelectControlExpression,
  setTextControlExpression,
  waitThemeExpression
} from './probes.mjs';

export const THEME_BODY_BACKGROUND = Object.freeze({
  dark: 'rgb(23, 21, 31)',
  light: 'rgb(243, 240, 232)'
});

export { setSelectControlExpression, setTextControlExpression };

export function ev(client, expression, timeoutMs, awaitPromise = false) {
  return evaluate(client, expression, {
    awaitPromise,
    returnByValue: true,
    timeoutMs
  });
}

export async function openAppSession(ctx, state) {
  const launch = await spawnElectronInstance({
    root: ctx.root,
    dataRoot: ctx.dataRoot,
    profileDir: ctx.profileDir,
    log: ctx.log,
    state
  });
  const assertAlive = createAliveChecker({
    launchState: launch.launchState,
    getClient: () => state.client
  });
  const { client } = await connectPageSession({
    port: launch.port,
    timeoutMs: ctx.options.timeoutMs,
    assertAlive,
    state,
    monitor: ctx.monitor,
    log: ctx.log
  });
  await waitForPageReady(client, { timeoutMs: ctx.options.timeoutMs, beforePoll: assertAlive });
  await applyViewport(client, {
    width: ctx.options.width,
    height: ctx.options.height,
    timeoutMs: ctx.options.timeoutMs
  });
  return { client, assertAlive, launch };
}

export async function reloadAndSync(ctx, client, assertAlive) {
  await reloadPage(client, { timeoutMs: ctx.options.timeoutMs });
  await waitForPageReady(client, { timeoutMs: ctx.options.timeoutMs, beforePoll: assertAlive });
  await applyViewport(client, {
    width: ctx.options.width,
    height: ctx.options.height,
    timeoutMs: ctx.options.timeoutMs
  });
}

export async function ensureTheme(ctx, client, assertAlive, expectedTheme, view) {
  const before = await ev(client, THEME_STATE_EXPRESSION, ctx.options.timeoutMs, true);
  let toggled = false;
  if (before.dataTheme !== expectedTheme) {
    const toggle = await ev(client, CLICK_THEME_TOGGLE_EXPRESSION, ctx.options.timeoutMs);
    assert(toggle?.clicked === true, `点击主题切换按钮失败（${view}）：${JSON.stringify(toggle)}`);
    toggled = true;
    await waitForCondition(client, waitThemeExpression(expectedTheme), {
      timeoutMs: ctx.options.timeoutMs,
      description: `主题切换为 ${expectedTheme}（${view}）`,
      beforePoll: assertAlive
    });
    await sleep(250);
  }
  const state = await ev(client, THEME_STATE_EXPRESSION, ctx.options.timeoutMs, true);
  assert(state, `主题状态为空（${view}）`);
  assert(
    state.dataTheme === expectedTheme,
    `页面 data-theme 应为 ${expectedTheme}，实际 ${state.dataTheme}（${view}）`
  );
  assert(
    state.snapshotTheme === expectedTheme,
    `快照 settings.theme 应为 ${expectedTheme}，实际 ${state.snapshotTheme}（${view}）`
  );
  const expectedBg = THEME_BODY_BACKGROUND[expectedTheme];
  assert(
    state.bodyBackground === expectedBg,
    `body 背景应与 ${expectedTheme} 主题一致（期望 ${expectedBg}，实际 ${state.bodyBackground}，${view}）`
  );
  const sample = {
    view,
    expectedTheme,
    toggled,
    ...state,
    expectedBodyBackground: expectedBg,
    ok: true
  };
  ctx.evidence.themes.samples.push(sample);
  ctx.evidence.themes[expectedTheme] = sample;
  return state;
}

export async function captureEvidenceScreenshot(ctx, client, { name, view, theme, fileName }) {
  await sleep(220);
  const filePath = path.join(ctx.outDir, fileName);
  const shot = await captureScreenshot(client, {
    filePath,
    width: ctx.options.width,
    height: ctx.options.height,
    timeoutMs: ctx.options.timeoutMs,
    log: ctx.log
  });
  const buffer = await readFile(filePath);
  const dims = readPngDimensions(buffer);
  assert(
    dims.width === ctx.options.width && dims.height === ctx.options.height,
    `截图尺寸不符（${view}）：期望 ${ctx.options.width}x${ctx.options.height}，实际 ${dims.width}x${dims.height}`
  );
  assert(
    buffer.length > 0 && buffer.length === shot.bytes,
    `截图字节数异常（${view}）：${buffer.length}/${shot.bytes}`
  );
  const summary = {
    name,
    view,
    theme,
    path: toRepoRelativePosixPath(ctx.root, filePath),
    width: dims.width,
    height: dims.height,
    bytes: buffer.length,
    sha256: sha256Hex(buffer)
  };
  ctx.evidence.screenshots.push(summary);
  return summary;
}

export async function clickNavLink(ctx, client, assertAlive, label) {
  await ev(client, SCROLL_MAIN_TOP_EXPRESSION, ctx.options.timeoutMs);
  const clicked = await ev(client, clickNavLinkExpression(label), ctx.options.timeoutMs);
  assert(clicked?.clicked === true, `点击侧边栏导航「${label}」失败：${JSON.stringify(clicked)}`);
  await sleep(80);
  return clicked;
}

export async function clickButtonExact(ctx, client, text, scopeSelector = null) {
  const clicked = await ev(
    client,
    clickButtonExactTextExpression(text, scopeSelector),
    ctx.options.timeoutMs
  );
  assert(clicked?.clicked === true, `点击按钮「${text}」失败：${JSON.stringify(clicked)}`);
  return clicked;
}

export async function clickAria(ctx, client, ariaLabel) {
  const clicked = await ev(client, clickAriaLabelExpression(ariaLabel), ctx.options.timeoutMs);
  assert(clicked?.clicked === true, `点击控件「${ariaLabel}」失败：${JSON.stringify(clicked)}`);
  return clicked;
}

export async function clickSelector(ctx, client, selector) {
  const clicked = await ev(client, clickBySelectorExpression(selector), ctx.options.timeoutMs);
  assert(clicked?.clicked === true, `点击元素「${selector}」失败：${JSON.stringify(clicked)}`);
  return clicked;
}

export async function getFormState(ctx, client) {
  return ev(client, FORM_STATE_EXPRESSION, ctx.options.timeoutMs);
}

export async function fillPresetForm(ctx, client, fields) {
  const textFields = [
    ['#preset-mgmt-name', fields.name],
    ['#preset-mgmt-icon', fields.icon],
    ['#preset-mgmt-description', fields.description],
    ['#preset-mgmt-prompt', fields.prompt],
    ['#preset-mgmt-max-characters', fields.maxCharacters ?? ''],
    ['#preset-mgmt-content-limits', fields.contentLimits ?? ''],
    ['#preset-mgmt-style', fields.style ?? ''],
    ['#preset-mgmt-must-include', (fields.mustInclude ?? []).join('\n')],
    ['#preset-mgmt-must-avoid', (fields.mustAvoid ?? []).join('\n')]
  ];
  for (const [selector, value] of textFields) {
    const result = await ev(client, setTextControlExpression(selector, value), ctx.options.timeoutMs);
    assert(result?.ok === true, `填写表单字段失败（${selector}）：${JSON.stringify(result)}`);
    await sleep(15);
  }
  if (fields.defaultModelValue !== undefined) {
    const selectResult = await ev(
      client,
      setSelectControlExpression('#preset-mgmt-default-model', fields.defaultModelValue),
      ctx.options.timeoutMs
    );
    assert(
      selectResult?.ok === true,
      `设置默认模型覆盖失败：${JSON.stringify(selectResult)}`
    );
  }
  const toolChecks = [
    ['工具权限：资料检索', Boolean(fields.tools?.includes('library-search'))],
    ['工具权限：绘图', Boolean(fields.tools?.includes('drawing'))],
    ['工具权限：产物文件写入', Boolean(fields.tools?.includes('artifact-write'))]
  ];
  for (const [labelText, checked] of toolChecks) {
    const result = await ev(
      client,
      setFormToolExpression(labelText, checked),
      ctx.options.timeoutMs
    );
    assert(result?.ok === true, `设置工具权限失败（${labelText}）：${JSON.stringify(result)}`);
    await sleep(15);
  }
}

export async function waitForFile(filePath, timeoutMs, { requireStable = true } = {}) {
  const deadline = Date.now() + timeoutMs;
  let lastSize = -1;
  for (;;) {
    try {
      await access(filePath);
      const info = await stat(filePath);
      if (info.isFile() && info.size > 0) {
        if (!requireStable || info.size === lastSize) {
          return info;
        }
        lastSize = info.size;
      }
    } catch {
      // 文件尚未出现
    }
    if (Date.now() >= deadline) {
      throw new Error(`等待文件生成超时（${timeoutMs}ms）：${path.basename(filePath)}`);
    }
    await sleep(120);
  }
}

export async function setupDownloadBehavior(client, downloadDir, timeoutMs) {
  await mkdir(downloadDir, { recursive: true });
  try {
    await client.send(
      'Browser.setDownloadBehavior',
      { behavior: 'allow', downloadPath: downloadDir, eventsEnabled: true },
      { timeoutMs }
    );
    return 'Browser.setDownloadBehavior';
  } catch (browserError) {
    try {
      await client.send(
        'Page.setDownloadBehavior',
        { behavior: 'allow', downloadPath: downloadDir },
        { timeoutMs }
      );
      return 'Page.setDownloadBehavior';
    } catch (pageError) {
      throw new Error(
        `设置下载行为失败：Browser.setDownloadBehavior=${browserError?.message ?? browserError}；Page.setDownloadBehavior=${pageError?.message ?? pageError}`
      );
    }
  }
}

export async function setFileInputViaCdp(
  client,
  filePath,
  timeoutMs,
  selector = 'input[type="file"][aria-label="导入预设文件"]'
) {
  await client.send('DOM.enable', {}, { timeoutMs });
  const { root } = await client.send('DOM.getDocument', { depth: 0 }, { timeoutMs });
  const { nodeId } = await client.send(
    'DOM.querySelector',
    { nodeId: root.nodeId, selector },
    { timeoutMs }
  );
  if (!nodeId) throw new Error(`DOM.querySelector 未找到导入文件输入框：${selector}`);
  await client.send('DOM.setFileInputFiles', { nodeId, files: [filePath] }, { timeoutMs });
  return { nodeId };
}

export async function setFileInputViaDataTransfer(client, fileName, content, timeoutMs) {
  const result = await ev(
    client,
    setFileInputViaDataTransferExpression(fileName, content),
    timeoutMs
  );
  assert(result?.ok === true, `DataTransfer 设置文件输入框失败：${JSON.stringify(result)}`);
  return result;
}

export function formatError(error) {
  if (error instanceof Error) return error.message;
  return String(error);
}
