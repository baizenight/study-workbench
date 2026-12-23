/**
 * 右侧栏工作区文件预览的共享类型与纯函数：渲染进程与主进程共用。
 * 所有文件路径均为相对当前工作区根的 POSIX 风格路径，不暴露真实磁盘路径。
 */
import type { Mode } from './domain';
import {
  extensionForFileName,
  mimeTypeForFileName
} from './library';
import { formatFileSize, LIBRARY_MAX_PREVIEW_BYTES } from './library-limits';

export const WORKSPACE_FILE_MAX_PREVIEW_BYTES = LIBRARY_MAX_PREVIEW_BYTES;
export const WORKSPACE_DOSSIER_FILE = '学习档案.md';

export const WORKSPACE_FILE_KINDS = [
  'image',
  'markdown',
  'html',
  'pdf',
  'audio',
  'video',
  'text',
  'unsupported'
] as const;

export type WorkspaceFileKind = (typeof WORKSPACE_FILE_KINDS)[number];

export const WORKSPACE_FILE_GROUPS = [
  'dossier',
  'artifact',
  'library-source',
  'library-digest',
  'library-index'
] as const;

export type WorkspaceFileGroup = (typeof WORKSPACE_FILE_GROUPS)[number];

export interface WorkspaceFileEntry {
  /** 相对当前工作区根的 POSIX 路径；读取时只能传回这里列出的受控路径。 */
  path: string;
  name: string;
  group: WorkspaceFileGroup;
  kind: WorkspaceFileKind;
  size: number;
  modifiedAt: string;
}

export interface WorkspaceFilesSnapshot {
  mode: Mode;
  workspaceId: string;
  files: WorkspaceFileEntry[];
}

export interface WorkspaceFileContent {
  path: string;
  name: string;
  kind: WorkspaceFileKind;
  mimeType: string;
  bytes: Uint8Array;
}

export interface WorkspaceFilesScopeRequest {
  mode: Mode;
  workspaceId: string;
}

export interface ReadWorkspaceFileRequest extends WorkspaceFilesScopeRequest {
  path: string;
}

export interface WorkspaceFilesChangedEvent {
  mode: Mode;
  workspaceId: string;
  snapshot: WorkspaceFilesSnapshot;
}

const IMAGE_EXTENSIONS = new Set([
  '.png',
  '.jpg',
  '.jpeg',
  '.gif',
  '.webp',
  '.bmp',
  '.svg'
]);
const AUDIO_EXTENSIONS = new Set(['.mp3', '.wav', '.m4a', '.aac', '.ogg', '.flac']);
const VIDEO_EXTENSIONS = new Set(['.mp4', '.mov', '.webm', '.mkv', '.avi']);
const TEXT_EXTENSIONS = new Set([
  '.txt',
  '.json',
  '.csv',
  '.yaml',
  '.yml',
  '.log',
  '.xml',
  '.css',
  '.js',
  '.ts',
  '.py',
  '.java',
  '.c',
  '.cpp',
  '.h',
  '.tex'
]);

/** 根据文件名/路径推断预览类型；未知二进制文件归为 unsupported。 */
export function workspaceFileKindForPath(filePath: string): WorkspaceFileKind {
  const extension = extensionForFileName(filePath);
  if (!extension) return 'unsupported';
  if (extension === '.md' || extension === '.markdown') return 'markdown';
  if (extension === '.html' || extension === '.htm') return 'html';
  if (extension === '.pdf') return 'pdf';
  if (IMAGE_EXTENSIONS.has(extension)) return 'image';
  if (AUDIO_EXTENSIONS.has(extension)) return 'audio';
  if (VIDEO_EXTENSIONS.has(extension)) return 'video';
  if (TEXT_EXTENSIONS.has(extension)) return 'text';
  return 'unsupported';
}

export function workspaceFileMimeTypeForPath(
  filePath: string,
  kind: WorkspaceFileKind = workspaceFileKindForPath(filePath)
): string {
  if (kind === 'html') return 'text/html';
  if (kind === 'markdown') return 'text/markdown';
  if (kind === 'text') return 'text/plain';
  return mimeTypeForFileName(filePath);
}

export function workspaceFileTooLargeMessage(size: number): string {
  return `文件超过预览上限（${formatFileSize(WORKSPACE_FILE_MAX_PREVIEW_BYTES)}，当前 ${formatFileSize(size)}），暂不在右侧栏预览。`;
}
