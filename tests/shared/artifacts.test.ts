import { describe, expect, it } from 'vitest';
import {
  ARTIFACT_KINDS,
  MAX_ARTIFACT_BASE_NAME_LENGTH,
  artifactTitleFromFileName,
  extensionForArtifactKind,
  isArtifactKind,
  isSafeArtifactFileName,
  kindFromArtifactFileName,
  sanitizeArtifactBaseName
} from '../../src/shared/artifacts';

describe('artifact naming contract', () => {
  it('maps every artifact kind to a stable extension and back', () => {
    expect(ARTIFACT_KINDS).toEqual(['markdown', 'mermaid', 'svg', 'function', 'geometry']);
    for (const kind of ARTIFACT_KINDS) {
      const fileName = `示例${extensionForArtifactKind(kind)}`;
      expect(kindFromArtifactFileName(fileName)).toBe(kind);
      expect(artifactTitleFromFileName(fileName)).toBe('示例');
    }
  });

  it('sanitizes arbitrary titles into workspace-safe base names', () => {
    expect(sanitizeArtifactBaseName('  二次函数 / 图像: y=x^2  ')).toBe('二次函数-图像-y-x-2');
    expect(sanitizeArtifactBaseName('../../escape')).toBe('escape');
    expect(sanitizeArtifactBaseName('   ')).toBe('artifact');
    expect(sanitizeArtifactBaseName('CON')).toBe('artifact');
    expect(sanitizeArtifactBaseName('a'.repeat(MAX_ARTIFACT_BASE_NAME_LENGTH + 20))).toHaveLength(
      MAX_ARTIFACT_BASE_NAME_LENGTH
    );
  });

  it('rejects traversal, separators, missing extensions and reserved names', () => {
    expect(isSafeArtifactFileName('函数图.svg')).toBe(true);
    expect(isSafeArtifactFileName('函数 图.function.json')).toBe(true);
    expect(isSafeArtifactFileName('../escape.svg')).toBe(false);
    expect(isSafeArtifactFileName('nested/escape.svg')).toBe(false);
    expect(isSafeArtifactFileName('nested\\escape.svg')).toBe(false);
    expect(isSafeArtifactFileName('.hidden.svg')).toBe(false);
    expect(isSafeArtifactFileName('no-extension')).toBe(false);
    expect(isSafeArtifactFileName('bad.exe')).toBe(false);
    expect(isSafeArtifactFileName('CON.svg')).toBe(false);
    expect(isSafeArtifactFileName('two.extensions.svg')).toBe(false);
    expect(isSafeArtifactFileName('a\u0000.svg')).toBe(false);
    expect(isSafeArtifactFileName('x'.repeat(200) + '.svg')).toBe(false);
  });

  it('recognizes only known artifact kinds', () => {
    for (const kind of ARTIFACT_KINDS) expect(isArtifactKind(kind)).toBe(true);
    expect(isArtifactKind('html')).toBe(false);
    expect(isArtifactKind(undefined)).toBe(false);
  });
});
