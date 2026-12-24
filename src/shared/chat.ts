import type { Mode } from './domain';
import type { ChatAttachment, ChatAttachmentInput } from './attachments';

export { MAX_CHAT_ATTACHMENTS } from './attachments';

export const MAX_THREAD_TITLE_LENGTH = 60;
export const MAX_CHAT_MESSAGE_LENGTH = 20000;
export const DEFAULT_THREAD_TITLE = '新对话';
export const MAX_CHAT_REFERENCES = 10;
export const MAX_REFERENCE_LOCATOR_LENGTH = 120;

export type ChatMessageRole = 'user' | 'assistant';
export type ChatMessageStatus = 'complete' | 'streaming' | 'stopped' | 'error';
export type ChatErrorCode =
  | 'network'
  | 'auth'
  | 'model-not-found'
  | 'model-config'
  | 'unknown';

export type ChatReferenceKind = 'library' | 'attachment' | 'dossier';

/** 学习档案引用固定使用该条目 ID（由当前工作区的学习档案.md 提供内容）。 */
export const DOSSIER_REFERENCE_ID = 'dossier';
export const DOSSIER_REFERENCE_TITLE = '学习档案';

/** 用户通过 @/选择器主动附加的引用（仅元数据，不含正文）。省略 kind 视为资料库资料。 */
export interface ChatReference {
  kind?: ChatReferenceKind;
  entryId: string;
  locator?: string;
}

export interface ChatMessage {
  id: string;
  role: ChatMessageRole;
  content: string;
  status: ChatMessageStatus;
  createdAt: string;
  attempt?: number;
  replyToMessageId?: string;
  errorCode?: ChatErrorCode;
  errorMessage?: string;
  /** 用户消息携带的显式资料引用，用于本轮检索与失败重试；助手消息不保存资料正文。 */
  references?: ChatReference[];
  /** 用户消息携带并已落盘到当前工作区的附件元数据（二进制不进入线程快照）。 */
  attachments?: ChatAttachment[];
}

export interface ChatThread {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  messages: ChatMessage[];
  /** 线程当前选用的模型配置；省略表示跟随应用默认模型。 */
  modelConfigId?: string;
  /** 线程当前选用的预设；省略表示使用默认预设（通用）。 */
  presetId?: string;
}

export interface ChatScope {
  mode: Mode;
  workspaceId: string;
}

export interface ChatThreadState {
  threads: ChatThread[];
  activeThreadId: string | null;
}

export interface ChatSnapshot extends ChatThreadState {
  mode: Mode;
  workspaceId: string;
}

export type ChatStreamEvent =
  | {
      type: 'message-delta';
      mode: Mode;
      workspaceId: string;
      threadId: string;
      messageId: string;
      delta: string;
    }
  | {
      type: 'message-updated';
      mode: Mode;
      workspaceId: string;
      threadId: string;
      message: ChatMessage;
    };

const CHAT_ERROR_MESSAGES: Record<ChatErrorCode, string> = {
  network: '网络连接失败，请检查网络后重试',
  auth: '鉴权失败，请检查 API Key 或登录状态后重试',
  'model-not-found': '模型不存在或不可用，请检查模型配置后重试',
  'model-config': '模型配置缺失或不完整，请先在「个人 → 模型设置」中补全配置后重试',
  unknown: '生成回答时出现未知错误，请重试'
};

export function chatErrorMessage(code: ChatErrorCode): string {
  return CHAT_ERROR_MESSAGES[code] ?? CHAT_ERROR_MESSAGES.unknown;
}
