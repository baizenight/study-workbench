// @vitest-environment jsdom
import path from 'node:path';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DigestProcessor, DigestProcessorRegistry } from '../../src/main/backend/digest';
import { App } from '../../src/renderer/App';
import { LibrarySourcePreview } from '../../src/renderer/components/LibrarySourcePreview';
import { collectDroppedFiles } from '../../src/renderer/dropped-files';
import {
  LIBRARY_FILE_TYPES,
  type LibraryEntry,
  type LibraryFileType,
  type LibrarySnapshot
} from '../../src/shared/library';
import {
  LIBRARY_MAX_BATCH_BYTES,
  LIBRARY_MAX_BATCH_FILES,
  LIBRARY_MAX_DROPPED_DEPTH,
  LIBRARY_MAX_DROPPED_ENTRIES,
  LIBRARY_MAX_FILE_BYTES,
  LIBRARY_MAX_FOLDER_FILES,
  LIBRARY_MAX_PREVIEW_BYTES
} from '../../src/shared/library-limits';
import {
  createWorkbenchHarness,
  type WorkbenchHarness,
  type WorkbenchHarnessOptions
} from '../helpers/workbench-harness';
import { pathExists } from '../helpers/temp-dir';

function makeFile(name: string, type: string, content: string | Uint8Array = '示例内容'): File {
  const part: BlobPart = typeof content === 'string' ? content : Uint8Array.from(content).buffer;
  return new File([part], name, { type });
}

function withFakeSize(file: File, size: number): File {
  Object.defineProperty(file, 'size', { configurable: true, value: size });
  return file;
}

function spyUnreadableFile(file: File): ReturnType<typeof vi.fn> {
  const reader = vi.fn(() => Promise.reject(new Error('不应读取该文件')));
  Object.defineProperty(file, 'arrayBuffer', { configurable: true, value: reader });
  return reader;
}

function droppedFileEntry(file: File): unknown {
  return {
    isFile: true,
    isDirectory: false,
    name: file.name,
    file: (success: (file: File) => void) => success(file)
  };
}

function droppedDirectoryEntry(name: string, children: unknown[], error?: Error): unknown {
  let delivered = false;
  return {
    isFile: false,
    isDirectory: true,
    name,
    createReader: () => ({
      readEntries: (success: (entries: unknown[]) => void, failure?: (error: unknown) => void) => {
        if (error) {
          failure?.(error);
          return;
        }
        if (delivered) success([]);
        else {
          delivered = true;
          success(children);
        }
      }
    })
  };
}

function droppedTransfer(entries: unknown[]): DataTransfer {
  return {
    types: ['Files'],
    files: [],
    items: entries.map((entry) => ({
      kind: 'file',
      webkitGetAsEntry: () => entry,
      getAsFile: () => null
    }))
  } as unknown as DataTransfer;
}

function completeProcessors(): DigestProcessorRegistry {
  const processors: Partial<Record<LibraryFileType, DigestProcessor>> = {};
  for (const type of LIBRARY_FILE_TYPES) {
    processors[type] = {
      digest: async (input) => ({
        markdown: `# 消化产物\n\n${input.title}（${input.fileName}）\n`,
        summary: `${input.title} 的简短说明`,
        keywords: ['测试', input.type]
      })
    };
  }
  return processors;
}

interface HarnessHandle {
  harness: WorkbenchHarness;
  user: ReturnType<typeof userEvent.setup>;
  sidebar: HTMLElement;
}

