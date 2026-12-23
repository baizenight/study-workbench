// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ModelConfig } from '../../src/shared/domain';
import {
  MAX_PRESET_IMPORT_LENGTH,
  PRESET_EXPORT_FORMAT,
  PRESET_EXPORT_VERSION,
  PRESET_TOOL_IDS,
  PRESET_TOOL_LABELS,
  type PresetDraft
} from '../../src/shared/presets';
import { PresetManagementPage } from '../../src/renderer/presets/PresetManagementPage';
import { PresetProvider } from '../../src/renderer/presets/PresetProvider';
import { SkillProvider } from '../../src/renderer/skills/SkillProvider';
import { createWorkbenchHarness, type WorkbenchHarness } from '../helpers/workbench-harness';

let harness: WorkbenchHarness;

const BUILTIN_NAMES = ['通用', '数学', '语言', '计算机', '水课'] as const;

function renderPage(): ReturnType<typeof render> {
  return render(
    <PresetProvider>
      <SkillProvider>
        <PresetManagementPage />
      </SkillProvider>
    </PresetProvider>
  );
}

async function waitForLoadedPresets(): Promise<void> {
  await screen.findByRole('heading', { level: 3, name: '通用' });
}

function getCard(name: string): HTMLElement {
  return screen.getByRole('article', { name });
}

function queryCard(name: string): HTMLElement | null {
  return screen.queryByRole('article', { name });
}

function setControlValue(element: HTMLElement, value: string): void {
  fireEvent.change(element, { target: { value } });
}

async function seedModel(name: string): Promise<ModelConfig> {
  const snapshot = await harness.api.createModelConfig({
    name,
    providerTemplateId: 'ollama',
    baseUrl: 'http://localhost:11434/v1',
    model: 'qwen2.5:7b'
  });
  const config = snapshot.modelConfigs.find((item) => item.name === name);
  if (!config) {
    throw new Error(`未能创建测试模型：${name}`);
  }
  return config;
}

function makeDraft(overrides: Partial<PresetDraft> = {}): PresetDraft {
  return {
    name: '测试预设',
    description: '用于测试',
    icon: '',
    prompt: '## 学习策略\n先讲思路再给答案',
    tools: [],
    outputConstraints: {
      maxCharacters: null,
      contentLimits: '',
      style: '',
      mustInclude: [],
      mustAvoid: []
    },
    defaultModelConfigId: null,
    ...overrides
  };
}

function readBlobText(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      resolve(typeof reader.result === 'string' ? reader.result : '');
    };
    reader.onerror = () => {
      reject(reader.error ?? new Error('无法读取 Blob'));
    };
    reader.readAsText(blob);
  });
}

function stubObjectUrl(): {
  createdBlobs: Blob[];
  createObjectURL: ReturnType<typeof vi.fn>;
  revokeObjectURL: ReturnType<typeof vi.fn>;
} {
  const createdBlobs: Blob[] = [];
  const createObjectURL = vi.fn((blob: Blob) => {
    createdBlobs.push(blob);
    return 'blob:preset-export';
  });
  const revokeObjectURL = vi.fn();
  Object.defineProperty(URL, 'createObjectURL', {
    configurable: true,
    writable: true,
    value: createObjectURL
  });
  Object.defineProperty(URL, 'revokeObjectURL', {
    configurable: true,
    writable: true,
    value: revokeObjectURL
  });
  return { createdBlobs, createObjectURL, revokeObjectURL };
}

