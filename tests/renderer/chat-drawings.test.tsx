// @vitest-environment jsdom
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMockAgentRuntime } from '../../src/main/backend/mock-agent-runtime';
import { App } from '../../src/renderer/App';
import {
  createWorkbenchHarness,
  type WorkbenchHarness
} from '../helpers/workbench-harness';
import { createWindowControlsStub } from '../helpers/window-controls-stub';
import { createTempDir, removeTempDir } from '../helpers/temp-dir';

const mermaidMock = vi.hoisted(() => ({
  initialize: vi.fn(),
  render: vi.fn<(id: string, source: string) => Promise<{ svg: string }>>()
}));

vi.mock('mermaid', () => ({ default: mermaidMock }));

const MERMAID_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 160 60"><rect x="1" y="1" width="60" height="24" fill="currentColor"/><text x="4" y="18">开始</text></svg>';

const fixtureDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../fixtures/drawings');
const readFixture = (name: string): string => fs.readFileSync(path.join(fixtureDir, name), 'utf8');

function createDrawingDemoMarkdown(): string {
  return [
    '## 四类绘图样例',
    '',
    '```mermaid',
    readFixture('mermaid.mmd').trim(),
    '```',
    '',
    '```svg',
    readFixture('sample.svg').trim(),
    '```',
    '',
    '```function',
    readFixture('function.json').trim(),
    '```',
    '',
    '```geometry',
    readFixture('geometry.json').trim(),
    '```',
    '',
    '以上图形均在本地离线渲染。'
  ].join('\n');
}

