// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type {
  ArtifactKind,
  ArtifactSnapshot,
  ArtifactSummary
} from '../../src/shared/artifacts';
import type { ChatScope } from '../../src/shared/chat';
import type { ArtifactFileRequest, WorkbenchApi } from '../../src/shared/contract';
import { ArtifactPanel } from '../../src/renderer/artifacts/ArtifactPanel';

vi.mock('../../src/renderer/drawing', () => ({
  DrawingView: ({ kind, source }: { kind: string; source: string }) => (
    <div data-testid="drawing-view" data-kind={kind}>
      {source}
    </div>
  ),
  DrawingBlock: () => <div data-testid="drawing-block" />
}));

const SCOPE: ChatScope = { mode: 'exam', workspaceId: 'workspace-1' };

function makeArtifact(
  overrides: Partial<ArtifactSummary> & Pick<ArtifactSummary, 'fileName' | 'title' | 'kind'>
): ArtifactSummary {
  return {
    sizeBytes: 2048,
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides
  };
}

function makeMarkdownArtifact(overrides: Partial<ArtifactSummary> = {}): ArtifactSummary {
  return makeArtifact({
    fileName: '导数笔记.md',
    title: '导数笔记',
    kind: 'markdown',
    ...overrides
  });
}

function installWorkbench(api: unknown): void {
  window.workbench = api as WorkbenchApi;
}

afterEach(() => {
  cleanup();
  Reflect.deleteProperty(window, 'workbench');
});

