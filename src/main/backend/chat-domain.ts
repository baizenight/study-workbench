import {
  MAX_CHAT_ATTACHMENTS,
  validateChatAttachment,
  validateChatAttachmentInput,
  type ChatAttachment,
  type ChatAttachmentInput,
  type ChatAttachmentKind
} from '../../shared/attachments';
import {
  DEFAULT_THREAD_TITLE,
  DOSSIER_REFERENCE_ID,
  MAX_CHAT_MESSAGE_LENGTH,
  MAX_CHAT_REFERENCES,
  MAX_REFERENCE_LOCATOR_LENGTH,
  MAX_THREAD_TITLE_LENGTH,
  type ChatErrorCode,
  type ChatMessage,
  type ChatReference,
  type ChatReferenceKind,
  type ChatScope,
  type ChatSnapshot,
  type ChatThread,
  type ChatThreadState
} from '../../shared/chat';
import { isMode } from '../../shared/domain';
import type { AgentRuntimeAttachment, AgentRuntimeMessage } from './agent-runtime';

export const SAFE_CHAT_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const ERROR_CODES: readonly ChatErrorCode[] = [
  'network',
  'auth',
  'model-not-found',
  'model-config',
  'unknown'
];

export function isChatRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function parseScope(input: unknown): ChatScope {
  if (!isChatRecord(input)) {
    throw new Error('参数无效');
  }
  if (!isMode(input.mode)) {
    throw new Error('工作区模式无效');
  }
  if (typeof input.workspaceId !== 'string' || !SAFE_CHAT_ID.test(input.workspaceId)) {
    throw new Error('工作区不存在');
  }
  return { mode: input.mode, workspaceId: input.workspaceId };
}

export function parseThreadRequest(input: unknown): { scope: ChatScope; threadId: string } {
  const record = requireRecord(input);
  return {
    scope: parseScope(record),
    threadId: requireThreadId(record.threadId)
  };
}

export function requireRecord(input: unknown): Record<string, unknown> {
  if (!isChatRecord(input)) {
    throw new Error('参数无效');
  }
  return input;
}

export function requireThreadId(value: unknown): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new Error('对话线程不存在');
  }
  return value;
}

export function requireMessageId(value: unknown): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new Error('消息不存在');
  }
  return value;
}

export function requireModelConfigId(value: unknown): string | null {
  if (value === null) return null;
  if (typeof value === 'string' && SAFE_CHAT_ID.test(value)) return value;
  throw new Error('模型选择无效');
}

export function requirePresetSelectionId(value: unknown): string {
  if (typeof value === 'string' && SAFE_CHAT_ID.test(value)) return value;
  throw new Error('预设选择无效');
}

export function normalizeCreateTitle(value: unknown): string {
  if (value === undefined || value === null) {
    return DEFAULT_THREAD_TITLE;
  }
  return normalizeRenameTitle(value);
}

export function normalizeRenameTitle(value: unknown): string {
  if (typeof value !== 'string') {
    throw new Error('对话标题不能为空');
  }
  const title = value.trim();
  if (title.length === 0) {
    throw new Error('对话标题不能为空');
  }
  if (title.length > MAX_THREAD_TITLE_LENGTH) {
    throw new Error(`对话标题不能超过 ${MAX_THREAD_TITLE_LENGTH} 个字符`);
  }
  return title;
}

export function normalizeContent(value: unknown, options?: { allowEmpty?: boolean }): string {
  if (typeof value !== 'string') {
    throw new Error('消息不能为空');
  }
  if (value.trim().length === 0 && !options?.allowEmpty) {
    throw new Error('消息不能为空');
  }
  if (value.length > MAX_CHAT_MESSAGE_LENGTH) {
    throw new Error(`消息不能超过 ${MAX_CHAT_MESSAGE_LENGTH} 个字符`);
  }
  return value;
}

const REFERENCE_KINDS: readonly ChatReferenceKind[] = ['library', 'attachment', 'dossier'];

function normalizeReferenceKind(value: unknown): ChatReferenceKind | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value === 'string' && (REFERENCE_KINDS as readonly string[]).includes(value)) {
    return value as ChatReferenceKind;
  }
  throw new Error('资料引用无效');
}

