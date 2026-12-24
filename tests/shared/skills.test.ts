import { describe, expect, it } from 'vitest';
import {
  BUILTIN_SKILL_IDS,
  MAX_SKILL_DESCRIPTION_LENGTH,
  MAX_SKILL_IMPORT_LENGTH,
  MAX_SKILL_INSTRUCTION_LENGTH,
  MAX_SKILL_NAME_LENGTH,
  buildUniqueImportedSkillName,
  createDefaultBuiltinSkills,
  normalizeSkillDraft,
  parseSkillImport,
  serializeSkillExport,
  skillDraftOf,
  type Skill
} from '../../src/shared/skills';

const NOW = '2026-05-01T00:00:00.000Z';

function sampleSkill(): Skill {
  const skills = createDefaultBuiltinSkills(NOW);
  return skills[0]!;
}

describe('shared skills 数据模型', () => {
  it('内置初始技巧包共 10 个，覆盖自动与手动两类触发', () => {
    const skills = createDefaultBuiltinSkills(NOW);
    expect(skills).toHaveLength(10);
    expect(skills.map((skill) => skill.id)).toEqual([...BUILTIN_SKILL_IDS]);
    expect(skills.map((skill) => skill.name)).toEqual([
      '讲解与推导',
      '苏格拉底提问',
      '费曼复述',
      '出题机（出题+批改）',
      '错题归因',
      '对比表',
      '思维导图',
      '一页纸速记',
      '双语精读',
      '作文批改'
    ]);
    expect(skills.filter((skill) => skill.trigger === 'auto')).toHaveLength(5);
    expect(skills.filter((skill) => skill.trigger === 'manual')).toHaveLength(5);
    for (const skill of skills) {
      expect(skill.builtin).toBe(true);
      expect(skill.enabled).toBe(true);
      expect(skill.description.length).toBeGreaterThan(0);
      expect(skill.instruction.length).toBeGreaterThan(0);
    }
  });

  it('规范化草稿：裁剪文本、保留白名单字段、启用默认 true', () => {
    const draft = normalizeSkillDraft({
      name: '  我的技巧  ',
      description: '  描述  ',
      instruction: '  指令  ',
      trigger: 'manual',
      script: 'rm -rf /'
    });
    expect(draft).toEqual({
      name: '我的技巧',
      description: '描述',
      instruction: '指令',
      trigger: 'manual',
      enabled: true
    });
    expect('script' in draft).toBe(false);
  });

  it('规范化校验必填、长度、触发方式与启用状态', () => {
    const base = {
      name: '技巧',
      description: '描述',
      instruction: '指令',
      trigger: 'auto',
      enabled: true
    };
    expect(() => normalizeSkillDraft({ ...base, name: '   ' })).toThrow('技巧名称不能为空');
    expect(() => normalizeSkillDraft({ ...base, name: 'a'.repeat(MAX_SKILL_NAME_LENGTH + 1) })).toThrow(
      `技巧名称不能超过 ${MAX_SKILL_NAME_LENGTH} 个字符`
    );
    expect(() => normalizeSkillDraft({ ...base, description: '' })).toThrow('技巧描述不能为空');
    expect(() =>
      normalizeSkillDraft({ ...base, description: 'a'.repeat(MAX_SKILL_DESCRIPTION_LENGTH + 1) })
    ).toThrow(`技巧描述不能超过 ${MAX_SKILL_DESCRIPTION_LENGTH} 个字符`);
    expect(() => normalizeSkillDraft({ ...base, instruction: '' })).toThrow('技巧指令不能为空');
    expect(() =>
      normalizeSkillDraft({ ...base, instruction: 'a'.repeat(MAX_SKILL_INSTRUCTION_LENGTH + 1) })
    ).toThrow(`技巧指令不能超过 ${MAX_SKILL_INSTRUCTION_LENGTH} 个字符`);
    expect(() => normalizeSkillDraft({ ...base, trigger: 'script' })).toThrow('技巧触发方式无效');
    expect(() => normalizeSkillDraft({ ...base, enabled: 'yes' })).toThrow('技巧启用状态无效');
    expect(() => normalizeSkillDraft(null)).toThrow('技巧内容无效');
  });

  it('导出文件为 .skill.json，导入可还原草稿且不携带 id/builtin/脚本字段', () => {
    const skill = sampleSkill();
    const file = serializeSkillExport(skill);
    expect(file.fileName).toBe('讲解与推导.skill.json');
    const parsed = JSON.parse(file.content) as Record<string, unknown>;
    expect(parsed.format).toBe('study-workbench-skill');
    expect(parsed.version).toBe(1);
    const exportedSkill = parsed.skill as Record<string, unknown>;
    expect(exportedSkill.id).toBeUndefined();
    expect(exportedSkill.builtin).toBeUndefined();
    expect(parseSkillImport(file.content)).toEqual(skillDraftOf(skill));
  });

  it('导出文件名会去除非法字符并处理空名称', () => {
    const base = sampleSkill();
    const file = serializeSkillExport({ ...base, name: 'a/b:c*' });
    expect(file.fileName).toBe('a-b-c-.skill.json');
    const fallback = serializeSkillExport({ ...base, name: '..' });
    expect(fallback.fileName).toBe('skill.skill.json');
  });

  it('导入拒绝无效内容、过大文件、非 JSON 与错误格式', () => {
    expect(() => parseSkillImport(123)).toThrow('技巧文件内容无效');
    expect(() => parseSkillImport('x'.repeat(MAX_SKILL_IMPORT_LENGTH + 1))).toThrow(
      '技巧文件过大'
    );
    expect(() => parseSkillImport('{')).toThrow('技巧文件不是有效的 JSON');
    expect(() => parseSkillImport(JSON.stringify({ format: 'study-workbench-preset' }))).toThrow(
      '技巧文件格式无效'
    );
    expect(() =>
      parseSkillImport(JSON.stringify({ format: 'study-workbench-skill', version: 99, skill: {} }))
    ).toThrow('技巧文件格式无效');
  });

  it('导入重名自动追加（导入）后缀并去重', () => {
    expect(buildUniqueImportedSkillName('对比表', ['对比表'])).toBe('对比表（导入）');
    expect(buildUniqueImportedSkillName('对比表', ['对比表', '对比表（导入）'])).toBe(
      '对比表（导入 2）'
    );
    expect(buildUniqueImportedSkillName('新技巧', ['对比表'])).toBe('新技巧');
  });
});
