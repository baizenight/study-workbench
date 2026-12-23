// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WorkbenchApi } from '../../src/shared/contract';
import type { MarkdownEditorFile } from '../../src/shared/markdown-editor';
import { MarkdownEditorPanel } from '../../src/renderer/editor/MarkdownEditorPanel';
import {
  UnsavedGuardProvider,
  createUnsavedGuardRegistry,
  type UnsavedGuardRegistry
} from '../../src/renderer/unsaved-guard';

vi.mock('../../src/renderer/editor/MarkdownEditorSurface', () => ({
  MarkdownEditorSurface: (props: {
    value: string;
    ariaLabel: string;
    onChange: (value: string) => void;
    onSave?: () => void;
  }) => (
    <textarea
      aria-label={props.ariaLabel}
      value={props.value}
      onChange={(event) => props.onChange(event.target.value)}
      onKeyDown={(event) => {
        if ((event.ctrlKey || event.metaKey) && event.key === 's') {
          event.preventDefault();
          props.onSave?.();
        }
      }}
    />
  )
}));

const PATH = 'artifacts/note.md';
const BASE_CONTENT = `# 标题一

- 列表项

| 列 | 值 |
| --- | --- |
| A | 1 |

$$
a^2 + b^2 = c^2
$$
`;

function makeDoc(content: string, revision = 'rev-1'): MarkdownEditorFile {
  return {
    mode: 'exam',
    workspaceId: 'ws-1',
    path: PATH,
    name: 'note.md',
    content,
    revision,
    size: new TextEncoder().encode(content).byteLength,
    modifiedAt: '2026-12-23T00:00:00.000Z'
  };
}

function installApi(overrides: Partial<WorkbenchApi> = {}): {
  readMarkdownFile: ReturnType<typeof vi.fn>;
  saveMarkdownFile: ReturnType<typeof vi.fn>;
} {
  const readMarkdownFile = vi.fn(async () => makeDoc(BASE_CONTENT));
  const saveMarkdownFile = vi.fn(async (input: { content: string }) =>
    makeDoc(input.content, 'rev-2')
  );
  window.workbench = {
    readMarkdownFile,
    saveMarkdownFile,
    ...overrides
  } as unknown as WorkbenchApi;
  return { readMarkdownFile, saveMarkdownFile };
}

function renderPanel(options: {
  onClose?: () => void;
  onSaved?: (doc: MarkdownEditorFile) => void;
  registry?: UnsavedGuardRegistry;
} = {}) {
  const onClose = options.onClose ?? vi.fn();
  const onSaved = options.onSaved ?? vi.fn();
  const registry = options.registry;
  const element = (
    <MarkdownEditorPanel
      mode="exam"
      workspaceId="ws-1"
      path={PATH}
      onClose={onClose}
      onSaved={onSaved}
    />
  );
  const view = render(
    registry ? <UnsavedGuardProvider registry={registry}>{element}</UnsavedGuardProvider> : element
  );
  return { ...view, onClose, onSaved, registry };
}

async function waitForReady(): Promise<HTMLTextAreaElement> {
  const input = (await screen.findByLabelText('Markdown 编辑区：note.md')) as HTMLTextAreaElement;
  await waitFor(() => expect(input).toHaveValue(BASE_CONTENT));
  return input;
}

beforeEach(() => {
  document.documentElement.dataset.theme = 'dark';
});

afterEach(() => {
  cleanup();
  Reflect.deleteProperty(window, 'workbench');
  vi.restoreAllMocks();
});

