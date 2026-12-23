// Ticket 04 真机验收：页面注入表达式（主页置顶、预设管理页、预设表单、对话预设选择与主题状态）。

const RECT_HELPER = `
  const round = (value) => Math.round(value * 100) / 100;
  const rectOf = (el) => {
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return {
      x: round(r.x),
      y: round(r.y),
      top: round(r.top),
      left: round(r.left),
      width: round(r.width),
      height: round(r.height),
      right: round(r.right),
      bottom: round(r.bottom)
    };
  };
`;

export const HOME_PRESETS_EXPRESSION = String.raw`(() => {
  ${RECT_HELPER}
  const textOf = (node) => String(node?.textContent || '').replace(/\s+/g, ' ').trim();
  const buttons = Array.from(document.querySelectorAll('.hero-presets .preset-button'));
  return {
    hash: window.location.hash,
    heading: textOf(document.querySelector('#page-heading')),
    theme: document.documentElement.dataset.theme || null,
    buttons: buttons.map((button) => ({
      name: textOf(button.querySelector('.preset-name')),
      meta: textOf(button.querySelector('.preset-meta')),
      disabled: Boolean(button.disabled),
      rect: rectOf(button)
    }))
  };
})()`;

export const HOME_READY_EXPRESSION = String.raw`(() => {
  const heading = document.querySelector('#page-heading');
  if (!heading || String(heading.textContent || '').trim() !== '主页') return false;
  const buttons = document.querySelectorAll('.hero-presets .preset-button');
  return buttons.length >= 1;
})()`;

export const MANAGEMENT_PAGE_EXPRESSION = String.raw`(() => {
  const textOf = (node) => String(node?.textContent || '').replace(/\s+/g, ' ').trim();
  const cards = Array.from(document.querySelectorAll('.preset-mgmt-card:not(.skill-mgmt-card)')).map((card) => {
    const pinInput = card.querySelector('input[type="checkbox"]');
    const meta = {};
    for (const row of Array.from(card.querySelectorAll('.preset-mgmt-meta-row'))) {
      const label = textOf(row.querySelector('.preset-mgmt-meta-label'));
      const value = textOf(row.querySelector('.preset-mgmt-meta-value'));
      if (label) meta[label] = value;
    }
    return {
      name: textOf(card.querySelector('.preset-mgmt-card-title')),
      badge: textOf(card.querySelector('.preset-mgmt-badge')),
      icon: textOf(card.querySelector('.preset-mgmt-icon')),
      description: textOf(card.querySelector('.preset-mgmt-description')),
      pin: pinInput
        ? {
            checked: Boolean(pinInput.checked),
            disabled: Boolean(pinInput.disabled),
            ariaLabel: pinInput.getAttribute('aria-label')
          }
        : null,
      tools: Array.from(card.querySelectorAll('.preset-mgmt-tool-chip')).map(textOf),
      toolsEmpty: textOf(card.querySelector('.preset-mgmt-tools-empty')) || null,
      meta,
      buttons: Array.from(card.querySelectorAll('.preset-mgmt-actions button')).map((button) => ({
        label: textOf(button),
        ariaLabel: button.getAttribute('aria-label'),
        disabled: Boolean(button.disabled)
      }))
    };
  });
  const skillCards = Array.from(document.querySelectorAll('#preset-mgmt-panel-skills .skill-mgmt-card')).map((card) => ({
    name: textOf(card.querySelector('.preset-mgmt-card-title')),
    badges: Array.from(card.querySelectorAll('.skill-mgmt-badges .badge')).map(textOf),
    state: textOf(card.querySelector('.skill-mgmt-state-badge')),
    enabled: Boolean(card.querySelector('input[type="checkbox"]')?.checked),
    buttons: Array.from(card.querySelectorAll('.preset-mgmt-actions button')).map((button) => button.getAttribute('aria-label') || textOf(button))
  }));
  const skillsPanel = document.querySelector('#preset-mgmt-panel-skills');
  const form = document.querySelector('form.preset-mgmt-form');
  return {
    hash: window.location.hash,
    theme: document.documentElement.dataset.theme || null,
    heading: textOf(document.querySelector('#page-heading')),
    tabs: Array.from(document.querySelectorAll('.preset-mgmt-tabs [role="tab"]')).map((tab) => ({
      label: textOf(tab),
      selected: tab.getAttribute('aria-selected') === 'true',
      id: tab.id
    })),
    pinSummary: textOf(document.querySelector('.preset-mgmt-pin-summary')),
    notice: textOf(document.querySelector('.preset-mgmt-status')) || null,
    alert: textOf(document.querySelector('.preset-mgmt-alert')) || null,
    placeholder: textOf(document.querySelector('.preset-mgmt-placeholder')) || null,
    cards,
    skillCards,
    skillsPlaceholder: textOf(skillsPanel?.querySelector('.preset-mgmt-placeholder')) || null,
    skillsStatus: textOf(skillsPanel?.querySelector('.preset-mgmt-pin-summary')) || null,
    skillsHasImportInput: Boolean(document.querySelector('input[type="file"][aria-label="导入技巧文件"]')),
    formOpen: Boolean(form),
    formTitle: textOf(document.querySelector('#preset-mgmt-form-title')) || null,
    loading: Boolean(document.querySelector('.preset-mgmt-loading')),
    hasImportInput: Boolean(document.querySelector('input[type="file"][aria-label="导入预设文件"]'))
  };
})()`;

