import path from 'node:path';
import { isMode } from '../../shared/domain';
import {
  MARKDOWN_EDITOR_ERRORS,
  MARKDOWN_EDITOR_EXTENSIONS,
  MARKDOWN_EDITOR_TOO_LARGE_PREFIX
} from '../../shared/markdown-editor';
import {
  WORKSPACE_DOSSIER_FILE,
  type WorkspaceFilesScopeRequest
} from '../../shared/workspace-files';
import { isRecord, isTempFileName } from './fs-store';
import {
  LIBRARY_DIGESTED_DIR,
  LIBRARY_INDEX_FILE,
  LIBRARY_SOURCES_DIR
} from './safe-fs';

export const ARTIFACTS_DIR = 'artifacts';
export const LIBRARY_DIR = 'library';
const MAX_PATH_LENGTH = 1024;

export const ERRORS = {
  invalidInput: '参数无效',
  invalidMode: '工作区模式无效',
  workspaceNotFound: '工作区不存在',
  rootMissing: '工作区目录不存在',
  invalidPath: '文件路径无效',
  pathNotAllowed: '文件路径不在工作区可预览范围内',
  symlink: '工作区文件路径不能经过符号链接或重解析点',
  outOfBounds: '文件路径超出当前工作区范围',
  missingFile: '文件不存在',
  accessFailed: '无法访问工作区文件',
  readFailed: '无法读取文件',
  disposed: '工作区文件服务已关闭',
  notMarkdown: MARKDOWN_EDITOR_ERRORS.notMarkdown,
  markdownPathNotAllowed: MARKDOWN_EDITOR_ERRORS.pathNotAllowed,
  invalidFileName: MARKDOWN_EDITOR_ERRORS.invalidFileName,
  fileExists: MARKDOWN_EDITOR_ERRORS.fileExists,
  editConflict: MARKDOWN_EDITOR_ERRORS.editConflict,
  permissionDenied: MARKDOWN_EDITOR_ERRORS.permissionDenied,
  writeFailed: MARKDOWN_EDITOR_ERRORS.writeFailed
} as const;

export const TOO_LARGE_ERROR_PREFIX = '文件超过预览上限';
export { MARKDOWN_EDITOR_TOO_LARGE_PREFIX };

const KNOWN_DOMAIN_MESSAGES: ReadonlySet<string> = new Set([
  ERRORS.invalidInput,
  ERRORS.invalidMode,
  ERRORS.workspaceNotFound,
  ERRORS.rootMissing,
  ERRORS.invalidPath,
  ERRORS.pathNotAllowed,
  ERRORS.symlink,
  ERRORS.outOfBounds,
  ERRORS.missingFile,
  ERRORS.accessFailed,
  ERRORS.readFailed,
  ERRORS.disposed,
  ERRORS.notMarkdown,
  ERRORS.markdownPathNotAllowed,
  ERRORS.invalidFileName,
  ERRORS.fileExists,
  ERRORS.editConflict,
  ERRORS.permissionDenied,
  ERRORS.writeFailed
]);

function isKnownDomainMessage(message: string): boolean {
  return (
    KNOWN_DOMAIN_MESSAGES.has(message) ||
    message.startsWith(TOO_LARGE_ERROR_PREFIX) ||
    message.startsWith(MARKDOWN_EDITOR_TOO_LARGE_PREFIX)
  );
}

/**
 * 把任意底层错误转换为可安全暴露给渲染进程的错误：
 * 仅保留固定的中文领域消息，其余 fs errno/宿主路径一律替换为调用方给定的固定领域错误。
 */
export function toPublicError(error: unknown, fallbackMessage: string): Error {
  if (error instanceof Error && isKnownDomainMessage(error.message)) return error;
  if (typeof error === 'string' && isKnownDomainMessage(error)) return new Error(error);
  return new Error(fallbackMessage);
}

export function publicErrorMessage(error: unknown, fallbackMessage: string): string {
  return toPublicError(error, fallbackMessage).message;
}

