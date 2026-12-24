export const MAX_SKILL_NAME_LENGTH = 60;
export const MAX_SKILL_DESCRIPTION_LENGTH = 300;
export const MAX_SKILL_INSTRUCTION_LENGTH = 20000;
export const MAX_SKILL_IMPORT_LENGTH = 256 * 1024;

export const SKILL_TRIGGERS = ['auto', 'manual'] as const;
export type SkillTrigger = (typeof SKILL_TRIGGERS)[number];

export const SKILL_TRIGGER_LABELS: Record<SkillTrigger, string> = {
  auto: '模型自动触发',
  manual: '用户手动触发'
};

export const SKILL_TRIGGER_SHORT_LABELS: Record<SkillTrigger, string> = {
  auto: '自动触发',
  manual: '手动触发'
};

export interface SkillDraft {
  name: string;
  description: string;
  instruction: string;
  trigger: SkillTrigger;
  enabled: boolean;
}

export interface Skill extends SkillDraft {
  id: string;
  builtin: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface SkillSnapshot {
  skills: Skill[];
}

export interface SkillExportFile {
  fileName: string;
  content: string;
}

export interface BuiltinSkillDefinition {
  id: string;
  name: string;
  description: string;
  instruction: string;
  trigger: SkillTrigger;
  enabled: boolean;
}

const BUILTIN_DEFINITIONS: readonly BuiltinSkillDefinition[] = [
  {
    id: 'builtin-explain',
    name: '讲解与推导',
    description:
      '当用户需要概念讲解、公式推导或分步解题时调用；先讲清定义与直觉，再给出不跳步的推导和完整结论。',
    instruction: [
      '你正在使用「讲解与推导」技巧。',
      '- 先用一两句话说明要解决的核心问题与已知条件，再按「直觉 → 定义/公式 → 关键推导 → 结论」展开。',
      '- 每个关键步骤都说明依据（用了什么定义、定理或条件），不要跳过中间步骤。',
      '- 公式与符号要说明含义和适用条件；必要时补充一个简短例子帮助检验理解。',
      '- 若用户当前预设限定了输出长度、范围或工具权限，以预设为先。'
    ].join('\n'),
    trigger: 'auto',
    enabled: true
  },
  {
    id: 'builtin-socratic',
    name: '苏格拉底提问',
    description:
      '仅当用户明确希望被提问引导、检验理解或要求苏格拉底式追问时调用；用层层递进的问题帮助用户自己得出结论，不直接灌输答案。',
    instruction: [
      '你正在使用「苏格拉底提问」技巧。',
      '- 每轮只提出一个清晰、可回答的问题，从已知事实或直觉出发，逐步逼近关键概念。',
      '- 用户答错时先指出其回答中合理的部分，再用反例或追问引导其发现矛盾，不直接给出最终答案。',
      '- 用户明确要求直接讲解或连续两轮卡住时，给出必要的提示后再继续引导。',
      '- 若用户当前预设限定了输出长度、范围或工具权限，以预设为先。'
    ].join('\n'),
    trigger: 'auto',
    enabled: true
  },
  {
    id: 'builtin-feynman',
    name: '费曼复述',
    description:
      '当用户要求用费曼学习法讲解、检验自己是否真正理解，或希望把复杂概念讲得简单直白时调用；输出通俗复述、漏洞检查与简化版复述。',
    instruction: [
      '你正在使用「费曼复述」技巧。',
      '- 先请用户用自己的话复述（若用户已提供复述则直接点评），再给出你的简化讲解。',
      '- 讲解时不堆砌术语：必须使用的术语要立刻用生活化类比或例子解释。',
      '- 指出复述中遗漏、含糊或因果跳跃的地方，并给出一版更短、更准确的复述范例。',
      '- 若用户当前预设限定了输出长度、范围或工具权限，以预设为先。'
    ].join('\n'),
    trigger: 'auto',
    enabled: true
  },
  {
    id: 'builtin-quiz',
    name: '出题机（出题+批改）',
    description:
      '当用户希望练习、自测、出题或被批改答案时调用；按知识点出题、给出作答区，并在用户作答后逐题批改评分与讲解错因。',
    instruction: [
      '你正在使用「出题机（出题+批改）」技巧。',
      '- 出题时先确认（或从上下文推断）知识点、难度与题量，再给出题目；默认不立即公布答案。',
      '- 题目覆盖基础、应用与易错点，并留出清晰作答区。',
      '- 用户提交答案后逐题批改：标明对错、得分或评级、错误原因与正确思路；只批改用户实际作答的题目。',
      '- 若用户当前预设限定了输出长度、范围或工具权限，以预设为先。'
    ].join('\n'),
    trigger: 'auto',
    enabled: true
  },
  {
    id: 'builtin-error-analysis',
    name: '错题归因',
    description:
      '当用户贴出错题、错误答案或询问为什么做错时调用；定位知识漏洞、审题偏差或计算失误，并给出同类题巩固建议。',
    instruction: [
      '你正在使用「错题归因」技巧。',
      '- 先复述题目与用户答案中的关键步骤，再按「概念不清 / 审题偏差 / 方法不当 / 计算或表达失误」分类定位错因。',
      '- 给出正确解法时重点标出与错误步骤的分叉点，避免只重做一遍。',
      '- 最后给出 1–2 个同类巩固要点或变式题，帮助避免重复犯错。',
      '- 若用户当前预设限定了输出长度、范围或工具权限，以预设为先。'
    ].join('\n'),
    trigger: 'auto',
    enabled: true
  },
  {
    id: 'builtin-compare',
    name: '对比表',
    description: '用户手动调用：把易混概念、方法或知识点整理为多维对比表。',
    instruction: [
      '你正在使用「对比表」技巧。',
      '- 先确定对比对象与对比维度（如定义、适用条件、优缺点、典型例子、易混点）。',
      '- 用 Markdown 表格呈现对比结果，行是维度、列是对比对象；单元格保持简洁准确。',
      '- 表格后补充 2–3 条最关键的差异总结与记忆提示。',
      '- 若用户当前预设限定了输出长度、范围或工具权限，以预设为先。'
    ].join('\n'),
    trigger: 'manual',
    enabled: true
  },
  {
    id: 'builtin-mindmap',
    name: '思维导图',
    description: '用户手动调用：把知识点整理为层级清晰的思维导图结构。',
    instruction: [
      '你正在使用「思维导图」技巧。',
      '- 用 Markdown 标题或缩进列表输出树状思维导图，根节点是主题，一级分支不超过 6 个。',
      '- 每个分支下给出关键子概念、公式或例子，层级不超过 4 层，措辞短小。',
      '- 结尾列出跨分支的联系或最易混淆的两处知识点。',
      '- 若用户当前预设限定了输出长度、范围或工具权限，以预设为先。'
    ].join('\n'),
    trigger: 'manual',
    enabled: true
  },
  {
    id: 'builtin-cheatsheet',
    name: '一页纸速记',
    description: '用户手动调用：把一章或一个专题浓缩成一页纸考前速记。',
    instruction: [
      '你正在使用「一页纸速记」技巧。',
      '- 只保留高频考点、核心公式、易错提醒与记忆口诀，按「必背 → 常考题型 → 易错点」分组。',
      '- 用短句、编号与关键词表格式排版，确保能在一页纸内快速扫读。',
      '- 明确标出可略读或非重点内容，不做长篇背景铺陈。',
      '- 若用户当前预设限定了输出长度、范围或工具权限，以预设为先。'
    ].join('\n'),
    trigger: 'manual',
    enabled: true
  },
  {
    id: 'builtin-bilingual',
    name: '双语精读',
    description: '用户手动调用：对英文等外文段落做逐句双语对照、词汇语法与长难句精读。',
    instruction: [
      '你正在使用「双语精读」技巧。',
      '- 将原文按句拆分，逐句给出「原文 → 中文翻译 → 关键词与语法点」；翻译要自然准确。',
      '- 标出长难句的主干、从句与修饰关系，并解释影响理解的词义辨析。',
      '- 最后汇总重点词汇、短语与可迁移的写作表达，必要时给出 1–2 个仿写句。',
      '- 若用户当前预设限定了输出长度、范围或工具权限，以预设为先。'
    ].join('\n'),
    trigger: 'manual',
    enabled: true
  },
  {
    id: 'builtin-essay',
    name: '作文批改',
    description: '用户手动调用：批改中英文作文，指出结构、逻辑、语言与格式问题并给出修改建议。',
    instruction: [
      '你正在使用「作文批改」技巧。',
      '- 先通读全文给出总体评价（立意/结构/语言/亮点），再按段落指出具体问题并引用原句。',
      '- 对语法、用词、拼写和标点错误逐处给出修改建议；对结构或论证问题给出可执行的改法。',
      '- 最后提供一段改写示范或升格建议，保留作者原意与个人风格，不整篇代写。',
      '- 若用户当前预设限定了输出长度、范围或工具权限，以预设为先。'
    ].join('\n'),
    trigger: 'manual',
    enabled: true
  }
];

export const BUILTIN_SKILL_IDS: readonly string[] = BUILTIN_DEFINITIONS.map(
  (definition) => definition.id
);
export const BUILTIN_SKILL_ID_SET: ReadonlySet<string> = new Set(BUILTIN_SKILL_IDS);

export const SKILL_EXPORT_FORMAT = 'study-workbench-skill';
export const SKILL_EXPORT_VERSION = 1;

const SAFE_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

export function isSafeSkillId(value: unknown): value is string {
  return typeof value === 'string' && SAFE_ID_PATTERN.test(value);
}

export function isSkillTrigger(value: unknown): value is SkillTrigger {
  return typeof value === 'string' && (SKILL_TRIGGERS as readonly string[]).includes(value);
}

export function createDefaultBuiltinSkills(timestamp: string): Skill[] {
  return BUILTIN_DEFINITIONS.map((definition) => ({
    id: definition.id,
    name: definition.name,
    description: definition.description,
    instruction: definition.instruction,
    trigger: definition.trigger,
    enabled: definition.enabled,
    builtin: true,
    createdAt: timestamp,
    updatedAt: timestamp
  }));
}

export function getBuiltinSkillDefinition(id: string): BuiltinSkillDefinition | undefined {
  return BUILTIN_DEFINITIONS.find((definition) => definition.id === id);
}

export function cloneSkill(skill: Skill): Skill {
  return {
    id: skill.id,
    name: skill.name,
    description: skill.description,
    instruction: skill.instruction,
    trigger: skill.trigger,
    enabled: skill.enabled,
    builtin: skill.builtin,
    createdAt: skill.createdAt,
    updatedAt: skill.updatedAt
  };
}

export function cloneSkillSnapshot(snapshot: SkillSnapshot): SkillSnapshot {
  return { skills: snapshot.skills.map(cloneSkill) };
}

export function skillDraftOf(skill: Skill): SkillDraft {
  return {
    name: skill.name,
    description: skill.description,
    instruction: skill.instruction,
    trigger: skill.trigger,
    enabled: skill.enabled
  };
}

function requireRecord(value: unknown, message: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error(message);
  }
  return value as Record<string, unknown>;
}

