import { chatErrorMessage, type ChatErrorCode } from '../../shared/chat';
import type { Preset } from '../../shared/presets';
import type { ProviderTemplateId } from '../../shared/providers';

export interface AgentRuntimeMessage {
  role: 'user' | 'assistant';
  content: string;
}

/**
 * 模型解析结果：包含仅在主进程内使用的 API Key。
 * 绝不可写入渲染进程快照、日志、事件或错误消息。
 */
export interface AgentRuntimeModelConfig {
  readonly configId: string;
  readonly name: string;
  readonly providerTemplateId: ProviderTemplateId;
  readonly baseUrl: string;
  readonly model: string;
  readonly apiKey: string | null;
}

export type ChatModelResolver = (modelConfigId: string | null) => Promise<AgentRuntimeModelConfig>;

export interface AgentRuntimeToolExecutionContext {
  signal?: AbortSignal;
}

/**
 * 应用内工具：由主进程执行，资料正文只能作为工具结果返回给模型，
 * 不得作为系统指令。运行时（AI SDK / Mock）负责在需要时调用。
 */
export interface AgentRuntimeTool {
  name: string;
  description: string;
  /** JSON Schema（对象）描述工具参数。 */
  inputSchema: Record<string, unknown>;
  execute(
    input: unknown,
    context?: AgentRuntimeToolExecutionContext
  ): Promise<string> | string;
}

export interface AgentRuntimeRequest {
  threadId: string;
  messages: AgentRuntimeMessage[];
  /** 同一用户消息的第几次回答尝试，从 1 开始；重试时递增。 */
  attempt: number;
  signal: AbortSignal;
  /** 由主进程解析的模型配置；未提供时真实适配器会以配置缺失错误结束。 */
  model?: AgentRuntimeModelConfig;
  /** 由系统提示词拼装得到的提示词；Mock 可忽略，真实适配器必用。 */
  systemPrompt?: string;
  /** 当前线程生效的预设（只读快照），用于运行时按预设约束与工具权限执行。 */
  preset?: Preset;
  /** 本轮用户显式触发后启用的应用内工具；未触发或权限关闭时省略。 */
  tools?: readonly AgentRuntimeTool[];
}

/**
 * 统一 Agent 运行时接口。主进程中的一切对话模型调用都只依赖这个接口；
 * Mock 运行时与真实 AI SDK 适配器实现同一接口，可互换。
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
