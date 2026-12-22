/**
 * 资料库领域的共享类型与纯函数：渲染进程与主进程共用。
 */

export const LIBRARY_FILE_TYPES = [
  'pdf',
  'txt',
  'md',
  'image',
  'pptx',
  'audio',
  'video'
] as const;

export type LibraryFileType = (typeof LIBRARY_FILE_TYPES)[number];

export const LIBRARY_FILE_TYPE_LABELS: Record<LibraryFileType, string> = {
  pdf: 'PDF',
  txt: 'TXT',
  md: 'Markdown',
  image: '图片',
  pptx: 'PPTX',
  audio: '音频',
  video: '视频'
};

export const LIBRARY_TYPE_EXTENSIONS: Record<LibraryFileType, readonly string[]> = {
  pdf: ['.pdf'],
  txt: ['.txt'],
  md: ['.md', '.markdown'],
  image: ['.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp', '.svg'],
  pptx: ['.pptx'],
  audio: ['.mp3', '.wav', '.m4a', '.aac', '.ogg', '.flac'],
  video: ['.mp4', '.mov', '.webm', '.mkv', '.avi']
};

export const LIBRARY_ACCEPT_ATTRIBUTE = LIBRARY_FILE_TYPES.flatMap((type) => [
  ...LIBRARY_TYPE_EXTENSIONS[type].map((extension) => extension.toLowerCase()),
  ...LIBRARY_TYPE_EXTENSIONS[type].map((extension) => extension.toUpperCase())
]).join(',');

const MIME_TYPES_BY_EXTENSION: Record<string, string> = {
  '.pdf': 'application/pdf',
  '.txt': 'text/plain',
  '.md': 'text/markdown',
  '.markdown': 'text/markdown',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.bmp': 'image/bmp',
  '.svg': 'image/svg+xml',
  '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.m4a': 'audio/mp4',
  '.aac': 'audio/aac',
  '.ogg': 'audio/ogg',
  '.flac': 'audio/flac',
  '.mp4': 'video/mp4',
  '.mov': 'video/quicktime',
  '.webm': 'video/webm',
  '.mkv': 'video/x-matroska',
  '.avi': 'video/x-msvideo'
};

export function isLibraryFileType(value: unknown): value is LibraryFileType {
  return typeof value === 'string' && (LIBRARY_FILE_TYPES as readonly string[]).includes(value);
}

export function extensionForFileName(fileName: string): string {
  const index = fileName.lastIndexOf('.');
  if (index <= 0 || index === fileName.length - 1) return '';
  return fileName.slice(index).toLowerCase();
}

export function fileTypeForFileName(fileName: string): LibraryFileType | null {
  const extension = extensionForFileName(fileName);
  if (!extension) return null;
  for (const type of LIBRARY_FILE_TYPES) {
    if (LIBRARY_TYPE_EXTENSIONS[type].includes(extension)) return type;
  }
  return null;
}

export function mimeTypeForFileName(fileName: string): string {
  return MIME_TYPES_BY_EXTENSION[extensionForFileName(fileName)] ?? 'application/octet-stream';
}

export function isExtensionForType(type: LibraryFileType, extension: string): boolean {
  return LIBRARY_TYPE_EXTENSIONS[type].includes(extension);
}

export const MAX_LIBRARY_TITLE_LENGTH = 80;
export const MAX_LIBRARY_FILE_NAME_LENGTH = 255;

