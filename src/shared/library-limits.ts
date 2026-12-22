import type { LibrarySkippedFile } from './library';

/**
 * 资料库导入与预览的资源上限：渲染进程与主进程共用。
 * 大小统一按字节计算（1 MB = 1024 * 1024 字节）。
 */

/** 单个文件最大 50 MB。 */
export const LIBRARY_MAX_FILE_BYTES = 50 * 1024 * 1024;
/** 单批导入总大小最大 200 MB。 */
export const LIBRARY_MAX_BATCH_BYTES = 200 * 1024 * 1024;
/** 单批最多导入 500 个文件。 */
export const LIBRARY_MAX_BATCH_FILES = 500;
/** 拖入文件夹或选择文件夹时最多收集 500 个文件。 */
export const LIBRARY_MAX_FOLDER_FILES = 500;
/** 拖入时最多访问 2000 个条目，避免超大或过深的目录树拖慢渲染进程。 */
export const LIBRARY_MAX_DROPPED_ENTRIES = 2000;
/** 拖入文件夹时允许的最大嵌套深度。 */
export const LIBRARY_MAX_DROPPED_DEPTH = 32;
/** 源文件预览最多加载 10 MB，超过后不再读取完整内容。 */
export const LIBRARY_MAX_PREVIEW_BYTES = 10 * 1024 * 1024;
/** 后端读取上限：源文件与导入上限一致；消化产物与索引文件单独设上限，避免无界返回整份内容。 */
export const LIBRARY_MAX_DIGEST_READ_BYTES = 20 * 1024 * 1024;
export const LIBRARY_MAX_INDEX_READ_BYTES = 5 * 1024 * 1024;

export function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatLimitLabel(bytes: number): string {
  const megabytes = bytes / (1024 * 1024);
  return Number.isInteger(megabytes) ? `${megabytes} MB` : `${megabytes.toFixed(1)} MB`;
}

export const LIBRARY_IMPORT_SKIP_REASONS = {
  tooManyFiles: `单批最多导入 ${LIBRARY_MAX_BATCH_FILES} 个文件`,
  fileTooLarge: `文件超过 ${formatLimitLabel(LIBRARY_MAX_FILE_BYTES)} 上限`,
  batchTooLarge: `本批导入总大小超过 ${formatLimitLabel(LIBRARY_MAX_BATCH_BYTES)} 上限`,
  unreadableFile: '无法读取文件内容'
} as const;

export const LIBRARY_READ_LIMIT_ERRORS = {
  source: `源文件超过 ${formatLimitLabel(LIBRARY_MAX_FILE_BYTES)} 的读取上限`,
  digest: `消化产物超过 ${formatLimitLabel(LIBRARY_MAX_DIGEST_READ_BYTES)} 的读取上限`,
  index: `索引文件超过 ${formatLimitLabel(LIBRARY_MAX_INDEX_READ_BYTES)} 的读取上限`
} as const;

export const LIBRARY_DROP_SKIP_REASONS = {
  folderFileLimit: `文件数量超过 ${LIBRARY_MAX_FOLDER_FILES} 个上限，其余文件未处理`,
  droppedEntryLimit: `拖入的条目数量超过 ${LIBRARY_MAX_DROPPED_ENTRIES} 个上限，其余未处理`,
  folderTooDeep: '文件夹嵌套过深',
  unreadableEntry: '无法读取文件或文件夹'
} as const;

export function libraryPreviewTooLargeMessage(size: number): string {
  return `文件较大（${formatFileSize(size)}），为避免占用内存不提供内嵌预览，请使用「用系统默认应用打开」查看。`;
}

export function formatLibrarySkippedSummary(
  skipped: readonly LibrarySkippedFile[],
  maxDetail = 3
): string {
  const detail = skipped
    .slice(0, maxDetail)
    .map((item) => `${item.name}（${item.reason}）`)
    .join('；');
  const suffix = skipped.length > maxDetail ? ' 等' : '';
  return `跳过 ${skipped.length} 份：${detail}${suffix}`;
}

export interface LibraryImportPrecheck<T extends { name: string; size: number }> {
  accepted: T[];
  skipped: LibrarySkippedFile[];
}

/**
 * 读取文件字节前的预检：先按数量截断，再逐个体积与累计大小检查，
 * 避免一次性把超限文件读入内存，也避免把超限文件传给后端。
 */
export function precheckLibraryImportFiles<T extends { name: string; size: number }>(
  files: readonly T[]
): LibraryImportPrecheck<T> {
  const accepted: T[] = [];
  const skipped: LibrarySkippedFile[] = [];
  let totalBytes = 0;

  for (const file of files.slice(0, LIBRARY_MAX_BATCH_FILES)) {
    if (file.size > LIBRARY_MAX_FILE_BYTES) {
      skipped.push({ name: file.name, reason: LIBRARY_IMPORT_SKIP_REASONS.fileTooLarge });
      continue;
    }
    if (totalBytes + file.size > LIBRARY_MAX_BATCH_BYTES) {
      skipped.push({ name: file.name, reason: LIBRARY_IMPORT_SKIP_REASONS.batchTooLarge });
      continue;
    }
    totalBytes += file.size;
    accepted.push(file);
  }

  for (const file of files.slice(LIBRARY_MAX_BATCH_FILES)) {
    skipped.push({ name: file.name, reason: LIBRARY_IMPORT_SKIP_REASONS.tooManyFiles });
  }

  return { accepted, skipped };
}
