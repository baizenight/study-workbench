// @vitest-environment jsdom
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { EditorView } from '@codemirror/view';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createMockAgentRuntime } from '../../src/main/backend/mock-agent-runtime';
import { App } from '../../src/renderer/App';
import { selectedWorkspaceForMode } from '../../src/shared/domain';
import { createWorkbenchHarness, type WorkbenchHarness } from '../helpers/workbench-harness';
import { createWindowControlsStub } from '../helpers/window-controls-stub';

async function getEditorView(): Promise<EditorView> {
  const element = await waitFor(() => {
    const found = document.querySelector<HTMLElement>('.markdown-editor-surface .cm-editor');
    if (!found) throw new Error('编辑器尚未挂载');
    return found;
  });
  const view = EditorView.findFromDOM(element);
  if (!view) throw new Error('无法找到 CodeMirror 视图');
  return view;
}

function replaceEditorText(view: EditorView, text: string): void {
  act(() => {
    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text } });
  });
}

function getRightPanel(): HTMLElement {
  return screen.getByRole('complementary', { name: '右侧栏' });
}

describe('Markdown 编辑器真数据集成（App + 工作台 harness）', () => {
  let harness: WorkbenchHarness | undefined;

  beforeEach(() => {
    window.windowControls = createWindowControlsStub().api;
    window.location.hash = '';
    document.documentElement.dataset.theme = 'dark';
  });

  afterEach(async () => {
    cleanup();
    window.location.hash = '';
    Reflect.deleteProperty(window, 'workbench');
    Reflect.deleteProperty(window, 'windowControls');
    delete document.documentElement.dataset.windowMaximized;
    if (harness !== undefined) {
      await harness.dispose();
      harness = undefined;
    }
  });

  async function startHarness(): Promise<WorkbenchHarness> {
    const created = await createWorkbenchHarness(undefined, {
      runtime: createMockAgentRuntime({ chunkDelayMs: 0 })
    });
    harness = created;
    window.workbench = created.api;
    return created;
  }

  async function openDefaultWorkspace(user: ReturnType<typeof userEvent.setup>): Promise<void> {
    render(<App />);
    expect(await screen.findByRole('heading', { level: 1, name: '主页' })).toBeInTheDocument();
    const sidebar = screen.getByRole('complementary', { name: '侧边栏' });
    await user.click(within(sidebar).getByRole('button', { name: '默认工作区' }));
    expect(await screen.findByRole('heading', { level: 1, name: '默认工作区' })).toBeInTheDocument();
  }

  async function openDossierEditor(user: ReturnType<typeof userEvent.setup>): Promise<EditorView> {
    const panel = getRightPanel();
    const fileButton = await within(panel).findByRole('button', { name: /学习档案\.md/ });
    await user.click(fileButton);
    const editButton = await within(panel).findByRole('button', { name: '编辑 学习档案.md' });
    await user.click(editButton);
    const editorPanel = await screen.findByRole('region', { name: 'Markdown 编辑器：学习档案.md' });
    expect(editorPanel).toBeInTheDocument();
    return await getEditorView();
  }

  it('打开学习档案编辑保存：写盘、预览更新且右侧栏自动刷新', async () => {
    const current = await startHarness();
    const user = userEvent.setup();
    await openDefaultWorkspace(user);
    const view = await openDossierEditor(user);

    const edited = '# 期末冲刺档案\n\n- 数学：极限\n- 英语：阅读\n\n| 科目 | 目标 |\n| --- | --- |\n| 数学 | 120 |\n\n$$\na^2 + b^2 = c^2\n$$\n';
    replaceEditorText(view, edited);

    const editorPreview = screen.getByLabelText('Markdown 渲染预览');
    expect(within(editorPreview).getByRole('heading', { level: 1, name: '期末冲刺档案' })).toBeInTheDocument();
    expect(within(editorPreview).getByRole('table')).toBeInTheDocument();
    expect(editorPreview.querySelector('.katex')).not.toBeNull();

    const saveButton = screen.getByRole('button', { name: '保存 Markdown' });
    fireEvent.click(saveButton);
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('已保存到磁盘'));

    const snapshot = await current.api.getSnapshot();
    const workspace = selectedWorkspaceForMode(snapshot, 'exam')!;
    const diskPath = path.join(current.dataRoot, 'workspaces', 'exam', workspace.id, '学习档案.md');
    expect(await fs.readFile(diskPath, 'utf8')).toBe(edited);

    const rightPanel = getRightPanel();
    await waitFor(() => {
      const preview = rightPanel.querySelector('.workspace-files-preview');
      expect(preview?.textContent ?? '').toContain('期末冲刺档案');
      expect(preview?.querySelector('.katex')).not.toBeNull();
    });
  });

  it('通过新建对话框创建 artifacts Markdown，保存后出现在右侧栏并可预览', async () => {
    const current = await startHarness();
    const user = userEvent.setup();
    await openDefaultWorkspace(user);

    const panel = getRightPanel();
    await user.click(await within(panel).findByRole('button', { name: '新建 Markdown 文件' }));
    const dialog = await screen.findByRole('dialog', { name: '新建 Markdown 文件' });
    const pathInput = within(dialog).getByLabelText('Markdown 文件路径');
    fireEvent.change(pathInput, { target: { value: 'artifacts/notes/公式笔记.md' } });
    fireEvent.click(within(dialog).getByRole('button', { name: '创建并编辑' }));

    await screen.findByRole('region', { name: 'Markdown 编辑器：公式笔记.md' });
    await waitFor(async () => {
      expect(screen.getByLabelText('Markdown 编辑区：公式笔记.md')).toBeInTheDocument();
    });
    const view = await getEditorView();
    expect(view.state.doc.toString()).toContain('# 公式笔记');

    const savedContent = '# 公式笔记\n\n$$\\frac{1}{2} + \\frac{1}{3} = \\frac{5}{6}$$\n';
    replaceEditorText(view, savedContent);
    fireEvent.click(screen.getByRole('button', { name: '保存 Markdown' }));
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('已保存到磁盘'));

    const snapshot = await current.api.getSnapshot();
    const workspace = selectedWorkspaceForMode(snapshot, 'exam')!;
    const diskPath = path.join(
      current.dataRoot,
      'workspaces',
      'exam',
      workspace.id,
      'artifacts',
      'notes',
      '公式笔记.md'
    );
    expect(await fs.readFile(diskPath, 'utf8')).toBe(savedContent);

    const rightPanel = getRightPanel();
    const newFileButton = await within(rightPanel).findByRole('button', { name: /公式笔记\.md/ });
    await user.click(newFileButton);
    await waitFor(() => {
      const preview = rightPanel.querySelector('.workspace-files-preview');
      expect(preview?.textContent ?? '').toContain('公式笔记');
      expect(preview?.querySelector('.katex')).not.toBeNull();
    });
  });

  it('有未保存修改时切换工作区先提示：取消留下，放弃后切换且不写盘', async () => {
    const current = await startHarness();
    await current.api.createWorkspace({ mode: 'exam', name: '第二工作区' });
    const user = userEvent.setup();
    await openDefaultWorkspace(user);
    const view = await openDossierEditor(user);
    replaceEditorText(view, '# 未保存的草稿\n');

    const sidebar = screen.getByRole('complementary', { name: '侧边栏' });
    const secondButton = within(sidebar)
      .getAllByRole('button', { name: '第二工作区' })
      .find((button) => button.classList.contains('workspace-name-button'));
    expect(secondButton).toBeDefined();

    await user.click(secondButton!);
    let dialog = await screen.findByRole('alertdialog');
    expect(dialog).toHaveTextContent('未保存的修改');
    await user.click(within(dialog).getByRole('button', { name: '取消' }));

    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(screen.getByRole('heading', { level: 1, name: '默认工作区' })).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Markdown 编辑器：学习档案.md' })).toBeInTheDocument();

    await user.click(secondButton!);
    dialog = await screen.findByRole('alertdialog');
    await user.click(within(dialog).getByRole('button', { name: '放弃修改' }));

    expect(await screen.findByRole('heading', { level: 1, name: '第二工作区' })).toBeInTheDocument();
    await waitFor(() =>
      expect(screen.queryByRole('region', { name: 'Markdown 编辑器：学习档案.md' })).toBeNull()
    );
    const snapshot = await current.api.getSnapshot();
    const defaultWorkspace = snapshot.workspaces.find((item) => item.name === '默认工作区')!;
    const dossier = await fs.readFile(
      path.join(current.dataRoot, 'workspaces', 'exam', defaultWorkspace.id, '学习档案.md'),
      'utf8'
    );
    expect(dossier).not.toContain('未保存的草稿');
  });

  it('有未保存修改时切换编辑文件先提示：取消留在原文件，放弃后打开另一文件且不写盘', async () => {
    const current = await startHarness();
    const snapshot = await current.api.getSnapshot();
    const workspace = selectedWorkspaceForMode(snapshot, 'exam')!;
    await current.api.createMarkdownFile({
      mode: 'exam',
      workspaceId: workspace.id,
      path: 'artifacts/第二笔记.md',
      content: '# 第二笔记\n\n来自磁盘的内容。\n'
    });
    const user = userEvent.setup();
    await openDefaultWorkspace(user);
    const view = await openDossierEditor(user);
    replaceEditorText(view, '# 第一文件草稿\n');
    expect(screen.getByRole('status')).toHaveTextContent('未保存修改');

    const panel = getRightPanel();
    await user.click(await within(panel).findByRole('button', { name: /第二笔记\.md/ }));
    const editSecond = await within(panel).findByRole('button', { name: '编辑 第二笔记.md' });
    await user.click(editSecond);
    let dialog = await screen.findByRole('alertdialog');
    await user.click(within(dialog).getByRole('button', { name: '取消' }));
    expect(screen.getByRole('region', { name: 'Markdown 编辑器：学习档案.md' })).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Markdown 编辑器：第二笔记.md' })).toBeNull();

    await user.click(editSecond);
    dialog = await screen.findByRole('alertdialog');
    await user.click(within(dialog).getByRole('button', { name: '放弃修改' }));
    expect(
      await screen.findByRole('region', { name: 'Markdown 编辑器：第二笔记.md' })
    ).toBeInTheDocument();
    await waitFor(() => {
      expect(screen.queryByRole('region', { name: 'Markdown 编辑器：学习档案.md' })).toBeNull();
    });
    const freshView = await getEditorView();
    expect(freshView.state.doc.toString()).toContain('来自磁盘的内容');
    const dossierDisk = await fs.readFile(
      path.join(current.dataRoot, 'workspaces', 'exam', workspace.id, '学习档案.md'),
      'utf8'
    );
    expect(dossierDisk).not.toContain('第一文件草稿');
  });

  it('有未保存修改时任意 hash/路由跳转（含浏览器导航与侧边栏链接）先提示并保持工作区', async () => {
    await startHarness();
    const user = userEvent.setup();
    await openDefaultWorkspace(user);
    const view = await openDossierEditor(user);
    replaceEditorText(view, '# 路由跳转草稿\n');

    act(() => {
      window.location.hash = '#/home';
      window.dispatchEvent(new HashChangeEvent('hashchange'));
    });
    let dialog = await screen.findByRole('alertdialog');
    expect(dialog).toHaveTextContent('未保存的修改');
    expect(window.location.hash).toBe('#/workspace');
    await user.click(within(dialog).getByRole('button', { name: '取消' }));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(screen.getByRole('heading', { level: 1, name: '默认工作区' })).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Markdown 编辑器：学习档案.md' })).toBeInTheDocument();
    expect(window.location.hash).toBe('#/workspace');

    const sidebar = screen.getByRole('complementary', { name: '侧边栏' });
    await user.click(within(sidebar).getByRole('link', { name: '主页' }));
    dialog = await screen.findByRole('alertdialog');
    expect(window.location.hash).toBe('#/workspace');
    await user.click(within(dialog).getByRole('button', { name: '放弃修改' }));
    expect(await screen.findByRole('heading', { level: 1, name: '主页' })).toBeInTheDocument();
    expect(window.location.hash).toBe('#/home');
    expect(screen.queryByRole('region', { name: 'Markdown 编辑器：学习档案.md' })).toBeNull();
  });

  it('有未保存修改时切换模式先提示，取消后保持编辑与原模式', async () => {
    const current = await startHarness();
    const user = userEvent.setup();
    await openDefaultWorkspace(user);
    const view = await openDossierEditor(user);
    replaceEditorText(view, '# 草稿\n');

    const sidebar = screen.getByRole('complementary', { name: '侧边栏' });
    const modeSelect = within(sidebar).getByLabelText('切换模式') as HTMLSelectElement;
    fireEvent.change(modeSelect, { target: { value: 'exploration' } });
    const dialog = await screen.findByRole('alertdialog');
    await user.click(within(dialog).getByRole('button', { name: '取消' }));

    expect(modeSelect.value).toBe('exam');
    expect(screen.getByRole('region', { name: 'Markdown 编辑器：学习档案.md' })).toBeInTheDocument();
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });
});
