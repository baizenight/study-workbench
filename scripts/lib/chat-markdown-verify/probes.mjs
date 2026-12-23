// Chat Markdown 真机验收的浏览器注入表达式。
// 从 scripts/verify-chat-markdown-ui.mjs 机械抽取，表达式文本与原始语义保持一致。

export const FIXTURE_READY_EXPRESSION = String.raw`(() => {
  const assistant = document.querySelector('.chat-message-assistant');
  if (!assistant) return false;
  const text = assistant.textContent || '';
  const roleMath = assistant.querySelectorAll('[role="math"]');
  const katex = assistant.querySelectorAll('.katex');
  const display = assistant.querySelectorAll('.katex-display');
  return (
    text.includes('牛顿第二定律') &&
    roleMath.length === 2 &&
    katex.length === 2 &&
    display.length === 1 &&
    !text.includes('$')
  );
})()`;

export const SCROLL_MEASURE_EXPRESSION = String.raw`(() => {
  const messages = document.querySelector('.chat-messages');
  const assistant = document.querySelector('.chat-message-assistant');
  if (!messages || !assistant) return null;
  const round = (value) => Math.round(value * 100) / 100;
  const mr = messages.getBoundingClientRect();
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const math = Array.from(assistant.querySelectorAll('[role="math"]')).map((el) => {
    const r = el.getBoundingClientRect();
    return {
      top: round(r.top),
      bottom: round(r.bottom),
      left: round(r.left),
      right: round(r.right),
      width: round(r.width),
      height: round(r.height)
    };
  });
  const messagesRect = {
    top: round(mr.top),
    bottom: round(mr.bottom),
    left: round(mr.left),
    right: round(mr.right),
    width: round(mr.width),
    height: round(mr.height)
  };
  const fits = math.length === 2 && math.every((r) =>
    r.width > 0 &&
    r.height > 0 &&
    r.top >= messagesRect.top - 0.5 &&
    r.bottom <= messagesRect.bottom + 0.5 &&
    r.left >= messagesRect.left - 0.5 &&
    r.right <= messagesRect.right + 0.5 &&
    r.top >= -0.5 &&
    r.bottom <= vh + 0.5 &&
    r.left >= -0.5 &&
    r.right <= vw + 0.5
  );
  return {
    scrollTop: round(messages.scrollTop),
    scrollHeight: messages.scrollHeight,
    clientHeight: messages.clientHeight,
    scrollWidth: messages.scrollWidth,
    clientWidth: messages.clientWidth,
    maxScrollTop: Math.max(0, messages.scrollHeight - messages.clientHeight),
    messagesRect,
    math,
    fits,
    viewport: { innerWidth: vw, innerHeight: vh }
  };
})()`;

// COLLECT_EXPRESSION 片段：helpers 与元素/视口基础。
const COLLECT_HELPERS_FRAGMENT = String.raw`(() => {
  const q = (selector, root) => (root || document).querySelector(selector);
  const qa = (selector, root) => Array.from((root || document).querySelectorAll(selector));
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
  const inlineOverflowX = (el) => Boolean(el && el.scrollWidth > el.clientWidth + 1);
  const viewport = {
    innerWidth: window.innerWidth,
    innerHeight: window.innerHeight,
    devicePixelRatio: Math.round(window.devicePixelRatio * 100) / 100
  };
  const assistant = q('.chat-message-assistant');
  const messagesEl = q('.chat-messages');
  const messagesRect = rectOf(messagesEl);
  const assistantText = assistant ? String(assistant.textContent || '') : '';
  const mathEls = assistant ? qa('[role="math"]', assistant) : [];
  const inViewport = (r) => Boolean(
    r &&
    r.width > 0 &&
    r.height > 0 &&
    r.top >= -0.5 &&
    r.bottom <= viewport.innerHeight + 0.5 &&
    r.left >= -0.5 &&
    r.right <= viewport.innerWidth + 0.5
  );
  const inMessages = (r) => Boolean(
    r &&
    messagesRect &&
    r.top >= messagesRect.top - 0.5 &&
    r.bottom <= messagesRect.bottom + 0.5 &&
    r.left >= messagesRect.left - 0.5 &&
    r.right <= messagesRect.right + 0.5
  );`;