describe('预设与技巧管理页', () => {
  beforeEach(async () => {
    harness = await createWorkbenchHarness();
    window.workbench = harness.api;
  });

  afterEach(async () => {
    cleanup();
    Reflect.deleteProperty(window, 'workbench');
    Reflect.deleteProperty(URL, 'createObjectURL');
    Reflect.deleteProperty(URL, 'revokeObjectURL');
    await harness.dispose();
  });

  it('载入 5 个内置预设，展示内置徽标、约束摘要与默认置顶；技巧页展示 10 个内置技巧', async () => {
    const user = userEvent.setup();
    renderPage();

    expect(screen.getByText('正在载入预设…')).toBeInTheDocument();
    await waitForLoadedPresets();

    const articles = screen.getAllByRole('article');
    expect(articles).toHaveLength(5);
    for (const name of BUILTIN_NAMES) {
      const card = getCard(name);
      expect(within(card).getByRole('heading', { level: 3, name })).toBeInTheDocument();
      expect(within(card).getByText('内置')).toBeInTheDocument();
      expect(within(card).queryByText('自定义')).not.toBeInTheDocument();
      expect(within(card).queryByRole('button', { name: `删除 ${name}` })).not.toBeInTheDocument();
      expect(within(card).getByRole('button', { name: `编辑 ${name}` })).toBeInTheDocument();
      expect(within(card).getByRole('button', { name: `复制 ${name}` })).toBeInTheDocument();
      expect(within(card).getByRole('button', { name: `恢复默认 ${name}` })).toBeInTheDocument();
      expect(within(card).getByRole('button', { name: `导出 ${name}` })).toBeInTheDocument();
      expect(within(card).getByText('跟随全局/对话选择')).toBeInTheDocument();
    }

    expect(within(getCard('数学')).getByText('∫')).toBeInTheDocument();
    expect(within(getCard('数学')).getByText('不限')).toBeInTheDocument();
    expect(within(getCard('水课')).getByText('800 字符')).toBeInTheDocument();
    for (const label of ['资料检索', '绘图', '产物文件写入']) {
      expect(within(getCard('数学')).getByText(label)).toBeInTheDocument();
    }
    expect(
      within(getCard('数学')).getByText('定义或公式；关键推导步骤；完整例题及解答')
    ).toBeInTheDocument();

    expect(screen.getByText('已置顶 3/3')).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: '置顶 数学' })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: '置顶 语言' })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: '置顶 计算机' })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: '置顶 通用' })).not.toBeChecked();
    expect(screen.getByRole('checkbox', { name: '置顶 通用' })).toBeDisabled();
    expect(screen.getByRole('checkbox', { name: '置顶 水课' })).not.toBeChecked();
    expect(screen.getByRole('checkbox', { name: '置顶 水课' })).toBeDisabled();
    expect((await harness.api.getPresetSnapshot()).pinnedPresetIds).toEqual([
      'builtin-math',
      'builtin-language',
      'builtin-computer'
    ]);

    expect(document.body.textContent ?? '').not.toMatch(/模板|工作流|技能/);

    expect(screen.getByRole('tab', { name: '预设' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('tab', { name: '技巧' })).toHaveAttribute('aria-selected', 'false');
    await user.click(screen.getByRole('tab', { name: '技巧' }));
    expect(screen.getByRole('tab', { name: '技巧' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('tab', { name: '预设' })).toHaveAttribute('aria-selected', 'false');
    const skillsPanel = screen.getByRole('tabpanel', { name: '技巧' });
    const skillNames = [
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
    ];
    expect(within(skillsPanel).getAllByRole('article')).toHaveLength(10);
    expect(within(skillsPanel).getByText('共 10 个技巧 · 已启用 10 个')).toBeInTheDocument();
    expect(within(skillsPanel).getByRole('button', { name: '新建技巧' })).toBeInTheDocument();
    expect(within(skillsPanel).getByLabelText('导入技巧文件')).toBeInTheDocument();
    for (const name of skillNames) {
      const card = within(skillsPanel).getByRole('article', { name });
      expect(within(card).getByRole('heading', { level: 3, name })).toBeInTheDocument();
      expect(within(card).getByText('内置')).toBeInTheDocument();
      expect(within(card).getByRole('checkbox', { name: `启用 ${name}` })).toBeChecked();
      expect(within(card).getByRole('button', { name: `编辑 ${name}` })).toBeInTheDocument();
      expect(within(card).getByRole('button', { name: `恢复默认 ${name}` })).toBeInTheDocument();
      expect(within(card).getByRole('button', { name: `导出 ${name}` })).toBeInTheDocument();
      expect(within(card).queryByRole('button', { name: `删除 ${name}` })).not.toBeInTheDocument();
    }
    expect(within(skillsPanel).queryByRole('button', { name: '新建预设' })).not.toBeInTheDocument();
    expect(within(skillsPanel).queryByLabelText('导入预设文件')).not.toBeInTheDocument();

    screen.getByRole('tab', { name: '技巧' }).focus();
    await user.keyboard('{ArrowLeft}');
    expect(screen.getByRole('tab', { name: '预设' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('tab', { name: '预设' })).toHaveFocus();
    const presetPanel = screen.getByRole('tabpanel', { name: '预设' });
    expect(within(presetPanel).getAllByRole('article')).toHaveLength(5);
  });

  it('新建预设保存全部字段，编辑全部字段并跨重启持久化，清空默认模型回退为跟随全局', async () => {
    const user = userEvent.setup();
    const modelA = await seedModel('模型 A');
    const modelB = await seedModel('模型 B');
    const view = renderPage();
    await waitForLoadedPresets();

    await user.click(screen.getByRole('button', { name: '新建预设' }));
    let form = screen.getByRole('form', { name: '新建预设' });
    expect(within(form).getByLabelText('预设名称')).toHaveValue('');
    expect(within(form).getByLabelText('预设描述')).toHaveValue('');
    expect(within(form).getByLabelText('预设图标')).toHaveValue('');
    expect(within(form).getByLabelText('学习策略提示词')).toHaveValue('');
    expect(within(form).getByLabelText('回答长度上限（字符，留空表示不限）')).toHaveValue(null);
    expect(within(form).getByLabelText('输出内容限制')).toHaveValue('');
    expect(within(form).getByLabelText('回答风格')).toHaveValue('');
    expect(within(form).getByLabelText('必含项')).toHaveValue('');
    expect(within(form).getByLabelText('禁止项')).toHaveValue('');

    for (const toolLabel of ['资料检索', '绘图', '产物文件写入']) {
      expect(
        within(form).getByRole('checkbox', { name: `工具权限：${toolLabel}` })
      ).not.toBeChecked();
    }
    const modelSelect = within(form).getByLabelText('默认模型覆盖');
    expect(modelSelect).toHaveValue('');
    expect(
      within(form).getByRole('option', { name: '跟随全局/对话选择（留空）' })
    ).toBeInTheDocument();
    expect(within(form).getByRole('option', { name: '模型 A' })).toBeInTheDocument();
    expect(within(form).getByRole('option', { name: '模型 B' })).toBeInTheDocument();

    await user.type(within(form).getByLabelText('预设名称'), '物理专项');
    await user.type(within(form).getByLabelText('预设描述'), '物理复习专用');
    await user.type(within(form).getByLabelText('预设图标'), '物');
    setControlValue(within(form).getByLabelText('学习策略提示词'), '## 学习策略\n先公式后例题');
    await user.click(within(form).getByRole('checkbox', { name: '工具权限：资料检索' }));
    await user.click(within(form).getByRole('checkbox', { name: '工具权限：产物文件写入' }));
    setControlValue(
      within(form).getByLabelText('回答长度上限（字符，留空表示不限）'),
      '1200'
    );
    setControlValue(within(form).getByLabelText('输出内容限制'), '只给物理题');
    setControlValue(within(form).getByLabelText('回答风格'), '严谨简洁');
    setControlValue(within(form).getByLabelText('必含项'), '公式\n关键步骤\n');
    setControlValue(within(form).getByLabelText('禁止项'), '跳步\n无关内容');
    await user.selectOptions(modelSelect, modelA.id);

    await user.click(within(form).getByRole('button', { name: '创建预设' }));
    await waitFor(() =>
      expect(screen.queryByRole('form', { name: '新建预设' })).not.toBeInTheDocument()
    );
    expect(screen.getByRole('status')).toHaveTextContent('预设已创建');

    const createdCard = getCard('物理专项');
    expect(within(createdCard).getByText('自定义')).toBeInTheDocument();
    expect(within(createdCard).getByText('物')).toBeInTheDocument();
    expect(within(createdCard).getByText('物理复习专用')).toBeInTheDocument();
    expect(within(createdCard).getByText('资料检索')).toBeInTheDocument();
    expect(within(createdCard).getByText('产物文件写入')).toBeInTheDocument();
    expect(within(createdCard).queryByText('绘图')).not.toBeInTheDocument();
    expect(within(createdCard).getByText('1200 字符')).toBeInTheDocument();
    expect(within(createdCard).getByText('只给物理题')).toBeInTheDocument();
    expect(within(createdCard).getByText('严谨简洁')).toBeInTheDocument();
    expect(within(createdCard).getByText('公式；关键步骤')).toBeInTheDocument();
    expect(within(createdCard).getByText('跳步；无关内容')).toBeInTheDocument();
    expect(within(createdCard).getByText('模型 A')).toBeInTheDocument();
    expect(within(createdCard).getByRole('button', { name: '编辑 物理专项' })).toBeInTheDocument();
    expect(within(createdCard).getByRole('button', { name: '复制 物理专项' })).toBeInTheDocument();
    expect(within(createdCard).getByRole('button', { name: '删除 物理专项' })).toBeInTheDocument();
    expect(within(createdCard).getByRole('button', { name: '导出 物理专项' })).toBeInTheDocument();
    expect(
      within(createdCard).queryByRole('button', { name: '恢复默认 物理专项' })
    ).not.toBeInTheDocument();

    let snapshot = await harness.api.getPresetSnapshot();
    const created = snapshot.presets.find((preset) => preset.name === '物理专项');
    expect(created).toBeDefined();
    expect(created).toMatchObject({
      name: '物理专项',
      description: '物理复习专用',
      icon: '物',
      prompt: '## 学习策略\n先公式后例题',
      tools: ['library-search', 'artifact-write'],
      outputConstraints: {
        maxCharacters: 1200,
        contentLimits: '只给物理题',
        style: '严谨简洁',
        mustInclude: ['公式', '关键步骤'],
        mustAvoid: ['跳步', '无关内容']
      },
      defaultModelConfigId: modelA.id,
      builtin: false
    });

    await user.click(screen.getByRole('button', { name: '编辑 物理专项' }));
    form = screen.getByRole('form', { name: '编辑预设' });
    expect(within(form).getByText(/正在编辑「物理专项」/)).toBeInTheDocument();
    expect(within(form).getByLabelText('预设名称')).toHaveValue('物理专项');
    expect(within(form).getByLabelText('预设描述')).toHaveValue('物理复习专用');
    expect(within(form).getByLabelText('预设图标')).toHaveValue('物');
    expect(within(form).getByLabelText('学习策略提示词')).toHaveValue('## 学习策略\n先公式后例题');
    expect(within(form).getByRole('checkbox', { name: '工具权限：资料检索' })).toBeChecked();
    expect(within(form).getByRole('checkbox', { name: '工具权限：绘图' })).not.toBeChecked();
    expect(within(form).getByRole('checkbox', { name: '工具权限：产物文件写入' })).toBeChecked();
    expect(within(form).getByLabelText('回答长度上限（字符，留空表示不限）')).toHaveValue(1200);
    expect(within(form).getByLabelText('输出内容限制')).toHaveValue('只给物理题');
    expect(within(form).getByLabelText('回答风格')).toHaveValue('严谨简洁');
    expect(within(form).getByLabelText('必含项')).toHaveValue('公式\n关键步骤');
    expect(within(form).getByLabelText('禁止项')).toHaveValue('跳步\n无关内容');
    expect(within(form).getByLabelText('默认模型覆盖')).toHaveValue(modelA.id);

    await user.clear(within(form).getByLabelText('预设名称'));
    await user.type(within(form).getByLabelText('预设名称'), '物理冲刺');
    await user.clear(within(form).getByLabelText('预设描述'));
    await user.type(within(form).getByLabelText('预设描述'), '考前物理冲刺');
    await user.clear(within(form).getByLabelText('预设图标'));
    await user.type(within(form).getByLabelText('预设图标'), '冲');
    setControlValue(within(form).getByLabelText('学习策略提示词'), '## 冲刺策略\n先公式再例题');
    await user.click(within(form).getByRole('checkbox', { name: '工具权限：绘图' }));
    await user.click(within(form).getByRole('checkbox', { name: '工具权限：产物文件写入' }));
    setControlValue(within(form).getByLabelText('回答长度上限（字符，留空表示不限）'), '800');
    setControlValue(within(form).getByLabelText('输出内容限制'), '只给高频考点');
    setControlValue(within(form).getByLabelText('回答风格'), '精简直接');
    setControlValue(within(form).getByLabelText('必含项'), '公式\n完整例题\n\n');
    setControlValue(within(form).getByLabelText('禁止项'), '跳过推导');
    await user.selectOptions(within(form).getByLabelText('默认模型覆盖'), modelB.id);

    await user.click(within(form).getByRole('button', { name: '保存预设' }));
    await waitFor(() =>
      expect(screen.queryByRole('form', { name: '编辑预设' })).not.toBeInTheDocument()
    );
    expect(screen.getByRole('status')).toHaveTextContent('预设已更新');
    expect(queryCard('物理专项')).not.toBeInTheDocument();
    const updatedCard = getCard('物理冲刺');
    expect(within(updatedCard).getByText('冲')).toBeInTheDocument();
    expect(within(updatedCard).getByText('考前物理冲刺')).toBeInTheDocument();
    expect(within(updatedCard).getByText('资料检索')).toBeInTheDocument();
    expect(within(updatedCard).getByText('绘图')).toBeInTheDocument();
    expect(within(updatedCard).queryByText('产物文件写入')).not.toBeInTheDocument();
    expect(within(updatedCard).getByText('800 字符')).toBeInTheDocument();
    expect(within(updatedCard).getByText('只给高频考点')).toBeInTheDocument();
    expect(within(updatedCard).getByText('精简直接')).toBeInTheDocument();
    expect(within(updatedCard).getByText('公式；完整例题')).toBeInTheDocument();
    expect(within(updatedCard).getByText('跳过推导')).toBeInTheDocument();
    expect(within(updatedCard).getByText('模型 B')).toBeInTheDocument();

    snapshot = await harness.api.getPresetSnapshot();
    const updated = snapshot.presets.find((preset) => preset.id === created!.id)!;
    expect(updated).toMatchObject({
      name: '物理冲刺',
      description: '考前物理冲刺',
      icon: '冲',
      prompt: '## 冲刺策略\n先公式再例题',
      tools: ['library-search', 'drawing'],
      outputConstraints: {
        maxCharacters: 800,
        contentLimits: '只给高频考点',
        style: '精简直接',
        mustInclude: ['公式', '完整例题'],
        mustAvoid: ['跳过推导']
      },
      defaultModelConfigId: modelB.id,
      builtin: false
    });

    await user.click(screen.getByRole('button', { name: '编辑 物理冲刺' }));
    form = screen.getByRole('form', { name: '编辑预设' });
    expect(within(form).getByLabelText('默认模型覆盖')).toHaveValue(modelB.id);
    await user.selectOptions(within(form).getByLabelText('默认模型覆盖'), '');
    await user.click(within(form).getByRole('button', { name: '保存预设' }));
    await waitFor(() =>
      expect(screen.queryByRole('form', { name: '编辑预设' })).not.toBeInTheDocument()
    );
    expect(within(getCard('物理冲刺')).getByText('跟随全局/对话选择')).toBeInTheDocument();
    snapshot = await harness.api.getPresetSnapshot();
    expect(snapshot.presets.find((preset) => preset.id === created!.id)!.defaultModelConfigId).toBeNull();

    view.unmount();
    await harness.restart();
    renderPage();
    await screen.findByRole('heading', { level: 3, name: '物理冲刺' });
    const persistedCard = getCard('物理冲刺');
    expect(within(persistedCard).getByText('自定义')).toBeInTheDocument();
    expect(within(persistedCard).getByText('冲')).toBeInTheDocument();
    expect(within(persistedCard).getByText('资料检索')).toBeInTheDocument();
    expect(within(persistedCard).getByText('绘图')).toBeInTheDocument();
    expect(within(persistedCard).getByText('公式；完整例题')).toBeInTheDocument();
    expect(within(persistedCard).getByText('跟随全局/对话选择')).toBeInTheDocument();
  });

  it('复制与删除自定义预设；内置预设无删除、可编辑并恢复默认（编辑中的表单随之关闭）', async () => {
    const user = userEvent.setup();
    const before = await harness.api.getPresetSnapshot();
    const originalMath = before.presets.find((preset) => preset.id === 'builtin-math')!;
    renderPage();
    await waitForLoadedPresets();

    expect(screen.queryByRole('button', { name: /^删除 / })).not.toBeInTheDocument();
    for (const preset of before.presets) {
      const card = getCard(preset.name);
      expect(within(card).queryByRole('button', { name: `删除 ${preset.name}` })).not.toBeInTheDocument();
      expect(within(card).queryByText('删除')).not.toBeInTheDocument();
    }

    await user.click(screen.getByRole('button', { name: '新建预设' }));
    let form = screen.getByRole('form', { name: '新建预设' });
    await user.type(within(form).getByLabelText('预设名称'), '速记');
    setControlValue(within(form).getByLabelText('学习策略提示词'), '先提纲后要点');
    await user.click(within(form).getByRole('button', { name: '创建预设' }));
    await waitFor(() =>
      expect(screen.queryByRole('form', { name: '新建预设' })).not.toBeInTheDocument()
    );

    const customCard = getCard('速记');
    expect(within(customCard).getByText('自定义')).toBeInTheDocument();
    expect(within(customCard).getByText('速')).toBeInTheDocument();
    expect(within(customCard).getByText('暂无描述')).toBeInTheDocument();
    expect(within(customCard).getByText('未启用工具')).toBeInTheDocument();
    expect(within(customCard).getByText('不限')).toBeInTheDocument();
    expect(within(customCard).getAllByText('无')).toHaveLength(2);
    expect(within(customCard).getByRole('button', { name: '删除 速记' })).toBeInTheDocument();
    expect(within(customCard).queryByRole('button', { name: '恢复默认 速记' })).not.toBeInTheDocument();

    let snapshot = await harness.api.getPresetSnapshot();
    const minimal = snapshot.presets.find((preset) => preset.name === '速记')!;
    expect(minimal).toMatchObject({
      name: '速记',
      description: '',
      icon: '',
      prompt: '先提纲后要点',
      tools: [],
      outputConstraints: {
        maxCharacters: null,
        contentLimits: '',
        style: '',
        mustInclude: [],
        mustAvoid: []
      },
      defaultModelConfigId: null,
      builtin: false
    });

    await user.click(within(customCard).getByRole('button', { name: '复制 速记' }));
    const copyCard = await screen.findByRole('article', { name: '速记（副本）' });
    expect(within(copyCard).getByText('自定义')).toBeInTheDocument();
    expect(within(copyCard).getByText('暂无描述')).toBeInTheDocument();
    snapshot = await harness.api.getPresetSnapshot();
    expect(snapshot.presets.filter((preset) => !preset.builtin)).toHaveLength(2);
    const copy = snapshot.presets.find((preset) => preset.name === '速记（副本）')!;
    expect(copy.builtin).toBe(false);
    expect(copy.id).not.toBe(minimal.id);
    expect(copy.prompt).toBe(minimal.prompt);

    await user.click(within(getCard('速记')).getByRole('button', { name: '删除 速记' }));
    await waitFor(() => expect(queryCard('速记')).not.toBeInTheDocument());
    expect(getCard('速记（副本）')).toBeInTheDocument();
    snapshot = await harness.api.getPresetSnapshot();
    expect(snapshot.presets.some((preset) => preset.name === '速记')).toBe(false);
    expect(snapshot.presets).toHaveLength(6);

    await user.click(screen.getByRole('button', { name: '编辑 数学' }));
    form = screen.getByRole('form', { name: '编辑预设' });
    expect(within(form).getByLabelText('预设名称')).toHaveValue('数学');
    expect(within(form).getByLabelText('预设描述')).toHaveValue(originalMath.description);
    expect(within(form).getByLabelText('预设图标')).toHaveValue(originalMath.icon);
    expect(within(form).getByLabelText('学习策略提示词')).toHaveValue(originalMath.prompt);
    expect(within(form).getByLabelText('回答长度上限（字符，留空表示不限）')).toHaveValue(null);
    expect(within(form).getByLabelText('输出内容限制')).toHaveValue(originalMath.outputConstraints.contentLimits);
    expect(within(form).getByLabelText('回答风格')).toHaveValue(originalMath.outputConstraints.style);
    expect(within(form).getByLabelText('必含项')).toHaveValue(
      originalMath.outputConstraints.mustInclude.join('\n')
    );
    expect(within(form).getByLabelText('禁止项')).toHaveValue(
      originalMath.outputConstraints.mustAvoid.join('\n')
    );
    for (const tool of PRESET_TOOL_IDS) {
      const label = PRESET_TOOL_LABELS[tool];
      expect(within(form).getByRole('checkbox', { name: `工具权限：${label}` })).toBeChecked();
    }

    await user.clear(within(form).getByLabelText('预设名称'));
    await user.type(within(form).getByLabelText('预设名称'), '数学改');
    await user.clear(within(form).getByLabelText('预设描述'));
    await user.type(within(form).getByLabelText('预设描述'), '被修改的描述');
    setControlValue(within(form).getByLabelText('学习策略提示词'), '修改后的策略');
    await user.click(within(form).getByRole('checkbox', { name: '工具权限：绘图' }));
    await user.click(within(form).getByRole('button', { name: '保存预设' }));
    await waitFor(() =>
      expect(screen.queryByRole('form', { name: '编辑预设' })).not.toBeInTheDocument()
    );

    const editedBuiltinCard = getCard('数学改');
    expect(within(editedBuiltinCard).getByText('内置')).toBeInTheDocument();
    expect(within(editedBuiltinCard).getByText('被修改的描述')).toBeInTheDocument();
    expect(within(editedBuiltinCard).queryByText('绘图')).not.toBeInTheDocument();
    expect(
      within(editedBuiltinCard).queryByRole('button', { name: '删除 数学改' })
    ).not.toBeInTheDocument();
    snapshot = await harness.api.getPresetSnapshot();
    expect(snapshot.presets.find((preset) => preset.id === 'builtin-math')).toMatchObject({
      name: '数学改',
      description: '被修改的描述',
      prompt: '修改后的策略',
      tools: ['library-search', 'artifact-write'],
      builtin: true
    });

    await user.click(screen.getByRole('button', { name: '编辑 数学改' }));
    expect(screen.getByRole('form', { name: '编辑预设' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '恢复默认 数学改' }));
    await screen.findByRole('article', { name: '数学' });
    expect(queryCard('数学改')).not.toBeInTheDocument();
    expect(screen.queryByRole('form', { name: '编辑预设' })).not.toBeInTheDocument();
    snapshot = await harness.api.getPresetSnapshot();
    const restored = snapshot.presets.find((preset) => preset.id === 'builtin-math')!;
    expect(restored).toMatchObject({
      name: originalMath.name,
      description: originalMath.description,
      icon: originalMath.icon,
      prompt: originalMath.prompt,
      tools: [...originalMath.tools],
      outputConstraints: originalMath.outputConstraints,
      builtin: true
    });
  });

  it('置顶数量限制在 1–3 个：满 3 个时其余禁用，最后 1 个不可取消，选择跨重启持久化', async () => {
    const user = userEvent.setup();
    const view = renderPage();
    await waitForLoadedPresets();

    expect(screen.getByText('已置顶 3/3')).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: '置顶 通用' })).toBeDisabled();
    expect(screen.getByRole('checkbox', { name: '置顶 水课' })).toBeDisabled();

    await user.click(screen.getByRole('checkbox', { name: '置顶 数学' }));
    await waitFor(() => expect(screen.getByText('已置顶 2/3')).toBeInTheDocument());
    expect(screen.getByRole('checkbox', { name: '置顶 数学' })).not.toBeChecked();
    expect(screen.getByRole('checkbox', { name: '置顶 数学' })).not.toBeDisabled();
    expect(screen.getByRole('checkbox', { name: '置顶 通用' })).not.toBeDisabled();
    expect((await harness.api.getPresetSnapshot()).pinnedPresetIds).toEqual([
      'builtin-language',
      'builtin-computer'
    ]);

    await user.click(screen.getByRole('checkbox', { name: '置顶 通用' }));
    await waitFor(() => expect(screen.getByText('已置顶 3/3')).toBeInTheDocument());
    expect(screen.getByRole('checkbox', { name: '置顶 通用' })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: '置顶 数学' })).toBeDisabled();
    expect(screen.getByRole('checkbox', { name: '置顶 水课' })).toBeDisabled();
    expect((await harness.api.getPresetSnapshot()).pinnedPresetIds).toEqual([
      'builtin-language',
      'builtin-computer',
      'builtin-general'
    ]);

    fireEvent.click(screen.getByRole('checkbox', { name: '置顶 水课' }));
    expect(screen.getByRole('checkbox', { name: '置顶 水课' })).not.toBeChecked();
    expect((await harness.api.getPresetSnapshot()).pinnedPresetIds).toEqual([
      'builtin-language',
      'builtin-computer',
      'builtin-general'
    ]);

    await user.click(screen.getByRole('checkbox', { name: '置顶 语言' }));
    await waitFor(() => expect(screen.getByText('已置顶 2/3')).toBeInTheDocument());
    await user.click(screen.getByRole('checkbox', { name: '置顶 计算机' }));
    await waitFor(() => expect(screen.getByText('已置顶 1/3')).toBeInTheDocument());
    expect((await harness.api.getPresetSnapshot()).pinnedPresetIds).toEqual(['builtin-general']);

    await user.click(screen.getByRole('checkbox', { name: '置顶 通用' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('请至少置顶 1 个预设');
    expect(screen.getByRole('checkbox', { name: '置顶 通用' })).toBeChecked();
    expect(screen.getByText('已置顶 1/3')).toBeInTheDocument();
    expect((await harness.api.getPresetSnapshot()).pinnedPresetIds).toEqual(['builtin-general']);

    await user.click(screen.getByRole('checkbox', { name: '置顶 水课' }));
    await waitFor(() => expect(screen.getByText('已置顶 2/3')).toBeInTheDocument());
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: '置顶 通用' })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: '置顶 水课' })).toBeChecked();
    expect((await harness.api.getPresetSnapshot()).pinnedPresetIds).toEqual([
      'builtin-general',
      'builtin-water'
    ]);

    view.unmount();
    await harness.restart();
    renderPage();
    await waitForLoadedPresets();
    expect(screen.getByText('已置顶 2/3')).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: '置顶 通用' })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: '置顶 水课' })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: '置顶 数学' })).not.toBeChecked();
    expect(screen.getByRole('checkbox', { name: '置顶 语言' })).not.toBeChecked();
    expect(screen.getByRole('checkbox', { name: '置顶 计算机' })).not.toBeChecked();
    expect((await harness.api.getPresetSnapshot()).pinnedPresetIds).toEqual([
      'builtin-general',
      'builtin-water'
    ]);
  });

  it('导出预设触发 JSON 文件下载；缺少 URL.createObjectURL 时回退 data URL', async () => {
    const user = userEvent.setup();
    const clickedAnchors: HTMLAnchorElement[] = [];
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(
      function (this: HTMLAnchorElement) {
        clickedAnchors.push(this);
      }
    );
    const { createdBlobs, createObjectURL, revokeObjectURL } = stubObjectUrl();

    renderPage();
    await waitForLoadedPresets();

    await user.click(screen.getByRole('button', { name: '导出 数学' }));
    await waitFor(() => expect(clickedAnchors).toHaveLength(1));
    expect(createObjectURL).toHaveBeenCalledTimes(1);
    expect(createdBlobs).toHaveLength(1);
    const blob = createdBlobs[0]!;
    expect(blob.type).toBe('application/json');
    const anchor = clickedAnchors[0]!;
    expect(anchor.getAttribute('download')).toBe('数学.preset.json');
    expect(anchor.getAttribute('href')).toBe('blob:preset-export');
    expect(anchor.isConnected).toBe(false);
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:preset-export');

    const parsed = JSON.parse(await readBlobText(blob)) as {
      format: string;
      version: number;
      preset: Record<string, unknown>;
    };
    expect(parsed.format).toBe(PRESET_EXPORT_FORMAT);
    expect(parsed.version).toBe(PRESET_EXPORT_VERSION);
    expect(parsed.preset).toMatchObject({
      name: '数学',
      description: '定义与公式先行，完整推导与例题不跳步',
      icon: '∫',
      tools: [...PRESET_TOOL_IDS],
      defaultModelConfigId: null
    });
    expect(parsed.preset.prompt).toContain('先给出相关定义与公式');
    expect(parsed.preset.outputConstraints).toMatchObject({
      maxCharacters: null,
      style: '严谨、条理清晰，使用规范数学记号',
      mustInclude: ['定义或公式', '关键推导步骤', '完整例题及解答']
    });
    expect(await screen.findByRole('status')).toHaveTextContent('已导出预设「数学」');

    Object.defineProperty(URL, 'createObjectURL', {
      configurable: true,
      writable: true,
      value: undefined
    });
    await user.click(screen.getByRole('button', { name: '导出 水课' }));
    await waitFor(() => expect(clickedAnchors).toHaveLength(2));
    const fallbackAnchor = clickedAnchors[1]!;
    expect(fallbackAnchor.getAttribute('download')).toBe('水课.preset.json');
    const fallbackHref = fallbackAnchor.getAttribute('href') ?? '';
    const expectedPrefix = 'data:application/json;charset=utf-8,';
    expect(fallbackHref.startsWith(expectedPrefix)).toBe(true);
    const fallbackParsed = JSON.parse(
      decodeURIComponent(fallbackHref.slice(expectedPrefix.length))
    ) as { format: string; preset: { name: string } };
    expect(fallbackParsed.format).toBe(PRESET_EXPORT_FORMAT);
    expect(fallbackParsed.preset.name).toBe('水课');
    expect(revokeObjectURL).toHaveBeenCalledTimes(1);
    expect(fallbackAnchor.isConnected).toBe(false);
  });

  it('导入本地预设文件新增自定义预设；非法 JSON 或格式错误显示错误且不改变快照', async () => {
    const user = userEvent.setup();
    renderPage();
    await waitForLoadedPresets();
    const before = await harness.api.getPresetSnapshot();
    const input = screen.getByLabelText('导入预设文件') as HTMLInputElement;
    expect(input).toHaveAttribute('type', 'file');
    expect(input).toHaveAttribute('accept', '.json,application/json');

    await user.upload(
      input,
      new File(['{not valid json'], 'bad.preset.json', { type: 'application/json' })
    );
    expect(await screen.findByRole('alert')).toHaveTextContent('预设文件不是有效的 JSON');
    expect(await harness.api.getPresetSnapshot()).toEqual(before);
    expect(input.value).toBe('');

    await user.upload(
      input,
      new File(
        [JSON.stringify({ format: 'other', version: PRESET_EXPORT_VERSION, preset: {} })],
        'wrong.preset.json',
        { type: 'application/json' }
      )
    );
    await waitFor(() =>
      expect(screen.getByRole('alert')).toHaveTextContent('预设文件格式无效')
    );
    expect(await harness.api.getPresetSnapshot()).toEqual(before);
    expect(input.value).toBe('');

    await user.upload(
      input,
      new File(
        ['x'.repeat(MAX_PRESET_IMPORT_LENGTH + 1)],
        'too-large.preset.json',
        { type: 'application/json' }
      )
    );
    await waitFor(() =>
      expect(screen.getByRole('alert')).toHaveTextContent('预设文件过大')
    );
    expect(await harness.api.getPresetSnapshot()).toEqual(before);
    expect(input.value).toBe('');

    const importedDraft = makeDraft({
      name: '导入预设',
      description: '来自导入文件',
      icon: '导',
      prompt: '## 导入策略\n先总结再展开',
      tools: ['library-search', 'drawing'],
      outputConstraints: {
        maxCharacters: 1500,
        contentLimits: '只保留重点',
        style: '精炼',
        mustInclude: ['要点'],
        mustAvoid: ['跑题']
      },
      defaultModelConfigId: null
    });
    const content = JSON.stringify(
      { format: PRESET_EXPORT_FORMAT, version: PRESET_EXPORT_VERSION, preset: importedDraft },
      null,
      2
    );
    await user.upload(
      input,
      new File([content], 'import.preset.json', { type: 'application/json' })
    );
    const importedCard = await screen.findByRole('article', { name: '导入预设' });
    expect(within(importedCard).getByText('自定义')).toBeInTheDocument();
    expect(within(importedCard).getByText('来自导入文件')).toBeInTheDocument();
    expect(within(importedCard).getByText('导')).toBeInTheDocument();
    expect(within(importedCard).getByText('1500 字符')).toBeInTheDocument();
    expect(within(importedCard).getByText('资料检索')).toBeInTheDocument();
    expect(within(importedCard).getByText('绘图')).toBeInTheDocument();
    expect(within(importedCard).queryByText('产物文件写入')).not.toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument());
    expect(screen.getByRole('status')).toHaveTextContent('预设已导入');
    const after = await harness.api.getPresetSnapshot();
    expect(after.presets).toHaveLength(before.presets.length + 1);
    expect(after.presets.find((preset) => preset.name === '导入预设')).toMatchObject({
      ...importedDraft,
      builtin: false
    });
    expect(input.value).toBe('');

    await user.upload(
      input,
      new File([content], 'import-again.preset.json', { type: 'application/json' })
    );
    await screen.findByRole('article', { name: '导入预设（导入）' });
    expect((await harness.api.getPresetSnapshot()).presets).toHaveLength(before.presets.length + 2);
  });

  it('载入失败展示错误与重试按钮，重试成功后恢复预设列表', async () => {
    const user = userEvent.setup();
    vi.spyOn(harness.api, 'getPresetSnapshot').mockRejectedValueOnce(
      new Error('Error: 无法读取预设文件')
    );
    renderPage();

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('无法读取预设文件');
    expect(screen.queryByRole('article')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '重试' }));
    await waitForLoadedPresets();
    expect(screen.getAllByRole('article')).toHaveLength(5);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('复制、删除、恢复默认、置顶与导出失败时展示可读错误并保留现有快照', async () => {
    const user = userEvent.setup();
    const seeded = await harness.api.createPreset(
      makeDraft({ name: '待删预设', prompt: '先提纲后展开' })
    );
    const custom = seeded.presets.find((preset) => preset.name === '待删预设')!;
    renderPage();
    await waitForLoadedPresets();
    const before = await harness.api.getPresetSnapshot();
    expect(custom.builtin).toBe(false);

    vi.spyOn(harness.api, 'copyPreset').mockRejectedValueOnce(new Error('Error: 复制预设失败'));
    await user.click(screen.getByRole('button', { name: '复制 数学' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('复制预设失败');
    expect(await harness.api.getPresetSnapshot()).toEqual(before);

    vi.spyOn(harness.api, 'restorePreset').mockRejectedValueOnce(new Error('Error: 恢复默认失败'));
    await user.click(screen.getByRole('button', { name: '恢复默认 数学' }));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('恢复默认失败'));
    expect(await harness.api.getPresetSnapshot()).toEqual(before);

    const anchorClick = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    vi.spyOn(harness.api, 'exportPreset').mockRejectedValueOnce(new Error('Error: 导出预设失败'));
    await user.click(screen.getByRole('button', { name: '导出 数学' }));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('导出预设失败'));
    expect(anchorClick).not.toHaveBeenCalled();
    expect(await harness.api.getPresetSnapshot()).toEqual(before);

    vi.spyOn(harness.api, 'deletePreset').mockRejectedValueOnce(new Error('Error: 删除预设失败'));
    await user.click(screen.getByRole('button', { name: '删除 待删预设' }));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('删除预设失败'));
    expect(getCard('待删预设')).toBeInTheDocument();
    expect(await harness.api.getPresetSnapshot()).toEqual(before);

    vi.spyOn(harness.api, 'setPinnedPresets').mockRejectedValueOnce(
      new Error('Error: 置顶保存失败')
    );
    await user.click(screen.getByRole('checkbox', { name: '置顶 数学' }));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('置顶保存失败'));
    expect(screen.getByRole('checkbox', { name: '置顶 数学' })).toBeChecked();
    expect(screen.getByText('已置顶 3/3')).toBeInTheDocument();
    expect(await harness.api.getPresetSnapshot()).toEqual(before);
  });

  it('表单空名称/缺提示词展示后端错误并保留表单，非法长度上限本地拦截，取消不保存；无模型列表时回退显示模型 ID', async () => {
    const user = userEvent.setup();
    const model = await seedModel('神秘模型');
    const seeded = await harness.api.createPreset(
      makeDraft({ name: '指定模型预设', prompt: '先给结论', defaultModelConfigId: model.id })
    );
    const preset = seeded.presets.find((item) => item.name === '指定模型预设')!;
    expect(preset.defaultModelConfigId).toBe(model.id);
    vi.spyOn(harness.api, 'getSnapshot').mockRejectedValueOnce(new Error('读取模型列表失败'));

    renderPage();
    await screen.findByRole('heading', { level: 3, name: '指定模型预设' });
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    const modelCard = getCard('指定模型预设');
    expect(within(modelCard).getByText(`未知模型（${model.id}）`)).toBeInTheDocument();

    await user.click(within(modelCard).getByRole('button', { name: '编辑 指定模型预设' }));
    let form = screen.getByRole('form', { name: '编辑预设' });
    expect(within(form).getByLabelText('学习策略提示词')).toHaveValue('先给结论');
    expect(within(form).getByLabelText('默认模型覆盖')).toHaveValue(model.id);
    expect(
      within(form).getByRole('option', { name: `未知模型（${model.id}）` })
    ).toBeInTheDocument();
    await user.click(within(form).getByRole('button', { name: '取消' }));
    expect(screen.queryByRole('form', { name: '编辑预设' })).not.toBeInTheDocument();

    const before = await harness.api.getPresetSnapshot();
    await user.click(screen.getByRole('button', { name: '新建预设' }));
    form = screen.getByRole('form', { name: '新建预设' });

    await user.click(within(form).getByRole('button', { name: '创建预设' }));
    expect(await within(form).findByRole('alert')).toHaveTextContent('预设名称不能为空');
    expect(screen.getByRole('form', { name: '新建预设' })).toBeInTheDocument();
    expect(await harness.api.getPresetSnapshot()).toEqual(before);

    await user.type(within(form).getByLabelText('预设名称'), '缺提示词');
    await user.click(within(form).getByRole('button', { name: '创建预设' }));
    await waitFor(() =>
      expect(within(form).getByRole('alert')).toHaveTextContent('学习策略提示词不能为空')
    );
    expect(await harness.api.getPresetSnapshot()).toEqual(before);

    setControlValue(within(form).getByLabelText('学习策略提示词'), '先提纲再展开');
    setControlValue(within(form).getByLabelText('回答长度上限（字符，留空表示不限）'), '0');
    await user.click(within(form).getByRole('button', { name: '创建预设' }));
    await waitFor(() =>
      expect(within(form).getByRole('alert')).toHaveTextContent('回答长度上限必须为正整数')
    );
    expect(await harness.api.getPresetSnapshot()).toEqual(before);

    await user.click(within(form).getByRole('button', { name: '取消' }));
    expect(screen.queryByRole('form', { name: '新建预设' })).not.toBeInTheDocument();
    expect(await harness.api.getPresetSnapshot()).toEqual(before);
  });
});
