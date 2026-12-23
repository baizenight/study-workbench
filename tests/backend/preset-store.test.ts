import { afterEach, describe, expect, it } from 'vitest';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { openPresetStore, type PresetStore } from '../../src/main/backend/preset-store';
import type { AtomicWriteHooks } from '../../src/main/backend/fs-store';
import { buildPresetPromptSections } from '../../src/main/backend/preset-prompt';
import {
  BUILTIN_PRESET_IDS,
  DEFAULT_PRESET_ID,
  DEFAULT_PINNED_PRESET_IDS,
  PRESET_TOOL_IDS,
  type PresetDraft
} from '../../src/shared/presets';
import { createClock, createIdGenerator } from '../helpers/chat-harness';
import { createTempDir, removeTempDir } from '../helpers/temp-dir';

interface StoreFixture {
  dataRoot: string;
  store: PresetStore;
  directoryPath: string;
}

const cleanupRoots: string[] = [];
const openStores: PresetStore[] = [];

afterEach(async () => {
  await Promise.all(openStores.splice(0).map((store) => store.dispose().catch(() => undefined)));
  await Promise.all(cleanupRoots.splice(0).map((root) => removeTempDir(root)));
});

async function createStore(
  existingRoot?: string,
  hooks?: AtomicWriteHooks
): Promise<StoreFixture> {
  const dataRoot = existingRoot ?? (await createTempDir());
  if (!existingRoot) cleanupRoots.push(dataRoot);
  const store = await openPresetStore({
    dataRoot,
    makeId: createIdGenerator('preset'),
    now: createClock('2026-12-23T00:00:00.000Z'),
    ...(hooks ? { hooks } : {})
  });
  openStores.push(store);
  return { dataRoot, store, directoryPath: path.join(dataRoot, 'presets.json') };
}

function draft(overrides: Partial<PresetDraft> = {}): PresetDraft {
  return {
    name: '物理冲刺',
    description: '力学与电磁学快速复习',
    icon: '物',
    prompt: '## 学习策略\n- 先列已知量与所求量，再选择公式。\n- 用单位检查结果。',
    tools: ['library-search', 'drawing', 'artifact-write'],
    outputConstraints: {
      maxCharacters: 1200,
      contentLimits: '只讨论物理题',
      style: '清晰、严谨',
      mustInclude: ['受力分析', '单位检查'],
      mustAvoid: ['跳步计算']
    },
    defaultModelConfigId: null,
    ...overrides
  };
}

