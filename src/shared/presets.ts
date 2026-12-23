export const MAX_PRESET_NAME_LENGTH = 60;
export const MAX_PRESET_DESCRIPTION_LENGTH = 200;
export const MAX_PRESET_ICON_LENGTH = 8;
export const MAX_PRESET_PROMPT_LENGTH = 20000;
export const MAX_PRESET_CONSTRAINT_TEXT_LENGTH = 1000;
export const MAX_PRESET_OUTPUT_CHARACTERS = 20000;
export const MAX_PRESET_OUTPUT_ITEMS = 20;
export const MAX_PRESET_OUTPUT_ITEM_LENGTH = 200;
export const MAX_PRESET_IMPORT_LENGTH = 256 * 1024;

export const PRESET_TOOL_IDS = ['library-search', 'drawing', 'artifact-write'] as const;
export type PresetToolId = (typeof PRESET_TOOL_IDS)[number];

/** 已启用的工具标识列表（有序、去重）；缺省/空数组表示全部关闭（fail-closed）。 */
export type ToolPermissions = readonly PresetToolId[];

/** 全部内置工具均启用（仅用于显式策略，不用于缺失预设解析器时的兜底）。 */
export const ALL_TOOL_PERMISSIONS: ToolPermissions = Object.freeze([...PRESET_TOOL_IDS]);

export const PRESET_TOOL_LABELS: Record<PresetToolId, string> = {
  'library-search': '资料检索',
  drawing: '绘图',
  'artifact-write': '产物文件写入'
};

export const PRESET_TOOL_DESCRIPTIONS: Record<PresetToolId, string> = {
  'library-search': '仅当用户明确提及资料库或资料内容时按需检索，不得自动读取或注入资料',
  drawing: '在需要函数图、几何图或示意图时用于辅助讲解',
  'artifact-write': '在用户明确要求生成可保存的学习产物文件时写入工作区产物'
};

export interface PresetOutputConstraints {
  maxCharacters: number | null;
  contentLimits: string;
  style: string;
  mustInclude: string[];
  mustAvoid: string[];
}

export interface PresetDraft {
  name: string;
  description: string;
  icon: string;
  prompt: string;
  tools: PresetToolId[];
  outputConstraints: PresetOutputConstraints;
  defaultModelConfigId: string | null;
}

