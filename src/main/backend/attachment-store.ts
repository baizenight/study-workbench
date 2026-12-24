import { promises as fs } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import {
  MAX_CHAT_ATTACHMENTS,
  MAX_TOTAL_ATTACHMENT_BYTES,
  isUtf8TextAttachmentMimeType,
  maxBytesForAttachmentKind,
  validateChatAttachmentInput,
  type ChatAttachment,
  type ChatAttachmentInput
} from '../../shared/attachments';
import type { ChatScope } from '../../shared/chat';
import { describeError } from './error-utils';

export interface ChatAttachmentStore {
  save(scope: ChatScope, inputs: readonly ChatAttachmentInput[]): Promise<ChatAttachment[]>;
  read(scope: ChatScope, attachment: ChatAttachment): Promise<Uint8Array>;
  remove(scope: ChatScope, attachments: readonly ChatAttachment[]): Promise<void>;
}

export interface FileChatAttachmentStoreOptions {
  resolveWorkspaceRoot: (scope: ChatScope) => Promise<string>;
  makeId?: () => string;
}

const SAFE_ATTACHMENT_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const ATTACHMENTS_DIR = 'attachments';

function toDomainError(error: unknown, fallback: string): Error {
  const message = describeError(error);
  if (message.startsWith('附件') || message.startsWith('不支持的附件') || message.startsWith('保存附件失败') || message.startsWith('读取附件失败')) {
    return error instanceof Error ? error : new Error(message);
  }
  return new Error(`${fallback}：${message}`);
}

function decodeUtf8Strict(bytes: Uint8Array): string | null {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}

/**
 * 工作区级附件存储：附件落盘到 <workspace>/attachments/<attachmentId>，
 * 原始文件名只保存在消息元数据中，绝不用于拼接磁盘路径。
 */
export class FileChatAttachmentStore implements ChatAttachmentStore {
  private readonly resolveWorkspaceRoot: FileChatAttachmentStoreOptions['resolveWorkspaceRoot'];
  private readonly makeId: () => string;

  constructor(options: FileChatAttachmentStoreOptions) {
    this.resolveWorkspaceRoot = options.resolveWorkspaceRoot;
    this.makeId = options.makeId ?? randomUUID;
  }

  async save(scope: ChatScope, inputs: readonly ChatAttachmentInput[]): Promise<ChatAttachment[]> {
    if (inputs.length > MAX_CHAT_ATTACHMENTS) {
      throw new Error(`附件数量不能超过 ${MAX_CHAT_ATTACHMENTS} 个`);
    }
    const validated = inputs.map((raw) => {
      const checked = validateChatAttachmentInput(raw);
      if (!checked.ok) throw new Error(checked.error);
      return checked;
    });
    let totalBytes = 0;
    for (const item of validated) {
      totalBytes += item.bytes.byteLength;
      if (isUtf8TextAttachmentMimeType(item.mimeType) && decodeUtf8Strict(item.bytes) === null) {
        throw new Error(`文本附件「${item.name}」不是有效的 UTF-8 文本`);
      }
    }
    if (totalBytes > MAX_TOTAL_ATTACHMENT_BYTES) {
      throw new Error('附件总大小超过上限');
    }
    if (validated.length === 0) return [];

    let root: string;
    try {
      root = await this.resolveWorkspaceRoot(scope);
    } catch (error) {
      throw toDomainError(error, '保存附件失败');
    }
    const directory = path.join(root, ATTACHMENTS_DIR);
    const written: string[] = [];
    const saved: ChatAttachment[] = [];
    try {
      await fs.mkdir(directory, { recursive: true });
      for (const item of validated) {
        const id = this.makeId();
        if (!SAFE_ATTACHMENT_ID.test(id)) throw new Error('保存附件失败：附件标识无效');
        const target = path.join(directory, id);
        await fs.writeFile(target, item.bytes, { flag: 'wx' });
        written.push(target);
        saved.push({
          id,
          name: item.name,
          mimeType: item.mimeType,
          size: item.bytes.byteLength,
          kind: item.kind
        });
      }
      return saved;
    } catch (error) {
      await Promise.all(written.map((target) => fs.rm(target, { force: true }).catch(() => undefined)));
      throw toDomainError(error, '保存附件失败');
    }
  }

  async read(scope: ChatScope, attachment: ChatAttachment): Promise<Uint8Array> {
    if (!attachment || !SAFE_ATTACHMENT_ID.test(attachment.id)) {
      throw new Error('读取附件失败：附件标识无效');
    }
    const limit = maxBytesForAttachmentKind(attachment.kind);
    let root: string;
    try {
      root = await this.resolveWorkspaceRoot(scope);
    } catch (error) {
      throw toDomainError(error, '读取附件失败');
    }
    const target = path.join(root, ATTACHMENTS_DIR, attachment.id);
    try {
      const stat = await fs.lstat(target);
      if (stat.isSymbolicLink() || !stat.isFile()) {
        throw new Error('读取附件失败：附件文件无效');
      }
      if (stat.size > limit) throw new Error('读取附件失败：附件超过大小上限');
      return new Uint8Array(await fs.readFile(target));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        throw new Error(`读取附件失败：附件「${attachment.name}」文件缺失`);
      }
      throw toDomainError(error, '读取附件失败');
    }
  }

  async remove(scope: ChatScope, attachments: readonly ChatAttachment[]): Promise<void> {
    if (attachments.length === 0) return;
    let root: string;
    try {
      root = await this.resolveWorkspaceRoot(scope);
    } catch (error) {
      throw toDomainError(error, '清理附件失败');
    }
    const failures: unknown[] = [];
    await Promise.all(
      attachments.map(async (attachment) => {
        if (!SAFE_ATTACHMENT_ID.test(attachment.id)) return;
        try {
          await fs.rm(path.join(root, ATTACHMENTS_DIR, attachment.id), { force: true });
        } catch (error) {
          failures.push(error);
        }
      })
    );
    if (failures.length > 0) throw toDomainError(failures[0], '清理附件失败');
  }
}