// COLLECT_EXPRESSION 片段：逐个数学节点采集 KaTeX、布局与可见性度量。
const COLLECT_MATH_FRAGMENT = String.raw`  const math = mathEls.map((el, index) => {
    const r = el.getBoundingClientRect();
    const rect = {
      x: round(r.x),
      y: round(r.y),
      top: round(r.top),
      left: round(r.left),
      width: round(r.width),
      height: round(r.height),
      right: round(r.right),
      bottom: round(r.bottom)
    };
    const katexEls = qa('.katex', el);
    const katexEl = katexEls[0] || null;
    const katexRectRaw = katexEl ? katexEl.getBoundingClientRect() : null;
    const katexRect = katexRectRaw
      ? {
          x: round(katexRectRaw.x),
          y: round(katexRectRaw.y),
          top: round(katexRectRaw.top),
          left: round(katexRectRaw.left),
          width: round(katexRectRaw.width),
          height: round(katexRectRaw.height),
          right: round(katexRectRaw.right),
          bottom: round(katexRectRaw.bottom)
        }
      : null;
    const katexDisplayEl = q('.katex-display', el);
    const isBlock = el.classList.contains('library-md-math-block');
    const isInline = el.classList.contains('library-md-math-inline');
    const kind = isBlock ? 'block' : isInline ? 'inline' : katexDisplayEl ? 'block' : 'inline';
    const katexInsideWrapper = Boolean(
      katexRectRaw &&
      katexRectRaw.left >= r.left - 1 &&
      katexRectRaw.right <= r.right + 1 &&
      katexRectRaw.top >= r.top - 1 &&
      katexRectRaw.bottom <= r.bottom + 1
    );
    return {
      index,
      kind,
      className: typeof el.className === 'string' ? el.className : '',
      ariaLabel: el.getAttribute('aria-label') || '',
      hasKatex: katexEls.length > 0,
      katexCount: katexEls.length,
      hasKatexHtml: Boolean(katexEl && q('.katex-html', katexEl)),
      hasKatexDisplay: Boolean(katexDisplayEl),
      katexText: katexEl ? String(katexEl.textContent || '') : '',
      wrapperText: String(el.textContent || ''),
      wrapperScrollWidth: el.scrollWidth,
      wrapperClientWidth: el.clientWidth,
      wrapperOverflowX: el.scrollWidth > el.clientWidth + 1,
      rect,
      katexRect,
      katexInsideWrapper,
      fullyInMessages: inMessages(rect),
      fullyInViewport: inViewport(rect)
    };
  });`;

// COLLECT_EXPRESSION 片段：安全过滤、标题与原始 LaTeX 残留检测。
const COLLECT_SAFETY_HEADINGS_FRAGMENT = String.raw`  const dangerousSelector = 'script, img, iframe, svg, object, embed, a, link, style, [onerror], [onload], [onclick], [src], [href]';
  const dangerousEls = assistant ? qa(dangerousSelector, assistant) : [];
  const styledEls = assistant ? qa('[style]', assistant) : [];
  const nonKatexStyled = styledEls.filter((el) => !el.closest('.katex'));
  const unsafeStylePattern = /url\s*\(|expression\s*\(|javascript:|@import/i;
  const unsafeStyleEls = styledEls.filter((el) => unsafeStylePattern.test(String(el.getAttribute('style') || '')));
  const headings = assistant
    ? qa('h1,h2,h3,h4,h5,h6', assistant).map((el) => ({
        tag: el.tagName.toLowerCase(),
        text: String(el.textContent || '').trim()
      }))
    : [];
  const firstHeading = headings.length > 0 ? headings[0] : null;
  const pageHeadingEl = q('.chat-page-title') || q('#page-heading');
  const threadTitleEl = q('.chat-thread-title');
  const rawLatexPattern = /\\frac|\\int|\\href/;
  const hasDollarText = assistantText.includes('$');
  const rawLatexVisible = rawLatexPattern.test(assistantText) || hasDollarText;
  const totalKatexEls = assistant ? qa('.katex', assistant) : [];
  const fallbackEls = assistant ? qa('.library-md-math-fallback', assistant) : [];`;

