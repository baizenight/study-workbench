// 页面选择器与 DOM 检查表达式集中处：其余模块不得内联 CSS 选择器。
export const SELECTORS = Object.freeze({
  root: '#root',
  appFatal: '.app-fatal',
  pageHeading: 'h1',
  libraryWorkbench: '.library-workbench',
  libraryLoadError: '.library-load-error',
  libraryEntry: '.library-list .library-entry',
  libraryEntryTitle: '.library-entry-title',
  libraryTypeBadge: '.library-type-badge',
  libraryDetailPane: '.library-detail-pane',
  libraryTabpanel: '#library-tabpanel',
  libraryDetailMeta: '.library-detail-meta',
  digestView: '.library-digest-view',
  digestRendered: '.library-digest-rendered',
  digestContent: 'h1, h2, h3, h4, h5, h6, table',
  headings: 'h1,h2,h3,h4,h5,h6',
  tables: 'table',
  tableCells: 'th,td',
  tableRows: 'tr',
  math:
    '.katex, .katex-display, math, mjx-container, [data-formula], [data-math], [class*="formula" i], [class*="math" i]',
  images: 'img',
  figures: 'figure, [role="img"], [data-image], [class*="image" i], [class*="figure" i]',
  buttons: 'button',
  editable: 'textarea, input, select, [contenteditable]',
  contentEditable: '[contenteditable]',
  scripts: 'script',
  forbiddenElements: 'iframe, object, embed',
  allElements: '*',
  copyStatus: '[role="status"], .library-copy-status'
});

export const COPY_BUTTON_TEXT = '复制 Markdown 原文';
export const COPY_STATUS_TEXT = '已复制';
export const RETRY_BUTTON_TEXT = '重新消化';

function json(value) {
  return JSON.stringify(value);
}

export function buildSelectEntryExpression(entry, typeLabel) {
  return `(() => {
    const S = ${json(SELECTORS)};
    const buttons = Array.from(document.querySelectorAll(S.libraryEntry));
    const expectedTitle = ${json(entry.title)};
    const expectedType = ${json(typeLabel)};
    const match = buttons.find((button) => {
      const title = String(button.querySelector(S.libraryEntryTitle)?.textContent || '').trim();
      const badge = String(button.querySelector(S.libraryTypeBadge)?.textContent || '').trim();
      return title === expectedTitle && badge === expectedType;
    });
    if (!match) {
      return {
        ok: false,
        error: '未找到匹配的资料条目按钮',
        candidates: buttons.map((button) => {
          const title = String(button.querySelector(S.libraryEntryTitle)?.textContent || '').trim();
          const badge = String(button.querySelector(S.libraryTypeBadge)?.textContent || '').trim();
          return title + ':' + badge;
        })
      };
    }
    match.scrollIntoView({ block: 'nearest' });
    match.click();
    return { ok: true, title: expectedTitle, type: expectedType };
  })()`;
}

export function buildDetailMetaExpression(fileName) {
  return `(() => {
    const S = ${json(SELECTORS)};
    const pane = document.querySelector(S.libraryDetailPane);
    if (!pane) return false;
    const meta = String(pane.querySelector(S.libraryDetailMeta)?.textContent || '').trim();
    return meta.startsWith(${json(fileName)});
  })()`;
}

export function buildDigestReadyExpression() {
  return `(() => {
    const S = ${json(SELECTORS)};
    const panel = document.querySelector(S.libraryTabpanel);
    if (!panel) return false;
    const text = String(panel.innerText || panel.textContent || '').trim();
    if (!text) return false;
    if (/正在载入消化产物|正在消化中|消化产物尚未生成/.test(text)) return false;
    return Boolean(panel.querySelector(S.digestView) || panel.querySelector(S.digestContent));
  })()`;
}

export function buildLibraryPageReadyExpression(entryCount) {
  return `(() => {
    const S = ${json(SELECTORS)};
    const workbench = document.querySelector(S.libraryWorkbench);
    if (!workbench) return false;
    if (workbench.querySelector(S.libraryLoadError)) return false;
    return document.querySelectorAll(S.libraryEntry).length >= ${Number(entryCount)};
  })()`;
}

export function buildCopyClickExpression() {
  return `(() => {
    const S = ${json(SELECTORS)};
    const pane = document.querySelector(S.libraryDetailPane);
    if (!pane) return { ok: false, error: '缺少资料详情区' };
    const button = Array.from(pane.querySelectorAll(S.buttons)).find((item) =>
      String(item.textContent || '').includes(${json(COPY_BUTTON_TEXT)})
    );
    if (!button) return { ok: false, error: '未找到“' + ${json(COPY_BUTTON_TEXT)} + '”按钮' };
    if (button.disabled) return { ok: false, error: '复制按钮处于禁用状态' };
    button.click();
    return { ok: true, text: String(button.textContent || '').trim() };
  })()`;
}

export function buildCopyStatusExpression() {
  return `(() => {
    const S = ${json(SELECTORS)};
    const pane = document.querySelector(S.libraryDetailPane);
    if (!pane) return false;
    const text = String(pane.innerText || pane.textContent || '');
    const statusText = Array.from(pane.querySelectorAll(S.copyStatus))
      .map((el) => String(el.textContent || '').trim())
      .join(' ');
    return text.includes(${json(COPY_STATUS_TEXT)}) || statusText.includes(${json(COPY_STATUS_TEXT)});
  })()`;
}

