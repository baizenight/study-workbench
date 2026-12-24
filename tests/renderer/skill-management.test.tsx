// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentRuntime, AgentRuntimeRequest } from '../../src/main/backend/agent-runtime';
import { createMockAgentRuntime } from '../../src/main/backend/mock-agent-runtime';
import { SKILL_EXPORT_FORMAT, SKILL_EXPORT_VERSION } from '../../src/shared/skills';
import { App } from '../../src/renderer/App';
import { PresetManagementPage } from '../../src/renderer/presets/PresetManagementPage';
import { PresetProvider } from '../../src/renderer/presets/PresetProvider';
import { SkillProvider } from '../../src/renderer/skills/SkillProvider';
import { createWorkbenchHarness, type WorkbenchHarness } from '../helpers/workbench-harness';
import { createWindowControlsStub } from '../helpers/window-controls-stub';

let harness: WorkbenchHarness;

beforeEach(async () => {
  harness = await createWorkbenchHarness(undefined, {
    runtime: createMockAgentRuntime({ chunkDelayMs: 0 })
  });
  window.workbench = harness.api;
  window.windowControls = createWindowControlsStub().api;
  window.location.hash = '';
  document.documentElement.dataset.theme = 'dark';
});

afterEach(async () => {
  cleanup();
  window.location.hash = '';
  delete (window as { workbench?: unknown }).workbench;
  delete (window as { windowControls?: unknown }).windowControls;
  delete document.documentElement.dataset.windowMaximized;
  await harness.dispose();
});

function renderManagementPage(): void {
  render(
    <PresetProvider>
      <SkillProvider>
        <PresetManagementPage />
      </SkillProvider>
    </PresetProvider>
  );
}

async function openSkillsTab(user: ReturnType<typeof userEvent.setup>): Promise<HTMLElement> {
  await screen.findByRole('heading', { level: 1, name: '预设与技巧管理' });
  await user.click(screen.getByRole('tab', { name: '技巧' }));
  const panel = screen.getByRole('tabpanel', { name: '技巧' });
  await within(panel).findByRole('article', { name: '讲解与推导' });
  return panel;
}

describe('技巧管理页签', () => {
  it('展示 10 个内置技巧，支持启停、新建、编辑、切换触发方式与删除自定义技巧', async () => {
    const user = userEvent.setup();
    renderManagementPage();
    const panel = await openSkillsTab(user);

    expect(within(panel).getByText('共 10 个技巧 · 已启用 10 个')).toBeInTheDocument();
    const explainCard = within(panel).getByRole('article', { name: '讲解与推导' });
    expect(within(explainCard).getByText('模型自动触发')).toBeInTheDocument();

    await user.click(within(explainCard).getByRole('checkbox', { name: '启用 讲解与推导' }));
    await waitFor(() => {
      expect(within(panel).getByText('共 10 个技巧 · 已启用 9 个')).toBeInTheDocument();
    });
    expect(within(explainCard).getAllByText('已停用').length).toBeGreaterThan(0);
    let snapshot = await harness.api.getSkillSnapshot();
    expect(snapshot.skills.find((skill) => skill.id === 'builtin-explain')?.enabled).toBe(false);

    await user.click(within(explainCard).getByRole('checkbox', { name: '启用 讲解与推导' }));
    await waitFor(() => {
      expect(within(panel).getByText('共 10 个技巧 · 已启用 10 个')).toBeInTheDocument();
    });

    await user.click(within(panel).getByRole('button', { name: '新建技巧' }));
    const form = within(panel).getByRole('form', { name: '新建技巧' });
    fireEvent.change(within(form).getByLabelText('名称'), { target: { value: '我的自定义技巧' } });
    fireEvent.change(within(form).getByLabelText('描述（自动触发时对模型可见）'), {
      target: { value: '用于测试的自动技巧描述' }
    });
    fireEvent.change(within(form).getByLabelText('指令内容（提示词）'), {
      target: { value: '先给出结论，再分三点解释。' }
    });
    fireEvent.change(within(form).getByLabelText('触发方式'), { target: { value: 'auto' } });
    await user.click(within(form).getByRole('button', { name: '创建技巧' }));

    const createdCard = await within(panel).findByRole('article', { name: '我的自定义技巧' });
    expect(within(createdCard).getByText('自定义')).toBeInTheDocument();
    expect(within(createdCard).getByText('模型自动触发')).toBeInTheDocument();
    expect(within(panel).getByText('共 11 个技巧 · 已启用 11 个')).toBeInTheDocument();

    await user.click(within(createdCard).getByRole('button', { name: '编辑 我的自定义技巧' }));
    const editForm = within(panel).getByRole('form', { name: '编辑技巧 我的自定义技巧' });
    fireEvent.change(within(editForm).getByLabelText('名称'), { target: { value: '我的手动技巧' } });
    fireEvent.change(within(editForm).getByLabelText('触发方式'), { target: { value: 'manual' } });
    fireEvent.click(within(editForm).getByRole('checkbox', { name: /启用该技巧/ }));
    await user.click(within(editForm).getByRole('button', { name: '保存技巧' }));

    const editedCard = await within(panel).findByRole('article', { name: '我的手动技巧' });
    expect(within(editedCard).getByText('用户手动触发')).toBeInTheDocument();
    expect(within(editedCard).getAllByText('已停用').length).toBeGreaterThan(0);
    snapshot = await harness.api.getSkillSnapshot();
    const edited = snapshot.skills.find((skill) => skill.name === '我的手动技巧');
    expect(edited).toMatchObject({ trigger: 'manual', enabled: false });

    await user.click(within(editedCard).getByRole('button', { name: '删除 我的手动技巧' }));
    await waitFor(() => {
      expect(within(panel).queryByRole('article', { name: '我的手动技巧' })).not.toBeInTheDocument();
    });
    snapshot = await harness.api.getSkillSnapshot();
    expect(snapshot.skills).toHaveLength(10);
  });

  it('支持通过文件输入导入技巧并通过导出按钮下载技巧文件', async () => {
    const user = userEvent.setup();
    const createObjectURL = vi.fn(() => 'blob:skill-export');
    const revokeObjectURL = vi.fn();
    const originalCreate = URL.createObjectURL;
    const originalRevoke = URL.revokeObjectURL;
    URL.createObjectURL = createObjectURL;
    URL.revokeObjectURL = revokeObjectURL;
    const anchorClick = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);

    try {
      renderManagementPage();
      const panel = await openSkillsTab(user);

      await user.click(within(panel).getByRole('button', { name: '导出 对比表' }));
      await waitFor(() => {
        expect(createObjectURL).toHaveBeenCalledTimes(1);
      });
      expect(within(panel).getByRole('status')).toHaveTextContent('已导出技巧「对比表」');
      expect(revokeObjectURL).toHaveBeenCalledWith('blob:skill-export');
      expect(anchorClick).toHaveBeenCalled();

      const content = JSON.stringify({
        format: SKILL_EXPORT_FORMAT,
        version: SKILL_EXPORT_VERSION,
        skill: {
          name: '导入的技巧',
          description: '从本地文件导入的手动技巧',
          instruction: '逐条列出要点并总结。',
          trigger: 'manual',
          enabled: true
        }
      });
      const file = new File([content], 'imported.skill.json', { type: 'application/json' });
      const input = within(panel).getByLabelText('导入技巧文件');
      fireEvent.change(input, { target: { files: [file] } });

      const importedCard = await within(panel).findByRole('article', { name: '导入的技巧' });
      expect(within(importedCard).getByText('自定义')).toBeInTheDocument();
      expect(within(importedCard).getByText('用户手动触发')).toBeInTheDocument();
      const snapshot = await harness.api.getSkillSnapshot();
      expect(snapshot.skills.some((skill) => skill.name === '导入的技巧')).toBe(true);
    } finally {
      anchorClick.mockRestore();
      URL.createObjectURL = originalCreate;
      URL.revokeObjectURL = originalRevoke;
    }
  });
});

