import { createHash } from 'node:crypto';
import { constants as fsConstants, promises as fs } from 'node:fs';
import path from 'node:path';
import {
  MARKDOWN_EDITOR_MAX_BYTES,
  markdownEditorTooLargeMessage,
  normalizeMarkdownLineEndings,
  type MarkdownEditorFile
} from '../../shared/markdown-editor';
import type { WorkspaceFilesScopeRequest } from '../../shared/workspace-files';
import { createTempFilePath, writeTextAtomic } from './fs-store';
import type { SafeStoreFs } from './safe-fs';
import { lstatIfExists } from './safe-fs';
import {
  ERRORS,
  parseEditableMarkdownPath,
  toPublicError
} from './workspace-file-paths';

function sha256Hex(content: string | Uint8Array): string {
  return createHash('sha256').update(content).digest('hex');
}

function validateMarkdownContent(content: unknown): string {
  if (typeof content !== 'string') throw new Error(ERRORS.invalidInput);
  const size = Buffer.byteLength(content, 'utf8');
  if (size > MARKDOWN_EDITOR_MAX_BYTES) throw new Error(markdownEditorTooLargeMessage(size));
  return content;
}

function decodeUtf8Strict(bytes: Uint8Array): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    throw new Error(ERRORS.readFailed);
  }
}

/** 把底层 fs 错误映射为可读的领域错误，不泄露宿主路径或 errno。 */
export function toMarkdownEditorError(error: unknown, fallbackMessage: string): Error {
  const sanitized = toPublicError(error, '');
  if (sanitized.message.length > 0) return sanitized;
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  if (code === 'ENOENT') return new Error(ERRORS.missingFile);
  if (code === 'EACCES' || code === 'EPERM' || code === 'EROFS') {
    return new Error(ERRORS.permissionDenied);
  }
  if (code === 'ENOSPC' || code === 'EDQUOT' || code === 'EIO' || code === 'EBUSY') {
    return new Error(ERRORS.writeFailed);
  }
  return new Error(fallbackMessage);
}

/**
 * 互斥创建文本文件：先写同目录临时文件，再用硬链接（失败时回退为 COPYFILE_EXCL）
 * 让目标文件完整出现且绝不覆盖已有文件。
 */
async function writeTextExclusive(target: string, content: string): Promise<void> {
  const tempPath = createTempFilePath(target);
  await fs.mkdir(path.dirname(target), { recursive: true });
  try {
    await fs.writeFile(tempPath, content, { encoding: 'utf8', flag: 'wx' });
    try {
      await fs.link(tempPath, target);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === 'EEXIST') throw new Error(ERRORS.fileExists);
      if (
        code === 'EPERM' ||
        code === 'ENOSYS' ||
        code === 'EOPNOTSUPP' ||
        code === 'EXDEV' ||
        code === 'EINVAL'
      ) {
        try {
          await fs.copyFile(tempPath, target, fsConstants.COPYFILE_EXCL);
        } catch (copyError) {
          if ((copyError as NodeJS.ErrnoException).code === 'EEXIST') {
            throw new Error(ERRORS.fileExists);
          }
          throw copyError;
        }
        return;
      }
      throw error;
    }
  } finally {
    await fs.rm(tempPath, { force: true }).catch(() => undefined);
  }
}

function buildMarkdownFile(
  scope: WorkspaceFilesScopeRequest,
  segments: string[],
  content: string,
  revision: string,
  modifiedAt: string
): MarkdownEditorFile {
  return {
    mode: scope.mode,
    workspaceId: scope.workspaceId,
    path: segments.join('/'),
    name: segments[segments.length - 1]!,
    content,
    revision,
    size: Buffer.byteLength(content, 'utf8'),
    modifiedAt
  };
}