describe('内置预设与文件预设存储', () => {
  it('首次打开包含 5 个字段完整的内置预设，学科策略体现 §4.9 差异且默认置顶数学/语言/计算机', async () => {
    const { store, directoryPath } = await createStore();
    const snapshot = await store.getSnapshot();

    expect(snapshot.presets).toHaveLength(5);
    expect(snapshot.presets.map((preset) => preset.id)).toEqual([...BUILTIN_PRESET_IDS]);
    expect(snapshot.presets.map((preset) => preset.name)).toEqual([
      '通用',
      '数学',
      '语言',
      '计算机',
      '水课'
    ]);
    expect(snapshot.pinnedPresetIds).toEqual([...DEFAULT_PINNED_PRESET_IDS]);
    expect(snapshot.pinnedPresetIds).toEqual([
      'builtin-math',
      'builtin-language',
      'builtin-computer'
    ]);

    for (const preset of snapshot.presets) {
      expect(preset.builtin).toBe(true);
      expect(preset.description.trim().length).toBeGreaterThan(0);
      expect(preset.prompt.trim().length).toBeGreaterThan(20);
      expect(preset.tools).toEqual([...PRESET_TOOL_IDS]);
      expect(preset.outputConstraints).toBeDefined();
      expect(preset.defaultModelConfigId).toBeNull();
      expect(preset.prompt).not.toMatch(/先调用资料库|先检索资料|自动检索资料/);
    }

    const byId = new Map(snapshot.presets.map((preset) => [preset.id, preset]));
    const math = byId.get('builtin-math')!.prompt;
    expect(math).toContain('定义');
    expect(math).toContain('公式');
    expect(math).toContain('推导');
    expect(math).toContain('例题');
    expect(math).toMatch(/不跳步|不跳过/);
    expect(math).toContain('记号');

    const language = byId.get('builtin-language')!.prompt;
    expect(language).toContain('双语对照');
    expect(language).toContain('纠错');
    expect(language).toMatch(/词汇.*语法.*阅读.*写作/);

    const computer = byId.get('builtin-computer')!.prompt;
    expect(computer).toContain('思路');
    expect(computer).toMatch(/手工.*推演/);
    expect(computer).toContain('代码');

    const water = byId.get('builtin-water')!.prompt;
    expect(water).toMatch(/考点|重点/);
    expect(water).toMatch(/记忆|口诀/);
    expect(water).toMatch(/少而准|精简/);
    expect(water).toMatch(/不铺陈|不长篇/);

    const persisted = JSON.parse(await fs.readFile(directoryPath, 'utf8')) as {
      presets: unknown[];
      pinnedPresetIds: string[];
    };
    expect(persisted.presets).toHaveLength(5);
    expect(persisted.pinnedPresetIds).toEqual([...DEFAULT_PINNED_PRESET_IDS]);
  });

  it('支持新建、更新、复制、删除自定义预设并跨重启持久化', async () => {
    const fixture = await createStore();
    const { store } = fixture;

    const createdSnapshot = await store.createPreset(
      draft({
        name: '  物理冲刺  ',
        tools: ['drawing', 'drawing', 'artifact-write'],
        outputConstraints: {
          maxCharacters: 1200,
          contentLimits: '  只讨论物理题  ',
          style: '  清晰、严谨  ',
          mustInclude: [' 受力分析 ', '', '受力分析', '单位检查'],
          mustAvoid: ['跳步计算']
        }
      })
    );
    const created = createdSnapshot.presets.find((preset) => !preset.builtin)!;
    expect(created).toBeDefined();
    expect(created.id).toMatch(/^preset-/);
    expect(created.name).toBe('物理冲刺');
    expect(created.builtin).toBe(false);
    expect(created.tools).toEqual(['drawing', 'artifact-write']);
    expect(created.outputConstraints.contentLimits).toBe('只讨论物理题');
    expect(created.outputConstraints.mustInclude).toEqual(['受力分析', '单位检查']);
    expect(created.createdAt).toBe(created.updatedAt);

    const updatedSnapshot = await store.updatePreset({
      id: created.id,
      ...draft({
        name: '物理二轮',
        description: '电磁学',
        icon: '电',
        prompt: '新的学习策略',
        tools: ['library-search'],
        outputConstraints: {
          maxCharacters: null,
          contentLimits: '',
          style: '简洁',
          mustInclude: [],
          mustAvoid: []
        },
        defaultModelConfigId: 'model-a'
      })
    });
    const updated = updatedSnapshot.presets.find((preset) => preset.id === created.id)!;
    expect(updated.name).toBe('物理二轮');
    expect(updated.description).toBe('电磁学');
    expect(updated.icon).toBe('电');
    expect(updated.prompt).toBe('新的学习策略');
    expect(updated.tools).toEqual(['library-search']);
    expect(updated.defaultModelConfigId).toBe('model-a');
    expect(updated.createdAt).toBe(created.createdAt);
    expect(updated.updatedAt).not.toBe(created.updatedAt);

    const copiedSnapshot = await store.copyPreset({ id: created.id });
    const copied = copiedSnapshot.presets.find(
      (preset) => !preset.builtin && preset.id !== created.id
    )!;
    expect(copied).toBeDefined();
    expect(copied.name).toBe('物理二轮（副本）');
    expect(copied.builtin).toBe(false);
    expect(copied.prompt).toBe('新的学习策略');
    expect(copied.tools).toEqual(['library-search']);
    expect(copied.defaultModelConfigId).toBe('model-a');

    const secondCopy = await store.copyPreset({ id: created.id });
    const copiedAgain = secondCopy.presets.find(
      (preset) => !preset.builtin && preset.id !== created.id && preset.id !== copied.id
    )!;
    expect(copiedAgain.name).toBe('物理二轮（副本 2）');

    const deletedSnapshot = await store.deletePreset({ id: created.id });
    expect(deletedSnapshot.presets.some((preset) => preset.id === created.id)).toBe(false);
    expect(deletedSnapshot.presets.some((preset) => preset.id === copied.id)).toBe(true);

    await store.dispose();
    openStores.splice(openStores.indexOf(store), 1);
    const reopened = await createStore(fixture.dataRoot);
    const snapshot = await reopened.store.getSnapshot();
    expect(snapshot.presets.some((preset) => preset.id === created.id)).toBe(false);
    expect(snapshot.presets.find((preset) => preset.id === copied.id)?.name).toBe(
      '物理二轮（副本）'
    );
  });

  it('内置预设不可删除、可编辑与恢复默认，复制内置预设生成自定义副本', async () => {
    const { store } = await createStore();

    await expect(store.deletePreset({ id: 'builtin-math' })).rejects.toThrow('内置预设不可删除');
    await expect(store.deletePreset({ id: 'missing' })).rejects.toThrow('预设不存在');
    await expect(store.updatePreset({ id: 'missing', ...draft() })).rejects.toThrow('预设不存在');
    await expect(store.copyPreset({ id: 'missing' })).rejects.toThrow('预设不存在');

    const edited = await store.updatePreset({
      id: 'builtin-math',
      ...draft({ name: '数学（自定义）', prompt: '自定义数学策略', icon: '数' })
    });
    const editedMath = edited.presets.find((preset) => preset.id === 'builtin-math')!;
    expect(editedMath.builtin).toBe(true);
    expect(editedMath.name).toBe('数学（自定义）');
    expect(editedMath.prompt).toBe('自定义数学策略');

    const copied = await store.copyPreset({ id: 'builtin-math' });
    const copy = copied.presets.find((preset) => !preset.builtin)!;
    expect(copy.name).toBe('数学（自定义）（副本）');
    expect(copy.builtin).toBe(false);

    const restored = await store.restorePreset({ id: 'builtin-math' });
    const restoredMath = restored.presets.find((preset) => preset.id === 'builtin-math')!;
    expect(restoredMath.name).toBe('数学');
    expect(restoredMath.builtin).toBe(true);
    expect(restoredMath.prompt).toContain('定义');
    expect(restoredMath.prompt).not.toBe('自定义数学策略');
    expect(restored.presets.find((preset) => preset.id === copy.id)?.builtin).toBe(false);

    const restoredGeneral = await store.restorePreset({ id: 'builtin-general' });
    expect(restoredGeneral.presets.find((preset) => preset.id === DEFAULT_PRESET_ID)?.id).toBe(
      DEFAULT_PRESET_ID
    );
    await expect(store.restorePreset({ id: 'missing' })).rejects.toThrow('预设不存在');
  });

  it('校验预设字段：为空、超长、非法工具与非法模型引用均拒绝', async () => {
    const { store } = await createStore();

    await expect(store.createPreset(draft({ name: '   ' }))).rejects.toThrow('预设名称不能为空');
    await expect(store.createPreset(draft({ name: 'x'.repeat(61) }))).rejects.toThrow(
      '预设名称不能超过 60 个字符'
    );
    await expect(store.createPreset(draft({ prompt: '  ' }))).rejects.toThrow(
      '学习策略提示词不能为空'
    );
    await expect(
      store.createPreset(draft({ tools: ['unknown-tool' as never] }))
    ).rejects.toThrow('工具权限无效');
    await expect(
      store.createPreset(
        draft({
          outputConstraints: {
            maxCharacters: 0,
            contentLimits: '',
            style: '',
            mustInclude: [],
            mustAvoid: []
          }
        })
      )
    ).rejects.toThrow('回答长度上限必须为正整数');
    await expect(
      store.createPreset(draft({ defaultModelConfigId: '../bad' }))
    ).rejects.toThrow('默认模型无效');
    await expect(
      store.updatePreset({ id: 'builtin-general', ...draft({ prompt: '' }) })
    ).rejects.toThrow('学习策略提示词不能为空');

    const withEightIcons = await store.createPreset(
      draft({ name: '表情图标', icon: '😀'.repeat(8) })
    );
    expect(
      withEightIcons.presets.some(
        (preset) => preset.name === '表情图标' && preset.icon === '😀'.repeat(8)
      )
    ).toBe(true);
    await expect(
      store.createPreset(draft({ name: '图标过长', icon: '😀'.repeat(9) }))
    ).rejects.toThrow('预设图标不能超过 8 个字符');
  });

  it('置顶预设数量严格限制为 1–3 个且去重、校验存在性，删除置顶自定义后自动回退并持久化', async () => {
    const { store, directoryPath } = await createStore();

    const one = await store.setPinnedPresets({ pinnedPresetIds: ['builtin-math'] });
    expect(one.pinnedPresetIds).toEqual(['builtin-math']);

    const two = await store.setPinnedPresets({
      pinnedPresetIds: ['builtin-water', 'builtin-language']
    });
    expect(two.pinnedPresetIds).toEqual(['builtin-water', 'builtin-language']);

    await expect(store.setPinnedPresets({ pinnedPresetIds: [] })).rejects.toThrow(
      '置顶预设数量必须为 1–3 个'
    );
    await expect(
      store.setPinnedPresets({
        pinnedPresetIds: ['builtin-general', 'builtin-math', 'builtin-language', 'builtin-computer']
      })
    ).rejects.toThrow('置顶预设数量必须为 1–3 个');
    await expect(
      store.setPinnedPresets({ pinnedPresetIds: ['builtin-math', 'builtin-math'] })
    ).rejects.toThrow('置顶预设不能重复');
    await expect(
      store.setPinnedPresets({ pinnedPresetIds: ['builtin-math', 'missing'] })
    ).rejects.toThrow('置顶预设不存在');
    await expect(store.setPinnedPresets({ pinnedPresetIds: 'builtin-math' })).rejects.toThrow(
      '置顶预设数量必须为 1–3 个'
    );

    const custom = (
      await store.createPreset(draft({ name: '置顶自定义' }))
    ).presets.find((preset) => !preset.builtin)!;
    const pinnedCustom = await store.setPinnedPresets({
      pinnedPresetIds: [custom.id, 'builtin-math']
    });
    expect(pinnedCustom.pinnedPresetIds).toEqual([custom.id, 'builtin-math']);

    const afterDeleteOne = await store.deletePreset({ id: custom.id });
    expect(afterDeleteOne.pinnedPresetIds).toEqual(['builtin-math']);
    await expect(store.setPinnedPresets({ pinnedPresetIds: [custom.id] })).rejects.toThrow(
      '置顶预设不存在'
    );

    const secondCustom = (
      await store.createPreset(draft({ name: '另一个自定义' }))
    ).presets.find((preset) => !preset.builtin && preset.id !== custom.id)!;
    await store.setPinnedPresets({ pinnedPresetIds: [secondCustom.id] });
    const afterDeleteLast = await store.deletePreset({ id: secondCustom.id });
    expect(afterDeleteLast.pinnedPresetIds).toEqual([...DEFAULT_PINNED_PRESET_IDS]);

    await store.setPinnedPresets({ pinnedPresetIds: ['builtin-water', 'builtin-math'] });
    const persisted = JSON.parse(await fs.readFile(directoryPath, 'utf8')) as {
      pinnedPresetIds: string[];
    };
    expect(persisted.pinnedPresetIds).toEqual(['builtin-water', 'builtin-math']);
  });

  it('导出为本地 JSON 内容，导入创建新的自定义预设并校验文件格式与字段', async () => {
    const { store, dataRoot } = await createStore();

    const exported = await store.exportPreset({ id: 'builtin-math' });
    expect(exported.fileName).toMatch(/\.json$/);
    const parsed = JSON.parse(exported.content) as {
      format: string;
      version: number;
      preset: Record<string, unknown>;
    };
    expect(parsed.format).toBe('study-workbench-preset');
    expect(parsed.version).toBe(1);
    expect(parsed.preset.name).toBe('数学');
    expect(parsed.preset.prompt).toContain('定义');
    expect(parsed.preset).not.toHaveProperty('builtin');
    expect(parsed.preset).not.toHaveProperty('id');

    const imported = await store.importPreset({ content: exported.content });
    const importedPreset = imported.presets.find(
      (preset) => !preset.builtin && preset.name.startsWith('数学')
    )!;
    expect(importedPreset).toBeDefined();
    expect(importedPreset.id).not.toBe('builtin-math');
    expect(importedPreset.builtin).toBe(false);
    expect(importedPreset.prompt).toContain('定义');
    expect(importedPreset.tools).toEqual([...PRESET_TOOL_IDS]);
    expect(importedPreset.outputConstraints.mustInclude.length).toBeGreaterThan(0);

    const secondImport = await store.importPreset({ content: exported.content });
    const secondImported = secondImport.presets.find(
      (preset) => !preset.builtin && preset.id !== importedPreset.id && preset.name.startsWith('数学')
    )!;
    expect(secondImported).toBeDefined();
    expect(secondImported.id).not.toBe(importedPreset.id);
    expect(secondImported.name).not.toBe(importedPreset.name);

    await expect(store.exportPreset({ id: 'missing' })).rejects.toThrow('预设不存在');
    await expect(store.importPreset({ content: '{bad json' })).rejects.toThrow(
      '预设文件不是有效的 JSON'
    );
    await expect(
      store.importPreset({ content: JSON.stringify({ format: 'other', version: 1, preset: {} }) })
    ).rejects.toThrow('预设文件格式无效');
    await expect(
      store.importPreset({
        content: JSON.stringify({
          format: 'study-workbench-preset',
          version: 2,
          preset: parsed.preset
        })
      })
    ).rejects.toThrow('预设文件格式无效');
    const invalidPresetContent = JSON.stringify({
      format: 'study-workbench-preset',
      version: 1,
      preset: { ...parsed.preset, tools: ['bad-tool'] }
    });
    await expect(store.importPreset({ content: invalidPresetContent })).rejects.toThrow(
      '工具权限无效'
    );
    const missingPrompt = JSON.stringify({
      format: 'study-workbench-preset',
      version: 1,
      preset: { ...parsed.preset, prompt: '' }
    });
    await expect(store.importPreset({ content: missingPrompt })).rejects.toThrow(
      '学习策略提示词不能为空'
    );
    await expect(store.importPreset({ content: 'x'.repeat(300 * 1024) })).rejects.toThrow(
      '预设文件过大'
    );
    await expect(store.importPreset({ content: 123 })).rejects.toThrow('预设文件内容无效');

    const reopened = await createStore(dataRoot);
    const snapshot = await reopened.store.getSnapshot();
    expect(snapshot.presets.some((preset) => preset.id === importedPreset.id)).toBe(true);
  });

  it('预设文件损坏或字段无效时备份原始内容并重置默认预设', async () => {
    const dataRoot = await createTempDir();
    cleanupRoots.push(dataRoot);
    const presetsPath = path.join(dataRoot, 'presets.json');
    await fs.writeFile(presetsPath, '{broken json', 'utf8');
    const warnings: string[] = [];
    const store = await openPresetStore({
      dataRoot,
      onWarning: (warning) => warnings.push(warning)
    });
    openStores.push(store);
    const snapshot = await store.getSnapshot();
    expect(snapshot.presets).toHaveLength(5);
    expect(snapshot.pinnedPresetIds).toEqual([...DEFAULT_PINNED_PRESET_IDS]);
    expect(warnings[0]).toContain('已将原始内容备份到');
    const files = await fs.readdir(dataRoot);
    expect(files.some((name) => name.startsWith('presets.json.bak-'))).toBe(true);

    const invalidFieldFile = {
      version: 1,
      presets: [
        {
          ...snapshot.presets[0],
          id: 'preset-corrupt',
          builtin: false,
          tools: ['not-a-tool']
        }
      ],
      pinnedPresetIds: [...DEFAULT_PINNED_PRESET_IDS]
    };
    await fs.writeFile(presetsPath, JSON.stringify(invalidFieldFile), 'utf8');
    const recovered = await openPresetStore({ dataRoot });
    openStores.push(recovered);
    const recoveredSnapshot = await recovered.getSnapshot();
    expect(recoveredSnapshot.presets).toHaveLength(5);
    expect(recoveredSnapshot.presets.some((preset) => preset.id === 'preset-corrupt')).toBe(false);
  });

  it('预设文件版本不匹配时按损坏处理并备份', async () => {
    const dataRoot = await createTempDir();
    cleanupRoots.push(dataRoot);
    const presetsPath = path.join(dataRoot, 'presets.json');
    await fs.writeFile(
      presetsPath,
      JSON.stringify({ version: 2, presets: [], pinnedPresetIds: [] }),
      'utf8'
    );
    const warnings: string[] = [];
    const store = await openPresetStore({
      dataRoot,
      onWarning: (warning) => warnings.push(warning)
    });
    openStores.push(store);
    const snapshot = await store.getSnapshot();
    expect(snapshot.presets).toHaveLength(5);
    expect(snapshot.pinnedPresetIds).toEqual([...DEFAULT_PINNED_PRESET_IDS]);
    expect(warnings.some((warning) => warning.includes('已将原始内容备份到'))).toBe(true);
    const files = await fs.readdir(dataRoot);
    expect(files.some((name) => name.startsWith('presets.json.bak-'))).toBe(true);
  });

  it('写入失败时不污染内存与磁盘，队列恢复后仍可继续写入', async () => {
    let failWrites = false;
    const hooks: AtomicWriteHooks = {
      beforeWrite: () => {
        if (failWrites) throw new Error('磁盘写入失败');
      }
    };
    const fixture = await createStore(undefined, hooks);
    const before = await fixture.store.getSnapshot();
    const beforeContent = await fs.readFile(fixture.directoryPath, 'utf8');

    failWrites = true;
    await expect(
      fixture.store.createPreset(draft({ name: '写失败预设' }))
    ).rejects.toThrow('磁盘写入失败');
    expect(await fixture.store.getSnapshot()).toEqual(before);
    expect(await fs.readFile(fixture.directoryPath, 'utf8')).toBe(beforeContent);

    await expect(
      fixture.store.setPinnedPresets({ pinnedPresetIds: ['builtin-water'] })
    ).rejects.toThrow('磁盘写入失败');
    expect((await fixture.store.getSnapshot()).pinnedPresetIds).toEqual(before.pinnedPresetIds);

    failWrites = false;
    const created = await fixture.store.createPreset(draft({ name: '恢复写入预设' }));
    expect(created.presets.some((preset) => preset.name === '恢复写入预设')).toBe(true);
    expect((await fixture.store.getSnapshot()).presets.some((preset) => preset.name === '写失败预设')).toBe(
      false
    );
  });

  it('预设提示词分段包含策略、输出约束与已启用工具权限，未启用工具不列入可用清单', async () => {
    const { store } = await createStore();
    const snapshot = await store.createPreset(
      draft({
        name: '提示词验证',
        prompt: '策略正文：先画图再解题。',
        tools: ['library-search', 'drawing'],
        outputConstraints: {
          maxCharacters: 900,
          contentLimits: '限制内容',
          style: '简洁风格',
          mustInclude: ['必含A', '必含B'],
          mustAvoid: ['禁止C']
        }
      })
    );
    const preset = snapshot.presets.find((item) => item.name === '提示词验证')!;
    const sections = buildPresetPromptSections(preset);
    expect(sections.length).toBeGreaterThanOrEqual(2);
    const combined = sections.map((section) => section.content).join('\n\n');

    expect(combined).toContain('策略正文：先画图再解题。');
    expect(combined).toContain('输出约束');
    expect(combined).toContain('900');
    expect(combined).toContain('限制内容');
    expect(combined).toContain('简洁风格');
    expect(combined).toContain('必含A');
    expect(combined).toContain('必含B');
    expect(combined).toContain('禁止C');
    expect(combined).toContain('工具权限');
    expect(combined).toContain('资料检索');
    expect(combined).toContain('绘图');
    expect(combined).not.toContain('产物文件写入');
    expect(combined).toMatch(/仅当用户明确/);
    expect(combined).toMatch(/不得自动/);

    const noToolsPreset = { ...preset, tools: [] as typeof preset.tools };
    const noToolsText = buildPresetPromptSections(noToolsPreset)
      .map((section) => section.content)
      .join('\n\n');
    expect(noToolsText).toContain('未启用任何内置工具');
  });
});
