import { chatErrorMessage, type ChatErrorCode } from '../../shared/chat';

export interface AgentRuntimeMessage {
  role: 'user' | 'assistant';
  content: string;
}

export interface AgentRuntimeRequest {
  threadId: string;
  messages: AgentRuntimeMessage[];
  /** 同一用户消息的第几次回答尝试，从 1 开始；重试时递增。 */
  attempt: number;
  signal: AbortSignal;
}

/**
 * 统一 Agent 运行时接口。主进程中的一切模型调用都只依赖这个接口；
 * 本票先提供确定性的 Mock 实现，后续真实适配器（AI SDK 等）只需实现同一接口。
 */
export interface AgentRuntime {
  stream(request: AgentRuntimeRequest): AsyncIterable<string>;
}

export class AgentRuntimeError extends Error {
  readonly code: ChatErrorCode;

  constructor(code: ChatErrorCode, message?: string) {
    super(message ?? chatErrorMessage(code));
    this.name = 'AgentRuntimeError';
    this.code = code;
  }
}

export function isAbortError(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;
  const candidate = error as { name?: unknown; code?: unknown };
  return candidate.name === 'AbortError' || candidate.code === 'ABORT_ERR';
}
