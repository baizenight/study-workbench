// @vitest-environment jsdom
import path from 'node:path';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DigestProcessor, DigestProcessorRegistry } from '../../src/main/backend/digest';
import { App } from '../../src/renderer/App';
import { LIBRARY_FILE_TYPES, type LibraryFileType } from '../../src/shared/library';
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
    const { user } = await openLibrary({ digestProcessors: completeProcessors() });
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
          if (failNext) {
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
    expect(await screen.findByRole('button', { name: '会失败（TXT，失败）' })).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: '第二份（TXT，已完成）' })).toBeInTheDocument();
    expect(await screen.findByText(/消化失败：解析失败/)).toBeInTheDocument();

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
});