describe('资料库页面与源文件操控', () => {
  let current: HarnessHandle | null = null;
  let previousCreateObjectURL: PropertyDescriptor | undefined;
  let previousRevokeObjectURL: PropertyDescriptor | undefined;

  beforeEach(() => {
    previousCreateObjectURL = Object.getOwnPropertyDescriptor(URL, 'createObjectURL');
    previousRevokeObjectURL = Object.getOwnPropertyDescriptor(URL, 'revokeObjectURL');
    Object.defineProperty(URL, 'createObjectURL', {
      configurable: true,
      writable: true,
      value: vi.fn(() => 'blob:mock-url')
    });
    Object.defineProperty(URL, 'revokeObjectURL', {
      configurable: true,
      writable: true,
      value: vi.fn()
    });
  });

  afterEach(async () => {
    cleanup();
    if (previousCreateObjectURL) {
      Object.defineProperty(URL, 'createObjectURL', previousCreateObjectURL);
    } else {
      Reflect.deleteProperty(URL, 'createObjectURL');
    }
    if (previousRevokeObjectURL) {
      Object.defineProperty(URL, 'revokeObjectURL', previousRevokeObjectURL);
    } else {
      Reflect.deleteProperty(URL, 'revokeObjectURL');
    }
    Reflect.deleteProperty(navigator, 'clipboard');
    window.location.hash = '';
    Reflect.deleteProperty(window, 'workbench');
    if (current) {
      await current.harness.dispose();
      current = null;
    }
  });

  async function openLibrary(options?: WorkbenchHarnessOptions): Promise<HarnessHandle> {
    const harness = await createWorkbenchHarness(undefined, options);
    window.workbench = harness.api;
    window.location.hash = '';
    document.documentElement.dataset.theme = 'dark';
    const user = userEvent.setup();
    render(<App />);
    await screen.findByRole('heading', { level: 1, name: '主页' });
    const sidebar = screen.getByRole('complementary', { name: '侧边栏' });
    await user.click(within(sidebar).getByRole('link', { name: '资料库' }));
    await screen.findByRole('heading', { level: 1, name: '资料库' });
    current = { harness, user, sidebar };
    return current;
  }

  it('多选导入七种资料，完成后可查看消化产物、复制并查看索引文件', async () => {
    const { harness, user } = await openLibrary({ digestProcessors: completeProcessors() });
    expect(await screen.findByText('资料库还是空的')).toBeInTheDocument();

    const files = [
      makeFile('讲义.pdf', 'application/pdf', '%PDF-1.4'),
      makeFile('笔记.txt', 'text/plain', '极限笔记正文'),
      makeFile('导数.md', 'text/markdown', '# 导数'),
      makeFile('图示.png', 'image/png', new Uint8Array([137, 80, 78, 71])),
      makeFile('幻灯片.pptx', 'application/vnd.openxmlformats-officedocument.presentationml.presentation', 'pptx'),
      makeFile('听力.mp3', 'audio/mpeg', new Uint8Array([1, 2, 3])),
      makeFile('演示.mp4', 'video/mp4', new Uint8Array([4, 5, 6]))
    ];
    await user.upload(screen.getByLabelText('选择文件导入'), files);

    expect(await screen.findByText('已导入 7 份资料')).toBeInTheDocument();
    const expected = [
      ['讲义', 'PDF'],
      ['笔记', 'TXT'],
      ['导数', 'Markdown'],
      ['图示', '图片'],
      ['幻灯片', 'PPTX'],
      ['听力', '音频'],
      ['演示', '视频']
    ];
    for (const [title, typeLabel] of expected) {
      expect(
        await screen.findByRole('button', { name: `${title}（${typeLabel}，已完成）` })
      ).toBeInTheDocument();
    }

    const digest = await screen.findByLabelText('消化产物 Markdown');
    expect(digest).toHaveTextContent('# 消化产物');
    expect(digest).toHaveTextContent('讲义');

    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    await user.click(screen.getByRole('button', { name: '复制 Markdown 原文' }));
    expect(await screen.findByText('已复制')).toBeInTheDocument();
    expect(writeText).toHaveBeenCalledWith(expect.stringContaining('# 消化产物'));

    await user.click(screen.getByRole('button', { name: '索引文件' }));
    const dialog = await screen.findByRole('dialog', { name: '索引文件 INDEX.md' });
    const indexContent = within(dialog).getByLabelText('索引文件内容');
    expect(indexContent).toHaveTextContent('# 索引文件');
    expect(indexContent).toHaveTextContent('讲义');
    expect(indexContent).toHaveTextContent('幻灯片');
    expect(indexContent).toHaveTextContent('消化产物');
    expect(indexContent.textContent).toMatch(/sources\/[^)\s]+\//);
    expect(indexContent.textContent).toMatch(/digested\/[^)\s]+\.md/);
    await user.click(within(dialog).getByRole('button', { name: '关闭' }));
    expect(screen.queryByRole('dialog', { name: '索引文件 INDEX.md' })).not.toBeInTheDocument();

    const snapshot = await harness.api.getSnapshot();
    const workspace = snapshot.workspaces.find((item) => item.mode === 'exam')!;
    const library = await harness.api.getLibrary({ mode: 'exam', workspaceId: workspace.id });
    expect(library.entries).toHaveLength(7);
    expect(library.entries.every((entry) => entry.digest.status === 'done')).toBe(true);
    const indexFile = await harness.api.readLibraryIndex({ mode: 'exam', workspaceId: workspace.id });
    for (const entry of library.entries) {
      expect(indexFile.markdown).toContain(entry.title);
      expect(indexFile.markdown).toContain(entry.digest.summary ?? '');
    }
  });

  it('支持拖入文件、递归拖入文件夹与粘贴截图', async () => {
    await openLibrary({ digestProcessors: completeProcessors() });
    const dropZone = document.querySelector('.library-workbench');
    expect(dropZone).not.toBeNull();

    const fileEntry = (file: File) => ({
      isFile: true,
      isDirectory: false,
      name: file.name,
      file: (success: (file: File) => void) => success(file)
    });
    const directoryEntry = (name: string, children: unknown[]) => {
      let delivered = false;
      return {
        isFile: false,
        isDirectory: true,
        name,
        createReader: () => ({
          readEntries: (success: (entries: unknown[]) => void) => {
            if (delivered) success([]);
            else {
              delivered = true;
              success(children);
            }
          }
        })
      };
    };
    const item = (entry: unknown) => ({
      kind: 'file',
      webkitGetAsEntry: () => entry,
      getAsFile: () => null
    });

    const folder = directoryEntry('资料包', [
      fileEntry(makeFile('第一份.txt', 'text/plain', '一')),
      directoryEntry('子目录', [
        fileEntry(makeFile('第二份.md', 'text/markdown', '二')),
        fileEntry(makeFile('病毒.exe', 'application/octet-stream', 'MZ'))
      ])
    ]);

    fireEvent.drop(dropZone!, {
      dataTransfer: {
        types: ['Files'],
        items: [item(folder)],
        files: []
      }
    });

    expect(
      await screen.findByText(/已导入 2 份资料；跳过 1 份：病毒\.exe（.*不支持/)
    ).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: '第一份（TXT，已完成）' })).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: '第二份（Markdown，已完成）' })).toBeInTheDocument();

    fireEvent.drop(dropZone!, {
      dataTransfer: {
        types: ['Files'],
        items: [item(fileEntry(makeFile('苹果.txt', 'text/plain', '苹果')))],
        files: []
      }
    });
    expect(await screen.findByText('已导入 1 份资料')).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: '苹果（TXT，已完成）' })).toBeInTheDocument();

    const pasteEvent = new Event('paste', { bubbles: true, cancelable: true }) as Event & {
      clipboardData: unknown;
    };
    pasteEvent.clipboardData = {
      files: [makeFile('image.png', 'image/png', new Uint8Array([137, 80, 78, 71]))],
      types: ['Files'],
      items: []
    };
    await act(async () => {
      window.dispatchEvent(pasteEvent);
      await new Promise((resolve) => setTimeout(resolve, 50));
    });

    const pastedButton = await screen.findByRole(
      'button',
      {
        name: /^粘贴截图-\d{8}-\d{6}（图片，已完成）$/
      },
      { timeout: 3000 }
    );
    expect(pastedButton).toBeInTheDocument();
    expect(screen.getByText('已导入 1 份资料')).toBeInTheDocument();
    expect(screen.getByText(/粘贴截图-\d{8}-\d{6}\.png · 图片/)).toBeInTheDocument();
  });

  it('源文件预览覆盖文本、Markdown、图片、PDF、音频、视频与 PPTX 提示', async () => {
    const { harness, user } = await openLibrary({ digestProcessors: completeProcessors() });
    const files = [
      makeFile('讲义.pdf', 'application/pdf', '%PDF-1.4 fake'),
      makeFile('笔记.txt', 'text/plain', '极限笔记正文'),
      makeFile('导数.md', 'text/markdown', '# 导数定义'),
      makeFile('图示.png', 'image/png', new Uint8Array([137, 80, 78, 71])),
      makeFile('幻灯片.pptx', 'application/vnd.openxmlformats-officedocument.presentationml.presentation', 'pptx'),
      makeFile('听力.mp3', 'audio/mpeg', new Uint8Array([1, 2, 3])),
      makeFile('演示.mp4', 'video/mp4', new Uint8Array([4, 5, 6]))
    ];
    await user.upload(screen.getByLabelText('选择文件导入'), files);
    expect(await screen.findByText('已导入 7 份资料')).toBeInTheDocument();
    await screen.findByRole('button', { name: '讲义（PDF，已完成）' });

    await user.click(screen.getByRole('tab', { name: '源文件预览' }));

    const pdfFrame = await screen.findByTitle('PDF 预览：讲义.pdf');
    expect(pdfFrame).toHaveAttribute('src', 'blob:mock-url');

    await user.click(screen.getByRole('button', { name: '笔记（TXT，已完成）' }));
    const textPreview = await screen.findByLabelText('源文件预览：笔记.txt');
    expect(textPreview).toHaveTextContent('极限笔记正文');

    await user.click(screen.getByRole('button', { name: '导数（Markdown，已完成）' }));
    expect(await screen.findByLabelText('源文件预览：导数.md')).toHaveTextContent('# 导数定义');

    await user.click(screen.getByRole('button', { name: '图示（图片，已完成）' }));
    const image = await screen.findByAltText('图片预览：图示.png');
    expect(image).toHaveAttribute('src', 'blob:mock-url');

    await user.click(screen.getByRole('button', { name: '听力（音频，已完成）' }));
    const audio = await screen.findByLabelText('音频预览：听力.mp3');
    expect(audio).toHaveAttribute('src', 'blob:mock-url');
    expect(audio).toHaveAttribute('controls');

    await user.click(screen.getByRole('button', { name: '演示（视频，已完成）' }));
    const video = await screen.findByLabelText('视频预览：演示.mp4');
    expect(video).toHaveAttribute('src', 'blob:mock-url');
    expect(video).toHaveAttribute('controls');

    await user.click(screen.getByRole('button', { name: '幻灯片（PPTX，已完成）' }));
    expect(await screen.findByText(/PPTX 暂不支持内嵌预览/)).toBeInTheDocument();

    const snapshot = await harness.api.getSnapshot();
    const workspace = snapshot.workspaces.find((item) => item.mode === 'exam')!;
    const library = await harness.api.getLibrary({ mode: 'exam', workspaceId: workspace.id });
    const note = library.entries.find((entry) => entry.title === '笔记')!;
    const preview = await harness.api.readLibrarySource({
      mode: 'exam',
      workspaceId: workspace.id,
      entryId: note.id
    });
    expect(new TextDecoder().decode(preview.bytes)).toBe('极限笔记正文');
  });

  it('消化失败可重试，支持重命名校验、删除确认与清理', async () => {
    let failNext = true;
    const processors: DigestProcessorRegistry = {
      txt: {
        digest: async (input) => {
          if (failNext && input.title === '会失败') {
            failNext = false;
            throw new Error('解析失败');
          }
          return {
            markdown: `# ${input.title}\n\n恢复后的消化产物\n`,
            summary: '恢复说明',
            keywords: ['恢复']
          };
        }
      }
    };
    const { harness, user } = await openLibrary({ digestProcessors: processors });
    await user.upload(screen.getByLabelText('选择文件导入'), [
      makeFile('会失败.txt', 'text/plain', '失败的原文'),
      makeFile('第二份.txt', 'text/plain', '第二份原文')
    ]);
    expect(await screen.findByText('已导入 2 份资料')).toBeInTheDocument();
    expect(
      await screen.findByRole('button', { name: '会失败（TXT，失败）' }, { timeout: 3000 })
    ).toBeInTheDocument();
    expect(
      await screen.findByRole('button', { name: '第二份（TXT，已完成）' }, { timeout: 3000 })
    ).toBeInTheDocument();
    expect(await screen.findByText(/消化失败：解析失败/, {}, { timeout: 3000 })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: '重新消化' }));
    expect(await screen.findByText('已重新开始消化「会失败」')).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: '会失败（TXT，已完成）' })).toBeInTheDocument();
    const digest = await screen.findByLabelText('消化产物 Markdown', {}, { timeout: 3000 });
    expect(digest).toHaveTextContent('恢复后的消化产物');

    await user.click(screen.getByRole('button', { name: '重命名' }));
    const renameInput = screen.getByRole('textbox', { name: '重命名资料' });
    expect(renameInput).toHaveValue('会失败');
    await user.clear(renameInput);
    await user.type(renameInput, '新名字');
    await user.click(screen.getByRole('button', { name: '保存' }));
    expect(await screen.findByRole('button', { name: '新名字（TXT，已完成）' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '会失败（TXT，已完成）' })).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: '重命名' }));
    const invalidInput = screen.getByRole('textbox', { name: '重命名资料' });
    await user.clear(invalidInput);
    await user.type(invalidInput, '非法/名称');
    await user.click(screen.getByRole('button', { name: '保存' }));
    expect(await screen.findByText(/不能包含/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '取消' }));

    const snapshot = await harness.api.getSnapshot();
    const workspace = snapshot.workspaces.find((item) => item.mode === 'exam')!;
    const scope = { mode: 'exam' as const, workspaceId: workspace.id };
    const library = await harness.api.getLibrary(scope);
    const second = library.entries.find((entry) => entry.title === '第二份')!;

    await user.click(screen.getByRole('button', { name: '第二份（TXT，已完成）' }));
    await user.click(screen.getByRole('button', { name: '重命名' }));
    const duplicateInput = screen.getByRole('textbox', { name: '重命名资料' });
    await user.clear(duplicateInput);
    await user.type(duplicateInput, '新名字');
    await user.click(screen.getByRole('button', { name: '保存' }));
    expect(await screen.findByText(/已存在同名资料/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '取消' }));

    await user.click(screen.getByRole('button', { name: '删除' }));
    let dialog = await screen.findByRole('dialog', { name: '删除资料' });
    expect(dialog).toHaveTextContent('确定删除「第二份」吗');
    await user.click(within(dialog).getByRole('button', { name: '取消' }));
    expect(screen.queryByRole('dialog', { name: '删除资料' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '第二份（TXT，已完成）' })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: '删除' }));
    dialog = await screen.findByRole('dialog', { name: '删除资料' });
    await user.click(within(dialog).getByRole('button', { name: '删除' }));
    expect(await screen.findByText('已删除「第二份」，对应消化产物与索引条目已清理')).toBeInTheDocument();
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: '第二份（TXT，已完成）' })).not.toBeInTheDocument()
    );
    expect(screen.getByRole('heading', { level: 2, name: '新名字' })).toBeInTheDocument();

    const after = await harness.api.getLibrary(scope);
    expect(after.entries.map((entry) => entry.title)).toEqual(['新名字']);
    const libraryDir = path.join(harness.dataRoot, 'workspaces', 'exam', workspace.id, 'library');
    expect(await pathExists(path.join(libraryDir, 'sources', second.id))).toBe(false);
    expect(await pathExists(path.join(libraryDir, 'digested', `${second.id}.md`))).toBe(false);
    const indexContent = await harness.api.readLibraryIndex(scope);
    expect(indexContent.markdown).not.toContain('第二份');
    expect(indexContent.markdown).toContain('新名字');
  });

  it('支持按名称搜索与按类型筛选', async () => {
    const { user } = await openLibrary();
    await user.upload(screen.getByLabelText('选择文件导入'), [
      makeFile('高数笔记.txt', 'text/plain', '一'),
      makeFile('线性代数.md', 'text/markdown', '二'),
      makeFile('高数讲义.pdf', 'application/pdf', '三')
    ]);
    expect(await screen.findByText('已导入 3 份资料')).toBeInTheDocument();
    await screen.findByRole('button', { name: /高数笔记（TXT，/ });
    await screen.findByRole('button', { name: /线性代数（Markdown，/ });
    await screen.findByRole('button', { name: /高数讲义（PDF，/ });

    const search = screen.getByRole('searchbox', { name: '搜索资料' });
    await user.type(search, '高数');
    const filteredList = screen.getByRole('list', { name: '资料列表' });
    expect(within(filteredList).getByRole('button', { name: /高数笔记/ })).toBeInTheDocument();
    expect(within(filteredList).getByRole('button', { name: /高数讲义/ })).toBeInTheDocument();
    expect(within(filteredList).queryByRole('button', { name: /线性代数/ })).not.toBeInTheDocument();

    await user.clear(search);
    await user.type(search, '不存在的资料');
    expect(screen.getByText('没有符合条件的资料。')).toBeInTheDocument();

    await user.clear(search);
    const typeFilter = screen.getByRole('combobox', { name: '按类型筛选' });
    await user.selectOptions(typeFilter, 'pdf');
    const pdfList = screen.getByRole('list', { name: '资料列表' });
    expect(within(pdfList).getByRole('button', { name: /高数讲义/ })).toBeInTheDocument();
    expect(within(pdfList).queryByRole('button', { name: /高数笔记/ })).not.toBeInTheDocument();
    expect(within(pdfList).queryByRole('button', { name: /线性代数/ })).not.toBeInTheDocument();

    await user.selectOptions(typeFilter, 'md');
    const mdList = screen.getByRole('list', { name: '资料列表' });
    expect(within(mdList).getByRole('button', { name: /线性代数/ })).toBeInTheDocument();
    expect(within(mdList).queryByRole('button', { name: /高数讲义/ })).not.toBeInTheDocument();

    await user.selectOptions(typeFilter, 'all');
    expect(within(screen.getByRole('list', { name: '资料列表' })).getAllByRole('button')).toHaveLength(3);
  });

  it('不同工作区与模式的资料库互相隔离，无工作区时给出引导', async () => {
    const { user, sidebar } = await openLibrary();
    await user.upload(screen.getByLabelText('选择文件导入'), [
      makeFile('备考一.txt', 'text/plain', '备考资料')
    ]);
    expect(await screen.findByText('已导入 1 份资料')).toBeInTheDocument();
    await screen.findByRole('button', { name: /^备考一（TXT，/ });

    await user.click(within(sidebar).getByRole('button', { name: '新建工作区' }));
    await user.type(within(sidebar).getByRole('textbox', { name: '新建工作区名称' }), '第二工作区');
    await user.click(within(sidebar).getByRole('button', { name: '创建' }));
    await screen.findByRole('heading', { level: 1, name: '第二工作区' });
    await user.click(within(sidebar).getByRole('link', { name: '资料库' }));
    await screen.findByRole('heading', { level: 1, name: '资料库' });
    expect(await screen.findByText('当前工作区：第二工作区（备考）')).toBeInTheDocument();
    expect(await screen.findByText('资料库还是空的')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /备考一/ })).not.toBeInTheDocument();

    await user.upload(screen.getByLabelText('选择文件导入'), [
      makeFile('第二资料.txt', 'text/plain', '第二工作区资料')
    ]);
    expect(await screen.findByText('已导入 1 份资料')).toBeInTheDocument();
    await screen.findByRole('button', { name: /^第二资料（TXT，/ });

    await user.click(within(sidebar).getByRole('button', { name: '默认工作区' }));
    await screen.findByRole('heading', { level: 1, name: '默认工作区' });
    await user.click(within(sidebar).getByRole('link', { name: '资料库' }));
    expect(await screen.findByText('当前工作区：默认工作区（备考）')).toBeInTheDocument();
    await screen.findByRole('button', { name: /^备考一（TXT，/ });
    expect(screen.queryByRole('button', { name: /第二资料/ })).not.toBeInTheDocument();

    const modeSelect = within(sidebar).getByRole('combobox', { name: '切换模式' });
    await user.selectOptions(modeSelect, 'exploration');
    await waitFor(() => expect(modeSelect).toHaveValue('exploration'));
    expect(await screen.findByRole('heading', { level: 1, name: '资料库' })).toBeInTheDocument();
    expect(screen.getByText('请先选择或创建工作区')).toBeInTheDocument();
    expect(screen.queryByText('占位页面')).not.toBeInTheDocument();

    await user.click(within(sidebar).getByRole('button', { name: '新建工作区' }));
    await user.type(within(sidebar).getByRole('textbox', { name: '新建工作区名称' }), '论文阅读');
    await user.click(within(sidebar).getByRole('button', { name: '创建' }));
    await screen.findByRole('heading', { level: 1, name: '论文阅读' });
    await user.click(within(sidebar).getByRole('link', { name: '资料库' }));
    expect(await screen.findByText('当前工作区：论文阅读（探索）')).toBeInTheDocument();
    expect(await screen.findByText('资料库还是空的')).toBeInTheDocument();

    await user.upload(screen.getByLabelText('选择文件导入'), [
      makeFile('探索一.txt', 'text/plain', '探索资料')
    ]);
    expect(await screen.findByText('已导入 1 份资料')).toBeInTheDocument();
    await screen.findByRole('button', { name: /^探索一（TXT，/ });

    await user.selectOptions(modeSelect, 'exam');
    await waitFor(() => expect(modeSelect).toHaveValue('exam'));
    expect(await screen.findByText('当前工作区：默认工作区（备考）')).toBeInTheDocument();
    await screen.findByRole('button', { name: /^备考一（TXT，/ });
    expect(screen.queryByRole('button', { name: /第二资料/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /探索一/ })).not.toBeInTheDocument();
  });

  it('单文件超过大小上限时跳过且不读取，其余文件继续导入', async () => {
    const { harness, user } = await openLibrary({ digestProcessors: completeProcessors() });
    const huge = withFakeSize(
      makeFile('超大.pdf', 'application/pdf', '%PDF-1.4'),
      LIBRARY_MAX_FILE_BYTES + 1
    );
    const hugeRead = spyUnreadableFile(huge);
    const normal = makeFile('正常.txt', 'text/plain', '正常内容');

    await user.upload(screen.getByLabelText('选择文件导入'), [huge, normal]);

    expect(
      await screen.findByText('已导入 1 份资料；跳过 1 份：超大.pdf（文件超过 50 MB 上限）')
    ).toBeInTheDocument();
    expect(hugeRead).not.toHaveBeenCalled();
    expect(await screen.findByRole('button', { name: '正常（TXT，已完成）' })).toBeInTheDocument();
    const snapshot = await harness.api.getSnapshot();
    const workspace = snapshot.workspaces.find((item) => item.mode === 'exam')!;
    const library = await harness.api.getLibrary({ mode: 'exam', workspaceId: workspace.id });
    expect(library.entries.map((entry) => entry.fileName)).toEqual(['正常.txt']);
  });

  it('整批导入总大小超过上限时跳过超限文件且不读取', async () => {
    const { harness, user } = await openLibrary();
    expect(LIBRARY_MAX_BATCH_BYTES).toBe(LIBRARY_MAX_FILE_BYTES * 4);
    const files = Array.from({ length: 5 }, (_, index) =>
      withFakeSize(
        makeFile(`批次-${index + 1}.txt`, 'text/plain', `内容${index + 1}`),
        LIBRARY_MAX_FILE_BYTES
      )
    );
    const skippedRead = spyUnreadableFile(files[4]!);

    await user.upload(screen.getByLabelText('选择文件导入'), files);

    expect(
      await screen.findByText(
        '已导入 4 份资料；跳过 1 份：批次-5.txt（本批导入总大小超过 200 MB 上限）'
      )
    ).toBeInTheDocument();
    expect(skippedRead).not.toHaveBeenCalled();
    const snapshot = await harness.api.getSnapshot();
    const workspace = snapshot.workspaces.find((item) => item.mode === 'exam')!;
    const library = await harness.api.getLibrary({ mode: 'exam', workspaceId: workspace.id });
    expect(library.entries.map((entry) => entry.fileName).sort()).toEqual([
      '批次-1.txt',
      '批次-2.txt',
      '批次-3.txt',
      '批次-4.txt'
    ]);
  });

  it('单批文件数量超过上限时只处理前 500 个并报告其余跳过', async () => {
    const { harness } = await openLibrary();
    expect(await screen.findByText('资料库还是空的')).toBeInTheDocument();
    const files = Array.from({ length: LIBRARY_MAX_BATCH_FILES + 1 }, (_, index) =>
      makeFile(`文件-${String(index + 1).padStart(3, '0')}.txt`, 'text/plain', 'x')
    );
    const extraRead = spyUnreadableFile(files[LIBRARY_MAX_BATCH_FILES]!);
    const importSpy = vi
      .spyOn(harness.api, 'importLibraryFiles')
      .mockImplementation(async (input) => ({
        snapshot: { workspaceId: input.workspaceId, entries: [] },
        importedIds: input.files.map((_, index) => `imported-${index + 1}`),
        skipped: []
      }));

    fireEvent.change(screen.getByLabelText('选择文件导入'), { target: { files } });

    expect(
      await screen.findByText('已导入 500 份资料；跳过 1 份：文件-501.txt（单批最多导入 500 个文件）')
    ).toBeInTheDocument();
    expect(importSpy).toHaveBeenCalledTimes(1);
    const sent = importSpy.mock.calls[0]![0].files;
    expect(sent).toHaveLength(LIBRARY_MAX_BATCH_FILES);
    expect(sent[0]!.name).toBe('文件-001.txt');
    expect(sent[sent.length - 1]!.name).toBe('文件-500.txt');
    expect(extraRead).not.toHaveBeenCalled();
  });

  it('单个文件读取失败时跳过该文件并继续导入其余文件', async () => {
    const { user } = await openLibrary({ digestProcessors: completeProcessors() });
    const broken = makeFile('损坏.txt', 'text/plain', '坏文件');
    Object.defineProperty(broken, 'arrayBuffer', {
      configurable: true,
      value: () => Promise.reject(new Error('读取失败'))
    });
    const good = makeFile('可用.txt', 'text/plain', '好文件');

    await user.upload(screen.getByLabelText('选择文件导入'), [broken, good]);

    expect(
      await screen.findByText('已导入 1 份资料；跳过 1 份：损坏.txt（无法读取文件内容）')
    ).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: '可用（TXT，已完成）' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /损坏/ })).not.toBeInTheDocument();
  });

  it('全部文件都超限时不调用导入接口并显示跳过原因', async () => {
    const { harness, user } = await openLibrary();
    expect(await screen.findByText('资料库还是空的')).toBeInTheDocument();
    const importSpy = vi.spyOn(harness.api, 'importLibraryFiles');
    const huge = withFakeSize(
      makeFile('超大.pdf', 'application/pdf', '%PDF-1.4'),
      LIBRARY_MAX_FILE_BYTES + 1
    );
    const hugeRead = spyUnreadableFile(huge);

    await user.upload(screen.getByLabelText('选择文件导入'), [huge]);

    expect(
      await screen.findByText('跳过 1 份：超大.pdf（文件超过 50 MB 上限）')
    ).toBeInTheDocument();
    expect(importSpy).not.toHaveBeenCalled();
    expect(hugeRead).not.toHaveBeenCalled();
  });

  it('拖入时遍历失败的条目会计入导入结果的跳过摘要', async () => {
    await openLibrary({ digestProcessors: completeProcessors() });
    const dropZone = document.querySelector('.library-workbench');
    expect(dropZone).not.toBeNull();
    const folder = {
      isFile: false,
      isDirectory: true,
      name: '资料包',
      createReader: () => {
        let delivered = false;
        return {
          readEntries: (success: (entries: unknown[]) => void) => {
            if (delivered) success([]);
            else {
              delivered = true;
              success([
                {
                  isFile: true,
                  isDirectory: false,
                  name: '坏文件.txt',
                  file: (_success: (file: File) => void, failure: (error: unknown) => void) =>
                    failure(new Error('file 读取失败'))
                },
                droppedFileEntry(makeFile('正常.txt', 'text/plain', '正常'))
              ]);
            }
          }
        };
      }
    };

    fireEvent.drop(dropZone!, {
      dataTransfer: {
        types: ['Files'],
        items: [{ kind: 'file', webkitGetAsEntry: () => folder, getAsFile: () => null }],
        files: []
      }
    });

    expect(
      await screen.findByText('已导入 1 份资料；跳过 1 份：坏文件.txt（无法读取文件或文件夹）')
    ).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: '正常（TXT，已完成）' })).toBeInTheDocument();
  });

  it('拖入文件夹时单个条目读取失败记录跳过并继续收集其余条目', async () => {
    const good = makeFile('正常.txt', 'text/plain', '好');
    const nested = makeFile('嵌套.md', 'text/markdown', '# 嵌套');
    const folder = droppedDirectoryEntry('资料包', [
      {
        isFile: true,
        isDirectory: false,
        name: '坏文件.txt',
        file: (_success: (file: File) => void, failure: (error: unknown) => void) =>
          failure(new Error('file 读取失败'))
      },
      droppedFileEntry(good),
      droppedDirectoryEntry('读取失败的目录', [], new Error('readEntries 失败')),
      {
        isFile: false,
        isDirectory: true,
        name: '无法打开的目录',
        createReader: () => {
          throw new Error('createReader 失败');
        }
      },
      droppedDirectoryEntry('子目录', [droppedFileEntry(nested)])
    ]);

    const result = await collectDroppedFiles(droppedTransfer([folder]));

    expect(result.files.map((file) => file.name)).toEqual(['正常.txt', '嵌套.md']);
    expect(result.skipped).toEqual([
      { name: '坏文件.txt', reason: '无法读取文件或文件夹' },
      { name: '读取失败的目录', reason: '无法读取文件或文件夹' },
      { name: '无法打开的目录', reason: '无法读取文件或文件夹' }
    ]);
  });

  it('拖入文件夹的文件数量超过上限时停止收集并记录跳过原因', async () => {
    const files = Array.from({ length: LIBRARY_MAX_FOLDER_FILES + 5 }, (_, index) =>
      makeFile(`文件-${index + 1}.txt`, 'text/plain', 'x')
    );
    const folder = droppedDirectoryEntry('大文件夹', files.map((file) => droppedFileEntry(file)));

    const result = await collectDroppedFiles(droppedTransfer([folder]));

    expect(result.files).toHaveLength(LIBRARY_MAX_FOLDER_FILES);
    expect(result.files[0]!.name).toBe('文件-1.txt');
    expect(result.files[LIBRARY_MAX_FOLDER_FILES - 1]!.name).toBe('文件-500.txt');
    expect(result.skipped).toEqual([
      {
        name: `文件-${LIBRARY_MAX_FOLDER_FILES + 1}.txt`,
        reason: '文件数量超过 500 个上限，其余文件未处理'
      }
    ]);
  });

  it('拖入条目的访问次数超过上限时停止遍历并记录跳过原因', async () => {
    const children = Array.from({ length: LIBRARY_MAX_DROPPED_ENTRIES + 1 }, (_, index) =>
      droppedDirectoryEntry(`空目录-${index + 1}`, [])
    );
    const root = droppedDirectoryEntry('超大目录', children);

    const result = await collectDroppedFiles(droppedTransfer([root]));

    expect(result.files).toEqual([]);
    expect(result.skipped).toHaveLength(1);
    expect(result.skipped[0]!.name).toMatch(/^空目录-\d+$/);
    expect(result.skipped[0]!.reason).toBe('拖入的条目数量超过 2000 个上限，其余未处理');
  });

  it('拖入文件夹嵌套过深时跳过该分支并记录原因', async () => {
    let deepest: unknown = droppedFileEntry(makeFile('深处.txt', 'text/plain', '深'));
    for (let depth = LIBRARY_MAX_DROPPED_DEPTH + 3; depth >= 1; depth -= 1) {
      deepest = droppedDirectoryEntry(`层级-${depth}`, [deepest]);
    }

    const result = await collectDroppedFiles(droppedTransfer([deepest]));

    expect(result.files).toEqual([]);
    expect(result.skipped).toEqual([
      {
        name: `层级-${LIBRARY_MAX_DROPPED_DEPTH + 1}`,
        reason: '文件夹嵌套过深'
      }
    ]);
  });

  it('导入进行中拖入、粘贴或再次选择文件时提示稍候且不重复导入', async () => {
    const { harness, user } = await openLibrary({ digestProcessors: completeProcessors() });
    expect(await screen.findByText('资料库还是空的')).toBeInTheDocument();
    const importSpy = vi.spyOn(harness.api, 'importLibraryFiles');

    let releaseRead!: () => void;
    const readGate = new Promise<void>((resolve) => {
      releaseRead = resolve;
    });
    const slowFile = makeFile('首次导入.txt', 'text/plain', '第一份内容');
    Object.defineProperty(slowFile, 'arrayBuffer', {
      configurable: true,
      value: async () => {
        await readGate;
        return new TextEncoder().encode('第一份内容').buffer;
      }
    });

    await user.upload(screen.getByLabelText('选择文件导入'), [slowFile]);
    expect(await screen.findByRole('button', { name: '正在导入…' })).toBeDisabled();

    const dropZone = document.querySelector('.library-workbench');
    expect(dropZone).not.toBeNull();
    const droppedFile = makeFile('稍后拖入.txt', 'text/plain', '不应导入');
    fireEvent.drop(dropZone!, {
      dataTransfer: droppedTransfer([droppedFileEntry(droppedFile)])
    });
    expect(await screen.findByText('正在导入资料，请稍候再拖入或粘贴')).toBeInTheDocument();

    const pasteEvent = new Event('paste', { bubbles: true, cancelable: true }) as Event & {
      clipboardData: unknown;
    };
    pasteEvent.clipboardData = {
      files: [makeFile('截图.png', 'image/png', new Uint8Array([137, 80, 78, 71]))],
      types: ['Files'],
      items: []
    };
    await act(async () => {
      window.dispatchEvent(pasteEvent);
      await Promise.resolve();
    });
    expect(screen.getByText('正在导入资料，请稍候再拖入或粘贴')).toBeInTheDocument();

    const laterFile = makeFile('再次选择.txt', 'text/plain', '不应导入');
    fireEvent.change(screen.getByLabelText('选择文件导入'), { target: { files: [laterFile] } });
    expect(screen.getByText('正在导入资料，请稍候再拖入或粘贴')).toBeInTheDocument();
    expect(importSpy).not.toHaveBeenCalled();

    await act(async () => {
      releaseRead();
      await readGate;
    });

    expect(await screen.findByText('已导入 1 份资料')).toBeInTheDocument();
    expect(
      await screen.findByRole('button', { name: '首次导入（TXT，已完成）' })
    ).toBeInTheDocument();
    await waitFor(() => expect(importSpy).toHaveBeenCalledTimes(1));
    expect(importSpy.mock.calls[0]![0].files.map((file) => file.name)).toEqual([
      '首次导入.txt'
    ]);
    expect(
      screen.queryByRole('button', { name: /稍后拖入|再次选择|截图/ })
    ).not.toBeInTheDocument();
  });

  it('拖入的文件全部无法读取时显示跳过原因而不是通用无文件提示', async () => {
    await openLibrary({ digestProcessors: completeProcessors() });
    expect(await screen.findByText('资料库还是空的')).toBeInTheDocument();
    const dropZone = document.querySelector('.library-workbench');
    expect(dropZone).not.toBeNull();
    const unreadable = {
      isFile: true,
      isDirectory: false,
      name: '坏文件.txt',
      file: (_success: (file: File) => void, failure: (error: unknown) => void) =>
        failure(new Error('file 读取失败'))
    };

    fireEvent.drop(dropZone!, {
      dataTransfer: droppedTransfer([droppedDirectoryEntry('资料包', [unreadable])])
    });

    expect(
      await screen.findByText('跳过 1 份：坏文件.txt（无法读取文件或文件夹）')
    ).toBeInTheDocument();
    expect(screen.queryByText('没有可导入的文件')).not.toBeInTheDocument();
  });

  it('消化状态轮询失败时提示并自动重试，恢复后清除提示', async () => {
    let releaseDigest!: () => void;
    const digestGate = new Promise<void>((resolve) => {
      releaseDigest = resolve;
    });
    const processors: DigestProcessorRegistry = {
      txt: {
        digest: async (input) => {
          await digestGate;
          return {
            markdown: `# ${input.title}\n\n恢复后的消化产物\n`,
            summary: '恢复说明',
            keywords: ['恢复']
          };
        }
      }
    };
    const { harness, user } = await openLibrary({ digestProcessors: processors });
    expect(await screen.findByText('资料库还是空的')).toBeInTheDocument();

    const actualGetLibrary = harness.api.getLibrary.bind(harness.api);
    let pollAttempt = 0;
    const getLibrarySpy = vi.spyOn(harness.api, 'getLibrary').mockImplementation(async (input) => {
      pollAttempt += 1;
      if (pollAttempt === 1) throw new Error('读取快照失败');
      return actualGetLibrary(input);
    });

    await user.upload(screen.getByLabelText('选择文件导入'), [
      makeFile('慢消化.txt', 'text/plain', '内容')
    ]);
    expect(
      await screen.findByRole('button', { name: '慢消化（TXT，消化中）' })
    ).toBeInTheDocument();

    expect(
      await screen.findByText('刷新消化状态失败，将自动重试…', {}, { timeout: 2000 })
    ).toBeInTheDocument();
    expect(getLibrarySpy).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: '慢消化（TXT，消化中）' })).toBeInTheDocument();

    await act(async () => {
      releaseDigest();
    });

    expect(
      await screen.findByRole('button', { name: '慢消化（TXT，已完成）' }, { timeout: 4000 })
    ).toBeInTheDocument();
    await waitFor(() =>
      expect(screen.queryByText('刷新消化状态失败，将自动重试…')).not.toBeInTheDocument()
    );
    expect(getLibrarySpy.mock.calls.length).toBeGreaterThanOrEqual(2);
  });

  it('成功提示与操作错误互斥清理，新操作清除过期错误', async () => {
    const { harness, user } = await openLibrary({ digestProcessors: completeProcessors() });
    expect(await screen.findByText('资料库还是空的')).toBeInTheDocument();

    vi.spyOn(harness.api, 'readLibraryIndex').mockRejectedValueOnce(new Error('索引读取失败'));
    await user.click(screen.getByRole('button', { name: '索引文件' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('索引读取失败');

    await user.upload(screen.getByLabelText('选择文件导入'), [
      makeFile('恢复.txt', 'text/plain', '恢复内容')
    ]);
    expect(await screen.findByText('已导入 1 份资料')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.queryByText('索引读取失败')).not.toBeInTheDocument();
    expect(await screen.findByRole('button', { name: '恢复（TXT，已完成）' })).toBeInTheDocument();

    vi.spyOn(harness.api, 'openLibrarySource').mockRejectedValueOnce(new Error('打开源文件失败'));
    await user.click(screen.getByRole('button', { name: '用系统默认应用打开' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('打开源文件失败');
    expect(screen.queryByText('已导入 1 份资料')).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: '重新消化' }));
    expect(await screen.findByText('已重新开始消化「恢复」')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.queryByText('打开源文件失败')).not.toBeInTheDocument();
  });

  it('源文件超过预览上限时不调用读取接口并提示用系统默认应用打开', async () => {
    const readLibrarySource = vi.fn();
    window.workbench = { readLibrarySource } as unknown as typeof window.workbench;
    const entry: LibraryEntry = {
      id: 'entry-1',
      title: '超大讲义',
      fileName: '超大讲义.pdf',
      extension: '.pdf',
      type: 'pdf',
      size: LIBRARY_MAX_PREVIEW_BYTES + 1,
      importedAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
      digest: { status: 'done', updatedAt: '2026-01-01T00:00:00.000Z' }
    };

    render(<LibrarySourcePreview entry={entry} mode="exam" workspaceId="ws-1" />);

    expect(
      await screen.findByText(
        '文件较大（10.0 MB），为避免占用内存不提供内嵌预览，请使用「用系统默认应用打开」查看。'
      )
    ).toBeInTheDocument();
    expect(readLibrarySource).not.toHaveBeenCalled();
  });

  it('items 为空或没有文件条目时才回退 dataTransfer.files', async () => {
    const fallback = makeFile('回退.txt', 'text/plain', '回退内容');
    const withoutItems = {
      types: ['Files'],
      files: [fallback],
      items: []
    } as unknown as DataTransfer;
    const withStringItem = {
      types: ['Files', 'text/plain'],
      files: [fallback],
      items: [{ kind: 'string', getAsFile: () => null }]
    } as unknown as DataTransfer;

    expect((await collectDroppedFiles(withoutItems)).files.map((file) => file.name)).toEqual([
      '回退.txt'
    ]);
    expect((await collectDroppedFiles(withStringItem)).files.map((file) => file.name)).toEqual([
      '回退.txt'
    ]);
  });

  it('遍历文件条目后结果为空时不回退 files，并完整保留跳过记录', async () => {
    const fallback = makeFile('不应回退.txt', 'text/plain', '重复内容');
    const failedEntry = {
      isFile: true,
      isDirectory: false,
      name: '坏文件.txt',
      file: (_success: (file: File) => void, failure: (error: unknown) => void) =>
        failure(new Error('file 读取失败'))
    };
    const transfer = {
      ...droppedTransfer([failedEntry]),
      files: [fallback]
    } as unknown as DataTransfer;

    const failedResult = await collectDroppedFiles(transfer);
    expect(failedResult.files).toEqual([]);
    expect(failedResult.skipped).toEqual([
      { name: '坏文件.txt', reason: '无法读取文件或文件夹' }
    ]);

    const emptyFolderResult = await collectDroppedFiles({
      ...droppedTransfer([droppedDirectoryEntry('空资料包', [])]),
      files: [fallback]
    } as unknown as DataTransfer);
    expect(emptyFolderResult.files).toEqual([]);
    expect(emptyFolderResult.skipped).toEqual([]);
  });

  it('manifest 大小未超限但实际读取字节超限时不创建 Blob 并提示用系统默认应用打开', async () => {
    const oversizedBytes = new Uint8Array(LIBRARY_MAX_PREVIEW_BYTES + 1);
    const readLibrarySource = vi.fn().mockResolvedValue({
      fileName: '变大讲义.pdf',
      type: 'pdf',
      mimeType: 'application/pdf',
      bytes: oversizedBytes
    });
    window.workbench = { readLibrarySource } as unknown as typeof window.workbench;
    const entry: LibraryEntry = {
      id: 'entry-oversized',
      title: '变大讲义',
      fileName: '变大讲义.pdf',
      extension: '.pdf',
      type: 'pdf',
      size: 1024,
      importedAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
      digest: { status: 'done', updatedAt: '2026-01-01T00:00:00.000Z' }
    };

    render(<LibrarySourcePreview entry={entry} mode="exam" workspaceId="ws-1" />);

    expect(
      await screen.findByText(
        '文件较大（10.0 MB），为避免占用内存不提供内嵌预览，请使用「用系统默认应用打开」查看。'
      )
    ).toBeInTheDocument();
    expect(readLibrarySource).toHaveBeenCalledTimes(1);
    expect(URL.createObjectURL).not.toHaveBeenCalled();
    expect(screen.queryByTitle('PDF 预览：变大讲义.pdf')).not.toBeInTheDocument();
  });

  it('重新消化请求进行中禁用按钮并忽略重复点击，失败与成功后都恢复状态', async () => {
    const processors: DigestProcessorRegistry = {
      txt: {
        digest: async () => {
          throw new Error('首次消化失败');
        }
      }
    };
    const { harness, user } = await openLibrary({ digestProcessors: processors });
    await user.upload(screen.getByLabelText('选择文件导入'), [
      makeFile('重试.txt', 'text/plain', '内容')
    ]);
    expect(await screen.findByText('已导入 1 份资料')).toBeInTheDocument();
    await screen.findByRole('button', { name: '重试（TXT，失败）' });

    const snapshot = await harness.api.getSnapshot();
    const workspace = snapshot.workspaces.find((item) => item.mode === 'exam')!;
    const failedLibrary = await harness.api.getLibrary({
      mode: 'exam',
      workspaceId: workspace.id
    });
    let rejectRetry!: (error: Error) => void;
    const failingRetry = new Promise<never>((_, reject) => {
      rejectRetry = reject;
    });
    let resolveRetry!: (next: LibrarySnapshot) => void;
    const succeedingRetry = new Promise<LibrarySnapshot>((resolve) => {
      resolveRetry = resolve;
    });
    const retrySpy = vi
      .spyOn(harness.api, 'retryLibraryDigest')
      .mockReturnValueOnce(failingRetry)
      .mockReturnValueOnce(succeedingRetry);

    fireEvent.click(screen.getByRole('button', { name: '重新消化' }));
    fireEvent.click(screen.getByRole('button', { name: '重新消化' }));
    expect(retrySpy).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: '重新消化' })).toBeDisabled();

    await act(async () => {
      rejectRetry(new Error('重试接口失败'));
      await Promise.resolve();
    });
    expect(await screen.findByText('重试接口失败')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '重新消化' })).toBeEnabled();

    fireEvent.click(screen.getByRole('button', { name: '重新消化' }));
    fireEvent.click(screen.getByRole('button', { name: '重新消化' }));
    expect(retrySpy).toHaveBeenCalledTimes(2);
    expect(screen.getByRole('button', { name: '重新消化' })).toBeDisabled();

    await act(async () => {
      resolveRetry({
        ...failedLibrary,
        entries: failedLibrary.entries.map((entry) => ({
          ...entry,
          digest: { status: 'done' as const, updatedAt: '2026-01-01T00:00:00.000Z' }
        }))
      });
      await Promise.resolve();
    });
    expect(await screen.findByText('已重新开始消化「重试」')).toBeInTheDocument();
    expect(screen.queryByText('重试接口失败')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '重新消化' })).toBeEnabled();
  });

  it('初始加载失败时导入成功后清除加载错误并显示新导入的资料', async () => {
    const harness = await createWorkbenchHarness(undefined, {
      digestProcessors: completeProcessors()
    });
    window.workbench = harness.api;
    window.location.hash = '';
    document.documentElement.dataset.theme = 'dark';
    const user = userEvent.setup();
    const actualGetLibrary = harness.api.getLibrary.bind(harness.api);
    let firstGetLibrary = true;
    vi.spyOn(harness.api, 'getLibrary').mockImplementation(async (input) => {
      if (firstGetLibrary) {
        firstGetLibrary = false;
        throw new Error('资料库读取失败');
      }
      return actualGetLibrary(input);
    });

    render(<App />);
    await screen.findByRole('heading', { level: 1, name: '主页' });
    const sidebar = screen.getByRole('complementary', { name: '侧边栏' });
    current = { harness, user, sidebar };
    await user.click(within(sidebar).getByRole('link', { name: '资料库' }));
    expect(await screen.findByText('资料库读取失败')).toBeInTheDocument();
    expect(screen.queryByText('资料库还是空的')).not.toBeInTheDocument();

    await user.upload(screen.getByLabelText('选择文件导入'), [
      makeFile('恢复导入.txt', 'text/plain', '恢复内容')
    ]);

    expect(await screen.findByText('已导入 1 份资料')).toBeInTheDocument();
    expect(screen.queryByText('资料库读取失败')).not.toBeInTheDocument();
    expect(
      await screen.findByRole('button', { name: '恢复导入（TXT，已完成）' })
    ).toBeInTheDocument();
  });

  it('索引弹窗与重命名、删除弹窗互斥，不会叠加打开', async () => {
    const { user } = await openLibrary({ digestProcessors: completeProcessors() });
    await user.upload(screen.getByLabelText('选择文件导入'), [
      makeFile('互斥.txt', 'text/plain', '互斥内容')
    ]);
    expect(await screen.findByText('已导入 1 份资料')).toBeInTheDocument();
    await screen.findByRole('button', { name: '互斥（TXT，已完成）' });

    await user.click(screen.getByRole('button', { name: '重命名' }));
    expect(screen.getByRole('textbox', { name: '重命名资料' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '索引文件' }));
    expect(
      await screen.findByRole('dialog', { name: '索引文件 INDEX.md' })
    ).toBeInTheDocument();
    expect(screen.queryByRole('textbox', { name: '重命名资料' })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '重命名' }));
    expect(
      screen.queryByRole('dialog', { name: '索引文件 INDEX.md' })
    ).not.toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: '重命名资料' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '取消' }));

    await user.click(screen.getByRole('button', { name: '索引文件' }));
    await screen.findByRole('dialog', { name: '索引文件 INDEX.md' });
    fireEvent.click(screen.getByRole('button', { name: '删除' }));
    expect(await screen.findByRole('dialog', { name: '删除资料' })).toBeInTheDocument();
    expect(
      screen.queryByRole('dialog', { name: '索引文件 INDEX.md' })
    ).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '索引文件' }));
    expect(
      await screen.findByRole('dialog', { name: '索引文件 INDEX.md' })
    ).toBeInTheDocument();
    expect(screen.queryByRole('dialog', { name: '删除资料' })).not.toBeInTheDocument();
  });

  it('读取索引期间打开删除弹窗会忽略迟到的索引结果，避免弹窗叠加', async () => {
    const { harness, user } = await openLibrary({ digestProcessors: completeProcessors() });
    await user.upload(screen.getByLabelText('选择文件导入'), [
      makeFile('竞态.txt', 'text/plain', '竞态内容')
    ]);
    expect(await screen.findByText('已导入 1 份资料')).toBeInTheDocument();
    await screen.findByRole('button', { name: '竞态（TXT，已完成）' });

    let resolveIndex!: (content: { markdown: string }) => void;
    const pendingIndex = new Promise<{ markdown: string }>((resolve) => {
      resolveIndex = resolve;
    });
    vi.spyOn(harness.api, 'readLibraryIndex').mockReturnValue(pendingIndex);

    fireEvent.click(screen.getByRole('button', { name: '索引文件' }));
    fireEvent.click(screen.getByRole('button', { name: '删除' }));
    expect(await screen.findByRole('dialog', { name: '删除资料' })).toBeInTheDocument();

    await act(async () => {
      resolveIndex({ markdown: '# 迟到的索引' });
      await pendingIndex;
    });

    expect(
      screen.queryByRole('dialog', { name: '索引文件 INDEX.md' })
    ).not.toBeInTheDocument();
    expect(screen.getByRole('dialog', { name: '删除资料' })).toBeInTheDocument();
  });
});
