// @vitest-environment jsdom
import { StrictMode } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WorkspaceFilePreview } from '../../src/renderer/components/WorkspaceFilePreview';
import { WorkspaceFilesSidebar } from '../../src/renderer/components/WorkspaceFilesSidebar';
import {
  buildSandboxedHtmlDocument,
  WORKSPACE_HTML_SANDBOX_CSP
} from '../../src/renderer/components/workspace-html-sandbox';
import type { Mode } from '../../src/shared/domain';
import {
  WORKSPACE_FILE_MAX_PREVIEW_BYTES,
  workspaceFileTooLargeMessage,
  type WorkspaceFileContent,
  type WorkspaceFileEntry,
  type WorkspaceFileGroup,
  type WorkspaceFileKind,
  type WorkspaceFilesChangedEvent,
  type WorkspaceFilesScopeRequest,
  type WorkspaceFilesSnapshot
} from '../../src/shared/workspace-files';

const encoder = new TextEncoder();
const MODIFIED_AT = '2026-01-01T00:00:00.000Z';

function entry(
  path: string,
  name: string,
  group: WorkspaceFileGroup,
  kind: WorkspaceFileKind,
  overrides: Partial<WorkspaceFileEntry> = {}
): WorkspaceFileEntry {
  return { path, name, group, kind, size: 16, modifiedAt: MODIFIED_AT, ...overrides };
}

function contentOf(
  file: WorkspaceFileEntry,
  body: string | Uint8Array,
  mimeType = 'text/plain'
): WorkspaceFileContent {
  return {
    path: file.path,
    name: file.name,
    kind: file.kind,
    mimeType,
    bytes: typeof body === 'string' ? encoder.encode(body) : body
  };
}

function snapshot(files: WorkspaceFileEntry[], mode: Mode = 'exam', workspaceId = 'ws-1'): WorkspaceFilesSnapshot {
  return { mode, workspaceId, files };
}

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

const dossier = entry('学习档案.md', '学习档案.md', 'dossier', 'markdown');
const htmlFile = entry('产物/错题清单.html', '错题清单.html', 'artifact', 'html');
const textFile = entry('资料库/讲义.txt', '讲义.txt', 'library-source', 'text');
const digestFile = entry('资料库/消化/讲义.md', '讲义-消化.md', 'library-digest', 'markdown');
const indexFile = entry('资料库/索引.json', '索引.json', 'library-index', 'text');

function defaultContent(): Record<string, WorkspaceFileContent> {
  return {
    [dossier.path]: contentOf(dossier, '# 学习档案\n\n当前目标：**高数复习**', 'text/markdown'),
    [htmlFile.path]: contentOf(htmlFile, '<!DOCTYPE html><html><body><h1>错题清单</h1><script>alert(1)</script></body></html>', 'text/html'),
    [textFile.path]: contentOf(textFile, '讲义正文：极限与导数'),
    [digestFile.path]: contentOf(digestFile, '# 讲义消化\n\n核心概念', 'text/markdown'),
    [indexFile.path]: contentOf(indexFile, '{"entries":[]}')
  };
}