describe('MarkdownEditorPanel：载入、实时预览与保存', () => {
  it('载入 Markdown 并复用渲染管线展示标题、列表、表格与 KaTeX 公式', async () => {
    const { readMarkdownFile } = installApi();
    renderPanel();
    await waitForReady();
    expect(readMarkdownFile).toHaveBeenCalledWith({ mode: 'exam', workspaceId: 'ws-1', path: PATH });

    const preview = screen.getByLabelText('Markdown 渲染预览');
    expect(within(preview).getByRole('heading', { level: 1, name: '标题一' })).toBeInTheDocument();
    expect(within(preview).getByText('列表项')).toBeInTheDocument();
    expect(within(preview).getByRole('table')).toBeInTheDocument();
    expect(preview.querySelector('.katex')).not.toBeNull();
    expect(within(preview).getByRole('math', { name: '块级公式：a^2 + b^2 = c^2' })).toBeInTheDocument();
    expect(within(preview).getByText('a', { selector: '.katex .mord' })).toBeInTheDocument();
  });

  it('编辑实时更新预览，保存携带修订号、更新状态并在成功后禁用保存按钮', async () => {
    const { saveMarkdownFile } = installApi();
    const { onSaved } = renderPanel();
    const input = await waitForReady();

    const saveButton = screen.getByRole('button', { name: '保存 Markdown' });
    expect(saveButton).toBeDisabled();
    expect(screen.getByRole('status')).toHaveTextContent('已保存');

    const edited = '# 新标题\n\n修改后的内容\n';
    fireEvent.change(input, { target: { value: edited } });
    expect(screen.getByRole('status')).toHaveTextContent('未保存修改');
    expect(saveButton).toBeEnabled();
    expect(
      within(screen.getByLabelText('Markdown 渲染预览')).getByRole('heading', {
        level: 1,
        name: '新标题'
      })
    ).toBeInTheDocument();

    fireEvent.click(saveButton);
    await waitFor(() => expect(saveMarkdownFile).toHaveBeenCalledTimes(1));
    expect(saveMarkdownFile).toHaveBeenCalledWith({
      mode: 'exam',
      workspaceId: 'ws-1',
      path: PATH,
      content: edited,
      expectedRevision: 'rev-1'
    });
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('已保存到磁盘'));
    expect(saveButton).toBeDisabled();
    expect(onSaved).toHaveBeenCalledWith(expect.objectContaining({ revision: 'rev-2', content: edited }));
  });

  it('Ctrl+S 保存并把可读错误展示给用户；冲突时允许重新载入磁盘内容', async () => {
    const { readMarkdownFile, saveMarkdownFile } = installApi();
    saveMarkdownFile.mockRejectedValueOnce(new Error('文件已在磁盘上被修改，请重新载入后再保存'));
    renderPanel();
    const input = await waitForReady();

    fireEvent.change(input, { target: { value: '# 本地修改\n' } });
    fireEvent.keyDown(input, { key: 's', ctrlKey: true });
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('文件已在磁盘上被修改，请重新载入后再保存');
    expect(screen.getByRole('status')).toHaveTextContent('未保存修改');

    const diskContent = '# 磁盘最新内容\n';
    readMarkdownFile.mockResolvedValueOnce(makeDoc(diskContent, 'rev-disk'));
    fireEvent.click(screen.getByRole('button', { name: '重新载入磁盘内容' }));
    await waitFor(() => expect(input).toHaveValue(diskContent));
    expect(screen.getByRole('status')).toHaveTextContent('已重新载入磁盘内容');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('保存失败保持未保存状态并展示可读错误', async () => {
    const { saveMarkdownFile } = installApi();
    saveMarkdownFile.mockRejectedValueOnce(new Error('没有权限写入工作区文件'));
    renderPanel();
    const input = await waitForReady();
    fireEvent.change(input, { target: { value: '# 修改\n' } });
    fireEvent.click(screen.getByRole('button', { name: '保存 Markdown' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('没有权限写入工作区文件');
    expect(screen.getByRole('status')).toHaveTextContent('未保存修改');
    expect(screen.getByRole('button', { name: '保存 Markdown' })).toBeEnabled();
  });

  it('切换编辑/预览/分栏视图时隐藏对应面板并保持内容', async () => {
    installApi();
    renderPanel();
    await waitForReady();
    const previewPane = screen.getByLabelText('Markdown 渲染预览').closest('.markdown-editor-preview-pane');
    const editorPane = screen.getByLabelText('Markdown 渲染预览').closest('.markdown-editor-body')?.querySelector('.markdown-editor-edit-pane');
    expect(previewPane).not.toHaveAttribute('hidden');
    expect(editorPane).not.toHaveAttribute('hidden');

    fireEvent.click(screen.getByRole('button', { name: '编辑' }));
    expect(previewPane).toHaveAttribute('hidden');
    fireEvent.click(screen.getByRole('button', { name: '预览' }));
    expect(editorPane).toHaveAttribute('hidden');
    expect(previewPane).not.toHaveAttribute('hidden');
    fireEvent.click(screen.getByRole('button', { name: '分栏' }));
    expect(editorPane).not.toHaveAttribute('hidden');
    expect(previewPane).not.toHaveAttribute('hidden');
  });
});

describe('MarkdownEditorPanel：未保存修改保护与共享守卫', () => {
  it('关闭编辑器时弹出确认：取消保留、放弃关闭、保存并关闭', async () => {
    const { saveMarkdownFile } = installApi();
    const { onClose } = renderPanel();
    const input = await waitForReady();
    fireEvent.change(input, { target: { value: '# 未保存\n' } });

    fireEvent.click(screen.getByRole('button', { name: '关闭编辑器' }));
    let dialog = await screen.findByRole('alertdialog');
    expect(dialog).toHaveTextContent('note.md');
    expect(dialog).toHaveTextContent('有尚未保存的修改');
    fireEvent.click(within(dialog).getByRole('button', { name: '取消' }));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(onClose).not.toHaveBeenCalled();
    expect(input).toHaveValue('# 未保存\n');

    fireEvent.click(screen.getByRole('button', { name: '关闭编辑器' }));
    dialog = await screen.findByRole('alertdialog');
    fireEvent.click(within(dialog).getByRole('button', { name: '放弃修改' }));
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(saveMarkdownFile).not.toHaveBeenCalled();
  });

  it('保存并继续会先写盘再放行；保存失败时对话框保留并展示错误', async () => {
    const { saveMarkdownFile } = installApi();
    saveMarkdownFile.mockRejectedValueOnce(new Error('没有权限写入工作区文件'));
    const { onClose } = renderPanel();
    const input = await waitForReady();
    fireEvent.change(input, { target: { value: '# 保存后关闭\n' } });

    fireEvent.click(screen.getByRole('button', { name: '关闭编辑器' }));
    let dialog = await screen.findByRole('alertdialog');
    fireEvent.click(within(dialog).getByRole('button', { name: '保存并继续' }));
    await waitFor(() =>
      expect(within(dialog).getByRole('alert')).toHaveTextContent('没有权限写入工作区文件')
    );
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByRole('alertdialog')).toBeInTheDocument();

    fireEvent.click(within(dialog).getByRole('button', { name: '保存并继续' }));
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(saveMarkdownFile).toHaveBeenCalledTimes(2);
  });

  it('向共享守卫注册脏状态：外部切换请求由编辑器确认并返回放行结果', async () => {
    installApi();
    const registry = createUnsavedGuardRegistry();
    renderPanel({ registry });
    const input = await waitForReady();
    expect(registry.isActive()).toBe(false);

    fireEvent.change(input, { target: { value: '# 脏内容\n' } });
    await waitFor(() => expect(registry.isActive()).toBe(true));

    let pending: Promise<boolean> | null = null;
    act(() => {
      pending = registry.confirmLeave();
    });
    const dialog = await screen.findByRole('alertdialog');
    fireEvent.click(within(dialog).getByRole('button', { name: '取消' }));
    await expect(pending).resolves.toBe(false);
    expect(registry.isActive()).toBe(true);

    act(() => {
      pending = registry.confirmLeave();
    });
    const second = await screen.findByRole('alertdialog');
    fireEvent.click(within(second).getByRole('button', { name: '放弃修改' }));
    await expect(pending).resolves.toBe(true);
  });
});