export const MANAGEMENT_READY_EXPRESSION = String.raw`(() => {
  const heading = document.querySelector('#page-heading');
  if (!heading || String(heading.textContent || '').trim() !== '预设与技巧管理') return false;
  if (document.querySelector('.preset-mgmt-loading')) return false;
  return document.querySelectorAll('.preset-mgmt-card').length >= 5;
})()`;

export const FORM_STATE_EXPRESSION = String.raw`(() => {
  const form = document.querySelector('form.preset-mgmt-form');
  if (!form) return null;
  const textOf = (node) => String(node?.textContent || '').replace(/\s+/g, ' ').trim();
  const valueOf = (selector) => {
    const el = form.querySelector(selector);
    return el ? String(el.value) : null;
  };
  const tools = Array.from(form.querySelectorAll('.preset-mgmt-checkbox-option')).map((label) => {
    const input = label.querySelector('input[type="checkbox"]');
    return {
      label: textOf(label),
      checked: Boolean(input?.checked),
      disabled: Boolean(input?.disabled)
    };
  });
  return {
    title: textOf(form.querySelector('#preset-mgmt-form-title')),
    hint: textOf(form.querySelector('.preset-mgmt-form-heading .preset-mgmt-field-hint')) || null,
    name: valueOf('#preset-mgmt-name'),
    icon: valueOf('#preset-mgmt-icon'),
    description: valueOf('#preset-mgmt-description'),
    prompt: valueOf('#preset-mgmt-prompt'),
    tools,
    maxCharacters: valueOf('#preset-mgmt-max-characters'),
    defaultModel: {
      value: valueOf('#preset-mgmt-default-model'),
      options: Array.from(form.querySelectorAll('#preset-mgmt-default-model option')).map((option) => ({
        value: option.value,
        label: textOf(option)
      }))
    },
    contentLimits: valueOf('#preset-mgmt-content-limits'),
    style: valueOf('#preset-mgmt-style'),
    mustInclude: valueOf('#preset-mgmt-must-include'),
    mustAvoid: valueOf('#preset-mgmt-must-avoid'),
    submitLabel: textOf(form.querySelector('button[type="submit"]')),
    error: textOf(form.querySelector('.form-error')) || null
  };
})()`;