// COLLECT_EXPRESSION 片段：KaTeX 字体加载状态。
const COLLECT_FONTS_FRAGMENT = String.raw`  const katexFaces = Array.from(document.fonts)
    .filter((face) => String(face.family || '').includes('KaTeX'))
    .map((face) => ({
      family: String(face.family || '').replace(/^["']|["']$/g, ''),
      status: face.status,
      weight: face.weight,
      style: face.style
    }));
  const loadedKatexFaces = katexFaces.filter((face) => face.status === 'loaded');
  const fonts = {
    status: document.fonts.status,
    ready: document.fonts.status === 'loaded',
    checkMain: document.fonts.check('16px KaTeX_Main'),
    checkSize1: document.fonts.check('16px KaTeX_Size1'),
    katexFaceCount: katexFaces.length,
    katexLoadedCount: loadedKatexFaces.length,
    katexLoadedFamilies: Array.from(new Set(loadedKatexFaces.map((face) => face.family))).sort(),
    katexFaces
  };`;

// COLLECT_EXPRESSION 片段：滚动容器、侧栏、工具按钮基础数据。
const COLLECT_SCROLL_BASE_FRAGMENT = String.raw`  const body = document.body;
  const docEl = document.documentElement;
  const bodyScroll = {
    scrollWidth: body ? body.scrollWidth : 0,
    clientWidth: body ? body.clientWidth : 0,
    scrollHeight: body ? body.scrollHeight : 0,
    clientHeight: body ? body.clientHeight : 0
  };
  const docScroll = {
    scrollWidth: docEl ? docEl.scrollWidth : 0,
    clientWidth: docEl ? docEl.clientWidth : 0,
    scrollHeight: docEl ? docEl.scrollHeight : 0,
    clientHeight: docEl ? docEl.clientHeight : 0
  };
  const composerEl = q('.chat-composer');
  const rightPanelEl = q('#chat-right-panel') || q('.chat-right-panel');
  const toggleEl = q('.chat-right-panel-toggle');
  const sendEl = q('.chat-send-button');
  const messagesScroll = messagesEl
    ? {
        scrollTop: round(messagesEl.scrollTop),
        scrollHeight: messagesEl.scrollHeight,
        clientHeight: messagesEl.clientHeight,
        scrollWidth: messagesEl.scrollWidth,
        clientWidth: messagesEl.clientWidth,
        maxScrollTop: Math.max(0, messagesEl.scrollHeight - messagesEl.clientHeight)
      }
    : null;
  const sidebarThreads = qa('.thread-list .thread-new-button, .thread-list .thread-item-title').map((el) =>
    String(el.textContent || '').trim()
  );
  const sidebarThreadTitles = qa('.thread-item-title').map((el) => String(el.textContent || '').trim());
  const toolButtons = qa('.chat-composer-toolbar button').map((el) => ({
    label: el.getAttribute('aria-label') || '',
    disabled: Boolean(el.disabled),
    text: String(el.textContent || '').trim()
  }));`;

// COLLECT_EXPRESSION 片段：布局矩形与溢出度量。
const COLLECT_LAYOUT_FRAGMENT = String.raw`  const layout = {
    rects: {
      page: rectOf(q('.chat-page')),
      topbar: rectOf(q('.chat-page-topbar')),
      workspace: rectOf(q('.chat-workspace')),
      column: rectOf(q('.chat-column')),
      panel: rectOf(q('.chat-panel')),
      threadHeader: rectOf(q('.chat-thread-header')),
      messages: rectOf(messagesEl),
      assistant: rectOf(assistant),
      user: rectOf(q('.chat-message-user')),
      composer: rectOf(composerEl),
      composerRow: rectOf(q('.chat-composer-row')),
      input: rectOf(q('.chat-input')),
      send: rectOf(sendEl),
      toggle: rectOf(toggleEl),
      rightPanel: rectOf(rightPanelEl),
      sidebar: rectOf(q('.sidebar')),
      pageHeading: rectOf(pageHeadingEl),
      threadTitle: rectOf(threadTitleEl)
    },
    rightPanelVisible: Boolean(rightPanelEl && !rightPanelEl.hidden && rightPanelEl.getClientRects().length > 0),
    toggleExpanded: toggleEl ? toggleEl.getAttribute('aria-expanded') : null,
    toggleAriaLabel: toggleEl ? toggleEl.getAttribute('aria-label') : null,
    toolButtons,
    sidebarThreads,
    sidebarThreadTitles,
    bodyScroll,
    docScroll,
    overflowX:
      bodyScroll.scrollWidth > window.innerWidth + 1 ||
      docScroll.scrollWidth > window.innerWidth + 1 ||
      bodyScroll.scrollWidth > bodyScroll.clientWidth + 1,
    overflowY:
      bodyScroll.scrollHeight > window.innerHeight + 1 ||
      docScroll.scrollHeight > window.innerHeight + 1 ||
      bodyScroll.scrollHeight > bodyScroll.clientHeight + 1,
    composerOverflowX: inlineOverflowX(composerEl),
    rightPanelOverflowX: inlineOverflowX(rightPanelEl),
    messagesOverflowX: inlineOverflowX(messagesEl),
    composerScrollWidth: composerEl ? composerEl.scrollWidth : null,
    composerClientWidth: composerEl ? composerEl.clientWidth : null,
    rightPanelScrollWidth: rightPanelEl ? rightPanelEl.scrollWidth : null,
    rightPanelClientWidth: rightPanelEl ? rightPanelEl.clientWidth : null
  };`;

