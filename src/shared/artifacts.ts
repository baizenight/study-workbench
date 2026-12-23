/**
 * 产物文件（Artifact）共享契约：工作区 `artifacts/` 目录中的可查看、可导出文件。
 * 渲染进程只提交标题与内容，文件路径由主进程按类型扩展名生成并严格校验。
 */
export const ARTIFACT_KINDS = ['markdown', 'mermaid', 'svg', 'function', 'geometry'] as const;
export type ArtifactKind = (typeof ARTIFACT_KINDS)[number];

export const MAX_ARTIFACT_BASE_NAME_LENGTH = 60;
export const MAX_ARTIFACT_TITLE_LENGTH = 120;
/** 单个产物文件大小上限（按 UTF-8 字节计）。 */
export const MAX_ARTIFACT_FILE_BYTES = 1024 * 1024;

export const ARTIFACT_EXTENSIONS: Readonly<Record<ArtifactKind, string>> = {
  markdown: '.md',
  mermaid: '.mmd',
  svg: '.svg',
  function: '.function.json',
  geometry: '.geometry.json'
};

const KIND_BY_EXTENSION: ReadonlyArray<readonly [string, ArtifactKind]> = [
  ['.function.json', 'function'],
  ['.geometry.json', 'geometry'],
  ['.mmd', 'mermaid'],
  ['.svg', 'svg'],
  ['.md', 'markdown']
];

const SAFE_BASE_NAME = /^[\p{L}\p{N}][\p{L}\p{N} _-]{0,59}$/u;
const WINDOWS_RESERVED_NAME = /^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/i;
const INVALID_TITLE_CHARS = /[^\p{L}\p{N}_-]+/gu;

export interface ArtifactSummary {
  fileName: string;
  title: string;
  kind: ArtifactKind;
  sizeBytes: number;
  updatedAt: string;
}

export interface ArtifactSnapshot {
  artifacts: ArtifactSummary[];
}

export interface ArtifactContent {
  artifact: ArtifactSummary;
  content: string;
}

export interface SaveArtifactResult {
  artifact: ArtifactSummary;
  snapshot: ArtifactSnapshot;
}

export interface ExportArtifactResult {
  /** 用户取消保存对话框时为 false。 */
  exported: boolean;
}

export function isArtifactKind(value: unknown): value is ArtifactKind {
  return typeof value === 'string' && (ARTIFACT_KINDS as readonly string[]).includes(value);
}

export function extensionForArtifactKind(kind: ArtifactKind): string {
  return ARTIFACT_EXTENSIONS[kind];
}

function sanitizeBaseNameWithLimit(title: unknown, maxLength: number): string {
  if (typeof title !== 'string' || maxLength <= 0) return 'artifact';
  const cleaned = title
    .normalize('NFKC')
    .trim()
    .replace(INVALID_TITLE_CHARS, '-')
    .replace(/-+/g, '-')
    .replace(/^[-_]+|[-_]+$/g, '');
  const truncated = Array.from(cleaned).slice(0, maxLength).join('').replace(/[-_]+$/g, '');
  if (!truncated || WINDOWS_RESERVED_NAME.test(truncated)) return 'artifact';
  return truncated;
}

/** 将任意标题清洗为跨平台安全的基础文件名（不含扩展名）。 */
export function sanitizeArtifactBaseName(title: unknown): string {
  return sanitizeBaseNameWithLimit(title, MAX_ARTIFACT_BASE_NAME_LENGTH);
}

export function artifactTitleFromFileName(fileName: string): string {
  for (const [extension] of KIND_BY_EXTENSION) {
    if (fileName.endsWith(extension)) return fileName.slice(0, -extension.length);
  }
  return fileName;
}

/**
 * 校验由主进程/磁盘返回的产物文件名：不允许目录分隔符、点号基础名、盘符或保留设备名。
 */
export function isSafeArtifactFileName(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  if (value.length === 0 || value !== value.trim()) return false;
  if (value.includes('/') || value.includes('\\') || value.includes('\0') || value.includes('..')) {
    return false;
  }
  const matched = KIND_BY_EXTENSION.find(([extension]) => value.endsWith(extension));
  if (!matched) return false;
  const baseName = value.slice(0, -matched[0].length);
  if (!SAFE_BASE_NAME.test(baseName)) return false;
  if (WINDOWS_RESERVED_NAME.test(baseName)) return false;
  return true;
}

/**
 * 仅对已通过安全文件名校验的名称返回产物类型。
 */
export function kindFromArtifactFileName(fileName: string): ArtifactKind | null {
  if (!isSafeArtifactFileName(fileName)) return null;
  for (const [extension, kind] of KIND_BY_EXTENSION) {
    if (fileName.endsWith(extension)) return kind;
  }
  return null;
}

export function artifactFileNameFor(kind: ArtifactKind, baseName: string, collisionIndex = 1): string {
  const suffix = collisionIndex > 1 ? `-${collisionIndex}` : '';
  const baseLimit = Math.max(1, MAX_ARTIFACT_BASE_NAME_LENGTH - suffix.length);
  const safeBase = sanitizeBaseNameWithLimit(baseName, baseLimit);
  return `${safeBase}${suffix}${extensionForArtifactKind(kind)}`;
}
