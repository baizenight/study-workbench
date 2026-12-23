import { describe, expect, it } from 'vitest';
import {
  MAX_ARTIFACT_BASE_NAME_LENGTH,
  artifactFileNameFor,
  isSafeArtifactFileName,
  sanitizeArtifactBaseName
} from '../../src/shared/artifacts';

describe('产物文件名冲突与长度', () => {
  it('60 字标题发生冲突时保留后缀且文件名仍合法', () => {
    const base = sanitizeArtifactBaseName('a'.repeat(80));
    expect(base).toHaveLength(MAX_ARTIFACT_BASE_NAME_LENGTH);

    const first = artifactFileNameFor('markdown', base, 1);
    const second = artifactFileNameFor('markdown', base, 2);
    expect(first).not.toBe(second);
    expect(isSafeArtifactFileName(first)).toBe(true);
    expect(isSafeArtifactFileName(second)).toBe(true);
    expect(second).toMatch(/-2\.md$/);
    expect(second.length - '.md'.length).toBeLessThanOrEqual(MAX_ARTIFACT_BASE_NAME_LENGTH);
  });

  it('截断超长标题时不会切裂代理对', () => {
    const base = sanitizeArtifactBaseName(`a${'𠀀'.repeat(40)}`);
    expect(Array.from(base).length).toBeLessThanOrEqual(MAX_ARTIFACT_BASE_NAME_LENGTH);
    expect(base).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/);
    expect(artifactFileNameFor('markdown', base, 2)).toMatch(/-2\.md$/);
  });
});
