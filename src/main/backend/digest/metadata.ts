import { truncateText } from '../../../shared/library';

const MAX_SUMMARY_LENGTH = 120;
const MAX_KEYWORDS = 8;
const MAX_KEYWORD_LENGTH = 30;
const LOCATOR_LINE = /^>\s*(?:第\s*\d+\s*页(?:幻灯片)?|图片位置[:：]|时间戳[:：]|来源[:：])/;
const GENERIC_SEGMENTS = new Set([
  'txt',
  'md',
  'pdf',
  'pptx',
  'the',
  'and',
  'for',
  'with',
  'from',
  'notes',
  'note',
  'sample'
]);

function singleLine(value: string): string {
  return value.replace(/\s+/g, ' ').trim();
}

function truncateKeyword(value: string): string {
  return truncateText(singleLine(value), MAX_KEYWORD_LENGTH).trim();
}

function stripInlineMarkdown(value: string): string {
  return singleLine(
    value
      .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/`([^`]*)`/g, '$1')
      .replace(/\*\*([^*]+)\*\*/g, '$1')
      .replace(/__([^_]+)__/g, '$1')
      .replace(/~~([^~]+)~~/g, '$1')
      .replace(/(^|[\s(])\*([^*]+)\*(?=[\s).,，。；;:：]|$)/g, '$1$2')
      .replace(/\$([^$]+)\$/g, '$1')
      .replace(/\\([\\`*_{}[\]()#+\-.!])/g, '$1')
  );
}

function isHeadingLine(line: string): { level: number; text: string } | null {
  const match = /^(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line);
  if (!match) return null;
  return { level: match[1]!.length, text: singleLine(match[2]!) };
}

function isStructuralLine(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed) return true;
  if (trimmed.startsWith('$$')) return true;
  if (/^\|.*\|$/.test(trimmed)) return true;
  if (/^[-*_]{3,}$/.test(trimmed)) return true;
  if (/^```/.test(trimmed)) return true;
  if (LOCATOR_LINE.test(trimmed)) return true;
  if (/^<!--.*-->$/.test(trimmed)) return true;
  return false;
}

function splitSegments(value: string): string[] {
  return value
    .split(/[\s,，。；;：:、·|/\\()（）\[\]【】《》<>"'“”‘’!?！？]+/)
    .map((segment) => segment.replace(/^(?:第\s*\d+\s*[章节讲页]|\d+(?:\.\d+)*[.、)]?)\s*/, '').trim())
    .filter((segment) => segment.length > 0);
}

function extractKeywords(title: string, headings: readonly string[]): string[] {
  const result: string[] = [];
  const seen = new Set<string>();
  const add = (candidate: string): void => {
    const keyword = truncateKeyword(candidate);
    if (!keyword || keyword.length < 2) return;
    if (GENERIC_SEGMENTS.has(keyword.toLowerCase())) return;
    const key = keyword.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    result.push(keyword);
  };

  add(title);
  for (const heading of headings) {
    add(heading);
    for (const segment of splitSegments(heading)) add(segment);
  }
  for (const segment of splitSegments(title)) add(segment);
  for (const heading of headings) {
    for (const word of heading.match(/[A-Za-z][A-Za-z0-9+#.-]{1,}/g) ?? []) add(word);
  }
  for (const word of title.match(/[A-Za-z][A-Za-z0-9+#.-]{1,}/g) ?? []) add(word);
  return result.slice(0, MAX_KEYWORDS);
}

/**
 * 从结构化 Markdown 中提取索引所需的简短说明与关键词（纯函数、确定性、无外部依赖）。
 * 简短说明优先取第一段正文；没有正文时回退到标题。
 */
export function buildDigestMetadata(
  markdown: string,
  title: string
): { summary: string; keywords: string[] } {
  const lines = markdown.replace(/\r\n?/g, '\n').split('\n');
  const headings: string[] = [];
  let inCodeFence = false;
  let firstProse = '';
  let firstBodyHeading = '';

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (/^```/.test(line)) {
      inCodeFence = !inCodeFence;
      continue;
    }
    if (inCodeFence) continue;
    if (!line || isStructuralLine(line)) continue;
    if (/^>\s*/.test(line)) {
      const quoteText = stripInlineMarkdown(line.replace(/^>\s*/, ''));
      if (quoteText && !LOCATOR_LINE.test(line) && !firstProse) firstProse = quoteText;
      continue;
    }
    const heading = isHeadingLine(line);
    if (heading) {
      headings.push(heading.text);
      if (heading.level > 1 && !firstBodyHeading) firstBodyHeading = heading.text;
      continue;
    }
    if (/^([-*+]|\d+[.)])\s+/.test(line)) {
      const item = stripInlineMarkdown(line.replace(/^([-*+]|\d+[.)])\s+/, ''));
      if (item && !firstProse) firstProse = item;
      continue;
    }
    const prose = stripInlineMarkdown(line);
    if (prose && !firstProse) firstProse = prose;
  }

  const fallback = firstBodyHeading ? `${title}：${firstBodyHeading}` : title;
  const summary = truncateText(singleLine(firstProse || fallback) || title, MAX_SUMMARY_LENGTH);
  const keywords = extractKeywords(title, headings);
  if (keywords.length === 0) {
    const fallbackKeyword = truncateKeyword(title) || '资料';
    keywords.push(fallbackKeyword);
  }
  return { summary, keywords };
}
