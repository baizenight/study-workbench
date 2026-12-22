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
