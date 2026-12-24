export const OPEN_DIALOG_BUTTON = JSON.stringify('引用资料');
export const OPEN_DIALOG_EXPRESSION = `(() => {
  const button = document.querySelector('button[aria-label="引用资料"]');
  if (!button || button.disabled) return false;
  button.click();
  return true;
})()`;

export const DIALOG_READY_EXPRESSION = `Boolean(document.querySelector('[role="dialog"]'))`;

export function chooseEntryExpression(title) {
  const label = `选择资料 ${title}`;
  return `(() => {
    const button = [...document.querySelectorAll('button')].find(
      (item) => item.getAttribute('aria-label') === ${JSON.stringify(label)}
    );
    if (!button || button.disabled) return false;
    button.click();
    return true;
  })()`;
}

export function chooseSegmentExpression(title, locator) {
  const label = `引用 ${title} ${locator}`;
  return `(() => {
    const button = [...document.querySelectorAll('button')].find(
      (item) => item.getAttribute('aria-label') === ${JSON.stringify(label)}
    );
    if (!button) return false;
    button.click();
    return true;
  })()`;
}

export const CLOSE_DIALOG_EXPRESSION = `(() => {
  const dialog = document.querySelector('[role="dialog"]');
  if (!dialog) return true;
  const button = [...dialog.querySelectorAll('button')].find((item) => item.textContent.trim() === '关闭');
  if (!button) return false;
  button.click();
  return true;
})()`;

export const NEW_THREAD_BUTTON_EXPRESSION = `(() => {
  const buttons = [...document.querySelectorAll('button')];
  const button = buttons.find((item) => item.textContent.trim() === '新建对话');
  if (!button) return false;
  button.click();
  return true;
})()`;

export function setTextareaExpression(text) {
  return `(() => {
    const el = document.querySelector('textarea[aria-label="输入消息"]');
    if (!el || el.disabled) return false;
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
    setter.call(el, ${JSON.stringify(text)});
    el.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  })()`;
}

export function textareaValueExpression() {
  return `document.querySelector('textarea[aria-label="输入消息"]')?.value ?? null`;
}

export const CLICK_SEND_EXPRESSION = `(() => {
  const button = document.querySelector('button.chat-send-button');
  if (!button || button.disabled) return false;
  button.click();
  return true;
})()`;

export function selectPresetExpression(presetId) {
  return `(() => {
    const select = document.querySelector('select[aria-label="预设选择"]');
    if (!select || select.disabled) return false;
    const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set;
    setter.call(select, ${JSON.stringify(presetId)});
    select.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  })()`;
}

export function assistantContainsExpression(text) {
  return `(() => {
    const messages = [...document.querySelectorAll('.chat-message-assistant')];
    const last = messages[messages.length - 1];
    if (!last) return false;
    return !last.querySelector('[role="status"]') && last.textContent.includes(${JSON.stringify(text)});
  })()`;
}

export const LAST_ASSISTANT_TEXT_EXPRESSION = `(() => {
  const messages = [...document.querySelectorAll('.chat-message-assistant')];
  return messages[messages.length - 1]?.textContent ?? '';
})()`;

export function chipPresentExpression(text) {
  return `document.body.textContent.includes(${JSON.stringify(text)})`;
}

export function setThemeExpression(theme) {
  return `window.workbench.setTheme({ theme: ${JSON.stringify(theme)} })`;
}

export const THEME_READY_EXPRESSION = (theme) =>
  `document.documentElement.dataset.theme === ${JSON.stringify(theme)}`;

export const HASH_WORKSPACE_EXPRESSION = `(() => {
  if (window.location.hash !== '#/workspace') {
    window.location.hash = '#/workspace';
    window.dispatchEvent(new HashChangeEvent('hashchange'));
  }
  return true;
})()`;

export const WORKSPACE_READY_EXPRESSION = `Boolean(
  document.querySelector('button[aria-label="引用资料"]') &&
  document.querySelector('textarea[aria-label="输入消息"]')
)`;

export function segmentButtonExistsExpression(title, locator) {
  const label = `引用 ${title} ${locator}`;
  return `(() => [...document.querySelectorAll('button')].some((item) => item.getAttribute('aria-label') === ${JSON.stringify(label)}))()`;
}
