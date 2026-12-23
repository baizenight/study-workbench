/**
 * 工作区 Markdown 编辑器共享类型与边界：仅允许编辑当前工作区内的
 * 学习档案.md 与 artifacts/** 下的 Markdown 文件，所有路径由主进程再次校验。
 */
import { formatFileSize } from './library-limits';
import type { WorkspaceFilesScopeRequest } from './workspace-files';

/** 单个 Markdown 文件在编辑器内打开/保存的最大字节数（1 MB，按 UTF-8 字节计）。 */
export const MARKDOWN_EDITOR_MAX_BYTES = 1024 * 1024;

/** 编辑器允许的 Markdown 扩展名（与右侧栏预览类型保持一致）。 */
export const MARKDOWN_EDITOR_EXTENSIONS = ['.md', '.markdown'] as const;

/** 默认新建 Markdown 的目录（产物/笔记目录）。 */
export const MARKDOWN_EDITOR_ARTIFACTS_DIR = 'artifacts';

/** 可编辑 Markdown 路径的固定约束提示（用于新建对话框）。 */
export const MARKDOWN_EDITOR_PATH_HINT =
  '可填写「学习档案.md」或「artifacts/笔记名.md」（仅支持当前工作区内的 Markdown 文件）';

export function markdownEditorTooLargeMessage(size: number): string {
  return `Markdown 文件超过编辑上限（${formatFileSize(MARKDOWN_EDITOR_MAX_BYTES)}，当前 ${formatFileSize(size)}），无法在编辑器中打开或保存。`;
}

/** 统一把 CRLF / CR 归一化为 LF，使编辑器、修订号与写盘内容语义一致。 */
export function normalizeMarkdownLineEndings(content: string): string {
  return content.replace(/\r\n?/g, '\n');
}

export interface MarkdownEditorFile extends WorkspaceFilesScopeRequest {
  /** 相对当前工作区根的 POSIX 路径。 */
  path: string;
  name: string;
  content: string;
  /** 文件内容 UTF-8 字节的 SHA-256 修订号；保存时必须携带，用于检测磁盘冲突。 */
  revision: string;
  size: number;
  modifiedAt: string;
}

export interface ReadMarkdownFileRequest extends WorkspaceFilesScopeRequest {
  path: string;
}

export interface CreateMarkdownFileRequest extends WorkspaceFilesScopeRequest {
  path: string;
  content: string;
}

export interface SaveMarkdownFileRequest extends WorkspaceFilesScopeRequest {
  path: string;
  content: string;
  expectedRevision: string;
}

/** 面向渲染层的固定 Markdown 编辑领域错误文案。 */
export const MARKDOWN_EDITOR_ERRORS = {
  notMarkdown: '仅支持编辑 Markdown 文件（.md）',
  pathNotAllowed: '仅支持编辑当前工作区内的学习档案.md 与 artifacts 目录下的 Markdown 文件',
  invalidFileName: '文件名无效，请检查是否包含非法字符或使用系统保留名称',
  fileExists: '目标文件已存在，请更换文件名或直接打开编辑',
  editConflict: '文件已在磁盘上被修改，请重新载入后再保存',
  permissionDenied: '没有权限写入工作区文件',
  writeFailed: '无法保存工作区文件',
  tooLargePrefix: 'Markdown 文件超过编辑上限'
} as const;

export const MARKDOWN_EDITOR_TOO_LARGE_PREFIX = MARKDOWN_EDITOR_ERRORS.tooLargePrefix;
