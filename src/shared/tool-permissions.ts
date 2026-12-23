/**
 * 预设工具权限契约（与 04 预设字段共享语义）：
 * 应用内内置工具开关至少包含资料检索、绘图、产物文件写入。
 */
export const TOOL_PERMISSION_KEYS = ['materialSearch', 'drawing', 'artifactWrite'] as const;
export type ToolPermissionKey = (typeof TOOL_PERMISSION_KEYS)[number];
export type ToolPermissions = Readonly<Record<ToolPermissionKey, boolean>>;

export const DEFAULT_TOOL_PERMISSIONS: ToolPermissions = Object.freeze({
  materialSearch: true,
  drawing: true,
  artifactWrite: true
});

/**
 * 容错归一化外部输入：缺省或非布尔值视为启用，只有显式 false 才关闭对应工具。
 */
export function normalizeToolPermissions(value: unknown): ToolPermissions {
  const source =
    typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};
  return Object.freeze({
    materialSearch: source.materialSearch !== false,
    drawing: source.drawing !== false,
    artifactWrite: source.artifactWrite !== false
  });
}

export function isToolPermissionEnabled(
  permissions: ToolPermissions | undefined,
  key: ToolPermissionKey
): boolean {
  return (permissions ?? DEFAULT_TOOL_PERMISSIONS)[key] !== false;
}
