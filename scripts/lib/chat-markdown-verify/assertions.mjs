// Ticket 03b 对话 Markdown 验收：暗/亮主题校验中的纯断言函数。
// 仅读取 report 并调用 assert，无副作用、不依赖 runner/client/文件系统。

import { assert } from '../electron-harness.mjs';
import { FIXTURE_THREAD_TITLE } from './fixture.mjs';

/**
 * 原「主题、标题、Markdown 结构与 2 个 KaTeX 公式排版 DOM」断言。
 * 注意：fallbackCount === 0 由 assertNoRawMathFallback 单独负责（去重）。
 */
export function assertThemeMarkdown(report, theme) {
  const m = report.markdown;
  assert(
    report.datasetTheme === theme,
    `dataset.theme 应为 ${theme}，实际 ${report.datasetTheme}`
  );
  assert(
    m.heading === '牛顿第二定律',
    `Markdown 标题应为「牛顿第二定律」，实际「${m.heading}」`
  );
  assert(
    m.headingCount === 1 && m.headingTag === 'h2',
    `Markdown 应只有 1 个 h2 标题，实际 count=${m.headingCount}, tag=${m.headingTag}`
  );
  assert(
    m.threadTitle === FIXTURE_THREAD_TITLE,
    `线程标题应为「${FIXTURE_THREAD_TITLE}」，实际「${m.threadTitle}」`
  );
  assert(m.h1Text.length > 0, '页面 h1 标题为空');
  assert(
    m.counts.ul === 1 &&
      m.counts.ol === 1 &&
      m.counts.table === 1 &&
      m.counts.pre === 1 &&
      m.counts.code === 1 &&
      m.counts.blockquote === 1,
    `Markdown 结构数量不符：${JSON.stringify(m.counts)}`
  );
  assert(
    m.preLanguages.length === 1 && m.preLanguages[0].includes('language-ts'),
    `代码块语言应为 ts，实际 ${JSON.stringify(m.preLanguages)}`
  );
  assert(
    m.math.length === 2 && m.roleMathCount === 2,
    `应渲染 2 个 [role="math"]，实际 math=${m.math.length}, roleMath=${m.roleMathCount}`
  );
  assert(m.totalKatex === 2, `应渲染 2 个 .katex，实际 ${m.totalKatex}`);
  assert(
    m.katexDisplayCount === 1,
    `应渲染 1 个 .katex-display，实际 ${m.katexDisplayCount}`
  );
  const inline = m.math.find((item) => item.kind === 'inline');
  const block = m.math.find((item) => item.kind === 'block');
  assert(inline, '缺少行内公式');
  assert(block, '缺少块级公式');
  assert(
    inline.className.includes('library-md-math-inline'),
    `行内公式容器 class 异常：${inline.className}`
  );
  assert(
    inline.hasKatex &&
      inline.hasKatexHtml &&
      !inline.hasKatexDisplay &&
      inline.katexCount === 1,
    `行内公式 KaTeX 排版结构异常：${JSON.stringify(inline)}`
  );
  assert(
    inline.ariaLabel.includes('F = ma'),
    `行内公式 aria-label 未包含源公式：${inline.ariaLabel}`
  );
  assert(inline.katexText.trim().length > 0, '行内公式 .katex 文本为空');
  assert(
    block.className.includes('library-md-math-block'),
    `块级公式容器 class 异常：${block.className}`
  );
  assert(
    block.hasKatex &&
      block.hasKatexHtml &&
      block.hasKatexDisplay &&
      block.katexCount === 1,
    `块级公式 KaTeX 排版结构异常：${JSON.stringify(block)}`
  );
  assert(
    block.ariaLabel.includes('\\frac'),
    `块级公式 aria-label 未包含源公式：${block.ariaLabel}`
  );
  assert(block.katexText.trim().length > 0, '块级公式 .katex 文本为空');
}

/** 原「安全与样式边界（无危险节点、仅 KaTeX 内联样式）」断言。 */
export function assertSafetyBoundaries(report) {
  const m = report.markdown;
  assert(
    m.dangerousCount === 0,
    `助手消息中出现危险节点：${JSON.stringify(m.dangerousTags)}`
  );
  assert(
    m.nonKatexStyledCount === 0,
    `存在 ${m.nonKatexStyledCount} 个 KaTeX 之外的内联样式元素`
  );
  assert(m.unsafeStyleCount === 0, `存在 ${m.unsafeStyleCount} 个不安全样式值`);
  assert(m.onlyKatexInlineStyles === true, '仅允许 KaTeX 内部使用内联样式');
}

/** 原「文本无原始 $ / 裸 LaTeX 残留与降级回退」断言（fallbackCount === 0 唯一归属）。 */
export function assertNoRawMathFallback(report) {
  const m = report.markdown;
  assert(m.hasDollarText === false, '助手消息文本仍包含原始 $ 分隔符');
  assert(
    m.rawLatexVisible === false,
    '助手消息文本仍包含裸 LaTeX 命令（\\frac/\\int/\\href）'
  );
  assert(m.fallbackCount === 0, `公式降级回退数量应为 0，实际 ${m.fallbackCount}`);
}

