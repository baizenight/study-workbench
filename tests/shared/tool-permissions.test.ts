import { describe, expect, it } from 'vitest';
import {
  ALL_TOOL_PERMISSIONS,
  TOOL_PERMISSION_IDS,
  isToolPermissionEnabled,
  normalizeToolPermissions,
  toolPermissionsFromPreset
} from '../../src/shared/tool-permissions';

describe('预设工具权限语义', () => {
  it('使用与预设系统一致的工具标识，默认启用全部内置工具', () => {
    expect(TOOL_PERMISSION_IDS).toEqual(['library-search', 'drawing', 'artifact-write']);
    expect(ALL_TOOL_PERMISSIONS).toEqual(['library-search', 'drawing', 'artifact-write']);
  });

  it('按启用列表规范化并去重保序', () => {
    expect(normalizeToolPermissions(undefined)).toEqual([]);
    expect(normalizeToolPermissions(null)).toEqual([]);
    expect(normalizeToolPermissions(['artifact-write', 'drawing', 'artifact-write'])).toEqual([
      'artifact-write',
      'drawing'
    ]);
  });

  it('非法权限输入 fail-closed 抛错而不是放行', () => {
    expect(() => normalizeToolPermissions({ drawing: false })).toThrow('工具权限无效');
    expect(() => normalizeToolPermissions('drawing')).toThrow('工具权限无效');
    expect(() => normalizeToolPermissions(['drawing', 'bogus'])).toThrow('工具权限无效');
    expect(() => normalizeToolPermissions([true])).toThrow('工具权限无效');
  });

  it('直接消费预设工具的启用列表字段', () => {
    expect(toolPermissionsFromPreset({ tools: ['library-search', 'artifact-write'] })).toEqual([
      'library-search',
      'artifact-write'
    ]);
    expect(toolPermissionsFromPreset({ tools: [] })).toEqual([]);
    expect(toolPermissionsFromPreset({})).toEqual([]);
    expect(toolPermissionsFromPreset(null)).toEqual([]);
    expect(() => toolPermissionsFromPreset({ tools: ['unknown'] })).toThrow('工具权限无效');
  });

  it('关闭对应工具权限即不可用', () => {
    const enabled = ALL_TOOL_PERMISSIONS;
    expect(isToolPermissionEnabled(enabled, 'drawing')).toBe(true);
    expect(isToolPermissionEnabled(enabled, 'artifact-write')).toBe(true);
    expect(isToolPermissionEnabled(['library-search'], 'drawing')).toBe(false);
    expect(isToolPermissionEnabled(['library-search'], 'artifact-write')).toBe(false);
  });
});