const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;
const FORBIDDEN_TITLE_CHARS = /[\\/:*?"<>|]/;
const WINDOWS_RESERVED_NAME = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;

/**
 * 校验用户可编辑的资料标题（不含扩展名）。返回去掉首尾空白后的标题。
 */
export function validateLibraryTitle(value: unknown): string {
  if (typeof value !== 'string') throw new Error('资料名称必须是文本');
  const title = value.trim();
  if (!title) throw new Error('资料名称不能为空');
  if ([...title].length > MAX_LIBRARY_TITLE_LENGTH) {
    throw new Error(`资料名称不能超过 ${MAX_LIBRARY_TITLE_LENGTH} 个字符`);
  }
  if (CONTROL_CHARS.test(title)) throw new Error('资料名称不能包含控制字符');
  if (FORBIDDEN_TITLE_CHARS.test(title)) {
    throw new Error('资料名称不能包含 / \\ : * ? " < > | 等字符');
  }
  if (/[. ]$/.test(title)) throw new Error('资料名称不能以点或空格结尾');
  if (WINDOWS_RESERVED_NAME.test(title.split('.')[0] ?? '')) {
    throw new Error('资料名称为系统保留名称');
  }
  return title;
}

export const DIGEST_STATUSES = ['digesting', 'done', 'failed'] as const;

export type DigestStatus = (typeof DIGEST_STATUSES)[number];

export const DIGEST_STATUS_LABELS: Record<DigestStatus, string> = {
  digesting: '消化中',
  done: '已完成',
  failed: '失败'
};

export function isDigestStatus(value: unknown): value is DigestStatus {
  return typeof value === 'string' && (DIGEST_STATUSES as readonly string[]).includes(value);
}

export interface LibraryDigest {
  status: DigestStatus;
  updatedAt: string;
  /** 简短说明，来自消化结果。 */
  summary?: string;
  /** 关键词，来自消化结果。 */
  keywords?: string[];
  /** 失败原因（可读文本）。 */
  error?: string;
}

export interface LibraryEntry {
  id: string;
  /** 展示标题，不含扩展名；重命名只改标题，扩展名固定。 */
  title: string;
  /** 源文件在资料库内的文件名：title + extension。 */
  fileName: string;
  extension: string;
  type: LibraryFileType;
  size: number;
  importedAt: string;
  updatedAt: string;
  digest: LibraryDigest;
}

export interface LibrarySnapshot {
  workspaceId: string;
  entries: LibraryEntry[];
}

export interface LibraryImportFile {
  name: string;
  bytes: Uint8Array;
}

export interface LibrarySkippedFile {
  name: string;
  reason: string;
}

export interface LibraryImportResult {
  snapshot: LibrarySnapshot;
  importedIds: string[];
  skipped: LibrarySkippedFile[];
}

export interface LibrarySourceContent {
  fileName: string;
  type: LibraryFileType;
  mimeType: string;
  bytes: Uint8Array;
}

export interface LibraryDigestContent {
  markdown: string;
}

export interface LibraryIndexContent {
  markdown: string;
}

function singleLine(value: string): string {
  return value.replace(/\s+/g, ' ').trim();
}

function truncate(value: string, max: number): string {
  const chars = [...value];
  if (chars.length <= max) return value;
  return `${chars.slice(0, max - 1).join('')}…`;
}

function inlineText(value: string): string {
  return singleLine(value).replace(/([\\`*_[\]<>])/g, '\\$1');
}

function linkLabel(value: string): string {
  return singleLine(value).replace(/([\\[\]])/g, '\\$1');
}

function encodeLinkSegment(segment: string): string {
  return encodeURIComponent(segment);
}

/**
 * 根据资料条目生成可读的 INDEX.md 内容；所有链接均为相对资料库根目录的相对路径。
 */
export function renderLibraryIndex(entries: readonly LibraryEntry[]): string {
  const lines: string[] = [
    '# 索引文件',
    '',
    '> 由学习工作台自动维护，列出每份资料及其消化产物的位置。'
  ];
  if (entries.length === 0) {
    lines.push('', '暂无资料。', '');
    return lines.join('\n');
  }
  entries.forEach((entry, index) => {
    const typeLabel = LIBRARY_FILE_TYPE_LABELS[entry.type];
    const sourceLink = `sources/${encodeLinkSegment(entry.id)}/${encodeLinkSegment(entry.fileName)}`;
    const digestLink = `digested/${encodeLinkSegment(entry.id)}.md`;
    lines.push('', `## ${index + 1}. ${inlineText(entry.title)}`, '');
    lines.push(`- 标题：${singleLine(entry.title)}`);
    lines.push(`- 类型：${typeLabel}（${entry.extension}）`);
    lines.push(`- 导入日期：${entry.importedAt}`);
    lines.push(`- 消化状态：${DIGEST_STATUS_LABELS[entry.digest.status]}`);
    lines.push(`- 简短说明：${entry.digest.summary ? inlineText(entry.digest.summary) : '暂无'}`);
    lines.push(
      `- 关键词：${
        entry.digest.keywords && entry.digest.keywords.length > 0
          ? entry.digest.keywords.map((keyword) => inlineText(keyword)).join('、')
          : '暂无'
      }`
    );
    lines.push(
      `- 源文件：[${linkLabel(entry.fileName)}](${sourceLink})`
    );
    if (entry.digest.status === 'done') {
      lines.push(`- 消化产物：[${linkLabel(`${entry.title} · 消化产物`)}](${digestLink})`);
    } else if (entry.digest.status === 'failed') {
      lines.push(
        `- 消化产物：未生成（${entry.digest.error ? inlineText(entry.digest.error) : '消化失败'}）`
      );
    } else {
      lines.push(`- 消化产物：未生成（${DIGEST_STATUS_LABELS[entry.digest.status]}）`);
    }
  });
  lines.push('');
  return lines.join('\n');
}

export type LibraryTypeFilter = 'all' | LibraryFileType;

export function matchesLibraryQuery(
  entry: LibraryEntry,
  query: string,
  typeFilter: LibraryTypeFilter
): boolean {
  if (typeFilter !== 'all' && entry.type !== typeFilter) return false;
  const normalized = query.trim().toLowerCase();
  if (!normalized) return true;
  return (
    entry.title.toLowerCase().includes(normalized) ||
    entry.fileName.toLowerCase().includes(normalized)
  );
}

export { truncate as truncateText };