// COLLECT_EXPRESSION 片段：Markdown 渲染与安全统计。
const COLLECT_MARKDOWN_FRAGMENT = String.raw`  const markdown = {
    h1Text: pageHeadingEl ? String(pageHeadingEl.textContent || '').trim() : '',
    threadTitle: threadTitleEl ? String(threadTitleEl.textContent || '').trim() : '',
    headingCount: headings.length,
    headings,
    heading: firstHeading ? firstHeading.text : '',
    headingTag: firstHeading ? firstHeading.tag : null,
    counts: {
      ul: assistant ? qa('ul', assistant).length : 0,
      ol: assistant ? qa('ol', assistant).length : 0,
      table: assistant ? qa('table', assistant).length : 0,
      pre: assistant ? qa('pre', assistant).length : 0,
      code: assistant ? qa('code', assistant).length : 0,
      blockquote: assistant ? qa('blockquote', assistant).length : 0,
      headings: headings.length
    },
    preLanguages: assistant ? qa('pre code', assistant).map((el) => String(el.className || '')) : [],
    math,
    mathCount: math.length,
    roleMathCount: mathEls.length,
    totalKatex: totalKatexEls.length,
    katexDisplayCount: assistant ? qa('.katex-display', assistant).length : 0,
    fallbackCount: fallbackEls.length,
    hasDollarText,
    rawLatexVisible,
    dangerousCount: dangerousEls.length,
    dangerousTags: dangerousEls.map((el) => el.tagName.toLowerCase()),
    styledElementCount: styledEls.length,
    katexStyledElementCount: styledEls.length - nonKatexStyled.length,
    nonKatexStyledCount: nonKatexStyled.length,
    unsafeStyleCount: unsafeStyleEls.length,
    onlyKatexInlineStyles: nonKatexStyled.length === 0
  };`;

// COLLECT_EXPRESSION 片段：最终返回值。
const COLLECT_RETURN_FRAGMENT = String.raw`  const performanceResources = performance.getEntriesByType('resource').map((entry) => String(entry.name));
  return {
    viewport,
    datasetTheme: docEl ? docEl.dataset.theme || null : null,
    hash: window.location.hash,
    markdown,
    layout,
    fonts,
    scroll: messagesScroll,
    performanceResources,
    assistantTextLength: assistantText.length
  };
})()`;

function joinExpressionFragments(...fragments) {
  return fragments.join('\n');
}

export const COLLECT_EXPRESSION = joinExpressionFragments(
  COLLECT_HELPERS_FRAGMENT,
  COLLECT_MATH_FRAGMENT,
  COLLECT_SAFETY_HEADINGS_FRAGMENT,
  COLLECT_FONTS_FRAGMENT,
  COLLECT_SCROLL_BASE_FRAGMENT,
  COLLECT_LAYOUT_FRAGMENT,
  COLLECT_MARKDOWN_FRAGMENT,
  COLLECT_RETURN_FRAGMENT
);