function installSidebarWorkbench(
  initial: WorkspaceFilesSnapshot,
  contentByPath: Record<string, WorkspaceFileContent>
) {
  let currentListener: ((event: WorkspaceFilesChangedEvent) => void) | null = null;
  const unsubscribes: Array<ReturnType<typeof vi.fn>> = [];
  const onWorkspaceFilesChanged = vi.fn((listener: (event: WorkspaceFilesChangedEvent) => void) => {
    currentListener = listener;
    const unsubscribe = vi.fn(() => {
      if (currentListener === listener) currentListener = null;
    });
    unsubscribes.push(unsubscribe);
    return unsubscribe;
  });
  const watchWorkspaceFiles = vi.fn(async (_scope: WorkspaceFilesScopeRequest) => initial);
  const unwatchWorkspaceFiles = vi.fn(async (_scope: WorkspaceFilesScopeRequest) => undefined);
  const getWorkspaceFiles = vi.fn(async (_scope: WorkspaceFilesScopeRequest) => initial);
  const readWorkspaceFile = vi.fn(async (request: { mode: Mode; workspaceId: string; path: string }) => {
    const content = contentByPath[request.path];
    if (!content) throw new Error(`未提供测试内容：${request.path}`);
    return content;
  });
  window.workbench = {
    getWorkspaceFiles,
    readWorkspaceFile,
    watchWorkspaceFiles,
    unwatchWorkspaceFiles,
    onWorkspaceFilesChanged
  } as unknown as typeof window.workbench;
  const push = (event: WorkspaceFilesChangedEvent): void => {
    act(() => currentListener?.(event));
  };
  return {
    watchWorkspaceFiles,
    unwatchWorkspaceFiles,
    getWorkspaceFiles,
    readWorkspaceFile,
    onWorkspaceFilesChanged,
    unsubscribes,
    push
  };
}

function renderPreview(file: WorkspaceFileEntry, refreshToken = 0) {
  return render(
    <WorkspaceFilePreview mode="exam" workspaceId="ws-1" entry={file} refreshToken={refreshToken} />
  );
}

function renderSidebar(mode: Mode = 'exam', workspaceId = 'ws-1') {
  return render(<WorkspaceFilesSidebar mode={mode} workspaceId={workspaceId} />);
}

describe('HTML 沙箱文档构造', () => {
  it('CSP 禁止脚本、网络与本地文件访问，仅允许受控内联样式与 data/blob 资源', () => {
    expect(WORKSPACE_HTML_SANDBOX_CSP).toContain("default-src 'none'");
    expect(WORKSPACE_HTML_SANDBOX_CSP).toContain("script-src 'none'");
    expect(WORKSPACE_HTML_SANDBOX_CSP).toContain("connect-src 'none'");
    expect(WORKSPACE_HTML_SANDBOX_CSP).toContain("frame-src 'none'");
    expect(WORKSPACE_HTML_SANDBOX_CSP).toContain("base-uri 'none'");
    expect(WORKSPACE_HTML_SANDBOX_CSP).toContain("form-action 'none'");
    expect(WORKSPACE_HTML_SANDBOX_CSP).toContain("style-src 'unsafe-inline'");
    expect(WORKSPACE_HTML_SANDBOX_CSP).not.toContain('unsafe-eval');
    expect(WORKSPACE_HTML_SANDBOX_CSP).not.toMatch(/script-src[^;]*unsafe-inline/);
    expect(WORKSPACE_HTML_SANDBOX_CSP).not.toMatch(/https?:|file:|\*/);
  });

  it('把 CSP meta 放在 DOCTYPE 之后、所有标签和注释之前，并保留原始内容', () => {
    const source = '<!DOCTYPE html><html><head><title>讲义</title></head><body><p>正文</p></body></html>';
    const doc = buildSandboxedHtmlDocument(source);
    expect(doc.startsWith('<!DOCTYPE html><meta http-equiv="Content-Security-Policy"')).toBe(true);
    expect(doc.indexOf('Content-Security-Policy')).toBeLessThan(doc.indexOf('<head>'));
    expect(doc.indexOf('Content-Security-Policy')).toBeLessThan(doc.indexOf('<title>'));
    expect(doc).toContain('<body><p>正文</p></body>');
    expect(buildSandboxedHtmlDocument(source)).toBe(doc);
  });

  it('没有 head 时在 DOCTYPE 后或最前面放 CSP meta，纯片段也能生效', () => {
    const withHtml = buildSandboxedHtmlDocument('<!DOCTYPE html><html lang="zh"><body><p>片段</p></body></html>');
    expect(withHtml.startsWith('<!DOCTYPE html><meta http-equiv="Content-Security-Policy"')).toBe(true);
    expect(withHtml).toContain('<html lang="zh">');
    expect(withHtml).toContain('<body><p>片段</p></body></html>');
    const doctypeOnly = buildSandboxedHtmlDocument('<!DOCTYPE html><p>只有片段</p>');
    expect(doctypeOnly.startsWith('<!DOCTYPE html><meta http-equiv="Content-Security-Policy"')).toBe(true);
    expect(doctypeOnly.endsWith('<p>只有片段</p>')).toBe(true);
    const fragment = buildSandboxedHtmlDocument('<p>纯片段</p>');
    expect(fragment.startsWith('<meta http-equiv="Content-Security-Policy"')).toBe(true);
    expect(fragment.endsWith('<p>纯片段</p>')).toBe(true);
  });

  it('注释或脚本里的伪造 <head> 不会把 CSP meta 诱入注释/正文', () => {
    const decoy = buildSandboxedHtmlDocument(
      '<!-- <head> --><script>window.parent.postMessage("pwned", "*")</script><html><head></head><body>内容</body></html>'
    );
    expect(decoy.startsWith('<meta http-equiv="Content-Security-Policy"')).toBe(true);
    expect(decoy.indexOf('Content-Security-Policy')).toBeLessThan(decoy.indexOf('<!-- <head> -->'));
    expect(decoy.indexOf('Content-Security-Policy')).toBeLessThan(decoy.indexOf('<script>'));
    expect(decoy).toContain('<!-- <head> --><script>window.parent.postMessage("pwned", "*")</script>');
  });
});

