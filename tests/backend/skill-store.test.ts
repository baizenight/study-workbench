import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { serializeSkillExport } from '../../src/shared/skills';
import { openSkillStore, type SkillStore } from '../../src/main/backend/skill-store';

const NOW = '2026-06-01T10:00:00.000Z';
const tempRoots: string[] = [];

async function makeTempRoot(): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), 'study-workbench-skill-store-'));
  tempRoots.push(root);
  return root;
}

function createIdGenerator(): () => string {
  let index = 0;
  return () => `id-${(index += 1)}`;
}

afterEach(async () => {
  while (tempRoots.length > 0) {
    const root = tempRoots.pop()!;
    await rm(root, { recursive: true, force: true });
  }
});

describe('skill store 持久化', () => {
  it('首次打开写入 10 个默认内置技巧并持久化', async () => {
    const dataRoot = await makeTempRoot();
    const store = await openSkillStore({
      dataRoot,
      makeId: createIdGenerator(),
      now: () => NOW
    });
    const snapshot = await store.getSnapshot();
    expect(snapshot.skills).toHaveLength(10);
    expect(snapshot.skills.every((skill) => skill.builtin)).toBe(true);
    expect(snapshot.skills.filter((skill) => skill.trigger === 'auto')).toHaveLength(5);
    expect(snapshot.skills.filter((skill) => skill.trigger === 'manual')).toHaveLength(5);
    const raw = JSON.parse(await readFile(path.join(dataRoot, 'skills.json'), 'utf8')) as {
      version: number;
      skills: unknown[];
    };
    expect(raw.version).toBe(1);
    expect(raw.skills).toHaveLength(10);
    await store.dispose();
  });

  it('支持新建、编辑、启停、删除、恢复默认与重启后持久化', async () => {
    const dataRoot = await makeTempRoot();
    let store: SkillStore = await openSkillStore({
      dataRoot,
      makeId: createIdGenerator(),
      now: () => NOW
    });
    const created = await store.createSkill({
      name: '自定义讲解',
      description: '自定义描述',
      instruction: '自定义指令',
      trigger: 'auto',
      enabled: true
    });
    const custom = created.skills.find((skill) => skill.name === '自定义讲解');
    expect(custom).toMatchObject({ builtin: false, trigger: 'auto', enabled: true });
    expect(custom?.id).toMatch(/^skill-/);

    const updated = await store.updateSkill({
      ...custom!,
      name: '自定义讲解 2',
      trigger: 'manual',
      enabled: false
    });
    expect(updated.skills.find((skill) => skill.id === custom!.id)).toMatchObject({
      name: '自定义讲解 2',
      trigger: 'manual',
      enabled: false,
      createdAt: NOW,
      updatedAt: NOW
    });

    const toggled = await store.updateSkill({
      ...custom!,
      enabled: true
    });
    expect(toggled.skills.find((skill) => skill.id === custom!.id)?.enabled).toBe(true);

    const builtinToggled = await store.updateSkill({
      id: 'builtin-explain',
      name: '讲解与推导',
      description: '新描述',
      instruction: '新指令',
      trigger: 'auto',
      enabled: false
    });
    expect(builtinToggled.skills.find((skill) => skill.id === 'builtin-explain')).toMatchObject({
      enabled: false,
      description: '新描述',
      builtin: true
    });

    await expect(
      store.updateSkill({ ...custom!, id: 'builtin-explain', name: 'x' })
    ).resolves.toBeDefined();
    await expect(store.deleteSkill({ id: 'builtin-explain' })).rejects.toThrow('内置技巧不可删除');

    const deleted = await store.deleteSkill({ id: custom!.id });
    expect(deleted.skills.some((skill) => skill.id === custom!.id)).toBe(false);

    const restored = await store.restoreSkill({ id: 'builtin-explain' });
    const explain = restored.skills.find((skill) => skill.id === 'builtin-explain');
    expect(explain).toMatchObject({
      name: '讲解与推导',
      description: expect.stringContaining('讲解'),
      enabled: true,
      builtin: true
    });
    await expect(store.restoreSkill({ id: 'skill-missing' })).rejects.toThrow('技巧不存在');

    await store.dispose();
    store = await openSkillStore({ dataRoot, makeId: createIdGenerator(), now: () => NOW });
    const persisted = await store.getSnapshot();
    expect(persisted.skills.find((skill) => skill.id === 'builtin-explain')?.name).toBe(
      '讲解与推导'
    );
    expect(persisted.skills).toHaveLength(10);
    await store.dispose();
  });

  it('导出与导入本地 JSON 文件；重名导入自动改名并保持启停与触发方式', async () => {
    const dataRoot = await makeTempRoot();
    const store = await openSkillStore({ dataRoot, makeId: createIdGenerator(), now: () => NOW });
    const custom = await store.createSkill({
      name: '作文润色',
      description: '润色作文',
      instruction: '逐句润色',
      trigger: 'manual',
      enabled: false
    });
    const customSkill = custom.skills.find((skill) => skill.name === '作文润色')!;
    const exported = await store.exportSkill({ id: customSkill.id });
    expect(exported.fileName).toBe('作文润色.skill.json');
    expect(JSON.parse(exported.content)).toMatchObject({
      format: 'study-workbench-skill',
      version: 1,
      skill: { name: '作文润色', trigger: 'manual', enabled: false }
    });

    const imported = await store.importSkill({ content: exported.content });
    const importedSkill = imported.skills.find((skill) => skill.name === '作文润色（导入）');
    expect(importedSkill).toMatchObject({
      trigger: 'manual',
      enabled: false,
      builtin: false
    });

    await expect(
      store.importSkill({ content: JSON.stringify({ format: 'bad', version: 1, skill: {} }) })
    ).rejects.toThrow('技巧文件格式无效');

    const builtinExport = await store.exportSkill({ id: 'builtin-quiz' });
    expect(JSON.parse(builtinExport.content).skill.name).toBe('出题机（出题+批改）');
    await expect(store.exportSkill({ id: 'missing' })).rejects.toThrow('技巧不存在');
    await store.dispose();
  });

  it('损坏的 skills.json 会备份原始内容、告警并恢复默认技巧', async () => {
    const dataRoot = await makeTempRoot();
    const filePath = path.join(dataRoot, 'skills.json');
    await writeFile(filePath, '{broken json', 'utf8');
    const warnings: string[] = [];
    const store = await openSkillStore({
      dataRoot,
      makeId: createIdGenerator(),
      now: () => NOW,
      onWarning: (warning) => warnings.push(warning)
    });
    const snapshot = await store.getSnapshot();
    expect(snapshot.skills).toHaveLength(10);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain('技巧数据文件已损坏或格式无效');
    const files = await readdir(dataRoot);
    const backup = files.find((name) => name.startsWith('skills.json.bak-'));
    expect(backup).toBeDefined();
    expect(await readFile(path.join(dataRoot, backup!), 'utf8')).toBe('{broken json');
    await store.dispose();
  });
});
