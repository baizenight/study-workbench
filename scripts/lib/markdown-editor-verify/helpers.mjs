// Ticket 18 真机验证辅助：Markdown 编辑器页面探针、真实输入与证据写入。
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import {
  assert,
  errorMessage,
  evaluate,
  sleep
} from '../electron-harness.mjs';
import {
  clickFile,
  clickWorkspace,
  createMonitor,
  fileButtonExists,
  previewTextContains,
  waitCycle
} from '../right-sidebar-verify/helpers.mjs';
import { parseArgv, parsePositiveInteger } from '../verify-cli.mjs';

export function parseArgs(argv) {
  return parseArgv(argv, {
    defaults: {
      skipBuild: false,
      keepData: false,
      json: false,
      outDir: 'docs/ui/screenshots',
      width: 1512,
      height: 982,
      timeoutMs: 60000
    },
    booleanOptions: {
      '--skip-build': 'skipBuild',
      '--keep-data': 'keepData',
      '--json': 'json',
      '--help': 'help'
    },
    valueOptions: {
      '--out-dir': { key: 'outDir' },
      '--width': { key: 'width', parse: (value, flag) => parsePositiveInteger(value, flag) },
      '--height': { key: 'height', parse: (value, flag) => parsePositiveInteger(value, flag) },
      '--timeout': { key: 'timeoutMs', parse: (value, flag) => parsePositiveInteger(value, flag) }
    }
  });
}

export { clickFile, clickWorkspace, createMonitor, fileButtonExists, previewTextContains, waitCycle };

export async function evalPage(client, expression, timeoutMs = 8000) {
  return evaluate(client, expression, {
    awaitPromise: true,
    returnByValue: true,
    timeoutMs
  });
}

const jsString = (value) => JSON.stringify(String(value));

export async function clickSelector(client, selector) {
  return evalPage(
    client,
    `(() => {
      const el = document.querySelector(${jsString(selector)});
      if (!el) return false;
      if ('disabled' in el && el.disabled) return false;
      el.scrollIntoView({ block: 'center', inline: 'center' });
      el.click();
      return true;
    })()`
  );
}

export async function setInputValue(client, selector, value) {
  return evalPage(
    client,
    `(() => {
      const el = document.querySelector(${jsString(selector)});
      if (!el) return false;
      const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(proto, 'value').set;
      setter.call(el, ${jsString(value)});
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    })()`
  );
}

export async function waitForSelector(client, selector, description, timeoutMs, alive) {
  await waitCycle(
    client,
    `Boolean(document.querySelector(${jsString(selector)}))`,
    description,
    timeoutMs,
    alive
  );
}

export async function getEditorState(client) {
  return evalPage(
    client,
    `(() => {
      const panel = document.querySelector('.markdown-editor-panel');
      if (!panel) return null;
      const preview = panel.querySelector('.markdown-editor-preview');
      const content = panel.querySelector('.markdown-editor-surface .cm-content');
      const status = panel.querySelector('.markdown-editor-status');
      return {
        path: panel.getAttribute('data-editor-path'),
        phase: panel.getAttribute('data-editor-phase'),
        status: status ? String(status.textContent || '').trim() : '',
        editorText: content ? String(content.innerText || content.textContent || '') : '',
        previewText: preview ? String(preview.textContent || '') : '',
        katexCount: preview ? preview.querySelectorAll('.katex').length : 0,
        tableCount: preview ? preview.querySelectorAll('table').length : 0,
        headingTexts: preview
          ? [...preview.querySelectorAll('h1, h2, h3, h4')].map((el) => String(el.textContent || '').trim())
          : [],
        saveDisabled: Boolean(panel.querySelector('.markdown-editor-save')?.disabled)
      };
    })()`
  );
}

export async function waitForEditorOpen(client, { path: filePath, timeoutMs, alive }) {
  const expression = filePath
    ? `(() => { const panel = document.querySelector('.markdown-editor-panel'); return Boolean(panel && panel.getAttribute('data-editor-path') === ${jsString(filePath)} && panel.querySelector('.markdown-editor-surface .cm-content')); })()`
    : `Boolean(document.querySelector('.markdown-editor-panel .markdown-editor-surface .cm-content'))`;
  await waitCycle(client, expression, `Markdown 编辑器打开${filePath ? `（${filePath}）` : ''}`, timeoutMs, alive, 120);
  await sleep(200);
  return getEditorState(client);
}

