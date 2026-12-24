import { assert, evaluate } from '../electron-harness.mjs';
import { applyViewport, connectPageSession, createAliveChecker, spawnElectronInstance, waitForCondition, waitForPageReady } from '../digest-verify/runtime.mjs';
import { navigateToWorkspace, reloadPage } from '../chat-markdown-verify/browser.mjs';
import { setTextareaExpression, composeReadyExpression, clickButtonByTextExpression } from '../chat-model-verify/probes.mjs';

export function ev(client, expression, timeoutMs, awaitPromise = false) {
  return evaluate(client, expression, { awaitPromise, returnByValue: true, timeoutMs });
}

export async function openApp(ctx) {
  const launch = await spawnElectronInstance({
    root: ctx.root,
    dataRoot: ctx.dataRoot,
    profileDir: ctx.profileDir,
    log: ctx.log,
    state: ctx.state
  });
  const assertAlive = createAliveChecker({
    launchState: launch.launchState,
    getClient: () => ctx.state.client
  });
  const { client } = await connectPageSession({
    port: launch.port,
    timeoutMs: ctx.options.timeoutMs,
    assertAlive,
    state: ctx.state,
    monitor: ctx.monitor,
    log: ctx.log
  });
  ctx.client = client;
  ctx.assertAlive = assertAlive;
  await waitForPageReady(client, { timeoutMs: ctx.options.timeoutMs, beforePoll: assertAlive });
  await applyViewport(client, {
    width: ctx.options.width,
    height: ctx.options.height,
    timeoutMs: ctx.options.timeoutMs
  });
}

export async function openWorkspace(ctx) {
  await reloadPage(ctx.client, { timeoutMs: ctx.options.timeoutMs });
  await waitForPageReady(ctx.client, { timeoutMs: ctx.options.timeoutMs, beforePoll: ctx.assertAlive });
  await applyViewport(ctx.client, {
    width: ctx.options.width,
    height: ctx.options.height,
    timeoutMs: ctx.options.timeoutMs
  });
  await navigateToWorkspace(ctx.client, ctx.options.timeoutMs);
  await waitForCondition(
    ctx.client,
    `(() => Boolean(document.querySelector('textarea[aria-label="输入消息"]') && document.querySelector('button[aria-label="添加附件"]')))()`,
    { timeoutMs: ctx.options.timeoutMs, description: '对话输入框与附件入口就绪', beforePoll: ctx.assertAlive }
  );
}

export async function sendMessage(ctx, text, expectedReply, expectedCitation = '') {
  const before = await ev(
    ctx.client,
    `document.querySelectorAll('.chat-message-assistant').length`,
    ctx.options.timeoutMs
  );
  const set = await ev(ctx.client, setTextareaExpression(text), ctx.options.timeoutMs);
  assert(set === true, `无法写入输入框：${text}`);
  await waitForCondition(ctx.client, composeReadyExpression(text), {
    timeoutMs: ctx.options.timeoutMs,
    description: `输入内容「${text}」并等待发送按钮可用`,
    beforePoll: ctx.assertAlive
  });
  const clicked = await ev(ctx.client, clickButtonByTextExpression('发送'), ctx.options.timeoutMs);
  assert(clicked?.clicked === true, `点击发送失败：${JSON.stringify(clicked)}`);
  await waitForCondition(
    ctx.client,
    `(() => {
      const list = Array.from(document.querySelectorAll('.chat-message-assistant'));
      if (list.length <= ${Number(before)}) return false;
      const last = list[list.length - 1];
      const text = String(last.textContent || '');
      const streaming = Boolean(last.querySelector('[role="status"]')) || text.includes('正在生成');
      return !streaming && text.includes(${JSON.stringify(expectedReply)});
    })()`,
    {
      timeoutMs: ctx.options.timeoutMs,
      description: `等待新助手回答包含「${expectedReply}」`,
      beforePoll: ctx.assertAlive
    }
  );
  const answer = await ev(
    ctx.client,
    `(() => {
      const list = Array.from(document.querySelectorAll('.chat-message-assistant'));
      return String(list.at(-1)?.textContent || '');
    })()`,
    ctx.options.timeoutMs
  );
  if (expectedCitation) {
    assert(String(answer).includes(expectedCitation), `最终助手回答缺少出处：${expectedCitation}`);
  }
  return String(answer);
}

export async function currentMessages(ctx) {
  return ev(ctx.client, `(async () => {
    const chat = await window.workbench.getChatSnapshot({ mode: 'exam', workspaceId: ${JSON.stringify(ctx.workspaceId)} });
    return chat.threads.find(t => t.id === chat.activeThreadId).messages;
  })()`, ctx.options.timeoutMs, true);
}

export const ADD_IMAGE_EXPRESSION = String.raw`(() => {
  const base64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/p9sAAAAASUVORK5CYII=';
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  const file = new File([bytes], 'screenshot.png', { type: 'image/png' });
  const dt = new DataTransfer();
  dt.items.add(file);
  const fileInput = document.querySelector('input[aria-label="选择附件文件"]');
  const button = document.querySelector('button[aria-label="添加附件"]');
  if (!fileInput || !button) return false;
  fileInput.addEventListener('click', event => event.preventDefault(), { once: true });
  button.click();
  fileInput.files = dt.files;
  fileInput.dispatchEvent(new Event('change', { bubbles: true }));
  return true;
})()`;
