// Ticket 11 主页控制台真机验收共享 DOM 表达式构造器：文本读取、按文案点击、置顶预设点击、表单写入与元素点击。
// （纯函数，无 Electron/文件系统依赖，便于单测与复用。）

export function textOf(selector) {
  return `String(document.querySelector(${JSON.stringify(selector)})?.textContent || '').replace(/\\s+/g, ' ').trim()`;
}

export function clickButtonTextExpression(text, scopeSelector = null) {
  return String.raw`(() => {
    const text = ${JSON.stringify(text)};
    const scope = ${scopeSelector ? `document.querySelector(${JSON.stringify(scopeSelector)})` : 'document'};
    if (!scope) return { clicked: false, reason: 'scope-not-found', text };
    const button = Array.from(scope.querySelectorAll('button')).find(
      (el) => String(el.textContent || '').replace(/\s+/g, ' ').trim() === text
    );
    if (!button) return { clicked: false, reason: 'button-not-found', text };
    if (button.disabled) return { clicked: false, reason: 'disabled', text };
    button.click();
    return { clicked: true, text };
  })()`;
}

export function openPresetExpression(name) {
  return String.raw`(() => {
    const name = ${JSON.stringify(name)};
    const button = Array.from(document.querySelectorAll('.hero-presets .preset-button')).find(
      (el) => String(el.querySelector('.preset-name')?.textContent || '').trim() === name
    );
    if (!button) return { clicked: false, reason: 'not-found', name };
    if (button.disabled) return { clicked: false, reason: 'disabled', name };
    button.click();
    return { clicked: true, name };
  })()`;
}

export function setInputExpression(selector, value) {
  return String.raw`(() => {
    const selector = ${JSON.stringify(selector)};
    const value = ${JSON.stringify(value)};
    const el = document.querySelector(selector);
    if (!el) return { ok: false, reason: 'not-found', selector };
    if (el.disabled) return { ok: false, reason: 'disabled', selector };
    const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, 'value').set;
    setter.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    return { ok: true, value: el.value };
  })()`;
}

export function clickSelectorExpression(selector) {
  return String.raw`(() => {
    const selector = ${JSON.stringify(selector)};
    const el = document.querySelector(selector);
    if (!el) return { clicked: false, reason: 'not-found', selector };
    if (el.disabled) return { clicked: false, reason: 'disabled', selector };
    el.click();
    return { clicked: true, selector };
  })()`;
}