describe('输入框技巧入口（手动调用技巧）', () => {
  it('列出全部已启用技巧（含自动触发），发送时传递 skillId 注入自动技巧指令，手动/停用技巧不进入自动工具列表', async () => {
    const requests: AgentRuntimeRequest[] = [];
    const runtime: AgentRuntime = {
      async *stream(request) {
        requests.push(request);
        yield '已收到';
      }
    };
    await harness.dispose();
    harness = await createWorkbenchHarness(undefined, { runtime });
    window.workbench = harness.api;

    await harness.api.updateSkill({
      id: 'builtin-compare',
      name: '对比表',
      description: '用户手动调用：把易混概念、方法或知识点整理为多维对比表。',
      instruction: '用表格对比。',
      trigger: 'manual',
      enabled: false
    });

    const user = userEvent.setup();
    render(<App />);
    await screen.findByRole('heading', { level: 1, name: '主页' });
    await user.click(screen.getByRole('button', { name: '默认工作区' }));
    await screen.findByRole('heading', { level: 1, name: '默认工作区' });
    await user.click(within(screen.getByRole('complementary', { name: '侧边栏' })).getByRole('button', { name: '新建对话' }));
    await screen.findByRole('heading', { level: 2, name: '新对话' });

    const composer = screen.getByRole('group', { name: '输入工具' });
    const skillSelect = within(composer).getByRole('combobox', { name: '技巧选择' });
    await waitFor(() => expect(skillSelect).toBeEnabled());
    const optionLabels = within(skillSelect)
      .getAllByRole('option')
      .map((option) => option.textContent);
    expect(optionLabels).toEqual([
      '不使用技巧',
      '讲解与推导',
      '苏格拉底提问',
      '费曼复述',
      '出题机（出题+批改）',
      '错题归因',
      '思维导图',
      '一页纸速记',
      '双语精读',
      '作文批改'
    ]);

    fireEvent.change(skillSelect, { target: { value: 'builtin-explain' } });
    expect(skillSelect).toHaveValue('builtin-explain');
    const input = screen.getByRole('textbox', { name: '输入消息' });
    fireEvent.change(input, { target: { value: '帮我解释这一章' } });
    await user.click(screen.getByRole('button', { name: '发送' }));

    await waitFor(() => expect(requests).toHaveLength(1));
    const request = requests[0]!;
    expect(request.invokedSkill?.id).toBe('builtin-explain');
    expect(request.invokedSkill?.trigger).toBe('auto');
    const toolNames = (request.tools ?? []).map((tool) => tool.name);
    expect(toolNames).toContain('builtin-explain');
    expect(toolNames).toContain('builtin-socratic');
    expect(toolNames).toContain('builtin-feynman');
    for (const manualId of ['builtin-compare', 'builtin-mindmap', 'builtin-cheatsheet', 'builtin-bilingual', 'builtin-essay']) {
      expect(toolNames).not.toContain(manualId);
    }
    expect(request.systemPrompt).toContain('## 当前调用技巧：讲解与推导');
    expect(request.systemPrompt).toContain('你正在使用「讲解与推导」技巧。');

    await waitFor(() => {
      expect(screen.getByRole('textbox', { name: '输入消息' })).toBeEnabled();
    });
    expect(screen.getByRole('combobox', { name: '技巧选择' })).toHaveValue('');
  });
});