export function buildFailedDetailReadyExpression(fileName) {
  return `(() => {
    const S = ${json(SELECTORS)};
    const pane = document.querySelector(S.libraryDetailPane);
    if (!pane) return false;
    const meta = String(pane.querySelector(S.libraryDetailMeta)?.textContent || '').trim();
    if (!meta.startsWith(${json(fileName)})) return false;
    const text = String(pane.innerText || pane.textContent || '');
    return /消化失败|失败/.test(text) && !/正在消化中|正在载入/.test(text);
  })()`;
}

export function buildScrollTopExpression() {
  return `(() => {
    const S = ${json(SELECTORS)};
    const pane = document.querySelector(S.libraryDetailPane);
    if (pane) pane.scrollTop = 0;
    window.scrollTo(0, 0);
    return true;
  })()`;
}

export function buildInspectDetailExpression() {
  return `(() => {
  const S = ${json(SELECTORS)};
  const pane = document.querySelector(S.libraryDetailPane);
  if (!pane) return { ok: false, error: '缺少 ' + S.libraryDetailPane };
  const panel = document.querySelector(S.libraryTabpanel) || pane;
  const renderedRoot = panel.querySelector(S.digestRendered) || panel;
  const visibleText = String(renderedRoot.innerText || renderedRoot.textContent || '').trim();
  const collect = (selector, mapper) => Array.from(renderedRoot.querySelectorAll(selector)).map(mapper);
  const headingEls = collect(S.headings, (el) => ({
    tag: el.tagName.toLowerCase(),
    text: String(el.textContent || '').trim()
  }));
  const tables = collect(S.tables, (table) => ({
    rows: table.rows ? table.rows.length : table.querySelectorAll(S.tableRows).length,
    cells: Array.from(table.querySelectorAll(S.tableCells)).map((cell) => String(cell.textContent || '').trim()).slice(0, 60)
  }));
  const mathEls = collect(S.math, (el) => ({
    tag: el.tagName.toLowerCase(),
    className: typeof el.className === 'string' ? el.className : '',
    text: String(el.textContent || '').trim().slice(0, 160),
    label: String(el.getAttribute('aria-label') || '').trim().slice(0, 200)
  }));
  const images = collect(S.images, (img) => ({
    alt: img.getAttribute('alt') || '',
    src: img.getAttribute('src') || '',
    complete: img.complete,
    naturalWidth: img.naturalWidth,
    naturalHeight: img.naturalHeight
  }));
  const figures = collect(S.figures, (el) => ({
    tag: el.tagName.toLowerCase(),
    className: typeof el.className === 'string' ? el.className : '',
    text: String(el.textContent || el.getAttribute('alt') || el.getAttribute('aria-label') || '').trim().slice(0, 160)
  }));
  const buttons = Array.from(pane.querySelectorAll(S.buttons)).map((button) => ({
    text: String(button.textContent || '').trim(),
    disabled: Boolean(button.disabled)
  }));
  const editable = Array.from(pane.querySelectorAll(S.editable))
    .filter((el) => {
      if (el.tagName.toLowerCase() === 'input' && (el.getAttribute('type') || '').toLowerCase() === 'file') return false;
      if (el.hasAttribute('contenteditable') && el.getAttribute('contenteditable') === 'false') return false;
      return panel.contains(el);
    })
    .map((el) => ({
      tag: el.tagName.toLowerCase(),
      type: el.getAttribute('type') || '',
      contenteditable: el.getAttribute('contenteditable'),
      label: el.getAttribute('aria-label') || ''
    }));
  const contentEditableNodes = Array.from(panel.querySelectorAll(S.contentEditable))
    .filter((el) => el.getAttribute('contenteditable') !== 'false')
    .map((el) => ({ tag: el.tagName.toLowerCase(), value: el.getAttribute('contenteditable') }));
  const scriptNodes = Array.from(panel.querySelectorAll(S.scripts)).map((el) => String(el.textContent || '').slice(0, 120));
  const riskyAttrs = [];
  for (const el of Array.from(panel.querySelectorAll(S.allElements))) {
    for (const attr of Array.from(el.attributes || [])) {
      const name = attr.name.toLowerCase();
      const value = String(attr.value || '');
      if (name.startsWith('on')) {
        riskyAttrs.push({ tag: el.tagName.toLowerCase(), name, value: value.slice(0, 120) });
      } else if ((name === 'href' || name === 'src' || name === 'xlink:href') && /^\\s*(javascript:|https?:\\/\\/example\\.invalid)/i.test(value)) {
        riskyAttrs.push({ tag: el.tagName.toLowerCase(), name, value: value.slice(0, 120) });
      }
    }
  }
  const forbiddenElements = Array.from(panel.querySelectorAll(S.forbiddenElements)).map((el) => ({
    tag: el.tagName.toLowerCase(),
    src: el.getAttribute('src') || ''
  }));
  const copyButton = buttons.find((button) => button.text.includes(${json(COPY_BUTTON_TEXT)})) || null;
  const tabText = String(panel.textContent || '');
  return {
    ok: true,
    text: visibleText.slice(0, 30000),
    headings: headingEls,
    tables,
    mathEls,
    images,
    figures,
    buttons,
    copyButton,
    editable,
    contentEditableNodes,
    scriptNodes,
    riskyAttrs,
    forbiddenElements,
    hasDigestView: Boolean(panel.querySelector(S.digestView) || panel.querySelector(S.digestRendered)),
    hasCopyStatus: visibleText.includes(${json(COPY_STATUS_TEXT)}),
    copyStatusTexts: Array.from(pane.querySelectorAll(S.copyStatus)).map((el) => String(el.textContent || '').trim()),
    tabTextLength: tabText.length
  };
})()`;
}
