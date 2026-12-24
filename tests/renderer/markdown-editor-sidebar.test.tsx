// @vitest-environment jsdom
import { cleanup, fireEvent, render, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WorkspaceFilesSidebar } from '../../src/renderer/components/WorkspaceFilesSidebar';
import type { WorkbenchApi } from '../../src/shared/contract';
import type {
  WorkspaceFileContent,
  WorkspaceFileEntry,
  WorkspaceFilesChangedEvent,
  WorkspaceFilesSnapshot
} from '../../src/shared/workspace-files';

const encoder = new TextEncoder();
const MODIFIED_AT = '2026-12-23T00:00:00.000Z';

function entry(
  path: string,
  name: string,
  group: WorkspaceFileEntry['group']
): WorkspaceFileEntry {
  return { path, name, group, kind: 'markdown', size: 16, modifiedAt: MODIFIED_AT };
}

const files = [
  entry('学习档案.md', '学习档案.md', 'dossier'),
  entry('artifacts/笔记.md', '笔记.md', 'artifact'),
  entry('library/sources/e1/来源.md', '来源.md', 'library-source'),
  entry('library/digested/e1.md', 'e1.md', 'library-digest'),
  entry('library/INDEX.md', 'INDEX.md', 'library-index')
];

const snapshot: WorkspaceFilesSnapshot = { mode: 'exam', workspaceId: 'ws-1', files };

function contentFor(file: WorkspaceFileEntry): WorkspaceFileContent {
  return {
    path: file.path,
    name: file.name,
    kind: file.kind,
    mimeType: 'text/markdown',
    bytes: encoder.encode(`# ${file.name}\n`)
  };
}

function installSidebarApi(): void {
  const listener = vi.fn();
  window.workbench = {
    watchWorkspaceFiles: vi.fn(async () => snapshot),
    unwatchWorkspaceFiles: vi.fn(async () => undefined),
    getWorkspaceFiles: vi.fn(async () => snapshot),
    readWorkspaceFile: vi.fn(async (request: { path: string }) => {
      const found = files.find((file) => file.path === request.path);
      if (!found) throw new Error('文件不存在');
      return contentFor(found);
    }),
    onWorkspaceFilesChanged: vi.fn(
      (_callback: (event: WorkspaceFilesChangedEvent) => void) => listener
    )
  } as unknown as WorkbenchApi;
}

afterEach(() => {
  cleanup();
  Reflect.deleteProperty(window, 'workbench');
  vi.restoreAllMocks();
});

describe('WorkspaceFilesSidebar Markdown 编辑入口边界', () => {
  it('仅学习档案与 artifacts Markdown 显示编辑按钮，资料库 Markdown 保持只读', async () => {
    installSidebarApi();
    const onEditMarkdown = vi.fn();
    const { container } = render(
      <WorkspaceFilesSidebar
        mode="exam"
        workspaceId="ws-1"
        onEditMarkdown={onEditMarkdown}
        onCreateMarkdown={vi.fn()}
      />
    );
    const panel = container.querySelector<HTMLElement>('.workspace-files-sidebar');
    expect(panel).not.toBeNull();
    const scope = within(panel!);

    await waitFor(() =>
      expect(scope.getByRole('button', { name: '编辑 学习档案.md' })).toBeInTheDocument()
    );
    expect(scope.getByRole('button', { name: '新建 Markdown 文件' })).toBeInTheDocument();

    fireEvent.click(scope.getByRole('button', { name: /笔记\.md/ }));
    await waitFor(() =>
      expect(scope.getByRole('button', { name: '编辑 笔记.md' })).toBeInTheDocument()
    );

    for (const name of ['来源.md', 'e1.md', 'INDEX.md']) {
      fireEvent.click(scope.getByRole('button', { name: new RegExp(name.replace('.', '\\.')) }));
      await waitFor(() => {
        const preview = panel!.querySelector('.workspace-files-preview');
        expect(preview?.textContent ?? '').toContain(name);
      });
      expect(panel!.querySelector('.workspace-file-edit-button')).toBeNull();
    }

    fireEvent.click(scope.getByRole('button', { name: /学习档案\.md/ }));
    await waitFor(() =>
      expect(scope.getByRole('button', { name: '编辑 学习档案.md' })).toBeInTheDocument()
    );
    fireEvent.click(scope.getByRole('button', { name: '编辑 学习档案.md' }));
    expect(onEditMarkdown).toHaveBeenCalledWith('学习档案.md');
  });
});
