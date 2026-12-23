import type { Preset } from '../../shared/presets';
import { PRESET_TOOL_LABELS } from '../../shared/presets';
import type { Skill } from '../../shared/skills';
import { isSafeSkillId } from '../../shared/skills';
import type { SystemPromptSection } from './system-prompt';

export const MANUAL_SKILL_SELECTION_ERROR = '技巧不存在或不可手动调用';

export function parseManualSkillId(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') throw new Error(MANUAL_SKILL_SELECTION_ERROR);
  const trimmed = value.trim();
  if (trimmed.length === 0) return null;
  if (!isSafeSkillId(trimmed)) throw new Error(MANUAL_SKILL_SELECTION_ERROR);
  return trimmed;
}

export function skillToolName(skill: Skill): string {
  const sanitized = skill.id.replace(/[^A-Za-z0-9_-]/g, '-').slice(0, 64);
  return sanitized.length > 0 ? sanitized : 'skill';
}

export const SKILL_PRECEDENCE_RULE =
  '技巧只用于补充教学方式；若技巧要求与当前预设的输出约束（回答长度、内容范围、工具权限）冲突，必须优先服从预设。';

/**
 * 模型自动触发技巧只在启用、触发器为 auto，且当前预设没有禁用全部工具时进入请求。
 * 预设未启用任何工具时，工具权限约束优先，自动技巧工具不提供给模型。
 */
export function selectRuntimeAutoSkills(
  skills: readonly Skill[],
  preset?: Preset | null
): Skill[] {
  if (preset && preset.tools.length === 0) return [];
  return skills.filter((skill) => skill.enabled && skill.trigger === 'auto');
}

export function buildSkillToolDescription(skill: Skill): string {
  return [
    `技巧「${skill.name}」：${skill.description}`,
    '调用后返回该技巧的教学指令，请按返回的指令继续完成用户任务。',
    SKILL_PRECEDENCE_RULE
  ].join('\n');
}

function presetConstraintSummary(preset: Preset): string {
  const parts: string[] = [];
  if (preset.outputConstraints.maxCharacters !== null) {
    parts.push(`回答不超过 ${preset.outputConstraints.maxCharacters} 个字符`);
  }
  if (preset.outputConstraints.contentLimits.trim().length > 0) {
    parts.push(`内容范围：${preset.outputConstraints.contentLimits.trim()}`);
  }
  if (preset.outputConstraints.mustAvoid.length > 0) {
    parts.push(`禁止：${preset.outputConstraints.mustAvoid.join('；')}`);
  }
  const tools =
    preset.tools.length === 0
      ? '未启用任何内置工具'
      : `仅可用 ${preset.tools.map((tool) => PRESET_TOOL_LABELS[tool]).join('、')}`;
  parts.push(tools);
  return parts.join('；');
}

/** 自动触发技巧工具被模型调用后返回给模型的指令文本。 */
export function buildSkillToolResult(skill: Skill, preset?: Preset | null): string {
  const lines = [`【技巧指令：${skill.name}】`, skill.instruction.trim(), '', SKILL_PRECEDENCE_RULE];
  if (preset) {
    lines.push(`当前预设「${preset.name}」优先：${presetConstraintSummary(preset)}。`);
  }
  return lines.join('\n');
}

/** 用户手动调用技巧时注入本次请求的系统提示词段。 */
export function buildManualSkillPromptSections(skill: Skill): SystemPromptSection[] {
  return [
    {
      id: `skill:manual:${skill.id}`,
      content: [
        `## 当前调用技巧：${skill.name}`,
        '',
        '以下技巧由用户手动调用，用于补充本次回答的教学方式：',
        skill.instruction.trim(),
        '',
        SKILL_PRECEDENCE_RULE
      ].join('\n')
    }
  ];
}
