import {
  BUILTIN_SKILL_ID_SET,
  cloneSkill,
  createDefaultBuiltinSkills,
  isSafeSkillId,
  normalizeSkillDraft,
  type Skill
} from '../../shared/skills';
import { isRecord } from './fs-store';

export interface SkillState {
  skills: Skill[];
}

export function parseSkill(value: unknown): Skill | null {
  if (!isRecord(value)) return null;
  if (!isSafeSkillId(value.id)) return null;
  if (typeof value.builtin !== 'boolean') return null;
  if (typeof value.createdAt !== 'string' || typeof value.updatedAt !== 'string') return null;
  try {
    const draft = normalizeSkillDraft({
      name: value.name,
      description: value.description,
      instruction: value.instruction,
      trigger: value.trigger,
      enabled: value.enabled
    });
    return {
      id: value.id,
      ...draft,
      builtin: BUILTIN_SKILL_ID_SET.has(value.id),
      createdAt: value.createdAt,
      updatedAt: value.updatedAt
    };
  } catch {
    return null;
  }
}

export function parseSkillState(value: unknown): SkillState | null {
  if (!isRecord(value) || value.version !== 1) return null;
  if (!Array.isArray(value.skills)) return null;
  const skills: Skill[] = [];
  const seen = new Set<string>();
  for (const item of value.skills) {
    const parsed = parseSkill(item);
    if (!parsed || seen.has(parsed.id)) return null;
    seen.add(parsed.id);
    skills.push(parsed);
  }
  return { skills };
}

export function requireSkillIdInput(input: unknown): string {
  if (!isRecord(input) || !isSafeSkillId(input.id)) {
    throw new Error('技巧不存在');
  }
  return input.id;
}

export function parseImportSkillInput(input: unknown): { content: string } {
  if (!isRecord(input)) throw new Error('技巧文件内容无效');
  return { content: input.content as string };
}

export function buildRestoredBuiltinSkill(
  existing: Skill,
  defaultSkill: Skill,
  timestamp: string
): Skill {
  return {
    id: existing.id,
    name: defaultSkill.name,
    description: defaultSkill.description,
    instruction: defaultSkill.instruction,
    trigger: defaultSkill.trigger,
    enabled: defaultSkill.enabled,
    builtin: true,
    createdAt: existing.createdAt,
    updatedAt: timestamp
  };
}

export function normalizeLoadedSkillState(
  state: SkillState,
  timestamp: string
): { state: SkillState; changed: boolean } {
  const defaultSkills = createDefaultBuiltinSkills(timestamp);
  let changed = false;
  const skills = state.skills.map((skill) => {
    const normalized = cloneSkill(skill);
    const expectedBuiltin = BUILTIN_SKILL_ID_SET.has(normalized.id);
    if (normalized.builtin !== expectedBuiltin) {
      normalized.builtin = expectedBuiltin;
      changed = true;
    }
    return normalized;
  });
  const existingIds = new Set(skills.map((skill) => skill.id));
  for (const defaultSkill of defaultSkills) {
    if (!existingIds.has(defaultSkill.id)) {
      skills.unshift(cloneSkill(defaultSkill));
      existingIds.add(defaultSkill.id);
      changed = true;
    }
  }
  // 保持内置技巧顺序在前，自定义技巧按原顺序在后。
  const builtinOrder = new Map(defaultSkills.map((skill, index) => [skill.id, index]));
  const ordered = [
    ...skills
      .filter((skill) => skill.builtin)
      .sort((a, b) => (builtinOrder.get(a.id) ?? 0) - (builtinOrder.get(b.id) ?? 0)),
    ...skills.filter((skill) => !skill.builtin)
  ];
  if (ordered.some((skill, index) => skill.id !== skills[index]?.id)) {
    changed = true;
  }
  return { state: { skills: ordered }, changed };
}