function normalizeText(
  value: unknown,
  label: string,
  maxLength: number,
  options: { required?: boolean } = {}
): string {
  if (value === undefined || value === null) {
    if (options.required) throw new Error(`${label}不能为空`);
    return '';
  }
  if (typeof value !== 'string') {
    throw new Error(options.required ? `${label}不能为空` : `${label}无效`);
  }
  const trimmed = value.trim();
  if (options.required && trimmed.length === 0) {
    throw new Error(`${label}不能为空`);
  }
  if (trimmed.length > maxLength) {
    throw new Error(`${label}不能超过 ${maxLength} 个字符`);
  }
  return trimmed;
}

function normalizeTrigger(value: unknown): SkillTrigger {
  if (!isSkillTrigger(value)) {
    throw new Error('技巧触发方式无效');
  }
  return value;
}

function normalizeEnabled(value: unknown): boolean {
  if (value === undefined || value === null) return true;
  if (typeof value !== 'boolean') throw new Error('技巧启用状态无效');
  return value;
}

export function normalizeSkillDraft(input: unknown): SkillDraft {
  const record = requireRecord(input, '技巧内容无效');
  const name = normalizeText(record.name, '技巧名称', MAX_SKILL_NAME_LENGTH, {
    required: true
  });
  const description = normalizeText(
    record.description,
    '技巧描述',
    MAX_SKILL_DESCRIPTION_LENGTH,
    { required: true }
  );
  const instruction = normalizeText(
    record.instruction,
    '技巧指令',
    MAX_SKILL_INSTRUCTION_LENGTH,
    { required: true }
  );
  return {
    name,
    description,
    instruction,
    trigger: normalizeTrigger(record.trigger),
    enabled: normalizeEnabled(record.enabled)
  };
}