export async function waitForEditorReady(client, { timeoutMs, alive }) {
  await waitCycle(
    client,
    `(() => { const panel = document.querySelector('.markdown-editor-panel'); return Boolean(panel && panel.getAttribute('data-editor-phase') === 'ready'); })()`,
    'Markdown 编辑器内容载入',
    timeoutMs,
    alive
  );
  await sleep(200);
  return getEditorState(client);
}

export async function openFileEditor(client, fileName, timeoutMs, alive) {
  await clickFile(client, timeoutMs, alive, fileName);
  await waitCycle(
    client,
    `Boolean(document.querySelector('#chat-right-panel .workspace-file-edit-button'))`,
    `右侧栏出现 ${fileName} 的编辑按钮`,
    timeoutMs,
    alive
  );
  const clicked = await clickSelector(client, '#chat-right-panel .workspace-file-edit-button');
  assert(clicked === true, `无法点击 ${fileName} 的编辑按钮`);
  return waitForEditorOpen(client, { timeoutMs, alive });
}

/**
 * 通过真实 CDP 键盘/文本输入驱动 CodeMirror（而非直接改 React 状态或磁盘）：
 * - 聚焦 .cm-content 后发送 Ctrl+A（替换全部）或 Ctrl+Home/Ctrl+End 定位光标；
 * - 发送 Input.insertText 触发 CodeMirror 的真实编辑输入路径。
 */
export async function insertIntoEditor(client, text, { replaceAll = false, position = 'start' } = {}) {
  const focused = await evalPage(
    client,
    `(() => { const el = document.querySelector('.markdown-editor-surface .cm-content'); if (!el) return false; el.focus(); return true; })()`
  );
  assert(focused === true, '无法聚焦 Markdown 编辑区');
  const dispatchKey = async (key, code, vk, modifiers) => {
    await client.send(
      'Input.dispatchKeyEvent',
      {
        type: 'rawKeyDown',
        key,
        code,
        windowsVirtualKeyCode: vk,
        nativeVirtualKeyCode: vk,
        modifiers
      },
      { timeoutMs: 5000 }
    );
    await client.send(
      'Input.dispatchKeyEvent',
      {
        type: 'keyUp',
        key,
        code,
        windowsVirtualKeyCode: vk,
        nativeVirtualKeyCode: vk,
        modifiers
      },
      { timeoutMs: 5000 }
    );
  };
  if (replaceAll) {
    await dispatchKey('a', 'KeyA', 65, 2);
  } else if (position === 'end') {
    await dispatchKey('End', 'End', 35, 2);
  } else {
    await dispatchKey('Home', 'Home', 36, 2);
  }
  await client.send('Input.insertText', { text }, { timeoutMs: 5000 });
  await sleep(200);
  return getEditorState(client);
}

export async function clickEditorSave(client) {
  const clicked = await clickSelector(client, '.markdown-editor-save');
  assert(clicked === true, '无法点击 Markdown 保存按钮');
}

export async function waitForSavedStatus(client, timeoutMs, alive) {
  await waitCycle(
    client,
    `(() => { const panel = document.querySelector('.markdown-editor-panel'); if (!panel) return false; const status = panel.querySelector('.markdown-editor-status'); return Boolean(status && String(status.textContent || '').includes('已保存到磁盘')); })()`,
    'Markdown 编辑器显示已保存到磁盘',
    timeoutMs,
    alive
  );
  await sleep(150);
}

export async function waitForEditorPreview(client, predicateText, timeoutMs, alive) {
  await waitCycle(
    client,
    `(() => {
      const preview = document.querySelector('.markdown-editor-preview');
      if (!preview) return false;
      const text = String(preview.textContent || '');
      return text.includes(${jsString(predicateText)}) && preview.querySelector('.katex') !== null && preview.querySelector('table') !== null;
    })()`,
    `编辑器渲染预览包含标题、表格与公式（${predicateText}）`,
    timeoutMs,
    alive
  );
}

