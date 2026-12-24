import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { applyViewport } from '../digest-verify/runtime.mjs';
import { callWorkbench } from '../digest-verify/ipc.mjs';
import {
  assert,
  captureScreenshot,
  errorMessage,
  evaluate,
  readPngDimensions,
  sleep
} from '../electron-harness.mjs';
import { sha256Hex, toRepoRelativePosixPath } from '../chat-markdown-verify/helpers.mjs';
import {
  CLICK_SEND_EXPRESSION,
  NEW_THREAD_BUTTON_EXPRESSION,
  THEME_READY_EXPRESSION,
  assistantContainsExpression,
  setTextareaExpression
} from './probes.mjs';

export async function ev(client, expression, timeoutMs, awaitPromise = false) {
  return evaluate(client, expression, {
    awaitPromise,
    returnByValue: true,
    timeoutMs
  });
}

export async function pollEval(client, expression, timeoutMs, description) {
  const deadline = Date.now() + timeoutMs;
  let lastError = null;
  for (;;) {
    try {
      const result = await ev(client, expression, timeoutMs);
      if (result === true) return;
      lastError = null;
    } catch (error) {
      lastError = error;
    }
    if (Date.now() >= deadline) {
      throw new Error(
        `等待超时：${description}${lastError ? `（${errorMessage(lastError)}）` : ''}`
      );
    }
    await sleep(120);
  }
}

export async function callOk(client, method, arg, timeoutMs) {
  const result = await callWorkbench(client, method, arg, timeoutMs);
  if (!result.ok) {
    throw new Error(`${method} 失败：${result.error}`);
  }
  return result.value;
}

export async function getChat(client, scope, timeoutMs) {
  return callOk(client, 'getChatSnapshot', scope, timeoutMs);
}

export function findActiveThread(snapshot) {
  if (snapshot.activeThreadId === null) return null;
  return snapshot.threads.find((thread) => thread.id === snapshot.activeThreadId) ?? null;
}

export async function createThread(client, scope, timeoutMs) {
  const before = await getChat(client, scope, timeoutMs);
  await pollEval(client, NEW_THREAD_BUTTON_EXPRESSION, timeoutMs, '新建对话按钮');
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const snapshot = await getChat(client, scope, timeoutMs);
    const thread = findActiveThread(snapshot);
    if (snapshot.threads.length === before.threads.length + 1 && thread !== null) {
      return { snapshot, threadId: thread.id };
    }
    if (Date.now() >= deadline) {
      throw new Error('等待新建对话线程超时');
    }
    await sleep(120);
  }
}

export async function sendAndWait(client, question, expectedReply, timeoutMs) {
  await pollEval(
    client,
    `(() => { const input = document.querySelector('textarea[aria-label="输入消息"]'); return Boolean(input && !input.disabled); })()`,
    timeoutMs,
    '输入框可用'
  );
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const synced = await ev(
      client,
      `(() => {
        const input = document.querySelector('textarea[aria-label="输入消息"]');
        if (!input || input.disabled) return false;
        if (input.value !== ${JSON.stringify(question)}) {
          const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
          setter?.call(input, ${JSON.stringify(question)});
          input.dispatchEvent(new Event('input', { bubbles: true }));
          return false;
        }
        return true;
      })()`,
      timeoutMs
    );
    if (synced === true) {
      await sleep(120);
      const still = await ev(
        client,
        `document.querySelector('textarea[aria-label="输入消息"]')?.value === ${JSON.stringify(question)}`,
        timeoutMs
      );
      if (still === true) break;
    }
    if (Date.now() >= deadline) {
      throw new Error('等待超时：输入框内容同步');
    }
    await sleep(80);
  }
  await pollEval(client, CLICK_SEND_EXPRESSION, timeoutMs, '点击发送');
  await pollEval(
    client,
    assistantContainsExpression(expectedReply),
    timeoutMs,
    `等待回答包含「${expectedReply}」`
  );
}

