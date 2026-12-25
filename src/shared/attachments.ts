/**
 * 对话附件共享边界：渲染进程选文件/粘贴前与主进程落盘前使用同一套校验。
 * 接受图片、多文本以及票 13 支持的 PDF/PPTX 文件（可被显式引用为资料）。
 */
import { formatFileSize } from './library-limits';

export const MAX_CHAT_ATTACHMENTS = 5;
export const MAX_CHAT_ATTACHMENT_NAME_LENGTH = 120;
export const MAX_IMAGE_ATTACHMENT_BYTES = 5 * 1024 * 1024;
export const MAX_TEXT_ATTACHMENT_BYTES = 1024 * 1024;
export const MAX_TOTAL_ATTACHMENT_BYTES = 8 * 1024 * 1024;

export const CHAT_ATTACHMENT_ACCEPT =
  'image/png,image/jpeg,image/webp,image/gif,text/plain,text/markdown,application/pdf,application/vnd.openxmlformats-officedocument.presentationml.presentation,.txt,.md,.markdown,.pdf,.pptx';

export const CHAT_ATTACHMENT_KINDS = ['image', 'text'] as const;
export type ChatAttachmentKind = (typeof CHAT_ATTACHMENT_KINDS)[number];

export const CHAT_ATTACHMENT_KIND_LABELS: Record<ChatAttachmentKind, string> = {
  image: '图片',
  text: '文本'
};

/** 随用户消息持久化的附件元数据（不含正文/二进制）。 */
export interface ChatAttachment {
  id: string;
  name: string;
  mimeType: string;
  size: number;
  kind: ChatAttachmentKind;
}

/** 渲染进程发送消息时上送的附件内容；由主进程校验并落盘到当前工作区。 */
export interface ChatAttachmentInput {
  name: string;
  mimeType: string;
  bytes: Uint8Array;
}

export type ChatAttachmentValidation =
  | { ok: true; name: string; mimeType: string; kind: ChatAttachmentKind; size: number }
  | { ok: false; error: string };

const MIME_BY_EXTENSION: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.txt': 'text/plain',
  '.md': 'text/markdown',
  '.markdown': 'text/markdown',
  '.pdf': 'application/pdf',
  '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation'
};

const IMAGE_MIME_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);
const TEXT_MIME_TYPES = new Set([
  'text/plain',
  'text/markdown',
  'application/pdf',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation'
]);

export function isUtf8TextAttachmentMimeType(mimeType: string): boolean {
  const normalized = mimeType.trim().toLowerCase().split(';')[0]?.trim() ?? '';
  return normalized === 'text/plain' || normalized === 'text/markdown';
}

export function attachmentKindForMimeType(mimeType: string): ChatAttachmentKind | null {
  const normalized = mimeType.trim().toLowerCase().split(';')[0]?.trim() ?? '';
  if (IMAGE_MIME_TYPES.has(normalized)) return 'image';
  if (TEXT_MIME_TYPES.has(normalized)) return 'text';
  return null;
}

export function normalizeAttachmentMimeType(name: string, mimeType: unknown): string {
  const raw =
    typeof mimeType === 'string'
      ? (mimeType.trim().toLowerCase().split(';')[0]?.trim() ?? '')
      : '';
  if (raw && raw !== 'application/octet-stream') return raw;
  const index = name.lastIndexOf('.');
  const extension = index > 0 ? name.slice(index).toLowerCase() : '';
  return MIME_BY_EXTENSION[extension] ?? raw;
}

export function maxBytesForAttachmentKind(kind: ChatAttachmentKind): number {
  return kind === 'image' ? MAX_IMAGE_ATTACHMENT_BYTES : MAX_TEXT_ATTACHMENT_BYTES;
}

/** 校验附件名称、类型与大小；返回可用于展示与落盘元数据的结果。 */
export function validateChatAttachment(
  nameValue: unknown,
  mimeTypeValue: unknown,
  size: number
): ChatAttachmentValidation {
  if (typeof nameValue !== 'string') return { ok: false, error: '附件名称无效' };
  const name = nameValue.trim();
  if (!name) return { ok: false, error: '附件名称不能为空' };
  if (name.length > MAX_CHAT_ATTACHMENT_NAME_LENGTH) {
    return { ok: false, error: `附件名称不能超过 ${MAX_CHAT_ATTACHMENT_NAME_LENGTH} 个字符` };
  }
  if (/[\u0000-\u001f\u007f]/.test(name) || /[\\/:*?"<>|]/.test(name)) {
    return { ok: false, error: '附件名称不能包含控制字符或 / \\ : * ? " < > |' };
  }
  const mimeType = normalizeAttachmentMimeType(name, mimeTypeValue);
  const kind = attachmentKindForMimeType(mimeType);
  if (!kind) {
    return {
      ok: false,
      error: `不支持的附件类型：${name}（支持 PNG/JPEG/WebP/GIF、TXT/Markdown、PDF 与 PPTX）`
    };
  }
  if (!Number.isFinite(size) || size <= 0) {
    return { ok: false, error: `附件内容为空：${name}` };
  }
  const limit = maxBytesForAttachmentKind(kind);
  if (size > limit) {
    return {
      ok: false,
      error: `附件「${name}」超过大小上限（${formatFileSize(limit)}，当前 ${formatFileSize(size)}）`
    };
  }
  return { ok: true, name, mimeType, kind, size };
}

export type ChatAttachmentInputValidation =
  | { ok: true; name: string; mimeType: string; kind: ChatAttachmentKind; bytes: Uint8Array }
  | { ok: false; error: string };

/** 校验待发送附件输入（含二进制字节与批量上限）。 */
export function validateChatAttachmentInput(raw: unknown): ChatAttachmentInputValidation {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return { ok: false, error: '附件数据无效' };
  }
  const record = raw as Record<string, unknown>;
  const bytes = record.bytes;
  if (!(bytes instanceof Uint8Array)) return { ok: false, error: '附件数据无效' };
  const checked = validateChatAttachment(record.name, record.mimeType, bytes.byteLength);
  if (!checked.ok) return checked;
  return {
    ok: true,
    name: checked.name,
    mimeType: checked.mimeType,
    kind: checked.kind,
    bytes
  };
}
