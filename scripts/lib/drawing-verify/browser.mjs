// drawing-verify 页面交互：工作区导航、绘图就绪/描述、主题切换、产物保存与面板读取。
import { evaluate } from '../electron-harness.mjs';
import { applyViewport, waitForCondition, waitForPageReady } from '../digest-verify/runtime.mjs';
import { reloadPage } from '../chat-markdown-verify/browser.mjs';
import {
  DESCRIBE_DRAWINGS_EXPRESSION,
  DRAWINGS_READY_EXPRESSION,
  FUNCTION_PREVIEW_READY_EXPRESSION,
  OPEN_ARTIFACT_PANEL_EXPRESSION,
  OPEN_WORKSPACE_EXPRESSION,
  PANEL_DOM_EXPRESSION,
  PANEL_READY_EXPRESSION,
  PERFORMANCE_RESOURCES_EXPRESSION,
  SAVE_BUTTON_COUNT_EXPRESSION,
  SCROLL_MESSAGES_TOP_EXPRESSION,
  SELECT_FUNCTION_ARTIFACT_EXPRESSION,
  TWO_FRAMES_EXPRESSION,
  artifactCountWaitExpression,
  clickSaveButtonExpression,
  readArtifactsExpression,
  setThemeExpression,
  themeDatasetExpression
} from './probes.mjs';

function evaluateOptions(options, { awaitPromise = false } = {}) {
  return { awaitPromise, returnByValue: true, timeoutMs: options.timeoutMs };
}

export async function openWorkspace(client, assertAlive, options, description = '对话内四类绘图渲染完成') {
  await evaluate(client, OPEN_WORKSPACE_EXPRESSION, evaluateOptions(options));
  await waitForCondition(client, DRAWINGS_READY_EXPRESSION, {
    timeoutMs: options.timeoutMs,
    description,
    beforePoll: assertAlive
  });
}

export async function describeDrawings(client, options) {
  return evaluate(client, DESCRIBE_DRAWINGS_EXPRESSION, evaluateOptions(options));
}

export async function readArtifacts(client, workspaceId, options) {
  return evaluate(client, readArtifactsExpression(workspaceId), evaluateOptions(options, { awaitPromise: true }));
}

export async function setTheme(client, theme, options) {
  return evaluate(client, setThemeExpression(theme), evaluateOptions(options, { awaitPromise: true }));
}

export async function reloadForTheme(client, assertAlive, options) {
  await reloadPage(client, { timeoutMs: options.timeoutMs });
  await waitForPageReady(client, { timeoutMs: options.timeoutMs, beforePoll: assertAlive });
  await applyViewport(client, {
    width: options.width,
    height: options.height,
    timeoutMs: options.timeoutMs
  });
}

export async function waitForThemeDataset(client, theme, assertAlive, options, description) {
  await waitForCondition(client, themeDatasetExpression(theme), {
    timeoutMs: options.timeoutMs,
    description,
    beforePoll: assertAlive
  });
}

export async function scrollMessagesTop(client, options) {
  await evaluate(client, SCROLL_MESSAGES_TOP_EXPRESSION, evaluateOptions(options));
}

export async function waitTwoAnimationFrames(client, options) {
  await evaluate(client, TWO_FRAMES_EXPRESSION, evaluateOptions(options, { awaitPromise: true }));
}

export async function countSaveButtons(client, options) {
  return evaluate(client, SAVE_BUTTON_COUNT_EXPRESSION, evaluateOptions(options));
}

export async function clickSaveButton(client, index, options) {
  return evaluate(client, clickSaveButtonExpression(index), evaluateOptions(options));
}

export async function waitForArtifactCount(client, assertAlive, options, { index, workspaceId }) {
  await waitForCondition(client, artifactCountWaitExpression(index, workspaceId), {
    timeoutMs: options.timeoutMs,
    description: `第 ${index + 1} 个绘图保存为产物`,
    beforePoll: assertAlive
  });
}

export async function openArtifactPanel(client, options) {
  return evaluate(client, OPEN_ARTIFACT_PANEL_EXPRESSION, evaluateOptions(options));
}

export async function waitForPanelReady(client, assertAlive, options, description) {
  await waitForCondition(client, PANEL_READY_EXPRESSION, {
    timeoutMs: options.timeoutMs,
    description,
    beforePoll: assertAlive
  });
}

export async function selectFunctionArtifact(client, options) {
  return evaluate(client, SELECT_FUNCTION_ARTIFACT_EXPRESSION, evaluateOptions(options));
}

export async function waitForFunctionPreview(client, assertAlive, options, description) {
  await waitForCondition(client, FUNCTION_PREVIEW_READY_EXPRESSION, {
    timeoutMs: options.timeoutMs,
    description,
    beforePoll: assertAlive
  });
}

export async function readPanelDom(client, options) {
  return evaluate(client, PANEL_DOM_EXPRESSION, evaluateOptions(options));
}

export async function readPerformanceResources(client, options) {
  return evaluate(client, PERFORMANCE_RESOURCES_EXPRESSION, evaluateOptions(options));
}