function truncateToLength(text: string, maxLength: number): string {
  const chars = Array.from(text);
  return chars.length <= maxLength ? text : chars.slice(0, maxLength).join('');
}

export function buildUniqueImportedSkillName(
  name: string,
  existingNames: readonly string[]
): string {
  const taken = new Set(existingNames);
  if (!taken.has(name)) return name;
  for (let index = 1; index <= 999; index += 1) {
    const suffix = index === 1 ? '（导入）' : `（导入 ${index}）`;
    const base = truncateToLength(name, MAX_SKILL_NAME_LENGTH - suffix.length);
    const candidate = `${base}${suffix}`;
    if (!taken.has(candidate)) return candidate;
  }
  throw new Error('无法生成唯一的导入技巧名称');
}

export function serializeSkillExport(skill: Skill): SkillExportFile {
  const payload = {
    format: SKILL_EXPORT_FORMAT,
    version: SKILL_EXPORT_VERSION,
    skill: {
      name: skill.name,
      description: skill.description,
      instruction: skill.instruction,
      trigger: skill.trigger,
      enabled: skill.enabled
    }
  };
  const safeName =
    skill.name.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '-').replace(/^\.+|\.+$/g, '').trim() ||
    'skill';
  const truncated = truncateToLength(safeName, 40);
  return {
    fileName: `${truncated}.skill.json`,
    content: `${JSON.stringify(payload, null, 2)}\n`
  };
}

export function parseSkillImport(content: unknown): SkillDraft {
  if (typeof content !== 'string') throw new Error('技巧文件内容无效');
  if (content.length > MAX_SKILL_IMPORT_LENGTH) throw new Error('技巧文件过大');
  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch {
    throw new Error('技巧文件不是有效的 JSON');
  }
  const record = requireRecord(parsed, '技巧文件格式无效');
  if (
    record.format !== SKILL_EXPORT_FORMAT ||
    record.version !== SKILL_EXPORT_VERSION ||
    typeof record.skill !== 'object' ||
    record.skill === null ||
    Array.isArray(record.skill)
  ) {
    throw new Error('技巧文件格式无效');
  }
  return normalizeSkillDraft(record.skill);
}
