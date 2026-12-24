import { useLayoutEffect, useMemo, useSyncExternalStore } from 'react';
import {
  MAX_CHAT_ATTACHMENTS,
  MAX_TOTAL_ATTACHMENT_BYTES,
  validateChatAttachmentInput,
  type ChatAttachmentKind
} from '../../shared/attachments';

export interface PendingChatAttachment {
  localId: string;
  name: string;
  mimeType: string;
  kind: ChatAttachmentKind;
  size: number;
  bytes: Uint8Array;
  previewUrl?: string;
}

function createPreview(bytes: Uint8Array, mimeType: string): string | undefined {
  if (typeof URL.createObjectURL !== 'function') return;
  try {
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    return URL.createObjectURL(new Blob([copy.buffer], { type: mimeType }));
  } catch {
    return undefined;
  }
}

/** 同一份快照供 React 渲染和发送回调读取。工作区变化时丢弃未完成的文件读取。 */
function createPendingAttachmentStore() {
  let items: PendingChatAttachment[] = [];
  let counter = 0;
  let generation = 0;
  const listeners = new Set<() => void>();

  function replace(next: PendingChatAttachment[]): void {
    for (const item of items) {
      if (item.previewUrl && !next.includes(item)) URL.revokeObjectURL?.(item.previewUrl);
    }
    items = next;
    for (const listener of listeners) listener();
  }

  async function addAttachmentFiles(files: readonly File[]): Promise<string[]> {
    const errors: string[] = [];
    const started = generation;
    for (const file of files) {
      let bytes: Uint8Array;
      try {
        bytes = new Uint8Array(await file.arrayBuffer());
      } catch {
        if (started !== generation) return [];
        errors.push(`读取附件失败：${file.name || '未命名文件'}`);
        continue;
      }
      if (started !== generation) return [];
      if (items.length >= MAX_CHAT_ATTACHMENTS) {
        errors.push(`最多添加 ${MAX_CHAT_ATTACHMENTS} 个附件`);
        break;
      }
      const checked = validateChatAttachmentInput({ name: file.name, mimeType: file.type, bytes });
      if (!checked.ok) {
        errors.push(checked.error);
        continue;
      }
      const totalBytes = items.reduce((sum, item) => sum + item.size, 0);
      if (totalBytes + bytes.byteLength > MAX_TOTAL_ATTACHMENT_BYTES) {
        errors.push(`附件总大小超过上限，无法添加「${checked.name}」`);
        continue;
      }
      const previewUrl = checked.kind === 'image' ? createPreview(bytes, checked.mimeType) : undefined;
      replace([...items, {
        localId: `pending-${++counter}`,
        name: checked.name,
        mimeType: checked.mimeType,
        kind: checked.kind,
        size: bytes.byteLength,
        bytes,
        ...(previewUrl ? { previewUrl } : {})
      }]);
    }
    return errors;
  }

  return {
    getSnapshot: () => items,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    addAttachmentFiles,
    removeAttachment(localId: string) {
      replace(items.filter((item) => item.localId !== localId));
    },
    releaseSentAttachments(sent: readonly PendingChatAttachment[]) {
      replace(items.filter((item) => !sent.includes(item)));
    },
    dispose() {
      generation++;
      replace([]);
    }
  };
}

export function usePendingAttachments(scopeKey: string | null) {
  const store = useMemo(createPendingAttachmentStore, [scopeKey]);
  const pendingAttachments = useSyncExternalStore(store.subscribe, store.getSnapshot);
  useLayoutEffect(() => store.dispose, [store]);
  return {
    pendingAttachments,
    getPendingAttachments: store.getSnapshot,
    addAttachmentFiles: store.addAttachmentFiles,
    removeAttachment: store.removeAttachment,
    releaseSentAttachments: store.releaseSentAttachments
  };
}