export interface Preset extends PresetDraft {
  id: string;
  builtin: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface PresetSnapshot {
  presets: Preset[];
  pinnedPresetIds: string[];
}

export interface PresetExportFile {
  fileName: string;
  content: string;
}

export interface BuiltinPresetDefinition {
  id: string;
  name: string;
  description: string;
  icon: string;
  prompt: string;
  tools: readonly PresetToolId[];
  outputConstraints: PresetOutputConstraints;
  defaultModelConfigId: null;
}

const ALL_TOOLS: readonly PresetToolId[] = [...PRESET_TOOL_IDS];

const BUILTIN_DEFINITIONS: readonly BuiltinPresetDefinition[] = [
  {
    id: 'builtin-general',
    name: '通用',
    description: '均衡通用，按问题类型灵活调整讲解方式',
    icon: '通',
    prompt: [
      '## 学习策略',
      '- 先明确问题目标、已知条件与期望产出，再按由浅入深的顺序作答。',
      '- 根据问题类型灵活选择举例、对比或分步说明，不偏向特定学科。',
      '- 关键结论要便于检查，必要时给出自测要点帮助用户巩固。'
    ].join('\n'),
    tools: ALL_TOOLS,
    outputConstraints: {
      maxCharacters: null,
      contentLimits: '按问题需要给出步骤与例子，避免无关展开',
      style: '清晰、准确、循序渐进',
      mustInclude: ['关键结论', '必要的步骤或例子'],
      mustAvoid: ['编造不存在的资料、引用或用户信息', '无关的话题扩展']
    },
    defaultModelConfigId: null
  },
  {
    id: 'builtin-math',
    name: '数学',
    description: '定义与公式先行，完整推导与例题不跳步',
    icon: '∫',
    prompt: [
      '## 学习策略',
      '1. 先给出相关定义与公式，说明符号含义与适用条件。',
      '2. 再给出关键推导，逐步说明依据，不跳过关键步骤。',
      '3. 最后给出完整例题与解答，使用规范数学记号并检查结果。'
    ].join('\n'),
    tools: ALL_TOOLS,
    outputConstraints: {
      maxCharacters: null,
      contentLimits: '按「定义与公式 → 推导 → 完整例题」组织回答，不跳步',
      style: '严谨、条理清晰，使用规范数学记号',
      mustInclude: ['定义或公式', '关键推导步骤', '完整例题及解答'],
      mustAvoid: ['跳过关键推导步骤', '使用未说明的记号']
    },
    defaultModelConfigId: null
  },
  {
    id: 'builtin-language',
    name: '语言',
    description: '双语对照、纠错与简洁表达，覆盖词汇语法读写',
    icon: 'Aa',
    prompt: [
      '## 学习策略',
      '- 采用双语对照说明，帮助用户在目标语言与中文之间建立对应关系。',
      '- 对用户的表达先纠错，再给出简洁自然的改写或表达建议。',
      '- 按词汇、语法、阅读、写作四类需求分别给出针对性要点与练习。'
    ].join('\n'),
    tools: ALL_TOOLS,
    outputConstraints: {
      maxCharacters: null,
      contentLimits: '围绕词汇、语法、阅读或写作需求作答，先纠错再给建议',
      style: '简洁、自然，中西双语对照',
      mustInclude: ['双语对照或对应表达', '纠错说明与改写建议'],
      mustAvoid: ['只给答案不解释原因', '冗长无关的文化背景']
    },
    defaultModelConfigId: null
  },
  {
    id: 'builtin-computer',
    name: '计算机',
    description: '先思路与手工推演，再给代码并讲清楚',
    icon: '</>',
    prompt: [
      '## 学习策略',
      '- 先讲清解题思路与关键概念，再进入实现细节。',
      '- 给出代码前，先用手工计算、示例数据或步骤追踪完成推演。',
      '- 最后提供代码或伪代码，并逐段解释其与思路的对应关系。'
    ].join('\n'),
    tools: ALL_TOOLS,
    outputConstraints: {
      maxCharacters: null,
      contentLimits: '先思路，再手工推演或执行追踪，最后给出代码与说明',
      style: '先思路后代码，解释清楚再给结果',
      mustInclude: ['解题思路', '手工推演或执行追踪', '代码或伪代码及说明'],
      mustAvoid: ['未解释思路就直接给出代码', '省略关键边界条件']
    },
    defaultModelConfigId: null
  },
  {
    id: 'builtin-water',
    name: '水课',
    description: '考前速览：只讲考点重点与记忆口诀',
    icon: '水',
    prompt: [
      '## 学习策略',
      '- 只提炼课程考点与重点，少而准，不铺陈背景和长篇理论。',
      '- 用简短条目与记忆口诀帮助快速记忆，明确必背内容。',
      '- 标出可略过的非重点内容，便于考前速览。'
    ].join('\n'),
    tools: ALL_TOOLS,
    outputConstraints: {
      maxCharacters: 800,
      contentLimits: '只保留核心考点、重点与记忆口诀，不展开长篇论述',
      style: '精简、直接、应试导向',
      mustInclude: ['核心考点与重点', '易记的口诀或关键词'],
      mustAvoid: ['长篇背景铺陈', '与考试无关的扩展']
    },
    defaultModelConfigId: null
  }
];

export const BUILTIN_PRESET_IDS: readonly string[] = BUILTIN_DEFINITIONS.map(
  (definition) => definition.id
);
export const BUILTIN_PRESET_ID_SET: ReadonlySet<string> = new Set(BUILTIN_PRESET_IDS);
export const DEFAULT_PRESET_ID = 'builtin-general';
export const DEFAULT_PINNED_PRESET_IDS: readonly string[] = [
  'builtin-math',
  'builtin-language',
  'builtin-computer'
];

export const PRESET_EXPORT_FORMAT = 'study-workbench-preset';
export const PRESET_EXPORT_VERSION = 1;

const SAFE_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

export function isPresetToolId(value: unknown): value is PresetToolId {
  return typeof value === 'string' && (PRESET_TOOL_IDS as readonly string[]).includes(value);
}

export function isSafePresetId(value: unknown): value is string {
  return typeof value === 'string' && SAFE_ID_PATTERN.test(value);
}

export function createDefaultOutputConstraints(): PresetOutputConstraints {
  return {
    maxCharacters: null,
    contentLimits: '',
    style: '',
    mustInclude: [],
    mustAvoid: []
  };
}

export function createDefaultBuiltinPresets(timestamp: string): Preset[] {
  return BUILTIN_DEFINITIONS.map((definition) => ({
    id: definition.id,
    name: definition.name,
    description: definition.description,
    icon: definition.icon,
    prompt: definition.prompt,
    tools: [...definition.tools],
    outputConstraints: cloneOutputConstraints(definition.outputConstraints),
    defaultModelConfigId: null,
    builtin: true,
    createdAt: timestamp,
    updatedAt: timestamp
  }));
}

export function getBuiltinDefinition(id: string): BuiltinPresetDefinition | undefined {
  return BUILTIN_DEFINITIONS.find((definition) => definition.id === id);
}

export function cloneOutputConstraints(constraints: PresetOutputConstraints): PresetOutputConstraints {
  return {
    maxCharacters: constraints.maxCharacters,
    contentLimits: constraints.contentLimits,
    style: constraints.style,
    mustInclude: [...constraints.mustInclude],
    mustAvoid: [...constraints.mustAvoid]
  };
}

export function clonePreset(preset: Preset): Preset {
  return {
    id: preset.id,
    name: preset.name,
    description: preset.description,
    icon: preset.icon,
    prompt: preset.prompt,
    tools: [...preset.tools],
    outputConstraints: cloneOutputConstraints(preset.outputConstraints),
    defaultModelConfigId: preset.defaultModelConfigId,
    builtin: preset.builtin,
    createdAt: preset.createdAt,
    updatedAt: preset.updatedAt
  };
}

export function clonePresetSnapshot(snapshot: PresetSnapshot): PresetSnapshot {
  return {
    presets: snapshot.presets.map(clonePreset),
    pinnedPresetIds: [...snapshot.pinnedPresetIds]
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

function normalizeIcon(value: unknown): string {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string') throw new Error('预设图标无效');
  const trimmed = value.trim();
  if (Array.from(trimmed).length > MAX_PRESET_ICON_LENGTH) {
    throw new Error(`预设图标不能超过 ${MAX_PRESET_ICON_LENGTH} 个字符`);
  }
  return trimmed;
}

export function normalizeTools(value: unknown): PresetToolId[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw new Error('工具权限无效');
  const tools: PresetToolId[] = [];
  for (const item of value) {
    if (!isPresetToolId(item)) throw new Error('工具权限无效');
    if (!tools.includes(item)) tools.push(item);
  }
  return tools;
}

/** 从预设形状解析启用的工具；缺失预设或 tools 时返回空列表（全部关闭）。 */
export function toolPermissionsFromPreset(
  preset: { readonly tools?: unknown } | null | undefined
): ToolPermissions {
  return normalizeTools(preset?.tools);
}

export function isToolPermissionEnabled(
  permissions: ToolPermissions,
  id: PresetToolId
): boolean {
  return permissions.includes(id);
}

function normalizeItemList(value: unknown, label: string): string[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw new Error('输出约束无效');
  const items: string[] = [];
  for (const item of value) {
    if (typeof item !== 'string') throw new Error('输出约束无效');
    const trimmed = item.trim();
    if (trimmed.length === 0) continue;
    if (trimmed.length > MAX_PRESET_OUTPUT_ITEM_LENGTH) {
      throw new Error(`${label}单项不能超过 ${MAX_PRESET_OUTPUT_ITEM_LENGTH} 个字符`);
    }
    if (!items.includes(trimmed)) items.push(trimmed);
  }
  if (items.length > MAX_PRESET_OUTPUT_ITEMS) {
    throw new Error(`${label}不能超过 ${MAX_PRESET_OUTPUT_ITEMS} 项`);
  }
  return items;
}

function normalizeOutputConstraints(value: unknown): PresetOutputConstraints {
  if (value === undefined || value === null) return createDefaultOutputConstraints();
  const record = requireRecord(value, '输出约束无效');

  let maxCharacters: number | null = null;
  if (record.maxCharacters !== undefined && record.maxCharacters !== null) {
    if (
      typeof record.maxCharacters !== 'number' ||
      !Number.isInteger(record.maxCharacters) ||
      record.maxCharacters <= 0
    ) {
      throw new Error('回答长度上限必须为正整数');
    }
    if (record.maxCharacters > MAX_PRESET_OUTPUT_CHARACTERS) {
      throw new Error(`回答长度上限不能超过 ${MAX_PRESET_OUTPUT_CHARACTERS}`);
    }
    maxCharacters = record.maxCharacters;
  }

  return {
    maxCharacters,
    contentLimits: normalizeText(
      record.contentLimits,
      '输出内容限制',
      MAX_PRESET_CONSTRAINT_TEXT_LENGTH
    ),
    style: normalizeText(record.style, '回答风格', MAX_PRESET_CONSTRAINT_TEXT_LENGTH),
    mustInclude: normalizeItemList(record.mustInclude, '必含项'),
    mustAvoid: normalizeItemList(record.mustAvoid, '禁止项')
  };
}

function normalizeDefaultModelId(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') throw new Error('默认模型无效');
  const trimmed = value.trim();
  if (trimmed.length === 0) return null;
  if (!SAFE_ID_PATTERN.test(trimmed)) throw new Error('默认模型无效');
  return trimmed;
}

export function normalizePresetDraft(input: unknown): PresetDraft {
  const record = requireRecord(input, '预设内容无效');
  const name = normalizeText(record.name, '预设名称', MAX_PRESET_NAME_LENGTH, {
    required: true
  });
  const description = normalizeText(record.description, '预设描述', MAX_PRESET_DESCRIPTION_LENGTH);
  const icon = normalizeIcon(record.icon);
  const prompt = normalizeText(record.prompt, '学习策略提示词', MAX_PRESET_PROMPT_LENGTH, {
    required: true
  });
  return {
    name,
    description,
    icon,
    prompt,
    tools: normalizeTools(record.tools),
    outputConstraints: normalizeOutputConstraints(record.outputConstraints),
    defaultModelConfigId: normalizeDefaultModelId(record.defaultModelConfigId)
  };
}

export function normalizePinnedPresetIds(value: unknown): string[] {
  if (!Array.isArray(value) || value.length < 1 || value.length > 3) {
    throw new Error('置顶预设数量必须为 1–3 个');
  }
  const ids: string[] = [];
  for (const item of value) {
    if (!isSafePresetId(item)) throw new Error('置顶预设不存在');
    if (ids.includes(item)) throw new Error('置顶预设不能重复');
    ids.push(item);
  }
  return ids;
}

function truncateToLength(text: string, maxLength: number): string {
  const chars = Array.from(text);
  return chars.length <= maxLength ? text : chars.slice(0, maxLength).join('');
}

export function buildUniqueCopyName(sourceName: string, existingNames: readonly string[]): string {
  const taken = new Set(existingNames);
  for (let index = 1; index <= 999; index += 1) {
    const suffix = index === 1 ? '（副本）' : `（副本 ${index}）`;
    const base = truncateToLength(sourceName, MAX_PRESET_NAME_LENGTH - suffix.length);
    const candidate = `${base}${suffix}`;
    if (!taken.has(candidate)) return candidate;
  }
  throw new Error('无法生成唯一的预设副本名称');
}

export function buildUniqueImportedName(name: string, existingNames: readonly string[]): string {
  const taken = new Set(existingNames);
  if (!taken.has(name)) return name;
  for (let index = 1; index <= 999; index += 1) {
    const suffix = index === 1 ? '（导入）' : `（导入 ${index}）`;
    const base = truncateToLength(name, MAX_PRESET_NAME_LENGTH - suffix.length);
    const candidate = `${base}${suffix}`;
    if (!taken.has(candidate)) return candidate;
  }
  throw new Error('无法生成唯一的导入预设名称');
}

export function serializePresetExport(preset: Preset): PresetExportFile {
  const payload = {
    format: PRESET_EXPORT_FORMAT,
    version: PRESET_EXPORT_VERSION,
    preset: {
      name: preset.name,
      description: preset.description,
      icon: preset.icon,
      prompt: preset.prompt,
      tools: [...preset.tools],
      outputConstraints: cloneOutputConstraints(preset.outputConstraints),
      defaultModelConfigId: preset.defaultModelConfigId
    }
  };
  const safeName =
    preset.name.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '-').replace(/^\.+|\.+$/g, '').trim() ||
    'preset';
  const truncated = truncateToLength(safeName, 40);
  return {
    fileName: `${truncated}.preset.json`,
    content: `${JSON.stringify(payload, null, 2)}\n`
  };
}

export function parsePresetImport(content: unknown): PresetDraft {
  if (typeof content !== 'string') throw new Error('预设文件内容无效');
  if (content.length > MAX_PRESET_IMPORT_LENGTH) throw new Error('预设文件过大');
  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch {
    throw new Error('预设文件不是有效的 JSON');
  }
  const record = requireRecord(parsed, '预设文件格式无效');
  if (
    record.format !== PRESET_EXPORT_FORMAT ||
    record.version !== PRESET_EXPORT_VERSION ||
    typeof record.preset !== 'object' ||
    record.preset === null ||
    Array.isArray(record.preset)
  ) {
    throw new Error('预设文件格式无效');
  }
  return normalizePresetDraft(record.preset);
}