export async function openCreateDialog(client) {
  const clicked = await clickSelector(client, '#chat-right-panel .workspace-files-new');
  assert(clicked === true, '无法点击新建 Markdown 按钮');
  await waitCycle(
    client,
    `Boolean(document.querySelector('.markdown-create-dialog'))`,
    '新建 Markdown 对话框出现',
    8000,
    undefined
  );
}

export async function fillCreateDialogAndSubmit(client, filePath) {
  const filled = await setInputValue(client, '.markdown-create-dialog input[aria-label="Markdown 文件路径"]', filePath);
  assert(filled === true, '无法填写新建 Markdown 路径');
  const clicked = await evalPage(
    client,
    `(() => {
      const dialog = document.querySelector('.markdown-create-dialog');
      if (!dialog) return false;
      const button = [...dialog.querySelectorAll('button')].find((item) => String(item.textContent || '').trim() === '创建并编辑');
      if (!button || button.disabled) return false;
      button.click();
      return true;
    })()`
  );
  assert(clicked === true, '无法提交新建 Markdown 对话框');
}

export async function getUnsavedDialog(client) {
  return evalPage(
    client,
    `(() => {
      const dialog = document.querySelector('.markdown-unsaved-dialog');
      if (!dialog) return null;
      return {
        text: String(dialog.textContent || ''),
        buttons: [...dialog.querySelectorAll('button')].map((button) => String(button.textContent || '').trim())
      };
    })()`
  );
}

export async function waitForUnsavedDialog(client, timeoutMs, alive) {
  await waitCycle(
    client,
    `Boolean(document.querySelector('.markdown-unsaved-dialog'))`,
    '未保存修改确认对话框出现',
    timeoutMs,
    alive
  );
  return getUnsavedDialog(client);
}

export async function clickUnsavedDialogButton(client, label) {
  const clicked = await evalPage(
    client,
    `(() => {
      const dialog = document.querySelector('.markdown-unsaved-dialog');
      if (!dialog) return false;
      const button = [...dialog.querySelectorAll('button')].find((item) => String(item.textContent || '').trim() === ${jsString(label)});
      if (!button || button.disabled) return false;
      button.click();
      return true;
    })()`
  );
  assert(clicked === true, `无法点击未保存对话框按钮：${label}`);
  await sleep(150);
}

export async function waitForEditorClosed(client, timeoutMs, alive) {
  await waitCycle(
    client,
    `document.querySelector('.markdown-editor-panel') === null`,
    'Markdown 编辑器关闭',
    timeoutMs,
    alive
  );
}

export async function callRejected(client, expression) {
  return evalPage(
    client,
    `(async () => {
      try {
        const value = await (${expression});
        return { rejected: false, value: value === undefined ? null : value };
      } catch (error) {
        const raw = error instanceof Error ? error.message : String(error);
        const marker = 'Error: ';
        const index = raw.lastIndexOf(marker);
        return { rejected: true, message: (index >= 0 ? raw.slice(index + marker.length) : raw).trim() };
      }
    })()`,
    10000
  );
}

/** 仅当全部检查通过时写入证据，避免失败运行覆盖上一次有效真机证据。 */
export async function writePassingEvidence(root, result, ok) {
  if (!ok) {
    result.evidencePath = null;
    result.evidenceWritten = false;
    return { ok: false, written: false };
  }
  const evidencePath = path.join(root, 'docs', 'ui', 'markdown-editor-evidence.json');
  try {
    await mkdir(path.dirname(evidencePath), { recursive: true });
    result.evidencePath = 'docs/ui/markdown-editor-evidence.json';
    result.evidenceWritten = true;
    await writeFile(evidencePath, `${JSON.stringify(result, null, 2)}\n`, 'utf8');
    return { ok: true, written: true };
  } catch (error) {
    result.evidencePath = null;
    result.evidenceWritten = false;
    result.errors.push({ stage: 'evidence', message: errorMessage(error) });
    result.ok = false;
    return { ok: false, written: false };
  }
}
