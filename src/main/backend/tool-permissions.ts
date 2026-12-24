import {
  isToolPermissionEnabled,
  toolPermissionsFromPreset,
  type Preset,
  type PresetToolId,
  type ToolPermissions
} from '../../shared/presets';
import type { AgentRuntimeTool } from './agent-runtime';

/** 预设工具权限 ID：资料检索。 */
export const LIBRARY_SEARCH_TOOL_PERMISSION: PresetToolId = 'library-search';

export interface PermissionedRuntimeTool {
  readonly tool: AgentRuntimeTool;
  readonly permission: PresetToolId;
}

/** 预设工具权限的统一入口：未提供/解析不到预设时返回空列表（fail-closed）。 */
export function permissionsForPreset(preset: Preset | null | undefined): ToolPermissions {
  return toolPermissionsFromPreset(preset);
}

export function isLibrarySearchEnabled(preset: Preset | null | undefined): boolean {
  return isToolPermissionEnabled(
    permissionsForPreset(preset),
    LIBRARY_SEARCH_TOOL_PERMISSION
  );
}

/**
 * 运行期额外工具（如资料检索）同样必须携带权限声明，并由当前请求的
 * 工具权限统一校验；权限未启用时直接丢弃，失败关闭。
 */
export function selectPermittedRuntimeTools(
  permissions: ToolPermissions,
  candidates: readonly PermissionedRuntimeTool[] | undefined
): AgentRuntimeTool[] {
  if (!candidates || candidates.length === 0) return [];
  return candidates
    .filter(
      (entry) =>
        entry !== null &&
        typeof entry === 'object' &&
        typeof entry.permission === 'string' &&
        isToolPermissionEnabled(permissions, entry.permission)
    )
    .map((entry) => entry.tool);
}