describe('WorkspaceFilePreview 单文件预览', () => {
  let previousCreateObjectURL: PropertyDescriptor | undefined;
  let previousRevokeObjectURL: PropertyDescriptor | undefined;
  let blobUrlSeq = 0;

  beforeEach(() => {
    previousCreateObjectURL = Object.getOwnPropertyDescriptor(URL, 'createObjectURL');
    previousRevokeObjectURL = Object.getOwnPropertyDescriptor(URL, 'revokeObjectURL');
    blobUrlSeq = 0;
    Object.defineProperty(URL, 'createObjectURL', {
      configurable: true,
      writable: true,
      value: vi.fn(() => `blob:workspace-preview-${(blobUrlSeq += 1)}`)
    });
    Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, writable: true, value: vi.fn() });
  });

  afterEach(() => {
    cleanup();
    if (previousCreateObjectURL) Object.defineProperty(URL, 'createObjectURL', previousCreateObjectURL);
    else Reflect.deleteProperty(URL, 'createObjectURL');
    if (previousRevokeObjectURL) Object.defineProperty(URL, 'revokeObjectURL', previousRevokeObjectURL);
    else Reflect.deleteProperty(URL, 'revokeObjectURL');
    Reflect.deleteProperty(window, 'workbench');
  });

  it('HTML 预览使用空 sandbox 与注入 CSP 的 srcDoc，恶意内容保持隔离', async () => {
    const file = entry('产物/讲义.html', '讲义.html', 'artifact', 'html');
    const hostile =
      '<!DOCTYPE html><html><head><title>恶意</title></head><body>' +
      '<script>window.parent.postMessage("pwned", "*")</script>' +
      '<iframe src="file:///C:/Windows/win.ini"></iframe>' +
      '<img src="https://evil.example/pixel.png" onerror="fetch(\\"file:///etc/passwd\\")">' +
      '<p>可见内容</p></body></html>';
    const readWorkspaceFile = vi.fn(async () => contentOf(file, hostile, 'text/html'));
    window.workbench = { readWorkspaceFile } as unknown as typeof window.workbench;

    const { container } = renderPreview(file);
    const frame = (await screen.findByTitle('讲义.html 预览')) as HTMLIFrameElement;
    expect(frame.tagName).toBe('IFRAME');
    expect(frame).toHaveAttribute('sandbox', '');
    expect(frame.getAttribute('sandbox') ?? '').not.toContain('allow-scripts');
    expect(frame.getAttribute('sandbox') ?? '').not.toContain('allow-same-origin');
    expect(frame).not.toHaveAttribute('src');
    expect(frame).not.toHaveAttribute('allow');
    expect(frame).toHaveAttribute('referrerpolicy', 'no-referrer');

    const srcdoc = frame.getAttribute('srcdoc') ?? '';
    expect(srcdoc).toMatch(/^<!DOCTYPE html><meta http-equiv="Content-Security-Policy"/);
    expect(srcdoc.indexOf('Content-Security-Policy')).toBeLessThan(srcdoc.indexOf('<head>'));
    expect(srcdoc.indexOf('Content-Security-Policy')).toBeLessThan(srcdoc.indexOf('<script>'));
    expect(srcdoc).toContain("default-src 'none'");
    expect(srcdoc).toContain('<p>可见内容</p>');
    expect(srcdoc).toContain('file:///C:/Windows/win.ini');
    expect(container.querySelector('script')).toBeNull();
    expect(container.querySelector('img')).toBeNull();
    expect(readWorkspaceFile).toHaveBeenCalledWith({ mode: 'exam', workspaceId: 'ws-1', path: '产物/讲义.html' });
  });

  it('Markdown 预览通过 SafeMarkdown 渲染标题与强调，不注入原始脚本', async () => {
    const file = entry('学习档案.md', '学习档案.md', 'dossier', 'markdown');
    const markdown = '# 学习档案\n\n- 目标：**高数复习**\n\n<script>alert("xss")</script>\n\n<img src=x onerror=alert(1)>';
    window.workbench = {
      readWorkspaceFile: vi.fn(async () => contentOf(file, markdown, 'text/markdown'))
    } as unknown as typeof window.workbench;

    const { container } = renderPreview(file);
    const rendered = await screen.findByLabelText('Markdown 预览：学习档案.md');
    expect(within(rendered).getByRole('heading', { level: 1, name: '学习档案' })).toBeInTheDocument();
    expect(within(rendered).getByText('高数复习').tagName).toBe('STRONG');
    expect(rendered.querySelector('script, img')).toBeNull();
    expect(container.querySelector('script, img')).toBeNull();
    expect(rendered.textContent).toContain('<script>alert("xss")</script>');
  });

  it('图片预览创建 Blob URL 并在卸载时撤销', async () => {
    const file = entry('产物/图示.png', '图示.png', 'artifact', 'image');
    const bytes = new Uint8Array([137, 80, 78, 71]);
    window.workbench = {
      readWorkspaceFile: vi.fn(async () => contentOf(file, bytes, 'image/png'))
    } as unknown as typeof window.workbench;
    const createSpy = URL.createObjectURL as ReturnType<typeof vi.fn>;
    const revokeSpy = URL.revokeObjectURL as ReturnType<typeof vi.fn>;

    const { unmount } = renderPreview(file);
    const image = await screen.findByRole('img', { name: '图片预览：图示.png' });
    await waitFor(() => expect(image).toHaveAttribute('src', 'blob:workspace-preview-1'));
    expect(createSpy).toHaveBeenCalledTimes(1);
    const blob = createSpy.mock.calls[0]?.[0] as Blob;
    expect(blob.type).toBe('image/png');
    expect(blob.size).toBe(4);
    expect(revokeSpy).not.toHaveBeenCalled();
    unmount();
    expect(revokeSpy).toHaveBeenCalledWith('blob:workspace-preview-1');
  });

  it('文本预览按 UTF-8 展示内容；不支持类型与超大文件给出提示且不读取内容', async () => {
    const file = entry('资料库/笔记.txt', '笔记.txt', 'library-source', 'text');
    const readWorkspaceFile = vi.fn(async () => contentOf(file, '第一行\n第二行：极限'));
    window.workbench = { readWorkspaceFile } as unknown as typeof window.workbench;
    renderPreview(file);
    const pre = await screen.findByLabelText('文本预览：笔记.txt');
    expect(pre.tagName).toBe('PRE');
    expect(pre).toHaveTextContent('第二行：极限');
    expect(readWorkspaceFile).toHaveBeenCalledTimes(1);
    cleanup();

    const readSpy = vi.fn();
    window.workbench = { readWorkspaceFile: readSpy } as unknown as typeof window.workbench;
    renderPreview(entry('资料库/幻灯片.pptx', '幻灯片.pptx', 'library-source', 'unsupported'));
    expect(screen.getByText('暂不支持预览此类型文件。')).toBeInTheDocument();
    expect(readSpy).not.toHaveBeenCalled();
    cleanup();

    const oversized = entry('资料库/超大.pdf', '超大.pdf', 'library-source', 'pdf', {
      size: WORKSPACE_FILE_MAX_PREVIEW_BYTES + 1
    });
    renderPreview(oversized);
    expect(screen.getByText(workspaceFileTooLargeMessage(oversized.size))).toBeInTheDocument();
    expect(readSpy).not.toHaveBeenCalled();
  });

  it('读取失败显示错误并可通过重试重新加载', async () => {
    const file = entry('资料库/笔记.txt', '笔记.txt', 'library-source', 'text');
    const readWorkspaceFile = vi
      .fn()
      .mockRejectedValueOnce(new Error('读取失败：权限不足'))
      .mockResolvedValueOnce(contentOf(file, '重试后的内容'));
    window.workbench = { readWorkspaceFile } as unknown as typeof window.workbench;

    renderPreview(file);
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('读取失败：权限不足');
    fireEvent.click(within(alert).getByRole('button', { name: '重试' }));
    expect(await screen.findByText('重试后的内容')).toBeInTheDocument();
    expect(readWorkspaceFile).toHaveBeenCalledTimes(2);
  });
});

