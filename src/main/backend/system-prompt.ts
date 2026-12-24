import type { Preset } from '../../shared/presets';
import type { Skill } from '../../shared/skills';

/**
 * 对话系统提示词拼装：基础提示词 + 可组合的预设/技能扩展点。
 * ChatService 提供 resolvePreset 时默认接入预设扩展点；不自动注入
 * 学习档案、资料库或检索内容，这些内容只能在后续票中通过显式扩展接入。
 */

export const CHAT_BASE_SYSTEM_PROMPT = [
  '你是「超级备考学习系统」中的备考学习助手。',
  '请用清晰、准确、循序渐进的中文回答用户的学习问题，必要时给出步骤与例子。',
  '不要编造不存在的资料、引用或用户个人信息；不确定时请如实说明。'
].join('\n');

export interface SystemPromptContext {
  readonly threadId: string;
  /** 当前线程生效的预设；省略表示本次没有可用预设扩展。 */
  readonly preset?: Preset;
  /** 本次用户手动调用的已启用技巧；省略表示未手动调用技巧。 */
  readonly invokedSkill?: Skill | null;
}

export interface SystemPromptSection {
  readonly id: string;
  readonly content: string;
}

/** 预设、技能等扩展内容的组合端口；由 ChatService 或后续票接入具体内容。 */
export interface SystemPromptExtensionPoint {
  collect(context: SystemPromptContext): readonly SystemPromptSection[] | Promise<readonly SystemPromptSection[]>;
}

export interface SystemPromptAssemblerOptions {
  readonly basePrompt?: string;
  /** 预设扩展点；省略表示本次不接入预设内容。 */
  readonly presets?: SystemPromptExtensionPoint;
  /** 技能扩展点占位；省略表示当前没有可用技能。 */
  readonly skills?: SystemPromptExtensionPoint;
}

export type SystemPromptAssembler = (context: SystemPromptContext) => Promise<string>;

function normalizeContent(value: string): string {
  return value.trim();
}

async function collectSections(
  point: SystemPromptExtensionPoint | undefined,
  context: SystemPromptContext
): Promise<string[]> {
  if (!point) return [];
  const sections = await point.collect(context);
  const contents: string[] = [];
  for (const section of sections) {
    const content = normalizeContent(section.content);
    if (content.length > 0) contents.push(content);
  }
  return contents;
}

/**
 * 按「基础提示词 → 预设扩展 → 技能扩展」的固定顺序拼装系统提示词。
 * 各段之间用空行分隔；空扩展点不会留下多余分隔符或标题。
 */
export function createSystemPromptAssembler(
  options: SystemPromptAssemblerOptions = {}
): SystemPromptAssembler {
  const basePrompt = normalizeContent(options.basePrompt ?? CHAT_BASE_SYSTEM_PROMPT);
  return async (context) => {
    const parts: string[] = [];
    if (basePrompt.length > 0) parts.push(basePrompt);
    parts.push(...(await collectSections(options.presets, context)));
    parts.push(...(await collectSections(options.skills, context)));
    return parts.join('\n\n');
  };
}
