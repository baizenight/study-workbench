import { parseBlocks } from './block';
import {
  MARKDOWN_LIMITS,
  MARKDOWN_LIMIT_NOTICES,
  createParseContext
} from './limits';
import type { MarkdownDocument } from './types';

/**
 * 解析 Markdown 为安全 AST。任何超出上限的输入都会降级为提示/截断内容，
 * 不会向调用方抛出异常，也不会递归到超出上限的深度。
 */
export function parseMarkdown(markdown: string): MarkdownDocument {
  if (markdown.length > MARKDOWN_LIMITS.maxInputChars) {
    return {
      blocks: [
        { type: 'notice', message: MARKDOWN_LIMIT_NOTICES.inputTooLarge(markdown.length) }
      ],
      degraded: true
    };
  }

  const normalized = markdown.replace(/\r\n?/g, '\n');
  const lines = normalized.split('\n');
  if (lines.length > MARKDOWN_LIMITS.maxLines) {
    return {
      blocks: [
        { type: 'notice', message: MARKDOWN_LIMIT_NOTICES.tooManyLines(lines.length) }
      ],
      degraded: true
    };
  }

  const ctx = createParseContext(markdown.length);
  const blocks = parseBlocks(lines, ctx, 0);
  if (ctx.degraded) {
    for (const message of ctx.notices) {
      if (ctx.shownNotices.has(message)) continue;
      ctx.shownNotices.add(message);
      blocks.push({ type: 'notice', message });
    }
  }
  return { blocks, degraded: ctx.degraded };
}
