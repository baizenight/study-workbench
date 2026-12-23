// 页面导航、重载与消息区滚动定位等 CDP 交互辅助。
import { evaluate, sleep } from '../electron-harness.mjs';
import { SCROLL_MEASURE_EXPRESSION } from './probes.mjs';

export async function waitTwoFrames(client, timeoutMs) {
  await evaluate(
    client,
    'new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))',
    { awaitPromise: true, returnByValue: true, timeoutMs }
  );
}

export async function navigateToWorkspace(client, timeoutMs) {
  return evaluate(
    client,
    `(() => {
      if (window.location.hash !== '#/workspace') window.location.hash = '#/workspace';
      window.dispatchEvent(new HashChangeEvent('hashchange'));
      return window.location.hash;
    })()`,
    { awaitPromise: false, returnByValue: true, timeoutMs }
  );
}

export async function reloadPage(client, { timeoutMs }) {
  let off = null;
  let timer = null;
  const loaded = new Promise((resolve, reject) => {
    off = client.on('Page.loadEventFired', () => {
      if (off) {
        off();
        off = null;
      }
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      resolve(true);
    });
    timer = setTimeout(() => {
      if (off) {
        off();
        off = null;
      }
      reject(new Error(`等待页面重载 loadEventFired 超时（${timeoutMs}ms）`));
    }, timeoutMs);
  });
  try {
    await Promise.all([client.send('Page.reload', {}, { timeoutMs }), loaded]);
  } finally {
    if (off) off();
    if (timer) clearTimeout(timer);
  }
}

function setMessagesScrollTopExpression(value) {
  return `(() => {
    const messages = document.querySelector('.chat-messages');
    if (!messages) return false;
    messages.scrollTop = ${Number(value)};
    return true;
  })()`;
}

async function measureScroll(client, timeoutMs) {
  return evaluate(client, SCROLL_MEASURE_EXPRESSION, {
    awaitPromise: false,
    returnByValue: true,
    timeoutMs
  });
}

function computeTargetScroll(measurement) {
  const mr = measurement.messagesRect;
  const clipTop = Math.max(mr.top, 0);
  const clipBottom = Math.min(mr.bottom, measurement.viewport.innerHeight);
  const items = measurement.math.map((r) => ({
    contentTop: r.top - mr.top + measurement.scrollTop,
    contentBottom: r.bottom - mr.top + measurement.scrollTop
  }));
  const lower = Math.max(0, ...items.map((item) => item.contentBottom + mr.top - clipBottom));
  const upper = Math.min(
    measurement.maxScrollTop,
    ...items.map((item) => item.contentTop + mr.top - clipTop)
  );
  const feasible = lower <= upper + 0.5;
  let target;
  if (feasible) {
    const lo = Math.ceil(lower - 0.5);
    const hi = Math.floor(upper + 0.5);
    const middle = Math.round((lower + upper) / 2);
    target = Math.min(Math.max(middle, lo), hi);
  } else {
    target = Math.round(lower);
  }
  target = Math.max(0, Math.min(target, measurement.maxScrollTop));
  return {
    lower: Math.round(lower * 100) / 100,
    upper: Math.round(upper * 100) / 100,
    target,
    feasible
  };
}

export async function settleChatScroll(client, { timeoutMs }) {
  const hasMessages = await evaluate(client, setMessagesScrollTopExpression(0), {
    awaitPromise: false,
    returnByValue: true,
    timeoutMs
  });
  if (!hasMessages) throw new Error('缺少 .chat-messages，无法定位滚动');
  await waitTwoFrames(client, timeoutMs);
  await sleep(350);
  let measurement = await measureScroll(client, timeoutMs);
  if (!measurement) throw new Error('缺少 .chat-messages 或 .chat-message-assistant，无法测量公式可见性');

  if (!measurement.fits) {
    const computed = computeTargetScroll(measurement);
    await evaluate(client, setMessagesScrollTopExpression(computed.target), {
      awaitPromise: false,
      returnByValue: true,
      timeoutMs
    });
    await waitTwoFrames(client, timeoutMs);
    await sleep(200);
    measurement = await measureScroll(client, timeoutMs);
    if (!measurement) throw new Error('滚动调整后无法测量公式可见性');
    measurement.computed = computed;
  }

  const scroll = {
    scrollTop: measurement.scrollTop,
    scrollHeight: measurement.scrollHeight,
    clientHeight: measurement.clientHeight,
    scrollWidth: measurement.scrollWidth,
    clientWidth: measurement.clientWidth,
    maxScrollTop: measurement.maxScrollTop,
    messagesRect: measurement.messagesRect
  };
  return { measurement, scroll };
}