export function normalizeChatReferences(value: unknown): ChatReference[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw new Error('资料引用无效');
  if (value.length > MAX_CHAT_REFERENCES) {
    throw new Error(`资料引用不能超过 ${MAX_CHAT_REFERENCES} 条`);
  }
  const seen = new Set<string>();
  const references: ChatReference[] = [];
  for (const raw of value) {
    if (!isChatRecord(raw)) throw new Error('资料引用无效');
    const kind = normalizeReferenceKind(raw.kind);
    const entryId = raw.entryId;
    if (typeof entryId !== 'string' || !SAFE_CHAT_ID.test(entryId)) {
      throw new Error('资料引用无效');
    }
    if (kind === 'dossier' && entryId !== DOSSIER_REFERENCE_ID) {
      throw new Error('资料引用无效');
    }
    let locator: string | undefined;
    if (raw.locator !== undefined && raw.locator !== null) {
      if (typeof raw.locator !== 'string') throw new Error('资料引用无效');
      const trimmed = raw.locator.trim();
      if (
        trimmed.length === 0 ||
        trimmed.length > MAX_REFERENCE_LOCATOR_LENGTH ||
        /\p{Cc}/u.test(trimmed)
      ) {
        throw new Error('资料引用无效');
      }
      locator = trimmed;
    }
    const normalizedKind = kind === undefined || kind === 'library' ? undefined : kind;
    const key = `${normalizedKind ?? 'library'}\u0000${entryId}\u0000${locator ?? ''}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const reference: ChatReference = { entryId };
    if (normalizedKind !== undefined) reference.kind = normalizedKind;
    if (locator !== undefined) reference.locator = locator;
    references.push(reference);
  }
  return references;
}

/** 校验并规范化待发送附件输入；返回主进程可落盘的规范结果（含字节）。 */
export function normalizeAttachmentInputs(value: unknown): Array<{
  name: string;
  mimeType: string;
  kind: ChatAttachmentKind;
  bytes: Uint8Array;
}> {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw new Error('附件数据无效');
  if (value.length > MAX_CHAT_ATTACHMENTS) {
    throw new Error(`附件数量不能超过 ${MAX_CHAT_ATTACHMENTS} 个`);
  }
  return value.map((raw) => {
    const checked = validateChatAttachmentInput(raw);
    if (!checked.ok) throw new Error(checked.error);
    return {
      name: checked.name,
      mimeType: checked.mimeType,
      kind: checked.kind,
      bytes: checked.bytes
    };
  });
}

export function normalizeAttachmentsInput(value: unknown): ChatAttachmentInput[] {
  return normalizeAttachmentInputs(value) as ChatAttachmentInput[];
}

export function cloneAttachment(attachment: ChatAttachment): ChatAttachment {
  return {
    id: attachment.id,
    name: attachment.name,
    mimeType: attachment.mimeType,
    size: attachment.size,
    kind: attachment.kind
  };
}

export function cloneReference(reference: ChatReference): ChatReference {
  const cloned: ChatReference = { entryId: reference.entryId };
  if (reference.kind !== undefined && reference.kind !== 'library') cloned.kind = reference.kind;
  if (reference.locator !== undefined) cloned.locator = reference.locator;
  return cloned;
}

export function cloneMessage(message: ChatMessage): ChatMessage {
  const cloned: ChatMessage = { ...message };
  if (message.references !== undefined) {
    cloned.references = message.references.map(cloneReference);
  }
  if (message.attachments !== undefined) {
    cloned.attachments = message.attachments.map(cloneAttachment);
  }
  return cloned;
}

export function cloneThread(thread: ChatThread): ChatThread {
  return {
    ...thread,
    messages: thread.messages.map(cloneMessage)
  };
}

export function cloneState(state: ChatThreadState): ChatThreadState {
  return {
    threads: state.threads.map(cloneThread),
    activeThreadId: state.activeThreadId
  };
}

export function toChatSnapshot(scope: ChatScope, state: ChatThreadState): ChatSnapshot {
  return {
    ...cloneState(state),
    mode: scope.mode,
    workspaceId: scope.workspaceId
  };
}

export function findThread(state: ChatThreadState, threadId: string): ChatThread {
  const thread = state.threads.find((item) => item.id === threadId);
  if (!thread) {
    throw new Error('对话线程不存在');
  }
  return thread;
}

export function formatScopeKey(scope: ChatScope): string {
  return `${scope.mode}:${scope.workspaceId}`;
}

export function formatRunKey(scope: ChatScope, threadId: string): string {
  return `${formatScopeKey(scope)}:${threadId}`;
}

export interface NormalizedThreadState {
  state: ChatThreadState;
  changed: boolean;
}

/** 加载持久化状态时修复不可能存在的活跃状态（单进程无运行中的线程）。 */
export function normalizeLoadedState(state: ChatThreadState): NormalizedThreadState {
  let changed = false;
  const threads = state.threads.map((thread) => {
    const messages = thread.messages.map((message) => {
      if (message.status !== 'streaming') {
        return cloneMessage(message);
      }
      changed = true;
      if (message.role === 'assistant') {
        const { errorCode: _errorCode, errorMessage: _errorMessage, ...rest } = message;
        return { ...rest, status: 'stopped' as const };
      }
      return { ...message, status: 'complete' as const };
    });
    return { ...cloneThread(thread), messages };
  });

  const activeThreadId =
    state.activeThreadId !== null &&
    state.activeThreadId !== undefined &&
    threads.some((thread) => thread.id === state.activeThreadId)
      ? state.activeThreadId
      : (threads[0]?.id ?? null);
  if (activeThreadId !== state.activeThreadId) {
    changed = true;
  }

  return {
    state: { threads, activeThreadId },
    changed
  };
}

function parseMessage(raw: unknown, seenIds: Set<string>): ChatMessage | null {
  if (!isChatRecord(raw)) return null;
  const { id, role, content, status, createdAt } = raw;
  if (typeof id !== 'string' || id.trim().length === 0 || seenIds.has(id)) return null;
  if (role !== 'user' && role !== 'assistant') return null;
  if (typeof content !== 'string') return null;
  if (status !== 'complete' && status !== 'streaming' && status !== 'stopped' && status !== 'error') {
    return null;
  }
  if (typeof createdAt !== 'string') return null;

  const message: ChatMessage = { id, role, content, status, createdAt };
  if (raw.attempt !== undefined) {
    if (typeof raw.attempt !== 'number' || !Number.isInteger(raw.attempt) || raw.attempt < 1) {
      return null;
    }
    message.attempt = raw.attempt;
  }
  if (raw.replyToMessageId !== undefined) {
    if (typeof raw.replyToMessageId !== 'string' || raw.replyToMessageId.trim().length === 0) {
      return null;
    }
    message.replyToMessageId = raw.replyToMessageId;
  }
  if (raw.errorCode !== undefined) {
    if (typeof raw.errorCode !== 'string' || !ERROR_CODES.includes(raw.errorCode as ChatErrorCode)) {
      return null;
    }
    message.errorCode = raw.errorCode as ChatErrorCode;
  }
  if (raw.errorMessage !== undefined) {
    if (typeof raw.errorMessage !== 'string') return null;
    message.errorMessage = raw.errorMessage;
  }
  if (raw.references !== undefined) {
    try {
      const references = normalizeChatReferences(raw.references);
      if (references.length > 0) message.references = references;
    } catch {
      return null;
    }
  }
  if (raw.attachments !== undefined) {
    const attachments = parseStoredAttachments(raw.attachments);
    if (attachments === null) return null;
    if (attachments.length > 0) message.attachments = attachments;
  }
  seenIds.add(id);
  return message;
}

function parseStoredAttachments(value: unknown): ChatAttachment[] | null {
  if (!Array.isArray(value) || value.length > MAX_CHAT_ATTACHMENTS) return null;
  const attachments: ChatAttachment[] = [];
  for (const raw of value) {
    if (!isChatRecord(raw)) return null;
    const id = raw.id;
    if (typeof id !== 'string' || !SAFE_CHAT_ID.test(id)) return null;
    const checked = validateChatAttachment(raw.name, raw.mimeType, raw.size as number);
    if (!checked.ok) return null;
    if (raw.kind !== undefined && raw.kind !== checked.kind) return null;
    if (typeof raw.size !== 'number' || !Number.isInteger(raw.size)) return null;
    attachments.push({
      id,
      name: checked.name,
      mimeType: checked.mimeType,
      size: raw.size,
      kind: checked.kind
    });
  }
  return attachments;
}

function parseThread(raw: unknown, seenThreadIds: Set<string>): ChatThread | null {
  if (!isChatRecord(raw)) return null;
  const { id, title, createdAt, updatedAt, messages } = raw;
  if (typeof id !== 'string' || id.trim().length === 0 || seenThreadIds.has(id)) return null;
  if (typeof title !== 'string' || typeof createdAt !== 'string' || typeof updatedAt !== 'string') {
    return null;
  }
  if (!Array.isArray(messages)) return null;
  const seenMessageIds = new Set<string>();
  const parsedMessages: ChatMessage[] = [];
  for (const message of messages) {
    const parsed = parseMessage(message, seenMessageIds);
    if (!parsed) return null;
    parsedMessages.push(parsed);
  }
  const thread: ChatThread = { id, title, createdAt, updatedAt, messages: parsedMessages };
  if (raw.modelConfigId !== undefined) {
    if (typeof raw.modelConfigId !== 'string' || !SAFE_CHAT_ID.test(raw.modelConfigId)) {
      return null;
    }
    thread.modelConfigId = raw.modelConfigId;
  }
  if (raw.presetId !== undefined) {
    if (typeof raw.presetId !== 'string' || !SAFE_CHAT_ID.test(raw.presetId)) {
      return null;
    }
    thread.presetId = raw.presetId;
  }
  seenThreadIds.add(id);
  return thread;
}

export function parseThreadState(value: unknown): ChatThreadState | null {
  if (!isChatRecord(value) || !Array.isArray(value.threads)) {
    return null;
  }
  if (
    value.activeThreadId !== undefined &&
    value.activeThreadId !== null &&
    typeof value.activeThreadId !== 'string'
  ) {
    return null;
  }
  const seenThreadIds = new Set<string>();
  const threads: ChatThread[] = [];
  for (const rawThread of value.threads) {
    const parsed = parseThread(rawThread, seenThreadIds);
    if (!parsed) return null;
    threads.push(parsed);
  }
  return {
    threads,
    activeThreadId: (value.activeThreadId as string | null | undefined) ?? null
  };
}

export function buildRuntimeMessages(
  messages: readonly ChatMessage[],
  attachmentBytes?: ReadonlyMap<string, Uint8Array>
): AgentRuntimeMessage[] {
  return messages
    .filter(
      (message) =>
        message.role === 'user' || (message.role === 'assistant' && message.status === 'complete')
    )
    .map((message) => {
      const runtimeMessage: AgentRuntimeMessage = { role: message.role, content: message.content };
      if (message.role === 'user' && message.attachments !== undefined && attachmentBytes) {
        const attachments: AgentRuntimeAttachment[] = [];
        for (const attachment of message.attachments) {
          const bytes = attachmentBytes.get(attachment.id);
          if (bytes) attachments.push({ ...cloneAttachment(attachment), bytes });
        }
        if (attachments.length > 0) runtimeMessage.attachments = attachments;
      }
      return runtimeMessage;
    });
}

/** 收集消息中所有附件元数据；用于发送/重试前批量读取当前工作区内的附件二进制。 */
export function collectMessageAttachments(messages: readonly ChatMessage[]): ChatAttachment[] {
  const seen = new Set<string>();
  const result: ChatAttachment[] = [];
  for (const message of messages) {
    if (message.role !== 'user' || message.attachments === undefined) continue;
    for (const attachment of message.attachments) {
      if (seen.has(attachment.id)) continue;
      seen.add(attachment.id);
      result.push(cloneAttachment(attachment));
    }
  }
  return result;
}

export interface RetryTarget {
  target: ChatMessage;
  userMessage: ChatMessage;
  contextMessages: ChatMessage[];
}

/** 仅允许重试线程中最新一条助手消息，并截断上下文到其对应的用户消息轮次。 */
export function resolveRetryTarget(thread: ChatThread, messageId: string): RetryTarget {
  const index = thread.messages.findIndex((message) => message.id === messageId);
  if (index === -1) {
    throw new Error('消息不存在');
  }
  const target = thread.messages[index]!;
  if (target.role !== 'assistant' || (target.status !== 'error' && target.status !== 'stopped')) {
    throw new Error('该消息不可重试');
  }
  if (index !== thread.messages.length - 1) {
    throw new Error('仅支持重试最新的助手消息');
  }
  let userIndex = -1;
  for (let cursor = index - 1; cursor >= 0; cursor -= 1) {
    if (thread.messages[cursor]?.role === 'user') {
      userIndex = cursor;
      break;
    }
  }
  if (userIndex === -1) {
    throw new Error('找不到可重试的用户消息');
  }
  return {
    target,
    userMessage: thread.messages[userIndex]!,
    contextMessages: thread.messages.slice(0, userIndex + 1)
  };
}
