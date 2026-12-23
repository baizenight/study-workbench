// drawing-verify 的浏览器注入表达式（从 scripts/verify-drawing-ui.mjs 机械抽取）。
import { WORKSPACE_HASH } from './fixture.mjs';

export const DRAWINGS_READY_EXPRESSION = `(() => {
  const mermaid = document.querySelector('[data-drawing-view="mermaid"] img.drawing-mermaid-image');
  const svg = document.querySelector('[data-drawing-view="svg"] img.drawing-svg-image');
  const fn = document.querySelector('[data-drawing-view="function"] svg');
  const geometry = document.querySelector('[data-drawing-view="geometry"] svg');
  const errors = document.querySelectorAll('.drawing-error');
  const loading = document.querySelectorAll('.drawing-loading');
  return Boolean(
    mermaid && mermaid.complete && mermaid.naturalWidth > 0 &&
    svg && svg.complete && svg.naturalWidth > 0 &&
    fn && fn.querySelector('path, polyline, line, circle') &&
    geometry && geometry.querySelector('path, polyline, line, circle, polygon') &&
    errors.length === 0 && loading.length === 0
  );
})()`;

export const PANEL_READY_EXPRESSION = `(() => {
  const dialog = document.querySelector('.artifact-dialog[role="dialog"]');
  if (!dialog) return false;
  const items = dialog.querySelectorAll('.artifact-list-item');
  return items.length >= 4;
})()`;

export const OPEN_WORKSPACE_EXPRESSION = `(() => {
  if (window.location.hash !== ${JSON.stringify(WORKSPACE_HASH)}) {
    window.location.hash = ${JSON.stringify(WORKSPACE_HASH)};
  }
  window.dispatchEvent(new HashChangeEvent('hashchange'));
  return window.location.hash;
})()`;

export const DESCRIBE_DRAWINGS_EXPRESSION = `(() => {
  const collect = (view) => {
    const node = document.querySelector('[data-drawing-view="' + view + '"]');
    if (!node) return null;
    const img = node.querySelector('img');
    const svg = node.querySelector('svg');
    const rect = node.getBoundingClientRect();
    return {
      present: true,
      width: Math.round(rect.width),
      height: Math.round(rect.height),
      dataUrl: Boolean(img && /^data:image\\/svg\\+xml/.test(img.getAttribute('src') || '')),
      imageComplete: Boolean(img && img.complete && img.naturalWidth > 0),
      imageNaturalWidth: img ? img.naturalWidth : 0,
      svgShapes: svg ? svg.querySelectorAll('path, polyline, line, circle, polygon, rect, text').length : 0
    };
  };
  const views = ['mermaid', 'svg', 'function', 'geometry'];
  return {
    views: views.map((view) => ({ kind: view, ...collect(view) })),
    saveButtons: [...document.querySelectorAll('button')].filter((button) =>
      (button.textContent || '').includes('保存为产物')
    ).length,
    drawingErrors: document.querySelectorAll('.drawing-error').length,
    loading: document.querySelectorAll('.drawing-loading').length,
    panelOpen: Boolean(document.querySelector('.artifact-dialog[role="dialog"]')),
    imageSources: [...document.images]
      .map((img) => img.getAttribute('src') || '')
      .filter((src) => src.length > 0 && !src.startsWith('data:'))
  };
})()`;

export const SAVE_BUTTON_COUNT_EXPRESSION =
  "[...document.querySelectorAll('button')].filter((b) => (b.textContent || '').includes('保存为产物')).length";

export function clickSaveButtonExpression(index) {
  return `(() => {
  const btn = [...document.querySelectorAll('button')].filter((b) =>
    (b.textContent || '').includes('保存为产物')
  )[${index}];
  if (!btn) return false;
  btn.click();
  return true;
})()`;
}

export const OPEN_ARTIFACT_PANEL_EXPRESSION = `(() => {
  const btn = [...document.querySelectorAll('button')].find((b) =>
    (b.getAttribute('aria-label') || '') === '查看产物文件' ||
    (b.textContent || '').trim() === '产物文件'
  );
  if (!btn) return false;
  btn.click();
  return true;
})()`;

export const SELECT_FUNCTION_ARTIFACT_EXPRESSION = `(() => {
  const btn = [...document.querySelectorAll('.artifact-list-item')].find((b) =>
    (b.getAttribute('aria-label') || '').includes('函数图')
  );
  if (!btn) return false;
  btn.click();
  return true;
})()`;

export const FUNCTION_PREVIEW_READY_EXPRESSION = `(() => {
  const node = document.querySelector('.artifact-preview-content [data-drawing-view="function"] svg');
  return Boolean(node && node.querySelector('path, polyline, line'));
})()`;

export const PANEL_DOM_EXPRESSION = `(() => {
  const dialog = document.querySelector('.artifact-dialog[role="dialog"]');
  return {
    open: Boolean(dialog),
    label: dialog?.getAttribute('aria-label') ?? null,
    items: [...dialog.querySelectorAll('.artifact-list-item')].map((item) =>
      item.getAttribute('aria-label')
    ),
    previewView: document.querySelector('.artifact-preview-content [data-drawing-view]')?.getAttribute('data-drawing-view') ?? null
  };
})()`;

export const PERFORMANCE_RESOURCES_EXPRESSION =
  "performance.getEntriesByType('resource').map((e) => e.name).filter((name) => /^(https?|wss?):/i.test(name))";

export const SCROLL_MESSAGES_TOP_EXPRESSION = `(() => {
  const el = document.querySelector('.chat-messages');
  if (el) el.scrollTop = 0;
  return true;
})()`;

export const TWO_FRAMES_EXPRESSION =
  'new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))';

export function readArtifactsExpression(workspaceId) {
  return `window.workbench.listArtifacts({ mode: 'exam', workspaceId: ${JSON.stringify(workspaceId)} })`;
}

export function artifactCountWaitExpression(index, workspaceId) {
  return `(async () => {
  const snap = await window.workbench.listArtifacts({
    mode: 'exam',
    workspaceId: ${JSON.stringify(workspaceId)}
  });
  return snap.artifacts.length >= ${index + 1};
})()`;
}

export function setThemeExpression(theme) {
  return `window.workbench.setTheme({ theme: ${JSON.stringify(theme)} })`;
}

export function themeDatasetExpression(theme) {
  return `document.documentElement.dataset.theme === ${JSON.stringify(theme)}`;
}