export function setTextControlExpression(selector, value) {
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
    return { ok: el.value === value, value: el.value, selector };
  })()`;
}

export function setSelectControlExpression(selector, value) {
  return String.raw`(() => {
    const selector = ${JSON.stringify(selector)};
    const value = ${JSON.stringify(value)};
    const el = document.querySelector(selector);
    if (!el) return { ok: false, reason: 'not-found', selector };
    if (el.disabled) return { ok: false, reason: 'disabled', selector };
    const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set;
    setter.call(el, value);
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return { ok: true, value: el.value, selector };
  })()`;
}

export function setFormToolExpression(labelText, checked) {
  return String.raw`(() => {
    const labelText = ${JSON.stringify(labelText)};
    const checked = ${JSON.stringify(checked)};
    const label = Array.from(document.querySelectorAll('.preset-mgmt-checkbox-option')).find(
      (el) => String(el.textContent || '').replace(/\s+/g, ' ').trim() === labelText
    );
    if (!label) return { ok: false, reason: 'not-found', labelText };
    const input = label.querySelector('input[type="checkbox"]');
    if (!input) return { ok: false, reason: 'no-input', labelText };
    if (input.disabled) return { ok: false, reason: 'disabled', labelText };
    if (Boolean(input.checked) !== checked) input.click();
    return { ok: Boolean(input.checked) === checked, checked: Boolean(input.checked), labelText };
  })()`;
}

export const PIN_STATE_EXPRESSION = String.raw`(() => {
  const textOf = (node) => String(node?.textContent || '').replace(/\s+/g, ' ').trim();
  return {
    summary: textOf(document.querySelector('.preset-mgmt-pin-summary')),
    notice: textOf(document.querySelector('.preset-mgmt-status')) || null,
    alert: textOf(document.querySelector('.preset-mgmt-alert')) || null,
    pins: Array.from(document.querySelectorAll('.preset-mgmt-card')).map((card) => {
      const input = card.querySelector('input[type="checkbox"]');
      return {
        name: textOf(card.querySelector('.preset-mgmt-card-title')),
        checked: Boolean(input?.checked),
        disabled: Boolean(input?.disabled),
        ariaLabel: input?.getAttribute('aria-label') || null
      };
    })
  };
})()`;

export function clickPinExpression(name) {
  return String.raw`(() => {
    const name = ${JSON.stringify(name)};
    const card = Array.from(document.querySelectorAll('.preset-mgmt-card')).find(
      (el) => String(el.querySelector('.preset-mgmt-card-title')?.textContent || '').trim() === name
    );
    if (!card) return { clicked: false, reason: 'card-not-found', name };
    const input = card.querySelector('input[type="checkbox"]');
    if (!input) return { clicked: false, reason: 'pin-not-found', name };
    if (input.disabled) {
      return { clicked: false, reason: 'disabled', name, checked: Boolean(input.checked) };
    }
    input.click();
    return { clicked: true, name };
  })()`;
}

export function clickButtonExactTextExpression(text, scopeSelector = null) {
  return String.raw`(() => {
    const text = ${JSON.stringify(text)};
    const scope = ${scopeSelector ? `document.querySelector(${JSON.stringify(scopeSelector)})` : 'document'};
    if (!scope) return { clicked: false, reason: 'scope-not-found', text };
    const button = Array.from(scope.querySelectorAll('button')).find(
      (el) => String(el.textContent || '').replace(/\s+/g, ' ').trim() === text
    );
    if (!button) return { clicked: false, reason: 'button-not-found', text };
    if (button.disabled) return { clicked: false, reason: 'button-disabled', text };
    button.click();
    return { clicked: true, text };
  })()`;
}

export function clickAriaLabelExpression(ariaLabel) {
  return String.raw`(() => {
    const ariaLabel = ${JSON.stringify(ariaLabel)};
    const el = Array.from(document.querySelectorAll('button, [role="tab"], input[type="checkbox"]')).find(
      (node) => node.getAttribute('aria-label') === ariaLabel
    );
    if (!el) return { clicked: false, reason: 'not-found', ariaLabel };
    if (el.disabled) return { clicked: false, reason: 'disabled', ariaLabel };
    el.click();
    return { clicked: true, ariaLabel };
  })()`;
}

export function clickBySelectorExpression(selector) {
  return String.raw`(() => {
    const selector = ${JSON.stringify(selector)};
    const el = document.querySelector(selector);
    if (!el) return { clicked: false, reason: 'not-found', selector };
    if (el.disabled) return { clicked: false, reason: 'disabled', selector };
    el.click();
    return { clicked: true, selector };
  })()`;
}

export function clickNavLinkExpression(label) {
  return String.raw`(() => {
    const label = ${JSON.stringify(label)};
    const link = Array.from(document.querySelectorAll('a.nav-link')).find(
      (el) => String(el.querySelector('span')?.textContent || '').trim() === label
    );
    if (!link) return { clicked: false, reason: 'nav-link-not-found', label };
    link.click();
    return { clicked: true, label, href: link.getAttribute('href') };
  })()`;
}

export const THEME_STATE_EXPRESSION = String.raw`(async () => {
  const snapshot = await window.workbench.getSnapshot();
  const bodyStyle = getComputedStyle(document.body);
  const main = document.querySelector('.app-main');
  const sidebar = document.querySelector('.sidebar');
  const toggle = document.querySelector('button.theme-toggle');
  return {
    hash: window.location.hash,
    dataTheme: document.documentElement.dataset.theme || null,
    snapshotTheme: snapshot.settings.theme,
    bodyBackground: bodyStyle.backgroundColor,
    colorScheme: bodyStyle.colorScheme,
    mainBackground: main ? getComputedStyle(main).backgroundColor : null,
    sidebarBackground: sidebar ? getComputedStyle(sidebar).backgroundColor : null,
    toggleAriaLabel: toggle?.getAttribute('aria-label') || null
  };
})()`;

export const CLICK_THEME_TOGGLE_EXPRESSION = String.raw`(() => {
  const toggle = document.querySelector('button.theme-toggle');
  if (!toggle) return { clicked: false, reason: 'toggle-not-found' };
  if (toggle.disabled) return { clicked: false, reason: 'disabled' };
  const before = toggle.getAttribute('aria-label') || '';
  toggle.click();
  return { clicked: true, before };
})()`;

export function waitThemeExpression(theme) {
  return String.raw`(async () => {
    const theme = ${JSON.stringify(theme)};
    if (document.documentElement.dataset.theme !== theme) return false;
    const snapshot = await window.workbench.getSnapshot();
    return snapshot.settings.theme === theme;
  })()`;
}

export const CHAT_UI_STATE_EXPRESSION = String.raw`(() => {
  const textOf = (node) => String(node?.textContent || '').replace(/\s+/g, ' ').trim();
  const rawTextOf = (node) => String(node?.textContent || '').trim();
  const preset = document.querySelector('select[aria-label="预设选择"]');
  const model = document.querySelector('select[aria-label="模型选择"]');
  const input = document.querySelector('textarea[aria-label="输入消息"]');
  const users = Array.from(document.querySelectorAll('.chat-message-user'));
  const assistants = Array.from(document.querySelectorAll('.chat-message-assistant'));
  const threadButtons = Array.from(document.querySelectorAll('.thread-item-button'));
  return {
    hash: window.location.hash,
    theme: document.documentElement.dataset.theme || null,
    heading: textOf(document.querySelector('#page-heading')),
    presetSelect: preset
      ? {
          disabled: Boolean(preset.disabled),
          value: preset.value,
          options: Array.from(preset.options).map((option) => ({
            value: option.value,
            label: textOf(option)
          }))
        }
      : null,
    modelSelect: model
      ? {
          disabled: Boolean(model.disabled),
          value: model.value,
          options: Array.from(model.options).map((option) => ({
            value: option.value,
            label: textOf(option)
          }))
        }
      : null,
    composer: {
      present: Boolean(document.querySelector('.chat-composer')),
      textareaDisabled: input ? Boolean(input.disabled) : null,
      textareaValue: input ? input.value : null,
      sendDisabled: (() => {
        const send = Array.from(document.querySelectorAll('button')).find(
          (button) => textOf(button) === '发送'
        );
        return send ? Boolean(send.disabled) : null;
      })()
    },
    threadItems: threadButtons.map((button) => textOf(button)),
    threadHeaderTitle: textOf(document.querySelector('.chat-thread-title')) || null,
    noThreadEmptyVisible: Boolean(document.querySelector('.chat-empty')),
    messagesEmptyVisible: Boolean(document.querySelector('.chat-messages-empty')),
    userMessages: users.map((el) => rawTextOf(el)),
    assistantMessages: assistants.map((el) => rawTextOf(el)),
    counts: { users: users.length, assistants: assistants.length }
  };
})()`;

export function workspacePresetReadyExpression(presetId) {
  return String.raw`(() => {
    const heading = document.querySelector('#page-heading');
    const preset = document.querySelector('select[aria-label="预设选择"]');
    const model = document.querySelector('select[aria-label="模型选择"]');
    const input = document.querySelector('textarea[aria-label="输入消息"]');
    return Boolean(
      heading &&
        preset &&
        model &&
        input &&
        !preset.disabled &&
        preset.value === ${JSON.stringify(presetId)}
    );
  })()`;
}

export function presetSelectValueExpression(presetId) {
  return String.raw`(() => {
    const preset = document.querySelector('select[aria-label="预设选择"]');
    return Boolean(
      preset && !preset.disabled && preset.value === ${JSON.stringify(presetId)} &&
        document.querySelector('select[aria-label="模型选择"]')
    );
  })()`;
}

export function presetReadyForInputExpression(presetId) {
  return String.raw`(() => {
    const preset = document.querySelector('select[aria-label="预设选择"]');
    const model = document.querySelector('select[aria-label="模型选择"]');
    const input = document.querySelector('textarea[aria-label="输入消息"]');
    return Boolean(
      preset && !preset.disabled && preset.value === ${JSON.stringify(presetId)} &&
        model && !model.disabled && input && !input.disabled
    );
  })()`;
}

export function assistantDoneExpression(markerText) {
  return String.raw`(() => {
    const list = Array.from(document.querySelectorAll('.chat-message-assistant'));
    if (list.length === 0) return false;
    const last = list[list.length - 1];
    const text = String(last.textContent || '');
    const streaming = Boolean(last.querySelector('[role="status"]')) || text.includes('正在生成');
    return (
      !streaming &&
      text.includes(${JSON.stringify(markerText)}) &&
      text.includes('本地模拟流式回答完成')
    );
  })()`;
}

export function chatCountsExpression(expectedUsers, expectedAssistants, presetId) {
  return String.raw`(() => {
    const users = document.querySelectorAll('.chat-message-user').length;
    const assistants = document.querySelectorAll('.chat-message-assistant').length;
    const preset = document.querySelector('select[aria-label="预设选择"]');
    return (
      users === ${Number(expectedUsers)} &&
      assistants === ${Number(expectedAssistants)} &&
      Boolean(preset && !preset.disabled && preset.value === ${JSON.stringify(presetId)})
    );
  })()`;
}

export const SCROLL_MAIN_TOP_EXPRESSION = String.raw`(() => {
  const main = document.querySelector('.app-main');
  if (main) main.scrollTop = 0;
  return true;
})()`;

export const SCROLL_CHAT_BOTTOM_EXPRESSION = String.raw`(() => {
  const messages = document.querySelector('.chat-messages');
  if (messages) messages.scrollTop = messages.scrollHeight;
  const main = document.querySelector('.app-main');
  if (main) main.scrollTop = 0;
  return true;
})()`;

export function setFileInputViaDataTransferExpression(fileName, content) {
  return String.raw`(() => {
    const input = document.querySelector('input[type="file"][aria-label="导入预设文件"]');
    if (!input) return { ok: false, reason: 'input-not-found' };
    const transfer = new DataTransfer();
    transfer.items.add(
      new File([${JSON.stringify(content)}], ${JSON.stringify(fileName)}, {
        type: 'application/json'
      })
    );
    input.files = transfer.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
    return { ok: true, fileCount: input.files ? input.files.length : 0 };
  })()`;
}
