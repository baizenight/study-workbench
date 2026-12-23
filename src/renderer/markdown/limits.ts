export const MARKDOWN_LIMITS = {
  maxInputChars: 400_000,
  maxLines: 10_000,
  maxNodes: 10_000,
  maxBlockDepth: 16,
  maxInlineDepth: 16,
  maxLinkDepth: 8,
  maxScanSteps: 4_000_000
} as const;

export const MARKDOWN_LIMIT_NOTICES = {
  inputTooLarge: (length: number): string =>
    `文档过长（${length} 字符，超过上限 ${MARKDOWN_LIMITS.maxInputChars} 字符），已跳过渲染，请复制 Markdown 原文查看。`,
  tooManyLines: (count: number): string =>
    `文档行数过多（${count} 行，超过上限 ${MARKDOWN_LIMITS.maxLines} 行），已跳过渲染，请复制 Markdown 原文查看。`,
  nodeBudget: '文档结构过于复杂，已截断渲染，请复制 Markdown 原文查看。',
  scanBudget: '文档标记过于复杂，已降级为纯文本渲染，请复制 Markdown 原文查看。',
  blockDepth: '块级嵌套层级超出安全上限，已降级显示，请复制 Markdown 原文查看。',
  inlineDepth: '行内嵌套层级超出安全上限，已降级为纯文本显示，请复制 Markdown 原文查看。',
  linkDepth: '链接嵌套层级超出安全上限，已降级为纯文本显示，请复制 Markdown 原文查看。'
} as const;

/** 单个公式与整篇文档的公式渲染预算（防止恶意/超大 LaTeX 拖垮界面）。 */
export const MATH_LIMITS = {
  maxFormulaChars: 2_000,
  maxFormulasPerDocument: 200,
  maxTotalFormulaChars: 20_000,
  maxMacroExpansions: 1_000,
  maxDelimiterSizeEm: 20
} as const;

export const MATH_LIMIT_NOTICES = {
  formulaTooLong: (length: number): string =>
    `公式过长（${length} 字符，超过上限 ${MATH_LIMITS.maxFormulaChars} 字符），已安全降级显示。`,
  formulaBudget: '公式数量或总长度超出安全预算，已安全降级显示。',
  renderFailed: '公式无法解析，已安全降级显示。'
} as const;

export interface ParseContext {
  nodeBudget: number;
  scanBudget: number;
  degraded: boolean;
  notices: string[];
  shownNotices: Set<string>;
  nodeLimitReached: boolean;
  scanLimitReached: boolean;
}

export function createParseContext(inputLength: number): ParseContext {
  const scanBudget = Math.min(
    MARKDOWN_LIMITS.maxScanSteps,
    Math.max(100_000, inputLength * 16)
  );
  return {
    nodeBudget: MARKDOWN_LIMITS.maxNodes,
    scanBudget,
    degraded: false,
    notices: [],
    shownNotices: new Set<string>(),
    nodeLimitReached: false,
    scanLimitReached: false
  };
}

export function recordDegradation(ctx: ParseContext, message: string): void {
  ctx.degraded = true;
  if (!ctx.notices.includes(message)) {
    ctx.notices.push(message);
  }
}

export function markNoticeShown(ctx: ParseContext, message: string): void {
  ctx.degraded = true;
  ctx.shownNotices.add(message);
}

export function consumeNode(ctx: ParseContext): boolean {
  if (ctx.nodeBudget <= 0) {
    if (!ctx.nodeLimitReached) {
      ctx.nodeLimitReached = true;
      recordDegradation(ctx, MARKDOWN_LIMIT_NOTICES.nodeBudget);
    }
    return false;
  }
  ctx.nodeBudget -= 1;
  return true;
}

export function spendScan(ctx: ParseContext, steps = 1): boolean {
  if (ctx.scanLimitReached) return false;
  ctx.scanBudget -= steps;
  if (ctx.scanBudget <= 0) {
    ctx.scanLimitReached = true;
    recordDegradation(ctx, MARKDOWN_LIMIT_NOTICES.scanBudget);
    return false;
  }
  return true;
}
