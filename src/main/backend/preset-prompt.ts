import type { Preset } from '../../shared/presets';
import type { SystemPromptSection } from './system-prompt';
import {
  PRESET_TOOL_DESCRIPTIONS,
  PRESET_TOOL_LABELS
} from '../../shared/presets';

function outputConstraintLines(preset: Preset): string[] {
  const constraints = preset.outputConstraints;
  const lines: string[] = [];
  if (constraints.maxCharacters !== null) {
    lines.push(`- 回答长度：不超过 ${constraints.maxCharacters} 个字符`);
  }
  if (constraints.contentLimits.trim().length > 0) {
    lines.push(`- 输出内容限制：${constraints.contentLimits.trim()}`);
  }
  if (constraints.style.trim().length > 0) {
    lines.push(`- 回答风格：${constraints.style.trim()}`);
  }
  if (constraints.mustInclude.length > 0) {
    lines.push(`- 必须包含：${constraints.mustInclude.join('；')}`);
  }
  if (constraints.mustAvoid.length > 0) {
    lines.push(`- 禁止内容：${constraints.mustAvoid.join('；')}`);
  }
  return lines;
}

function toolsSection(preset: Preset): string {
  if (preset.tools.length === 0) {
    return ['## 工具权限', '- 当前预设未启用任何内置工具，不要调用或声称调用工具。'].join(
      '\n'
    );
  }
  const lines = ['## 工具权限', '仅可使用以下已启用的内置工具，未列出的工具不可用：'];
  for (const tool of preset.tools) {
    lines.push(`- ${PRESET_TOOL_LABELS[tool]}：${PRESET_TOOL_DESCRIPTIONS[tool]}`);
  }
  return lines.join('\n');
}

/**
 * 把预设的学习策略、输出约束与工具权限渲染成独立的系统提示词段。
 * 预设只声明能力边界，不自动注入资料库、学习档案或任何用户资料。
 */
export function buildPresetPromptSections(preset: Preset): SystemPromptSection[] {
  const sections: SystemPromptSection[] = [];
  const prompt = preset.prompt.trim();
  if (prompt.length > 0) {
    sections.push({
      id: 'preset:strategy',
      content: [`## 当前预设：${preset.name}`, '', prompt].join('\n')
    });
  }
  const constraintLines = outputConstraintLines(preset);
  if (constraintLines.length > 0) {
    sections.push({
      id: 'preset:output-constraints',
      content: ['## 输出约束', ...constraintLines].join('\n')
    });
  }
  sections.push({
    id: 'preset:tools',
    content: toolsSection(preset)
  });
  return sections;
}