export function parseScope(input: unknown): WorkspaceFilesScopeRequest {
  if (!isRecord(input)) throw new Error(ERRORS.invalidInput);
  if (!isMode(input.mode)) throw new Error(ERRORS.invalidMode);
  if (typeof input.workspaceId !== 'string' || input.workspaceId.trim().length === 0) {
    throw new Error(ERRORS.workspaceNotFound);
  }
  return { mode: input.mode, workspaceId: input.workspaceId };
}

export function sameScope(left: WorkspaceFilesScopeRequest, right: WorkspaceFilesScopeRequest): boolean {
  return left.mode === right.mode && left.workspaceId === right.workspaceId;
}

/**
 * 只接受受控的相对 POSIX 路径：学习档案.md、artifacts/**、library/sources/**、
 * library/digested/** 与 library/INDEX.md。拒绝绝对路径、UNC/设备路径、反斜杠、
 * 控制字符、`.`/`..`、隐藏段与临时文件后缀。
 */
export function parseWorkspaceFilePath(value: unknown): string[] {
  if (typeof value !== 'string' || value.length === 0 || value.length > MAX_PATH_LENGTH) {
    throw new Error(ERRORS.invalidPath);
  }
  if (
    /[\u0000-\u001f\u007f]/.test(value) ||
    value.includes('\\') ||
    value.startsWith('/') ||
    path.isAbsolute(value) ||
    /^[A-Za-z]:/.test(value)
  ) {
    throw new Error(ERRORS.invalidPath);
  }
  const segments = value.split('/');
  for (const segment of segments) {
    if (
      segment.length === 0 ||
      segment === '.' ||
      segment === '..' ||
      segment.startsWith('.') ||
      segment.includes(':') ||
      isTempFileName(segment)
    ) {
      throw new Error(ERRORS.invalidPath);
    }
  }
  const [first, second] = segments;
  const allowed =
    value === WORKSPACE_DOSSIER_FILE ||
    (first === ARTIFACTS_DIR && segments.length >= 2) ||
    (first === LIBRARY_DIR &&
      (second === LIBRARY_SOURCES_DIR || second === LIBRARY_DIGESTED_DIR) &&
      segments.length >= 3) ||
    value === `${LIBRARY_DIR}/${LIBRARY_INDEX_FILE}`;
  if (!allowed) throw new Error(ERRORS.pathNotAllowed);
  return segments;
}

const WINDOWS_RESERVED_NAME = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;
const INVALID_FILENAME_CHARS = /[<>"|?*]/;
const MAX_SEGMENT_LENGTH = 255;

function assertSafeFileNameSegment(segment: string): void {
  if (
    segment.length === 0 ||
    segment.length > MAX_SEGMENT_LENGTH ||
    INVALID_FILENAME_CHARS.test(segment) ||
    segment.endsWith('.') ||
    segment.endsWith(' ') ||
    WINDOWS_RESERVED_NAME.test(segment)
  ) {
    throw new Error(ERRORS.invalidFileName);
  }
}

/**
 * Markdown 编辑专用路径校验：在预览白名单基础上只允许 学习档案.md 与 artifacts/** 下的
 * Markdown 文件（.md / .markdown），并拒绝 Windows 非法文件名与保留设备名。
 */
export function parseEditableMarkdownPath(value: unknown): string[] {
  const segments = parseWorkspaceFilePath(value);
  for (const segment of segments) assertSafeFileNameSegment(segment);
  const relative = segments.join('/');
  const isDossier = relative === WORKSPACE_DOSSIER_FILE;
  const isArtifact = segments[0] === ARTIFACTS_DIR && segments.length >= 2;
  if (!isDossier && !isArtifact) {
    throw new Error(ERRORS.markdownPathNotAllowed);
  }
  const name = segments[segments.length - 1]!.toLowerCase();
  const hasMarkdownExtension = MARKDOWN_EDITOR_EXTENSIONS.some(
    (extension) => name.length > extension.length && name.endsWith(extension)
  );
  if (!hasMarkdownExtension) throw new Error(ERRORS.notMarkdown);
  return segments;
}
