// Ticket 03c 对话模型选择真机验收：浏览器注入表达式。

export const CHAT_SHELL_READY_EXPRESSION = String.raw`(() => {
  const sel = document.querySelector('select[aria-label="模型选择"]');
  const input = document.querySelector('textarea[aria-label="输入消息"]');
  const newBtn = Array.from(document.querySelectorAll('button')).find((el) =>
    String(el.textContent || '').includes('新建对话')
  );
  return Boolean(sel && input && newBtn);
})()`;

export const GUIDANCE_EXPRESSION = String.raw`(() => {
  const sel = document.querySelector('select[aria-label="模型选择"]');
  const composer = document.querySelector('.chat-composer');
  if (!sel || !composer) return null;
  const text = String(composer.textContent || '');
  return {
    selectorDisabled: Boolean(sel.disabled),
    options: Array.from(sel.options).map((o) => ({ value: o.value, label: String(o.textContent || '').trim() })),
    guidanceVisible: text.includes('尚未配置模型') && text.includes('个人 → 模型设置'),
    composerText: text
  };
})()`;

export function selectOptionsExpression() {
  return String.raw`(() => {
    const sel = document.querySelector('select[aria-label="模型选择"]');
    if (!sel) return null;
    return {
      disabled: Boolean(sel.disabled),
      value: sel.value,
      options: Array.from(sel.options).map((o) => ({ value: o.value, label: String(o.textContent || '').trim() }))
    };
  })()`;
}

export function clickButtonByTextExpression(text) {
  return String.raw`(() => {
    const target = ${JSON.stringify(text)};
    const button = Array.from(document.querySelectorAll('button')).find((el) =>
      String(el.textContent || '').trim().includes(target) ||
      String(el.getAttribute('aria-label') || '').includes(target)
    );
    if (!button) return { clicked: false, reason: 'button-not-found', target };
    if (button.disabled) return { clicked: false, reason: 'button-disabled', target };
    button.click();
    return { clicked: true, target };
  })()`;
}

export function setTextareaExpression(text) {
  return String.raw`(() => {
    const el = document.querySelector('textarea[aria-label="输入消息"]');
    if (!el) return false;
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
    setter.call(el, ${JSON.stringify(text)});
    el.dispatchEvent(new Event('input', { bubbles: true }));
    return el.value === ${JSON.stringify(text)};
  })()`;
}

export function composeReadyExpression(text) {
  return String.raw`(() => {
    const el = document.querySelector('textarea[aria-label="输入消息"]');
    const send = Array.from(document.querySelectorAll('button')).find((b) => String(b.textContent || '').trim() === '发送');
    return Boolean(el && !el.disabled && el.value === ${JSON.stringify(text)} && send && !send.disabled);
  })()`;
}

export function selectModelExpression(value) {
  return String.raw`(() => {
    const el = document.querySelector('select[aria-label="模型选择"]');
    if (!el || el.disabled) return false;
    const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set;
    setter.call(el, ${JSON.stringify(value)});
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  })()`;
}

export function assistantFinishedExpression(expectedText) {
  return String.raw`(() => {
    const list = Array.from(document.querySelectorAll('.chat-message-assistant'));
    if (list.length === 0) return false;
    const last = list[list.length - 1];
    const text = String(last.textContent || '');
    const streaming = Boolean(last.querySelector('[role="status"]')) || text.includes('正在生成');
    return !streaming && text.includes(${JSON.stringify(expectedText)});
  })()`;
}

export function setThemeExpression(theme) {
  return String.raw`window.workbench.setTheme({ theme: ${JSON.stringify(theme)} })`;
}

export const COLLECT_CHAT_MODEL_EVIDENCE_EXPRESSION = String.raw`(() => {
  const round = (value) => Math.round(value * 100) / 100;
  const rectOf = (el) => {
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: round(r.x), y: round(r.y), top: round(r.top), left: round(r.left), width: round(r.width), height: round(r.height), right: round(r.right), bottom: round(r.bottom) };
  };
  const sel = document.querySelector('select[aria-label="模型选择"]');
  const composer = document.querySelector('.chat-composer');
  const body = document.body;
  const docEl = document.documentElement;
  const assistants = Array.from(document.querySelectorAll('.chat-message-assistant'));
  const users = Array.from(document.querySelectorAll('.chat-message-user'));
  const style = sel ? getComputedStyle(sel) : null;
  return {
    theme: document.documentElement.dataset.theme || null,
    hash: window.location.hash,
    viewport: { innerWidth: window.innerWidth, innerHeight: window.innerHeight, devicePixelRatio: Math.round(window.devicePixelRatio * 100) / 100 },
    selector: sel ? {
      ariaLabel: sel.getAttribute('aria-label'),
      disabled: Boolean(sel.disabled),
      value: sel.value,
      options: Array.from(sel.options).map((o) => ({ value: o.value, label: String(o.textContent || '').trim() })),
      rect: rectOf(sel),
      borderColor: style ? style.borderColor : null,
      backgroundColor: style ? style.backgroundColor : null
    } : null,
    composerRect: rectOf(composer),
    composerOverflowX: composer ? composer.scrollWidth > composer.clientWidth + 1 : null,
    overflowX: body.scrollWidth > window.innerWidth + 1 || docEl.scrollWidth > window.innerWidth + 1,
    overflowY: body.scrollHeight > window.innerHeight + 1 || docEl.scrollHeight > window.innerHeight + 1,
    userMessages: users.map((el) => String(el.textContent || '').trim()),
    assistantMessages: assistants.map((el) => String(el.textContent || '').trim()),
    composerText: composer ? String(composer.textContent || '') : ''
  };
})()`;
