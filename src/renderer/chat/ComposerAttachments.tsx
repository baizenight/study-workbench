import { useRef, type ChangeEvent } from 'react';
import {
  CHAT_ATTACHMENT_ACCEPT,
  CHAT_ATTACHMENT_KIND_LABELS,
  type ChatAttachment
} from '../../shared/attachments';
import { DOSSIER_REFERENCE_TITLE, type ChatReference } from '../../shared/chat';
import { formatFileSize } from '../../shared/library-limits';
import { useChat } from './ChatProvider';

/** 从粘贴事件提取图片/文件（用于截图与文件粘贴）；纯文本粘贴不在其中，保持默认输入行为。 */
export function collectPastedFiles(data: DataTransfer | null): File[] {
  if (!data) return [];
  const files: File[] = [];
  const seen = new Set<File>();
  const push = (file: File | null): void => {
    if (!file || seen.has(file)) return;
    seen.add(file);
    files.push(file);
  };
  if (data.files && data.files.length > 0) {
    for (const file of Array.from(data.files)) push(file);
  }
  if (files.length === 0 && data.items) {
    for (const item of Array.from(data.items)) {
      if (item.kind === 'file') push(item.getAsFile());
    }
  }
  return files;
}

/** 从拖拽事件提取文件（文件管理器拖入或浏览器拖入的截图）。 */
export function collectDroppedAttachmentFiles(data: DataTransfer | null): File[] {
  if (!data || !data.files) return [];
  return Array.from(data.files);
}

export function AttachmentAddButton({
  disabled,
  onFiles
}: {
  disabled: boolean;
  onFiles(files: File[]): void;
}): React.JSX.Element {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const handleChange = (event: ChangeEvent<HTMLInputElement>): void => {
    const files = event.target.files ? Array.from(event.target.files) : [];
    event.target.value = '';
    if (files.length > 0) onFiles(files);
  };
  return (
    <>
      <button
        type="button"
        className="chat-tool-button chat-attach-button"
        aria-label="添加附件"
        title="添加附件（图片、TXT、MD、PDF、PPTX）"
        disabled={disabled}
        onClick={() => inputRef.current?.click()}
      >
        <span aria-hidden="true">+</span>
      </button>
      <input
        ref={inputRef}
        type="file"
        className="visually-hidden"
        aria-label="选择附件文件"
        accept={CHAT_ATTACHMENT_ACCEPT}
        multiple
        tabIndex={-1}
        disabled={disabled}
        onChange={handleChange}
      />
    </>
  );
}

export function PendingAttachmentChips(): React.JSX.Element | null {
  const { pendingAttachments, removeAttachment } = useChat();
  if (pendingAttachments.length === 0) return null;
  return (
    <div className="chat-attachment-chips" aria-label="待发送附件">
      {pendingAttachments.map((attachment) => (
        <span className="chat-attachment-chip" key={attachment.localId}>
          {attachment.previewUrl ? (
            <img
              className="chat-attachment-thumb"
              src={attachment.previewUrl}
              alt={`附件预览 ${attachment.name}`}
            />
          ) : (
            <span className="chat-attachment-kind">
              {CHAT_ATTACHMENT_KIND_LABELS[attachment.kind]}
            </span>
          )}
          <span className="chat-attachment-name" title={attachment.name}>
            {attachment.name}
          </span>
          <span className="chat-attachment-size">{formatFileSize(attachment.size)}</span>
          <button
            type="button"
            className="chat-reference-chip-remove"
            aria-label={`移除附件 ${attachment.name}`}
            title="移除附件"
            onClick={() => removeAttachment(attachment.localId)}
          >
            ×
          </button>
        </span>
      ))}
    </div>
  );
}

function referenceDisplay(
  reference: ChatReference,
  attachments: readonly ChatAttachment[]
): string {
  if (reference.kind === 'dossier') {
    return `《${DOSSIER_REFERENCE_TITLE}》${reference.locator ? `· ${reference.locator}` : ''}`;
  }
  if (reference.kind === 'attachment') {
    const attachment = attachments.find((item) => item.id === reference.entryId);
    const name = attachment?.name ?? reference.entryId;
    return `《${name}》${reference.locator ? `· ${reference.locator}` : ''}`;
  }
  return `${reference.locator ? `引用位置：${reference.locator}` : '引用了资料库条目'}`;
}

/** 用户消息上的附件与引用元数据展示（来源为持久化消息，不是待发送状态）。 */
export function MessageAttachmentAndReferenceChips({
  attachments,
  references
}: {
  attachments?: readonly ChatAttachment[];
  references?: readonly ChatReference[];
}): React.JSX.Element | null {
  const attachmentList = attachments ?? [];
  const referenceList = references ?? [];
  if (attachmentList.length === 0 && referenceList.length === 0) return null;
  return (
    <div className="chat-message-extra">
      {attachmentList.length > 0 ? (
        <div className="chat-attachment-chips" aria-label="消息附件">
          {attachmentList.map((attachment) => (
            <span className="chat-attachment-chip" key={attachment.id}>
              <span className="chat-attachment-kind">
                {CHAT_ATTACHMENT_KIND_LABELS[attachment.kind]}
              </span>
              <span className="chat-attachment-name" title={attachment.name}>
                {attachment.name}
              </span>
              <span className="chat-attachment-size">{formatFileSize(attachment.size)}</span>
            </span>
          ))}
        </div>
      ) : null}
      {referenceList.length > 0 ? (
        <div className="chat-reference-chips" aria-label="消息引用">
          {referenceList.map((reference) => (
            <span
              className="chat-reference-chip"
              key={`${reference.kind ?? ''}\u0000${reference.entryId}\u0000${reference.locator ?? ''}`}
            >
              {referenceDisplay(reference, attachmentList)}
            </span>
          ))}
        </div>
      ) : null}
    </div>
  );
}
