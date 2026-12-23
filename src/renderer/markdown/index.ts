/**
 * 共享 Markdown + 公式渲染模块的公共入口。
 * 详见同目录 README.md：03b/18 等需要渲染 Markdown 的票据必须复用本模块，
 * 不得在渲染层另建第二套解析/渲染器。
 */
export { SafeMarkdown, type SafeMarkdownProps } from './SafeMarkdown';
export { parseMarkdown } from './parser';
export { renderMarkdown } from './render';
export { MARKDOWN_LIMITS, MARKDOWN_LIMIT_NOTICES, MATH_LIMITS, MATH_LIMIT_NOTICES } from './limits';
export { MarkdownErrorBoundary, MARKDOWN_RENDER_ERROR_MESSAGE } from './ErrorBoundary';
export type {
  MarkdownDocument,
  MarkdownBlockNode,
  MarkdownInlineNode,
  MarkdownListItem,
  MarkdownHeadingLevel,
  TableAlignment
} from './types';