export async function readMarkdownDocument(
  scope: WorkspaceFilesScopeRequest,
  input: Record<string, unknown>,
  safeFs: SafeStoreFs
): Promise<MarkdownEditorFile> {
  const segments = parseEditableMarkdownPath(input.path);
  const target = await safeFs.resolveSafePath(...segments);
  const stat = await lstatIfExists(target);
  if (!stat) throw new Error(ERRORS.missingFile);
  if (stat.isSymbolicLink()) throw new Error(ERRORS.symlink);
  if (!stat.isFile()) throw new Error(ERRORS.invalidPath);
  if (stat.size > MARKDOWN_EDITOR_MAX_BYTES) {
    throw new Error(markdownEditorTooLargeMessage(stat.size));
  }
  const bytes = await safeFs.readFileBytes(segments, {
    maxBytes: MARKDOWN_EDITOR_MAX_BYTES,
    missingError: ERRORS.missingFile,
    invalidPathError: ERRORS.invalidPath,
    tooLargeError: markdownEditorTooLargeMessage(stat.size)
  });
  const content = normalizeMarkdownLineEndings(decodeUtf8Strict(bytes));
  return buildMarkdownFile(scope, segments, content, sha256Hex(bytes), stat.mtime.toISOString());
}

export async function createMarkdownDocument(
  scope: WorkspaceFilesScopeRequest,
  input: Record<string, unknown>,
  safeFs: SafeStoreFs
): Promise<MarkdownEditorFile> {
  const segments = parseEditableMarkdownPath(input.path);
  const content = normalizeMarkdownLineEndings(validateMarkdownContent(input.content));
  const target = await safeFs.resolveSafePath(...segments);
  if (segments.length > 1) {
    await safeFs.ensureSafeChildDir(...segments.slice(0, -1));
  }
  const existing = await lstatIfExists(target);
  if (existing) {
    throw new Error(existing.isSymbolicLink() ? ERRORS.symlink : ERRORS.fileExists);
  }
  await writeTextExclusive(target, content);
  const stat = await lstatIfExists(target);
  if (!stat || stat.isSymbolicLink() || !stat.isFile()) {
    throw new Error(ERRORS.writeFailed);
  }
  return buildMarkdownFile(scope, segments, content, sha256Hex(Buffer.from(content, 'utf8')), stat.mtime.toISOString());
}

export async function saveMarkdownDocument(
  scope: WorkspaceFilesScopeRequest,
  input: Record<string, unknown>,
  safeFs: SafeStoreFs
): Promise<MarkdownEditorFile> {
  if (typeof input.path !== 'string') throw new Error(ERRORS.invalidInput);
  const segments = parseEditableMarkdownPath(input.path);
  const content = normalizeMarkdownLineEndings(validateMarkdownContent(input.content));
  if (
    typeof input.expectedRevision !== 'string' ||
    input.expectedRevision.length === 0 ||
    input.expectedRevision.length > 128
  ) {
    throw new Error(ERRORS.invalidInput);
  }
  const expectedRevision = input.expectedRevision;
  const target = await safeFs.resolveSafePath(...segments);
  const stat = await lstatIfExists(target);
  if (!stat) throw new Error(ERRORS.missingFile);
  if (stat.isSymbolicLink()) throw new Error(ERRORS.symlink);
  if (!stat.isFile()) throw new Error(ERRORS.invalidPath);
  if (stat.size > MARKDOWN_EDITOR_MAX_BYTES) {
    throw new Error(markdownEditorTooLargeMessage(stat.size));
  }
  const currentBytes = await safeFs.readFileBytes(segments, {
    maxBytes: MARKDOWN_EDITOR_MAX_BYTES,
    missingError: ERRORS.missingFile,
    invalidPathError: ERRORS.invalidPath,
    tooLargeError: markdownEditorTooLargeMessage(stat.size)
  });
  if (sha256Hex(currentBytes) !== expectedRevision) {
    throw new Error(ERRORS.editConflict);
  }
  await writeTextAtomic(target, content);
  const nextStat = await lstatIfExists(target);
  if (!nextStat || nextStat.isSymbolicLink() || !nextStat.isFile()) {
    throw new Error(ERRORS.writeFailed);
  }
  return buildMarkdownFile(scope, segments, content, sha256Hex(Buffer.from(content, 'utf8')), nextStat.mtime.toISOString());
}
