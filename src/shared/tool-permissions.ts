/**
 * 应用内工具权限：与预设系统的工具标识保持同一口径（启用列表语义）。
 * 预设的 `tools` 字段形如 ['library-search', 'drawing', 'artifact-write']；
 * 未列出的工具视为关闭，缺失/空数组表示全部关闭，非法输入直接抛出错误（fail-closed）。
 */
export const TOOL_PERMISSION_IDS = ['library-search', 'drawing', 'artifact-write'] as const;

export type ToolPermissionId = (typeof TOOL_PERMISSION_IDS)[number];

/** 已启用的工具标识列表（有序、去重）。 */
export type ToolPermissions = readonly ToolPermissionId[];

/** 默认内置预设启用全部工具；仅用于显式策略，不用于缺失解析器时的兜底。 */
export const ALL_TOOL_PERMISSIONS: ToolPermissions = Object.freeze([...TOOL_PERMISSION_IDS]);

const TOOL_PERMISSION_ID_SET: ReadonlySet<string> = new Set(TOOL_PERMISSION_IDS);

export function isToolPermissionId(value: unknown): value is ToolPermissionId {
  return typeof value === 'string' && TOOL_PERMISSION_ID_SET.has(value);
}

/**
 * 校验并规范化工具启用列表，语义与预设 `normalizeTools` 一致：
 * undefined/null -> []；非数组、非法元素或非字符串 -> 抛出“工具权限无效”；按首次出现顺序去重。
 */
export function normalizeToolPermissions(value: unknown): ToolPermissions {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw new Error('工具权限无效');
  const seen = new Set<ToolPermissionId>();
  const result: ToolPermissionId[] = [];
  for (const item of value) {
    if (!isToolPermissionId(item)) throw new Error('工具权限无效');
    if (!seen.has(item)) {
      seen.add(item);
      result.push(item);
    }
  }
  return result;
}

/** 直接从预设形状 `{ tools?: PresetToolId[] }` 解析启用的工具（04 预设契约的结构适配）。 */
export function toolPermissionsFromPreset(preset: { readonly tools?: unknown } | null | undefined): ToolPermissions {
  return normalizeToolPermissions(preset?.tools);
}

export function isToolPermissionEnabled(permissions: ToolPermissions, id: ToolPermissionId): boolean {
  return permissions.includes(id);
}