/** 原「2 个公式矩形非零且完整位于消息区与视口内」断言。 */
export function assertFormulaGeometry(report) {
  const m = report.markdown;
  assert(m.math.length === 2, `公式数量不足：${m.math.length}`);
  for (const item of m.math) {
    assert(
      item.rect && item.rect.width > 0 && item.rect.height > 0,
      `公式 #${item.index} 矩形尺寸非法：${JSON.stringify(item.rect)}`
    );
    assert(
      item.katexRect && item.katexRect.width > 0 && item.katexRect.height > 0,
      `公式 #${item.index} .katex 矩形尺寸非法：${JSON.stringify(item.katexRect)}`
    );
    assert(
      item.fullyInViewport === true,
      `公式 #${item.index} 未完整位于视口内：${JSON.stringify(item.rect)} / viewport=${JSON.stringify(report.viewport)}`
    );
    assert(
      item.fullyInMessages === true,
      `公式 #${item.index} 未完整位于 .chat-messages 裁剪区内：rect=${JSON.stringify(item.rect)} / messages=${JSON.stringify(report.scroll.messagesRect ?? report.layout.rects.messages)}`
    );
    assert(
      item.katexInsideWrapper === true,
      `公式 #${item.index} .katex 超出 role=math 容器：katex=${JSON.stringify(item.katexRect)} / wrapper=${JSON.stringify(item.rect)}`
    );
    assert(
      item.wrapperOverflowX === false &&
        item.wrapperScrollWidth <= item.wrapperClientWidth + 1,
      `公式 #${item.index} 容器出现横向溢出：${item.wrapperScrollWidth} > ${item.wrapperClientWidth}`
    );
  }
}

/** 原「KaTeX 字体加载完成（document.fonts.status=loaded，KaTeX_Main loaded）」断言。 */
export function assertFonts(report) {
  const f = report.fonts;
  assert(
    f.status === 'loaded' && f.ready === true,
    `document.fonts.status 应为 loaded，实际 ${f.status}`
  );
  assert(f.checkMain === true, 'document.fonts.check("16px KaTeX_Main") 应为 true');
  assert(
    f.katexLoadedFamilies.includes('KaTeX_Main'),
    `KaTeX_Main 字体未加载：${JSON.stringify(f.katexLoadedFamilies)}`
  );
  assert(
    f.katexLoadedCount >= 1,
    `未加载任何 KaTeX 字体：${JSON.stringify(f.katexFaces)}`
  );
}

/** 原「布局与溢出检查（右侧栏/输入区/消息区/页面滚动）」断言。 */
export function assertLayout(report) {
  const l = report.layout;
  const vp = report.viewport;
  assert(l.rightPanelVisible === true, '右侧栏应默认可见');
  assert(
    l.toggleExpanded === 'true',
    `右侧栏切换按钮 aria-expanded 应为 true，实际 ${l.toggleExpanded}`
  );
  assert(
    l.sidebarThreads.some((title) => title.includes(FIXTURE_THREAD_TITLE)),
    `侧边栏线程列表未包含夹具线程：${JSON.stringify(l.sidebarThreads)}`
  );
  const requiredRects = ['composer', 'send', 'toggle', 'rightPanel', 'messages'];
  for (const name of requiredRects) {
    const r = l.rects[name];
    assert(
      r && r.width > 0 && r.height > 0,
      `${name} 矩形缺失或尺寸为 0：${JSON.stringify(r)}`
    );
    assert(
      r.left >= -0.5 &&
        r.top >= -0.5 &&
        r.right <= vp.innerWidth + 0.5 &&
        r.bottom <= vp.innerHeight + 0.5,
      `${name} 超出视口：${JSON.stringify(r)} / ${vp.innerWidth}x${vp.innerHeight}`
    );
  }
  const assistantRect = l.rects.assistant;
  assert(
    assistantRect && assistantRect.width > 0 && assistantRect.height > 0,
    `assistant 矩形缺失或尺寸为 0：${JSON.stringify(assistantRect)}`
  );
  assert(
    l.overflowX === false && l.overflowY === false,
    `页面出现滚动溢出：overflowX=${l.overflowX}, overflowY=${l.overflowY}, body=${JSON.stringify(l.bodyScroll)}, doc=${JSON.stringify(l.docScroll)}`
  );
  assert(
    l.composerOverflowX === false,
    `输入区横向溢出：${l.composerScrollWidth} > ${l.composerClientWidth}`
  );
  assert(
    l.rightPanelOverflowX === false,
    `右侧栏横向溢出：${l.rightPanelScrollWidth} > ${l.rightPanelClientWidth}`
  );
  assert(
    l.messagesOverflowX === false,
    `消息区横向溢出：${report.scroll.scrollWidth} > ${report.scroll.clientWidth}`
  );
}
