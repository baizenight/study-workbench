/**
 * 消化产物切段与定位工具（主进程检索与渲染进程 @ 选择器共用）。
 * 定位信息来自消化产物保留的结构：PDF 页码、PPTX 幻灯片、音视频时间戳、
 * 图片位置，以及 TXT/MD 的段落序号。
 */

export interface DigestSegment {
  /** 可直接展示给用户的定位信息，例如「第 2 页」「第 1 页幻灯片」「时间戳：00:05 - 00:12」「第 3 段」。 */
  locator: string;
  /** 段落/页/幻灯片/时间段正文（不含定位标记行）。 */
  text: string;
  /** 最近的章节标题（若存在）。 */
  heading?: string;
}

const SLIDE_HEADING = /^##\s+第\s*(\d+)\s*页幻灯片\s*$/;
const PAGE_LOCATOR = /^>\s*第\s*(\d+)\s*页\s*$/;
const TIMESTAMP_LOCATOR = /^>\s*时间戳\s*[:：]\s*(.+?)\s*$/;
const IMAGE_LOCATOR = /^>\s*图片位置\s*[:：]\s*(.+?)\s*$/;
const MARKDOWN_HEADING = /^(#{1,6})\s+(.+?)\s*$/;

type MarkerKind = 'slide' | 'page' | 'timestamp' | 'image' | null;

function detectMarker(line: string): { kind: Exclude<MarkerKind, null>; locator: string } | null {
  const slide = SLIDE_HEADING.exec(line);
  if (slide) return { kind: 'slide', locator: `第 ${slide[1]} 页幻灯片` };
  const page = PAGE_LOCATOR.exec(line);
  if (page) return { kind: 'page', locator: `第 ${page[1]} 页` };
  const timestamp = TIMESTAMP_LOCATOR.exec(line);
  if (timestamp) return { kind: 'timestamp', locator: `时间戳：${timestamp[1]!.trim()}` };
  const image = IMAGE_LOCATOR.exec(line);
  if (image) return { kind: 'image', locator: `图片位置：${image[1]!.trim()}` };
  return null;
}

/**
 * 根据消化产物 Markdown 的定位结构切段。
 * 若识别出结构化定位（幻灯片/页/时间戳/图片），按定位标记切分；
 * 否则（TXT/MD）按空行分段并编号为「第 N 段」。
 */
export function parseDigestSegments(markdown: string): DigestSegment[] {
  const normalized = markdown.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const lines = normalized.split('\n');
  const structured = lines.map(detectMarker).find((marker) => marker !== null);
  if (structured) {
    return parseStructuredSegments(lines, structured.kind);
  }
  return parseParagraphSegments(lines);
}

function parseStructuredSegments(
  lines: string[],
  kind: Exclude<MarkerKind, null>
): DigestSegment[] {
  const segments: DigestSegment[] = [];
  let current: { locator: string; body: string[] } | null = null;
  let heading: string | undefined;
  const flush = (): void => {
    if (!current) return;
    const text = current.body.join('\n').trim();
    if (text.length > 0) {
      const segment: DigestSegment = { locator: current.locator, text };
      if (heading) segment.heading = heading;
      segments.push(segment);
    }
    current = null;
  };
  for (const line of lines) {
    const marker = detectMarker(line);
    if (marker && marker.kind === kind) {
      flush();
      current = { locator: marker.locator, body: [] };
      continue;
    }
    if (current) {
      current.body.push(line);
      continue;
    }
    // 仅用于图片型消化产物：定位行之前的标题不进入正文。
    if (kind === 'image' && line.trim().length > 0) continue;
    const headingMatch = MARKDOWN_HEADING.exec(line.trim());
    if (headingMatch && headingMatch[1] === '#') heading = headingMatch[2];
    if (!headingMatch && line.trim().length > 0) {
      // 以结构化标记解析但尚未遇到标记行：忽略前言/来源等元信息。
    }
  }
  flush();
  if (segments.length > 0) return segments;
  const fallback = lines.join('\n').trim();
  if (!fallback) return [];
  return [{ locator: '第 1 段', text: fallback }];
}

function parseParagraphSegments(lines: string[]): DigestSegment[] {
  const blocks: string[][] = [];
  let block: string[] = [];
  for (const line of lines) {
    if (line.trim().length === 0) {
      if (block.length > 0) {
        blocks.push(block);
        block = [];
      }
      continue;
    }
    block.push(line);
  }
  if (block.length > 0) blocks.push(block);

  const segments: DigestSegment[] = [];
  let heading: string | undefined;
  let paragraphNumber = 0;
  for (const blockLines of blocks) {
    const rest: string[] = [];
    for (const line of blockLines) {
      const trimmed = line.trim();
      const headingMatch = MARKDOWN_HEADING.exec(trimmed);
      if (headingMatch) {
        heading = headingMatch[2]!.trim();
        continue;
      }
      rest.push(line);
    }
    const text = rest.join('\n').trim();
    if (text.length === 0) continue;
    paragraphNumber += 1;
    const segment: DigestSegment = { locator: `第 ${paragraphNumber} 段`, text };
    if (heading) segment.heading = heading;
    segments.push(segment);
  }
  if (segments.length > 0) return segments;
  const fallback = lines.join('\n').trim();
  if (!fallback) return [];
  return [{ locator: '第 1 段', text: fallback }];
}

/**
 * 定位匹配键：统一全半角冒号、连接符与空白，便于用户输入「第2页」「P2」「00:00-00:05」
 * 等写法与规范定位对齐。
 */
export function normalizeLocatorKey(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/[：]/g, ':')
    .replace(/[～~—–−]/g, '-')
    .replace(/[“”"'（）()]/g, '')
    .replace(/\s+/g, '');
}

function stripLocatorLabel(value: string): string {
  return value
    .replace(/^(?:时间戳|图片位置|位置)\s*[:：]\s*/, '')
    .replace(/^第\s*/u, '第')
    .trim();
}

function stripPageSuffix(value: string): string {
  return value.replace(/页幻灯片$/u, '页');
}

/**
 * 判断用户/工具给出的定位是否指向某个分段。
 * 支持精确匹配、去掉「时间戳：/图片位置：」前缀、`第 N 页幻灯片` 与 `第 N 页` 互认，
 * 以及 `P2` / `第 2 页` 等常见页码写法。
 */
export function locatorMatches(segmentLocator: string, requestedLocator: string): boolean {
  const segmentKey = normalizeLocatorKey(segmentLocator);
  const requestedRaw = normalizeLocatorKey(requestedLocator);
  if (!requestedRaw) return false;
  const candidates = new Set<string>([requestedRaw]);
  const withoutLabel = normalizeLocatorKey(stripLocatorLabel(requestedLocator));
  if (withoutLabel) candidates.add(withoutLabel);
  const pageAlias = /^p(\d+)$/i.exec(requestedLocator.trim());
  if (pageAlias) candidates.add(`第${pageAlias[1]}页`);

  const segmentVariants = new Set<string>([
    segmentKey,
    normalizeLocatorKey(stripLocatorLabel(segmentLocator)),
    stripPageSuffix(segmentKey),
    stripPageSuffix(normalizeLocatorKey(stripLocatorLabel(segmentLocator)))
  ]);
  for (const candidate of candidates) {
    if (segmentVariants.has(candidate)) return true;
    if (segmentVariants.has(stripPageSuffix(candidate))) return true;
    // 时间戳只写起点（00:05）时匹配以该起点开始的时间段。
    if (/^\d{1,2}:\d{2}$/.test(candidate) && segmentKey.startsWith(`时间戳:${candidate}-`)) {
      return true;
    }
    const pageMatch = /^第(\d+)页$/.exec(candidate);
    if (pageMatch) {
      for (const variant of segmentVariants) {
        const variantPage = /^第(\d+)页/.exec(variant);
        if (variantPage && variantPage[1] === pageMatch[1]) return true;
      }
    }
  }
  return false;
}

/** 去除 Markdown 行内标记，用于搜索结果与文本匹配。 */
export function stripMarkdownInline(text: string): string {
  return text
    .replace(/`([^`]*)`/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/\*([^*]+)\*/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}