describe('ArtifactPanel', () => {
  it('open=false 时不渲染内容且不调用 workbench', () => {
    const listArtifacts = vi.fn(async () => ({ artifacts: [] }));
    installWorkbench({ listArtifacts });
    const { container } = render(<ArtifactPanel scope={SCOPE} open={false} onClose={vi.fn()} />);

    expect(container).toBeEmptyDOMElement();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(listArtifacts).not.toHaveBeenCalled();
  });

  it('打开后加载产物列表，显示标题、类型标签、格式化大小与更新时间', async () => {
    let resolveList!: (snapshot: ArtifactSnapshot) => void;
    const listArtifacts = vi.fn(
      () =>
        new Promise<ArtifactSnapshot>((resolve) => {
          resolveList = resolve;
        })
    );
    installWorkbench({ listArtifacts });
    render(<ArtifactPanel scope={SCOPE} open onClose={vi.fn()} />);

    const dialog = screen.getByRole('dialog', { name: '产物文件' });
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    expect(within(dialog).getByRole('heading', { name: '产物文件' })).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: '关闭产物文件' })).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: '刷新' })).toBeInTheDocument();
    expect(within(dialog).getByText('正在加载产物文件…')).toBeInTheDocument();
    expect(listArtifacts).toHaveBeenCalledWith({ mode: 'exam', workspaceId: 'workspace-1' });

    await act(async () => {
      resolveList({ artifacts: [makeMarkdownArtifact()] });
    });

    const item = await within(dialog).findByRole('button', { name: /导数笔记/ });
    expect(within(item).getByText('导数笔记')).toBeInTheDocument();
    expect(within(item).getByText('Markdown 笔记')).toBeInTheDocument();
    expect(within(item).getByText('2.0 KB')).toBeInTheDocument();
    const time = item.querySelector('time');
    expect(time).not.toBeNull();
    expect(time).toHaveAttribute('dateTime', '2026-01-01T00:00:00.000Z');
    expect(time?.textContent?.trim().length).toBeGreaterThan(0);
  });

  it('按产物类型显示全部中文类型标签', async () => {
    const artifacts = [
      makeArtifact({ fileName: 'a.md', title: '笔记', kind: 'markdown' }),
      makeArtifact({ fileName: 'b.mmd', title: '流程图', kind: 'mermaid' }),
      makeArtifact({ fileName: 'c.svg', title: '矢量图', kind: 'svg' }),
      makeArtifact({ fileName: 'd.function.json', title: '二次函数', kind: 'function' }),
      makeArtifact({ fileName: 'e.geometry.json', title: '平面几何', kind: 'geometry' })
    ];
    installWorkbench({
      listArtifacts: vi.fn(async () => ({ artifacts }))
    });
    render(<ArtifactPanel scope={SCOPE} open onClose={vi.fn()} />);

    const expectedLabels: Record<ArtifactKind, string> = {
      markdown: 'Markdown 笔记',
      mermaid: 'Mermaid 图',
      svg: 'SVG 图',
      function: '函数图',
      geometry: '几何图'
    };
    for (const artifact of artifacts) {
      const item = await screen.findByRole('button', {
        name: new RegExp(artifact.title)
      });
      expect(within(item).getByText(expectedLabels[artifact.kind])).toBeInTheDocument();
    }
  });

  it('列表为空时显示空状态', async () => {
    installWorkbench({ listArtifacts: vi.fn(async () => ({ artifacts: [] })) });
    render(<ArtifactPanel scope={SCOPE} open onClose={vi.fn()} />);

    expect(await screen.findByText('还没有产物文件')).toBeInTheDocument();
  });

  it('加载失败时显示错误信息，并可通过刷新重试', async () => {
    const artifact = makeMarkdownArtifact();
    const listArtifacts = vi
      .fn()
      .mockRejectedValueOnce(new Error('无法读取产物目录'))
      .mockResolvedValueOnce({ artifacts: [artifact] });
    installWorkbench({ listArtifacts });
    render(<ArtifactPanel scope={SCOPE} open onClose={vi.fn()} />);

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('无法读取产物目录');

    fireEvent.click(screen.getByRole('button', { name: '刷新' }));
    expect(await screen.findByRole('button', { name: /导数笔记/ })).toBeInTheDocument();
    expect(listArtifacts).toHaveBeenCalledTimes(2);
  });

  it('点击刷新重新加载产物列表', async () => {
    const artifact = makeMarkdownArtifact();
    const listArtifacts = vi
      .fn()
      .mockResolvedValueOnce({ artifacts: [] })
      .mockResolvedValueOnce({ artifacts: [artifact] });
    installWorkbench({ listArtifacts });
    render(<ArtifactPanel scope={SCOPE} open onClose={vi.fn()} />);

    expect(await screen.findByText('还没有产物文件')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '刷新' }));
    expect(await screen.findByRole('button', { name: /导数笔记/ })).toBeInTheDocument();
    expect(listArtifacts).toHaveBeenCalledTimes(2);
  });

  it('缺少 workbench 或 listArtifacts 时显示错误而不崩溃', async () => {
    Reflect.deleteProperty(window, 'workbench');
    const first = render(<ArtifactPanel scope={SCOPE} open onClose={vi.fn()} />);
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('当前环境不支持加载产物文件');
    expect(screen.getByRole('button', { name: '刷新' })).toBeInTheDocument();
    first.unmount();

    installWorkbench({});
    render(<ArtifactPanel scope={SCOPE} open onClose={vi.fn()} />);
    expect(await screen.findByRole('alert')).toHaveTextContent('当前环境不支持加载产物文件');
  });

  it('点击 Markdown 产物读取内容并用 SafeMarkdown 渲染，显示文件名与导出/打开按钮', async () => {
    const user = userEvent.setup();
    const artifact = makeMarkdownArtifact();
    const readArtifact = vi.fn(async () => ({
      artifact,
      content: '# 导数定义\n\n导数描述 **极限**。\n\n```mermaid\ngraph TD; A-->B;\n```'
    }));
    installWorkbench({
      listArtifacts: vi.fn(async () => ({ artifacts: [artifact] })),
      readArtifact
    });
    render(<ArtifactPanel scope={SCOPE} open onClose={vi.fn()} />);

    await user.click(await screen.findByRole('button', { name: /导数笔记/ }));
    expect(readArtifact).toHaveBeenCalledWith({
      mode: 'exam',
      workspaceId: 'workspace-1',
      fileName: '导数笔记.md'
    });

    expect(
      await screen.findByRole('heading', { level: 3, name: '导数笔记.md' })
    ).toBeInTheDocument();
    expect(await screen.findByRole('heading', { level: 1, name: '导数定义' })).toBeInTheDocument();
    expect(screen.getByText('极限').tagName).toBe('STRONG');
    expect(screen.getByTestId('drawing-block')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '导出' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '打开' })).toBeInTheDocument();
  });

  it('Mermaid/SVG/函数/几何产物使用 DrawingView 并传入 kind 与 source', async () => {
    const user = userEvent.setup();
    const entries: Array<{ artifact: ArtifactSummary; source: string }> = [
      {
        artifact: makeArtifact({
          fileName: 'flow.mmd',
          title: '流程图',
          kind: 'mermaid',
          updatedAt: '2026-01-02T00:00:00.000Z'
        }),
        source: 'graph TD; A-->B;'
      },
      {
        artifact: makeArtifact({
          fileName: 'shape.svg',
          title: '矢量图标',
          kind: 'svg',
          updatedAt: '2026-01-03T00:00:00.000Z'
        }),
        source: '<svg viewBox="0 0 10 10"></svg>'
      },
      {
        artifact: makeArtifact({
          fileName: 'parabola.function.json',
          title: '抛物线',
          kind: 'function',
          updatedAt: '2026-01-04T00:00:00.000Z'
        }),
        source: '{"expression":"x^2"}'
      },
      {
        artifact: makeArtifact({
          fileName: 'triangle.geometry.json',
          title: '三角形',
          kind: 'geometry',
          updatedAt: '2026-01-05T00:00:00.000Z'
        }),
        source: '{"points":[0,0,4,0,0,3]}'
      }
    ];
    const readArtifact = vi.fn(async ({ fileName }: ArtifactFileRequest) => {
      const found = entries.find((entry) => entry.artifact.fileName === fileName);
      if (!found) throw new Error(`未知产物：${fileName}`);
      return { artifact: found.artifact, content: found.source };
    });
    installWorkbench({
      listArtifacts: vi.fn(async () => ({ artifacts: entries.map((entry) => entry.artifact) })),
      readArtifact
    });
    render(<ArtifactPanel scope={SCOPE} open onClose={vi.fn()} />);

    for (const { artifact, source } of entries) {
      await user.click(await screen.findByRole('button', { name: new RegExp(artifact.title) }));
      await waitFor(() => {
        const view = screen.getByTestId('drawing-view');
        expect(view).toHaveAttribute('data-kind', artifact.kind);
        expect(view).toHaveTextContent(source);
      });
      expect(readArtifact).toHaveBeenLastCalledWith({
        mode: 'exam',
        workspaceId: 'workspace-1',
        fileName: artifact.fileName
      });
    }
  });

  it('读取产物失败时在预览区显示错误', async () => {
    const user = userEvent.setup();
    const artifact = makeMarkdownArtifact();
    installWorkbench({
      listArtifacts: vi.fn(async () => ({ artifacts: [artifact] })),
      readArtifact: vi.fn().mockRejectedValueOnce(new Error('文件已损坏'))
    });
    render(<ArtifactPanel scope={SCOPE} open onClose={vi.fn()} />);

    await user.click(await screen.findByRole('button', { name: /导数笔记/ }));
    expect(await screen.findByRole('alert')).toHaveTextContent('文件已损坏');
  });

  it('导出成功、取消与失败分别更新状态行', async () => {
    const user = userEvent.setup();
    const artifact = makeMarkdownArtifact();
    const exportArtifact = vi
      .fn()
      .mockResolvedValueOnce({ exported: true })
      .mockResolvedValueOnce({ exported: false })
      .mockRejectedValueOnce(new Error('保存位置不可写'));
    installWorkbench({
      listArtifacts: vi.fn(async () => ({ artifacts: [artifact] })),
      readArtifact: vi.fn(async () => ({ artifact, content: '# 笔记\n\n正文' })),
      exportArtifact
    });
    render(<ArtifactPanel scope={SCOPE} open onClose={vi.fn()} />);

    await user.click(await screen.findByRole('button', { name: /导数笔记/ }));
    await screen.findByRole('heading', { level: 1, name: '笔记' });

    await user.click(screen.getByRole('button', { name: '导出' }));
    expect(exportArtifact).toHaveBeenCalledWith({
      mode: 'exam',
      workspaceId: 'workspace-1',
      fileName: '导数笔记.md'
    });
    expect(await screen.findByText('已导出：导数笔记')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: '导出' }));
    expect(await screen.findByText('已取消导出')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: '导出' }));
    expect(await screen.findByText('导出失败：保存位置不可写')).toBeInTheDocument();
  });

  it('打开产物成功与失败分别更新状态行', async () => {
    const user = userEvent.setup();
    const artifact = makeMarkdownArtifact();
    const openArtifact = vi
      .fn()
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error('缺少关联应用'));
    installWorkbench({
      listArtifacts: vi.fn(async () => ({ artifacts: [artifact] })),
      readArtifact: vi.fn(async () => ({ artifact, content: '# 笔记\n\n正文' })),
      openArtifact
    });
    render(<ArtifactPanel scope={SCOPE} open onClose={vi.fn()} />);

    await user.click(await screen.findByRole('button', { name: /导数笔记/ }));
    await screen.findByRole('heading', { level: 1, name: '笔记' });

    await user.click(screen.getByRole('button', { name: '打开' }));
    expect(openArtifact).toHaveBeenCalledWith({
      mode: 'exam',
      workspaceId: 'workspace-1',
      fileName: '导数笔记.md'
    });
    expect(await screen.findByText('已打开：导数笔记')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: '打开' }));
    expect(await screen.findByText('打开失败：缺少关联应用')).toBeInTheDocument();
  });

  it('缺少 readArtifact/exportArtifact/openArtifact 方法时显示错误而不崩溃', async () => {
    const user = userEvent.setup();
    const artifact = makeMarkdownArtifact();
    installWorkbench({
      listArtifacts: vi.fn(async () => ({ artifacts: [artifact] }))
    });
    render(<ArtifactPanel scope={SCOPE} open onClose={vi.fn()} />);

    await user.click(await screen.findByRole('button', { name: /导数笔记/ }));
    expect(await screen.findByText('当前环境不支持读取产物文件')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: '导出' }));
    expect(await screen.findByText('导出失败：当前环境不支持导出产物文件')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: '打开' }));
    expect(await screen.findByText('打开失败：当前环境不支持打开产物文件')).toBeInTheDocument();
  });

  it('Escape、关闭按钮与遮罩点击调用 onClose，点击对话框内部不关闭', async () => {
    installWorkbench({ listArtifacts: vi.fn(async () => ({ artifacts: [] })) });
    const onClose = vi.fn();
    render(<ArtifactPanel scope={SCOPE} open onClose={onClose} />);

    const dialog = screen.getByRole('dialog', { name: '产物文件' });
    await screen.findByText('还没有产物文件');
    expect(onClose).not.toHaveBeenCalled();

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);

    fireEvent.mouseDown(dialog);
    expect(onClose).toHaveBeenCalledTimes(1);

    fireEvent.mouseDown(dialog.parentElement!);
    expect(onClose).toHaveBeenCalledTimes(2);

    fireEvent.click(within(dialog).getByRole('button', { name: '关闭产物文件' }));
    expect(onClose).toHaveBeenCalledTimes(3);
  });
});