describe('对话内绘图渲染与产物保存/查看/导出', () => {
  let harness: WorkbenchHarness | undefined;
  let exportDir: string | undefined;
  let fetchSpy: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    window.windowControls = createWindowControlsStub().api;
    window.location.hash = '';
    document.documentElement.dataset.theme = 'dark';
    mermaidMock.initialize.mockReset();
    mermaidMock.render.mockReset();
    mermaidMock.render.mockResolvedValue({ svg: MERMAID_SVG });
    fetchSpy = vi.fn(() => Promise.reject(new Error('渲染过程不应发起网络请求')));
    vi.stubGlobal('fetch', fetchSpy);
  });

  afterEach(async () => {
    cleanup();
    vi.unstubAllGlobals();
    window.location.hash = '';
    Reflect.deleteProperty(window, 'workbench');
    Reflect.deleteProperty(window, 'windowControls');
    if (harness !== undefined) {
      await harness.dispose();
      harness = undefined;
    }
    if (exportDir !== undefined) {
      await removeTempDir(exportDir);
      exportDir = undefined;
    }
  });

  it('消息内渲染四类绘图，保存为产物后在产物面板重新查看并导出，全程无网络请求', async () => {
    exportDir = await createTempDir('study-workbench-export-');
    const exportTarget = path.join(exportDir, '导出的产物.mmd');
    const created = await createWorkbenchHarness(undefined, {
      runtime: createMockAgentRuntime({
        chunkDelayMs: 0,
        chunks: () => [createDrawingDemoMarkdown()]
      }),
      artifactExportPath: () => exportTarget
    });
    harness = created;
    window.workbench = created.api;

    const user = userEvent.setup();
    render(<App />);
    expect(await screen.findByRole('heading', { level: 1, name: '主页' })).toBeInTheDocument();
    const sidebar = screen.getByRole('complementary', { name: '侧边栏' });
    await user.click(within(sidebar).getByRole('button', { name: '默认工作区' }));
    await screen.findByRole('heading', { level: 1, name: '默认工作区' });
    await user.click(within(sidebar).getByRole('button', { name: '新建对话' }));
    const main = screen.getByRole('main');
    await waitFor(() => {
      expect(within(main).getByRole('heading', { level: 2, name: '新对话' })).toBeInTheDocument();
    });
    const input = within(main).getByRole('textbox', { name: '输入消息' });
    await waitFor(() => expect(input).toBeEnabled());
    fireEvent.change(input, { target: { value: '请画出四类图形并保存为产物' } });
    await user.click(within(main).getByRole('button', { name: '发送' }));

    await waitFor(() => {
      const assistant = within(main).getByRole('article', { name: '助手消息' });
      expect(within(assistant).queryByRole('status')).not.toBeInTheDocument();
      expect(assistant.querySelectorAll('figure.drawing-block')).toHaveLength(4);
    });
    const assistant = within(main).getByRole('article', { name: '助手消息' });
    expect(assistant.querySelector('[data-drawing-view="mermaid"] img')).not.toBeNull();
    expect(assistant.querySelector('[data-drawing-view="svg"] img')).not.toBeNull();
    expect(assistant.querySelector('[data-drawing-view="function"] svg polyline.drawing-curve')).not.toBeNull();
    expect(assistant.querySelector('[data-drawing-view="geometry"] svg circle.drawing-point')).not.toBeNull();
    expect(assistant.querySelector('.drawing-error')).toBeNull();
    await waitFor(() => expect(assistant.querySelectorAll('img')).toHaveLength(2));

    const saveButtons = within(assistant).getAllByRole('button', { name: '保存为产物' });
    expect(saveButtons).toHaveLength(4);
    for (const button of saveButtons) {
      await user.click(button);
    }
    await waitFor(() => {
      expect(within(assistant).getAllByText('已保存为产物')).toHaveLength(4);
    });

    const scope = { mode: 'exam' as const, workspaceId: (await created.api.getSnapshot()).workspaces[0]!.id };
    let artifactNames: string[] = [];
    await waitFor(async () => {
      const snapshot = await created.api.listArtifacts(scope);
      artifactNames = snapshot.artifacts.map((artifact) => artifact.fileName);
      expect(snapshot.artifacts).toHaveLength(4);
    });
    expect(artifactNames.sort()).toEqual(
      ['Mermaid-图.mmd', 'SVG-图.svg', '函数图像.function.json', '几何图形.geometry.json'].sort()
    );

    await user.click(within(main).getByRole('button', { name: '查看产物文件' }));
    const dialog = await screen.findByRole('dialog', { name: '产物文件' });
    expect(await within(dialog).findByRole('button', { name: /函数图/ })).toBeInTheDocument();
    expect(within(dialog).getAllByRole('button', { name: /（(?:Mermaid 图|SVG 图|函数图|几何图)）/ })).toHaveLength(4);

    await user.click(within(dialog).getByRole('button', { name: /函数图/ }));
    await waitFor(() => {
      expect(dialog.querySelector('.artifact-preview-content [data-drawing-view="function"] svg')).not.toBeNull();
    });
    expect(
      dialog.querySelectorAll('.artifact-preview-content [data-drawing-view="function"] svg polyline.drawing-curve')
        .length
    ).toBeGreaterThan(0);

    await user.click(within(dialog).getByRole('button', { name: /^Mermaid-图（Mermaid 图）/ }));
    await waitFor(() => {
      expect(dialog.querySelector('.artifact-preview-content [data-drawing-view="mermaid"] img')).not.toBeNull();
    });
    await user.click(within(dialog).getByRole('button', { name: '导出' }));
    await waitFor(() => expect(within(dialog).getByText(/^已导出：/)).toBeInTheDocument());
    expect(fs.readFileSync(exportTarget, 'utf8')).toContain('flowchart TD');
    expect(created.artifactExportCalls).toHaveLength(1);
    expect(created.artifactExportCalls[0]?.defaultFileName).toBe('Mermaid-图.mmd');
    expect(fs.existsSync(exportTarget)).toBe(true);

    await user.click(within(dialog).getByRole('button', { name: '打开' }));
    await waitFor(() => expect(within(dialog).getByText(/^已打开：/)).toBeInTheDocument());
    expect(created.shellCalls.some((call) => call.action === 'open' && call.path.endsWith('Mermaid-图.mmd'))).toBe(
      true
    );

    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
