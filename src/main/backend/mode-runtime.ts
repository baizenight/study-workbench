import type { Mode } from '../../shared/domain';
import type { AgentRuntime } from './agent-runtime';
import {
  CHAT_BASE_SYSTEM_PROMPT,
  type SystemPromptExtensionPoint
} from './system-prompt';

/**
 * 单个模式的对话运行时能力。
 * 后续模式启用对话时，通过注册自己的执行器、基础提示词与预设/技能扩展点接入，
 * 不需要改动 ChatService 中的模式分支或界面。
 */
export interface ModeChatRuntime {
  readonly executor: AgentRuntime;
  readonly basePrompt: string;
  readonly presets?: SystemPromptExtensionPoint;
  readonly skills?: SystemPromptExtensionPoint;
}

export interface ModeDefinition<TMode extends string = Mode> {
  readonly mode: TMode;
  /** null 表示该模式当前不提供可用对话、预设或策略。 */
  readonly chat: ModeChatRuntime | null;
  readonly unavailableReason?: string;
}

export class ModeChatUnavailableError extends Error {
  readonly mode: string;
  readonly reason: string;

  constructor(mode: string, reason: string) {
    super(reason);
    this.name = 'ModeChatUnavailableError';
    this.mode = mode;
    this.reason = reason;
  }
}

export const EXPLORATION_CHAT_UNAVAILABLE_REASON = '探索模式即将上线，暂不开放对话';

/** 模式注册与能力查询的统一入口；ChatService 只通过它获取各模式能力。 */
export class ModeRuntimeRegistry<TMode extends string = Mode> {
  private readonly definitions = new Map<TMode, ModeDefinition<TMode>>();

  register(definition: ModeDefinition<TMode>): this {
    if (!definition || typeof definition !== 'object') {
      throw new Error('模式定义无效');
    }
    const mode = typeof definition.mode === 'string' ? definition.mode.trim() : '';
    if (mode.length === 0) {
      throw new Error('模式无效');
    }
    const typedMode = mode as TMode;
    if (this.definitions.has(typedMode)) {
      throw new Error(`模式已注册：${mode}`);
    }
    if (definition.chat === null) {
      const unavailableReason =
        typeof definition.unavailableReason === 'string'
          ? definition.unavailableReason.trim()
          : '';
      if (unavailableReason.length === 0) {
        throw new Error('未开放对话的模式必须说明原因');
      }
      this.definitions.set(typedMode, {
        mode: typedMode,
        chat: null,
        unavailableReason
      });
      return this;
    }
    if (typeof definition.chat !== 'object' || definition.chat === null) {
      throw new Error('模式对话配置无效');
    }
    if (typeof definition.chat.executor?.stream !== 'function') {
      throw new Error('已开放对话的模式必须提供对话执行器');
    }
    if (typeof definition.chat.basePrompt !== 'string') {
      throw new Error('已开放对话的模式必须提供基础提示词');
    }
    this.definitions.set(typedMode, {
      mode: typedMode,
      chat: definition.chat
    });
    return this;
  }

  tryGet(mode: string): ModeDefinition<TMode> | undefined {
    return this.definitions.get(mode as TMode);
  }

  get(mode: TMode | string): ModeDefinition<TMode> {
    const definition = this.tryGet(mode);
    if (!definition) {
      throw new Error(`模式未注册：${mode}`);
    }
    return definition;
  }

  isChatAvailable(mode: TMode | string): boolean {
    const definition = this.tryGet(mode);
    return definition !== undefined && definition.chat !== null;
  }

  requireChat(mode: TMode | string): ModeChatRuntime {
    const definition = this.get(mode);
    if (!definition.chat) {
      throw new ModeChatUnavailableError(
        definition.mode,
        definition.unavailableReason ?? '该模式暂未开放对话'
      );
    }
    return definition.chat;
  }
}

export interface DefaultModeRegistryOptions {
  readonly examExecutor: AgentRuntime;
  readonly examBasePrompt?: string;
  readonly examPresets?: SystemPromptExtensionPoint;
  readonly examSkills?: SystemPromptExtensionPoint;
  /** 可选：为探索模式注入对话运行时（默认关闭，仅用于后续启用或测试扩展点）。 */
  readonly explorationChat?: ModeChatRuntime;
}

/**
 * 生产默认注册：备考模式接入执行器；探索模式只保留界面骨架，不开放对话/预设/策略。
 */
export function createDefaultModeRegistry(
  options: DefaultModeRegistryOptions
): ModeRuntimeRegistry<Mode> {
  const registry = new ModeRuntimeRegistry<Mode>();
  registry.register({
    mode: 'exam',
    chat: {
      executor: options.examExecutor,
      basePrompt: options.examBasePrompt ?? CHAT_BASE_SYSTEM_PROMPT,
      ...(options.examPresets ? { presets: options.examPresets } : {}),
      ...(options.examSkills ? { skills: options.examSkills } : {})
    }
  });
  registry.register(
    options.explorationChat
      ? { mode: 'exploration', chat: options.explorationChat }
      : {
          mode: 'exploration',
          chat: null,
          unavailableReason: EXPLORATION_CHAT_UNAVAILABLE_REASON
        }
  );
  return registry;
}
