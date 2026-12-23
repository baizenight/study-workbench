import { describe, expect, it } from 'vitest';
import {
  DEFAULT_TOOL_PERMISSIONS,
  TOOL_PERMISSION_KEYS,
  isToolPermissionEnabled,
  normalizeToolPermissions
} from '../../src/shared/tool-permissions';

describe('tool permissions contract', () => {
  it('declares the three preset tool permission keys', () => {
    expect(TOOL_PERMISSION_KEYS).toEqual(['materialSearch', 'drawing', 'artifactWrite']);
    expect(DEFAULT_TOOL_PERMISSIONS).toEqual({ materialSearch: true, drawing: true, artifactWrite: true });
  });

  it('normalizes missing presets to all enabled and preserves explicit false switches', () => {
    expect(normalizeToolPermissions(undefined)).toEqual(DEFAULT_TOOL_PERMISSIONS);
    expect(normalizeToolPermissions({ drawing: false, artifactWrite: false })).toEqual({
      materialSearch: true,
      drawing: false,
      artifactWrite: false
    });
    expect(normalizeToolPermissions({ drawing: 'no', artifactWrite: 0 })).toEqual(DEFAULT_TOOL_PERMISSIONS);
  });

  it('gates individual tools using normalized permissions', () => {
    const permissions = normalizeToolPermissions({ drawing: false });
    expect(isToolPermissionEnabled(permissions, 'drawing')).toBe(false);
    expect(isToolPermissionEnabled(permissions, 'artifactWrite')).toBe(true);
    expect(isToolPermissionEnabled(permissions, 'materialSearch')).toBe(true);
  });
});