export async function waitAssistantComplete(client, scope, threadId, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  let latestStatus = '无消息';
  for (;;) {
    const snapshot = await getChat(client, scope, timeoutMs);
    const thread = snapshot.threads.find((item) => item.id === threadId);
    const message = thread?.messages.at(-1) ?? null;
    latestStatus = message?.status ?? latestStatus;
    if (thread && message && message.role === 'assistant' && message.status === 'complete') {
      return { snapshot, thread, message };
    }
    if (Date.now() >= deadline) {
      throw new Error(`等待助手回答完成超时（最后状态：${latestStatus}）`);
    }
    await sleep(120);
  }
}

export async function setTheme(client, theme, options) {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const current = await ev(client, 'document.documentElement.dataset.theme', options.timeoutMs);
    if (current === theme) break;
    await ev(
      client,
      `(() => { const button = document.querySelector('button.theme-toggle'); if (!button) return false; button.click(); return true; })()`,
      options.timeoutMs
    );
    await pollEval(client, THEME_READY_EXPRESSION(theme), options.timeoutMs, `等待主题切换为 ${theme}`);
  }
  await pollEval(client, THEME_READY_EXPRESSION(theme), options.timeoutMs, `等待主题切换为 ${theme}`);
  await applyViewport(client, {
    width: options.width,
    height: options.height,
    timeoutMs: options.timeoutMs
  });
  await sleep(180);
}

export async function waitLibraryEntries(client, scope, timeoutMs, predicate, description) {
  const deadline = Date.now() + timeoutMs;
  let lastEntries = [];
  for (;;) {
    const snapshot = await callOk(client, 'getLibrary', scope, timeoutMs);
    lastEntries = snapshot.entries;
    if (predicate(lastEntries)) return lastEntries;
    if (Date.now() >= deadline) {
      throw new Error(`等待超时：${description}（当前 ${lastEntries.length} 份资料）`);
    }
    await sleep(200);
  }
}

export function extractLocators(markdown) {
  const locatorPattern =
    /^(?:>\s*(?:第\s*\d+\s*页|时间戳\s*[:：].+|图片位置\s*[:：].+)|##\s+第\s*\d+\s*页幻灯片)\s*$/;
  const locators = [];
  for (const line of markdown.replace(/\r\n?/g, '\n').split('\n')) {
    const trimmed = line.trim();
    if (!locatorPattern.test(trimmed)) continue;
    const locator = trimmed.replace(/^>\s*/, '');
    if (!locators.includes(locator)) locators.push(locator);
  }
  return locators;
}

export async function captureEvidenceScreenshot(client, options, name, theme) {
  const { root, outDir, width, height, timeoutMs, log } = options;
  const filePath = path.join(
    outDir,
    `explicit-retrieval-${name}-${theme}-${width}x${height}.png`
  );
  await sleep(250);
  await captureScreenshot(client, { filePath, width, height, timeoutMs, log });
  const buffer = await readFile(filePath);
  const dimensions = readPngDimensions(buffer);
  assert(
    dimensions.width === width && dimensions.height === height,
    `截图尺寸不符：${name}/${theme}（${dimensions.width}x${dimensions.height}）`
  );
  return {
    name,
    theme,
    path: toRepoRelativePosixPath(root, filePath),
    width,
    height,
    bytes: buffer.length,
    sha256: sha256Hex(buffer)
  };
}

export function lastScenarioRequests(requests, startIndex) {
  return requests.slice(startIndex);
}

export function parseToolResult(requests) {
  for (const request of requests) {
    for (const toolMessage of request.toolMessages ?? []) {
      try {
        const parsed = JSON.parse(toolMessage.content);
        if (parsed && typeof parsed === 'object' && 'sources' in parsed) {
          return parsed;
        }
      } catch {
        // 非 JSON 工具结果忽略。
      }
    }
  }
  return null;
}