describe('WorkspaceFilesSidebar 文件列表与实时刷新', () => {
  afterEach(() => {
    cleanup();
    Reflect.deleteProperty(window, 'workbench');
  });

  it('初始 watch 快照按固定顺序分组，默认预览学习档案并可切换产物预览', async () => {
    const initial = snapshot([dossier, indexFile, textFile, digestFile, htmlFile]);
    const harness = installSidebarWorkbench(initial, defaultContent());
    renderSidebar();

    expect(screen.getByText('工作区文件')).toBeInTheDocument();
    expect(screen.getByText('实时刷新')).toBeInTheDocument();
    const dossierButton = await screen.findByRole('button', { name: '学习档案.md' });
    expect(dossierButton).toHaveAttribute('aria-current', 'true');
    expect(dossierButton).toHaveAttribute('title', '学习档案.md');
    expect(harness.watchWorkspaceFiles).toHaveBeenCalledWith({ mode: 'exam', workspaceId: 'ws-1' });
    expect(harness.onWorkspaceFilesChanged).toHaveBeenCalledTimes(1);
    expect(harness.onWorkspaceFilesChanged.mock.invocationCallOrder[0]).toBeLessThan(
      harness.watchWorkspaceFiles.mock.invocationCallOrder[0] ?? 0
    );
    const groupTitles = screen.getAllByRole('heading', { level: 3 }).map((node) => node.textContent);
    expect(groupTitles).toEqual(['学习档案', '产物文件', '资料库资料', '消化产物', '资料库索引']);

    const rendered = await screen.findByLabelText('Markdown 预览：学习档案.md');
    expect(within(rendered).getByRole('heading', { level: 1, name: '学习档案' })).toBeInTheDocument();
    expect(harness.readWorkspaceFile).toHaveBeenCalledWith({ mode: 'exam', workspaceId: 'ws-1', path: '学习档案.md' });

    fireEvent.click(screen.getByRole('button', { name: '错题清单.html' }));
    await waitFor(() =>
      expect(screen.getByRole('button', { name: '错题清单.html' })).toHaveAttribute('aria-current', 'true')
    );
    expect(screen.getByRole('button', { name: '学习档案.md' })).not.toHaveAttribute('aria-current');
    const frame = await screen.findByTitle('错题清单.html 预览');
    expect(frame).toHaveAttribute('sandbox', '');
    expect(frame.getAttribute('srcdoc')).toContain("default-src 'none'");
    expect(harness.readWorkspaceFile).toHaveBeenLastCalledWith({
      mode: 'exam',
      workspaceId: 'ws-1',
      path: '产物/错题清单.html'
    });
  });

  it('推送事件同步新增/改名/修改/删除并重新加载预览，忽略其他作用域', async () => {
    const note = entry('产物/笔记.txt', '旧笔记.txt', 'artifact', 'text');
    const content = defaultContent();
    content[note.path] = contentOf(note, '旧笔记内容');
    const harness = installSidebarWorkbench(snapshot([dossier, note, indexFile]), content);
    renderSidebar();
    await screen.findByLabelText('Markdown 预览：学习档案.md');
    fireEvent.click(screen.getByRole('button', { name: '旧笔记.txt' }));
    expect(await screen.findByText('旧笔记内容')).toBeInTheDocument();
    const readsAfterSelect = harness.readWorkspaceFile.mock.calls.length;

    const dossierUpdated = { ...dossier, modifiedAt: '2026-01-02T00:00:00.000Z' };
    const noteRenamed = { ...note, name: '新笔记.txt' };
    const added = entry('资料库/新增资料.md', '新增资料.md', 'library-source', 'markdown');
    content[note.path] = contentOf(noteRenamed, '改名后的笔记内容');
    harness.push({
      mode: 'exam',
      workspaceId: 'ws-1',
      snapshot: snapshot([dossierUpdated, noteRenamed, added])
    });

    expect(await screen.findByRole('button', { name: '新笔记.txt' })).toHaveAttribute('aria-current', 'true');
    expect(screen.queryByRole('button', { name: '旧笔记.txt' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '新增资料.md' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '索引.json' })).not.toBeInTheDocument();
    expect(screen.queryByRole('heading', { level: 3, name: '资料库索引' })).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 3, name: '资料库资料' })).toBeInTheDocument();
    expect(await screen.findByText('改名后的笔记内容')).toBeInTheDocument();
    await waitFor(() => expect(harness.readWorkspaceFile.mock.calls.length).toBeGreaterThan(readsAfterSelect));
    expect(harness.readWorkspaceFile).toHaveBeenLastCalledWith({
      mode: 'exam',
      workspaceId: 'ws-1',
      path: '产物/笔记.txt'
    });

    const readsBeforeIgnored = harness.readWorkspaceFile.mock.calls.length;
    const ignored = entry('产物/不应出现.txt', '不应出现.txt', 'artifact', 'text');
    harness.push({ mode: 'exam', workspaceId: 'ws-other', snapshot: snapshot([ignored], 'exam', 'ws-other') });
    harness.push({ mode: 'exploration', workspaceId: 'ws-1', snapshot: snapshot([ignored], 'exploration', 'ws-1') });
    harness.push({ mode: 'exam', workspaceId: 'ws-1', snapshot: snapshot([ignored], 'exploration', 'ws-1') });
    harness.push({ mode: 'exam', workspaceId: 'ws-1', snapshot: snapshot([ignored], 'exam', 'ws-other') });
    expect(screen.queryByRole('button', { name: '不应出现.txt' })).not.toBeInTheDocument();
    expect(harness.readWorkspaceFile.mock.calls.length).toBe(readsBeforeIgnored);

    content[dossier.path] = contentOf(dossierUpdated, '# 学习档案\n\n新的档案内容', 'text/markdown');
    harness.push({
      mode: 'exam',
      workspaceId: 'ws-1',
      snapshot: snapshot([dossierUpdated, added])
    });
    await waitFor(() =>
      expect(screen.getByRole('button', { name: '学习档案.md' })).toHaveAttribute('aria-current', 'true')
    );
    expect(await screen.findByText('新的档案内容')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '新笔记.txt' })).not.toBeInTheDocument();
    expect(harness.readWorkspaceFile).toHaveBeenLastCalledWith({
      mode: 'exam',
      workspaceId: 'ws-1',
      path: '学习档案.md'
    });
  });

  it('作用域切换立即隐藏旧文件并 watch 新作用域，卸载时取消订阅并 unwatch', async () => {
    const ws2Entry = entry('产物/工作区二.txt', '工作区二.txt', 'artifact', 'text');
    const ws1Snapshot = snapshot([dossier, htmlFile], 'exam', 'ws-1');
    const ws2Snapshot = snapshot([ws2Entry], 'exam', 'ws-2');
    const explorationSnapshot = snapshot([ws2Entry], 'exploration', 'ws-2');
    const content = defaultContent();
    content[ws2Entry.path] = contentOf(ws2Entry, '工作区二内容');
    const harness = installSidebarWorkbench(ws1Snapshot, content);
    const ws2Deferred = deferred<WorkspaceFilesSnapshot>();
    harness.watchWorkspaceFiles.mockImplementation((scope: WorkspaceFilesScopeRequest) => {
      if (scope.mode === 'exploration') return Promise.resolve(explorationSnapshot);
      if (scope.workspaceId === 'ws-2') return ws2Deferred.promise;
      return Promise.resolve(ws1Snapshot);
    });

    const { rerender, unmount } = renderSidebar();
    expect(await screen.findByRole('button', { name: '学习档案.md' })).toBeInTheDocument();
    await screen.findByLabelText('Markdown 预览：学习档案.md');
    expect(harness.unsubscribes).toHaveLength(1);

    rerender(<WorkspaceFilesSidebar mode="exam" workspaceId="ws-2" />);
    expect(screen.queryByRole('button', { name: '学习档案.md' })).not.toBeInTheDocument();
    expect(screen.getByText('正在载入工作区文件…')).toBeInTheDocument();
    expect(harness.unwatchWorkspaceFiles).toHaveBeenCalledWith({ mode: 'exam', workspaceId: 'ws-1' });
    expect(harness.unsubscribes[0]).toHaveBeenCalledTimes(1);
    expect(harness.watchWorkspaceFiles).toHaveBeenLastCalledWith({ mode: 'exam', workspaceId: 'ws-2' });
    expect(harness.unsubscribes).toHaveLength(2);

    await act(async () => {
      ws2Deferred.resolve(ws2Snapshot);
      await ws2Deferred.promise;
    });
    expect(await screen.findByRole('button', { name: '工作区二.txt' })).toBeInTheDocument();
    expect(await screen.findByText('工作区二内容')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '学习档案.md' })).not.toBeInTheDocument();
    expect(harness.readWorkspaceFile).toHaveBeenLastCalledWith({
      mode: 'exam',
      workspaceId: 'ws-2',
      path: '产物/工作区二.txt'
    });

    rerender(<WorkspaceFilesSidebar mode="exploration" workspaceId="ws-2" />);
    await waitFor(() =>
      expect(harness.watchWorkspaceFiles).toHaveBeenLastCalledWith({ mode: 'exploration', workspaceId: 'ws-2' })
    );
    expect(harness.unwatchWorkspaceFiles).toHaveBeenCalledWith({ mode: 'exam', workspaceId: 'ws-2' });
    expect(harness.unsubscribes[1]).toHaveBeenCalledTimes(1);
    expect(await screen.findByText('工作区二内容')).toBeInTheDocument();

    unmount();
    expect(harness.unsubscribes[2]).toHaveBeenCalledTimes(1);
    expect(harness.unwatchWorkspaceFiles).toHaveBeenCalledWith({ mode: 'exploration', workspaceId: 'ws-2' });
  });

  it('手动刷新调用 getWorkspaceFiles 更新列表并重载预览，空工作区显示空状态', async () => {
    const harness = installSidebarWorkbench(snapshot([dossier]), defaultContent());
    const added = entry('产物/新产物.md', '新产物.md', 'artifact', 'markdown');
    harness.getWorkspaceFiles.mockResolvedValue(snapshot([dossier, added]));
    renderSidebar();
    await screen.findByLabelText('Markdown 预览：学习档案.md');
    expect(harness.readWorkspaceFile).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: '刷新工作区文件' }));
    expect(await screen.findByRole('button', { name: '新产物.md' })).toBeInTheDocument();
    expect(harness.getWorkspaceFiles).toHaveBeenCalledWith({ mode: 'exam', workspaceId: 'ws-1' });
    await waitFor(() => expect(harness.readWorkspaceFile).toHaveBeenCalledTimes(2));
    expect(screen.getByRole('button', { name: '学习档案.md' })).toHaveAttribute('aria-current', 'true');
    expect(screen.queryByRole('heading', { level: 3, name: '资料库资料' })).not.toBeInTheDocument();

    harness.getWorkspaceFiles.mockResolvedValue(snapshot([]));
    fireEvent.click(screen.getByRole('button', { name: '刷新工作区文件' }));
    expect(await screen.findByText('当前工作区暂无可预览文件')).toBeInTheDocument();
    expect(screen.getByText('选择一个文件查看预览')).toBeInTheDocument();
  });

  it('watch 失败显示错误并可通过重试重新 watch', async () => {
    const initial = snapshot([dossier, htmlFile]);
    const harness = installSidebarWorkbench(initial, defaultContent());
    harness.watchWorkspaceFiles
      .mockRejectedValueOnce(new Error('无法监听：权限不足'))
      .mockResolvedValueOnce(initial);
    renderSidebar();

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('无法监听：权限不足');
    fireEvent.click(within(alert).getByRole('button', { name: '重试' }));
    expect(await screen.findByRole('button', { name: '学习档案.md' })).toBeInTheDocument();
    expect(harness.watchWorkspaceFiles).toHaveBeenCalledTimes(2);
    expect(await screen.findByLabelText('Markdown 预览：学习档案.md')).toBeInTheDocument();
  });

  it('StrictMode 重复执行副作用时忽略已取消的旧 watch 快照', async () => {
    const staleEntry = entry('产物/旧快照.txt', '旧快照.txt', 'artifact', 'text');
    const freshEntry = entry('产物/新快照.txt', '新快照.txt', 'artifact', 'text');
    const freshSnapshot = snapshot([freshEntry]);
    const content = {
      [freshEntry.path]: contentOf(freshEntry, '新快照内容'),
      [staleEntry.path]: contentOf(staleEntry, '旧快照内容')
    };
    const harness = installSidebarWorkbench(freshSnapshot, content);
    const staleDeferred = deferred<WorkspaceFilesSnapshot>();
    let watchCall = 0;
    harness.watchWorkspaceFiles.mockImplementation(() => {
      watchCall += 1;
      return watchCall === 1 ? staleDeferred.promise : Promise.resolve(freshSnapshot);
    });

    render(
      <StrictMode>
        <WorkspaceFilesSidebar mode="exam" workspaceId="ws-1" />
      </StrictMode>
    );
    expect(await screen.findByRole('button', { name: '新快照.txt' })).toBeInTheDocument();
    expect(await screen.findByText('新快照内容')).toBeInTheDocument();
    await act(async () => {
      staleDeferred.resolve(snapshot([staleEntry]));
      await staleDeferred.promise;
    });
    expect(screen.queryByRole('button', { name: '旧快照.txt' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '新快照.txt' })).toBeInTheDocument();
    expect(harness.onWorkspaceFilesChanged).toHaveBeenCalledTimes(2);
    expect(harness.unsubscribes[0]).toHaveBeenCalledTimes(1);
  });
});
