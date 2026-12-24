import type { ChatAttachment } from '../../shared/attachments';
import { chatErrorMessage, type ChatErrorCode, type ChatScope } from '../../shared/chat';
import type { ModelCapability } from '../../shared/domain';
import type { Preset, ToolPermissions } from '../../shared/presets';
import type { Skill } from '../../shared/skills';
import type { ProviderTemplateId } from '../../shared/providers';

/** 运行时消息携带的附件（含从当前工作区读取的二进制，仅主进程内使用，绝不透传渲染层）。 */
export interface AgentRuntimeAttachment extends ChatAttachment {
  bytes: Uint8Array;
}

export interface AgentRuntimeMessage {
  role: 'user' | 'assistant';
  content: string;
  attachments?: AgentRuntimeAttachment[];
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
  /** 用户声明的模型能力（vision/audio）；省略视为未启用任何能力。 */
  readonly capabilities?: ModelCapability[];
}

export type ChatModelResolver = (modelConfigId: string | null) => Promise<AgentRuntimeModelConfig>;

export interface AgentRuntimeToolExecutionContext {
  /** 调用方中止信号（用于需要协作取消的应用内工具）。 */
  signal?: AbortSignal;
}

/** 应用内工具返回值：output 回传给模型，displayMarkdown 追加到当前助手消息并随对话渲染。 */
export interface AgentRuntimeToolResult {
  output: unknown;
  displayMarkdown?: string;
}

/** 由主进程按权限注入运行时的应用内工具（绘图、产物写入、显式资料检索等），绝不由模型直接访问文件系统。 */
export interface AgentRuntimeTool {
  name: string;
  description: string;
  /** 传给模型服务商的输入 JSON Schema。 */
  inputSchema: Record<string, unknown>;
  execute(input: unknown): Promise<AgentRuntimeToolResult>;
}

export interface AgentRuntimeToolEvent {
  type: 'tool-result';
  toolName: string;
  toolCallId: string;
  output: unknown;
  displayMarkdown?: string;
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
  /** 用户本次手动调用的已启用技巧；其指令注入系统提示词，不进入自动工具列表。 */
  invokedSkill?: Skill | null;
  /** 当前对话所属工作区作用域，供应用内工具定位产物文件等资源。 */
  scope?: ChatScope;
  /** 本次请求生效的预设工具权限；缺省视为全部关闭（fail-closed）。 */
  toolPermissions?: ToolPermissions;
  /** 已按权限过滤、可供本次运行调用的应用内工具；本轮未触发/未授权时为空数组。 */
  tools?: readonly AgentRuntimeTool[];
  /** 工具执行完成时回调（用于把绘图结果追加到消息）。 */
  onToolEvent?: (event: AgentRuntimeToolEvent) => void | Promise<void>;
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

/** 图片附件缺少视觉能力时的统一可诊断错误文案。 */
export function visionCapabilityMissingMessage(modelName: string): string {
  const name = modelName.trim().length > 0 ? modelName.trim() : '当前模型';
  return `模型「${name}」未启用视觉理解能力，无法理解图片附件，请在「个人 → 模型设置」中启用视觉理解或更换支持图片的模型`;
}

export function messagesContainImageAttachment(messages: readonly AgentRuntimeMessage[]): boolean {
  return messages.some(
    (message) =>
      message.role === 'user' &&
      (message.attachments ?? []).some((attachment) => attachment.kind === 'image')
  );
}

export function isAbortError(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;
  const candidate = error as { name?: unknown; code?: unknown };
  return candidate.name === 'AbortError' || candidate.code === 'ABORT_ERR';
}
