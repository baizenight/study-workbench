import { promises as fs } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { WorkspaceFileService } from '../../src/main/backend/workspace-files';
import { registerWorkspaceFilesIpc } from '../../src/main/backend/workspace-files-ipc';
import { toMarkdownEditorError } from '../../src/main/backend/workspace-markdown';
import { ERRORS } from '../../src/main/backend/workspace-file-paths';
import { IPC_CHANNELS } from '../../src/shared/contract';
import {
  MARKDOWN_EDITOR_MAX_BYTES,
  markdownEditorTooLargeMessage,
  type MarkdownEditorFile
} from '../../src/shared/markdown-editor';
import type {
  WorkspaceFilesChangedEvent,
  WorkspaceFilesScopeRequest
} from '../../src/shared/workspace-files';
import { createFakeIpcMain } from '../helpers/fake-ipc';
import { createTempDir, removeTempDir } from '../helpers/temp-dir';

const EXAM: WorkspaceFilesScopeRequest = { mode: 'exam', workspaceId: 'ws-1' };
const OTHER: WorkspaceFilesScopeRequest = { mode: 'exploration', workspaceId: 'ws-2' };
const delay = (ms: number): Promise<void> => new Promise((resolve) => { setTimeout(resolve, ms); });

const tempDirs: string[] = [];
const services: WorkspaceFileService[] = [];

afterEach(async () => {
  for (const service of services.splice(0).reverse()) await service.dispose().catch(() => undefined);
  for (const dir of tempDirs.splice(0).reverse()) await removeTempDir(dir).catch(() => undefined);
});

async function makeTempDir(): Promise<string> {
  const dir = await createTempDir('markdown-editor-files-');
  tempDirs.push(dir);
  return dir;
}

async function makeWorkspace(): Promise<{ root: string; roots: Map<string, string> }> {
  const root = await makeTempDir();
  const other = await makeTempDir();
  const roots = new Map<string, string>([
    [`${EXAM.mode}:${EXAM.workspaceId}`, root],
    [`${OTHER.mode}:${OTHER.workspaceId}`, other]
  ]);
  await fs.mkdir(path.join(root, 'artifacts'), { recursive: true });
  await fs.writeFile(path.join(root, '学习档案.md'), '# 学习档案\n\n初始内容\n', 'utf8');
  return { root, roots };
}

function makeService(roots: Map<string, string>, debounceMs = 25): WorkspaceFileService {
  const service = new WorkspaceFileService({
    resolveWorkspaceRoot: (scope) => {
      const root = roots.get(`${scope.mode}:${scope.workspaceId}`);
      if (!root) throw new Error('工作区不存在');
      return root;
    },
    debounceMs,
    pollIntervalMs: 80
  });
  services.push(service);
  return service;
}

async function expectRejectsWith(promise: Promise<unknown>, message: string): Promise<void> {
  await expect(promise).rejects.toThrow(message);
}

async function writeDisk(root: string, relativePath: string, content: string): Promise<string> {
  const target = path.join(root, ...relativePath.split('/'));
  await fs.mkdir(path.dirname(target), { recursive: true });
  await fs.writeFile(target, content, 'utf8');
  return target;
}

function eventsRecorder(service: WorkspaceFileService): {
  events: WorkspaceFilesChangedEvent[];
  waitFor: (predicate: (event: WorkspaceFilesChangedEvent) => boolean, fromIndex?: number, timeoutMs?: number) => Promise<WorkspaceFilesChangedEvent>;
} {
  const events: WorkspaceFilesChangedEvent[] = [];
  service.setEventSink((event) => events.push(event));
  return {
    events,
    waitFor: async (predicate, fromIndex = 0, timeoutMs = 4000) => {
      const deadline = Date.now() + timeoutMs;
      for (;;) {
        const found = events.slice(fromIndex).find(predicate);
        if (found) return found;
        if (Date.now() >= deadline) {
          throw new Error(`等待工作区文件事件超时（当前 ${events.length} 条）`);
        }
        await delay(20);
      }
    }
  };
}

describe('Markdown 编辑：读取与路径边界', () => {
  it('读取学习档案.md 与 artifacts 下 Markdown，返回修订号与元数据', async () => {
    const { root, roots } = await makeWorkspace();
    await writeDisk(root, 'artifacts/notes/algebra.md', '# 代数\n\n公式 $a^2+b^2=c^2$\n');
    const service = makeService(roots);

    const dossier = await service.readMarkdownFile({ ...EXAM, path: '学习档案.md' });
    expect(dossier).toMatchObject({
      mode: 'exam',
      workspaceId: 'ws-1',
      path: '学习档案.md',
      name: '学习档案.md',
      content: '# 学习档案\n\n初始内容\n'
    });
    expect(dossier.revision).toMatch(/^[0-9a-f]{64}$/);
    expect(dossier.size).toBe(Buffer.byteLength(dossier.content, 'utf8'));

    const note = await service.readMarkdownFile({ ...EXAM, path: 'artifacts/notes/algebra.md' });
    expect(note.name).toBe('algebra.md');
    expect(note.content).toContain('$a^2+b^2=c^2$');
    expect(note.revision).not.toBe(dossier.revision);
  });

  it('拒绝越界、绝对路径、反斜杠、只读资料库、非 Markdown 与非法文件名', async () => {
    const { roots } = await makeWorkspace();
    const service = makeService(roots);
    const badPaths = [
      '../outside.md',
      'artifacts/../../outside.md',
      '/abs.md',
      'C:/tmp/a.md',
      'C:\\tmp\\a.md',
      'artifacts\\note.md',
      'artifacts/./note.md',
      'artifacts//note.md',
      'artifacts/.hidden.md',
      'artifacts/note.md.tmp',
      'library/digested/e1.md',
      'library/sources/e1/a.md',
      'library/INDEX.md',
      'artifacts/not-markdown.txt',
      'artifacts/no-extension',
      'artifacts/note.html',
      'artifacts/CON.md',
      'artifacts/nul.md',
      'artifacts/bad?.md',
      'artifacts/bad*.md',
      'artifacts/bad|.md',
      'artifacts/name.:md'
    ];
    for (const badPath of badPaths) {
      await expect(
        service.readMarkdownFile({ ...EXAM, path: badPath }),
        badPath
      ).rejects.toThrow();
    }
    await expectRejectsWith(
      service.readMarkdownFile({ ...EXAM, path: 'library/INDEX.md' }),
      '仅支持编辑当前工作区内的学习档案.md 与 artifacts 目录下的 Markdown 文件'
    );
    await expectRejectsWith(
      service.readMarkdownFile({ ...EXAM, path: 'artifacts/note.txt' }),
      '仅支持编辑 Markdown 文件（.md）'
    );
    await expectRejectsWith(
      service.readMarkdownFile({ ...EXAM, path: 'artifacts/CON.md' }),
      '文件名无效，请检查是否包含非法字符或使用系统保留名称'
    );
  });

  it('处理不存在、超出编辑上限与非法 UTF-8 文件的可读错误', async () => {
    const { root, roots } = await makeWorkspace();
    const service = makeService(roots);
    await expectRejectsWith(
      service.readMarkdownFile({ ...EXAM, path: 'artifacts/missing.md' }),
      '文件不存在'
    );

    const large = 'a'.repeat(MARKDOWN_EDITOR_MAX_BYTES + 1);
    await writeDisk(root, 'artifacts/large.md', large);
    await expectRejectsWith(
      service.readMarkdownFile({ ...EXAM, path: 'artifacts/large.md' }),
      markdownEditorTooLargeMessage(Buffer.byteLength(large, 'utf8'))
    );

    await fs.writeFile(path.join(root, 'artifacts', 'invalid-utf8.md'), new Uint8Array([0xff, 0xfe, 0xfd]));
    await expectRejectsWith(
      service.readMarkdownFile({ ...EXAM, path: 'artifacts/invalid-utf8.md' }),
      '无法读取文件'
    );
  });

  it('拒绝经过符号链接/重解析点的 Markdown 路径', async () => {
    const { root, roots } = await makeWorkspace();
    const outside = await makeTempDir();
    await fs.writeFile(path.join(outside, 'leak.md'), '# outside', 'utf8');
    await fs.symlink(outside, path.join(root, 'artifacts', 'linked'), process.platform === 'win32' ? 'junction' : 'dir');
    const service = makeService(roots);
    await expectRejectsWith(
      service.readMarkdownFile({ ...EXAM, path: 'artifacts/linked/leak.md' }),
      '工作区文件路径不能经过符号链接或重解析点'
    );
    await expectRejectsWith(
      service.createMarkdownFile({ ...EXAM, path: 'artifacts/linked/new.md', content: '# 新' }),
      '工作区文件路径不能经过符号链接或重解析点'
    );
    const disk = await fs.readFile(path.join(outside, 'leak.md'), 'utf8');
    expect(disk).toBe('# outside');
  });
});

describe('Markdown 编辑：新建与保存', () => {
  it('新建嵌套 artifacts Markdown，互斥拒绝覆盖已有文件且不留下临时文件', async () => {
    const { root, roots } = await makeWorkspace();
    const service = makeService(roots);

    const created = await service.createMarkdownFile({
      ...EXAM,
      path: 'artifacts/notes/unit1.md',
      content: '# 第一单元\n\n- 要点一\n'
    });
    expect(created).toMatchObject({
      path: 'artifacts/notes/unit1.md',
      name: 'unit1.md',
      content: '# 第一单元\n\n- 要点一\n'
    });
    expect(created.revision).toMatch(/^[0-9a-f]{64}$/);
    expect(await fs.readFile(path.join(root, 'artifacts', 'notes', 'unit1.md'), 'utf8')).toBe(
      '# 第一单元\n\n- 要点一\n'
    );
    const listing = await fs.readdir(path.join(root, 'artifacts', 'notes'));
    expect(listing).toEqual(['unit1.md']);

    await expectRejectsWith(
      service.createMarkdownFile({ ...EXAM, path: 'artifacts/notes/unit1.md', content: '# 覆盖' }),
      '目标文件已存在，请更换文件名或直接打开编辑'
    );
    expect(await fs.readFile(path.join(root, 'artifacts', 'notes', 'unit1.md'), 'utf8')).toBe(
      '# 第一单元\n\n- 要点一\n'
    );

    await expectRejectsWith(
      service.createMarkdownFile({ ...EXAM, path: '学习档案.md', content: '# 覆盖' }),
      '目标文件已存在，请更换文件名或直接打开编辑'
    );

    await expectRejectsWith(
      service.createMarkdownFile({ ...EXAM, path: 'artifacts/escaped/../../evil.md', content: '# x' }),
      '文件路径无效'
    );
    const outside = path.dirname(root);
    expect(await fs.readdir(outside)).not.toContain('evil.md');
  });

  it('保存校验修订号、原子写入并更新修订号与磁盘内容', async () => {
    const { root, roots } = await makeWorkspace();
    const service = makeService(roots);
    const before = await service.readMarkdownFile({ ...EXAM, path: 'artifacts/note.md' }).catch(() => null);
    expect(before).toBeNull();

    const created = await service.createMarkdownFile({
      ...EXAM,
      path: 'artifacts/note.md',
      content: '# 笔记\n\n旧内容\n'
    });
    const saved = await service.saveMarkdownFile({
      ...EXAM,
      path: 'artifacts/note.md',
      content: '# 笔记\n\n新内容\n\n$$\na^2+b^2=c^2\n$$\n',
      expectedRevision: created.revision
    });
    expect(saved.revision).not.toBe(created.revision);
    expect(saved.content).toContain('新内容');
    expect(await fs.readFile(path.join(root, 'artifacts', 'note.md'), 'utf8')).toBe(saved.content);
    expect(await fs.readdir(path.join(root, 'artifacts'))).toEqual(['note.md']);
    expect((await service.readMarkdownFile({ ...EXAM, path: 'artifacts/note.md' })).revision).toBe(
      saved.revision
    );
  });

  it('磁盘内容被外部修改后保存返回冲突错误且不覆盖外部内容', async () => {
    const { root, roots } = await makeWorkspace();
    const service = makeService(roots);
    const created = await service.createMarkdownFile({
      ...EXAM,
      path: 'artifacts/conflict.md',
      content: '# 初始\n'
    });
    await writeDisk(root, 'artifacts/conflict.md', '# 外部修改\n');

    await expectRejectsWith(
      service.saveMarkdownFile({
        ...EXAM,
        path: 'artifacts/conflict.md',
        content: '# 编辑器覆盖\n',
        expectedRevision: created.revision
      }),
      '文件已在磁盘上被修改，请重新载入后再保存'
    );
    expect(await fs.readFile(path.join(root, 'artifacts', 'conflict.md'), 'utf8')).toBe(
      '# 外部修改\n'
    );
  });

  it('保存拒绝缺失文件、超出上限内容、非法修订号与越界路径', async () => {
    const { roots } = await makeWorkspace();
    const service = makeService(roots);
    await expectRejectsWith(
      service.saveMarkdownFile({
        ...EXAM,
        path: 'artifacts/missing.md',
        content: '# x',
        expectedRevision: 'a'.repeat(64)
      }),
      '文件不存在'
    );

    const created = await service.createMarkdownFile({
      ...EXAM,
      path: 'artifacts/note.md',
      content: '# ok\n'
    });
    const tooLarge = 'x'.repeat(MARKDOWN_EDITOR_MAX_BYTES + 5);
    await expectRejectsWith(
      service.saveMarkdownFile({
        ...EXAM,
        path: 'artifacts/note.md',
        content: tooLarge,
        expectedRevision: created.revision
      }),
      markdownEditorTooLargeMessage(Buffer.byteLength(tooLarge, 'utf8'))
    );
    await expectRejectsWith(
      service.createMarkdownFile({ ...EXAM, path: 'artifacts/new.md', content: tooLarge }),
      markdownEditorTooLargeMessage(Buffer.byteLength(tooLarge, 'utf8'))
    );
    await expectRejectsWith(
      service.saveMarkdownFile({
        ...EXAM,
        path: 'artifacts/note.md',
        content: '# x',
        expectedRevision: ''
      }),
      '参数无效'
    );
    await expectRejectsWith(
      service.saveMarkdownFile({
        ...EXAM,
        path: '../escape.md',
        content: '# x',
        expectedRevision: created.revision
      }),
      '文件路径无效'
    );
    await expect(
      service.saveMarkdownFile({ ...EXAM, path: 'artifacts/note.md', content: 123 })
    ).rejects.toThrow('参数无效');
  });

  it('写入后主动触发当前监听作用域的刷新事件，且不向其它作用域发送', async () => {
    const { roots } = await makeWorkspace();
    const service = makeService(roots, 20);
    const recorder = eventsRecorder(service);

    await service.watch(EXAM);
    await delay(60);
    const mark = recorder.events.length;

    const created = await service.createMarkdownFile({
      ...EXAM,
      path: 'artifacts/live.md',
      content: '# Live\n\nv1\n'
    });
    const createdEvent = await recorder.waitFor(
      (event) => event.workspaceId === EXAM.workspaceId && event.snapshot.files.some((file) => file.path === 'artifacts/live.md'),
      mark
    );
    expect(createdEvent.mode).toBe('exam');

    const saveMark = recorder.events.length;
    const saved = await service.saveMarkdownFile({
      ...EXAM,
      path: 'artifacts/live.md',
      content: '# Live\n\nv2 更长的内容\n',
      expectedRevision: created.revision
    });
    const savedEvent = await recorder.waitFor(
      (event) =>
        event.snapshot.files.some(
          (file) => file.path === 'artifacts/live.md' && file.size === Buffer.byteLength(saved.content, 'utf8')
        ),
      saveMark
    );
    expect(savedEvent.workspaceId).toBe(EXAM.workspaceId);
    expect(recorder.events.some((event) => event.workspaceId === OTHER.workspaceId)).toBe(false);
  });
});

describe('Markdown 编辑：CRLF 归一化与错误映射', () => {
  it('读取 CRLF 文件归一化为 LF 且修订号对应磁盘原始字节，保存后写回 LF', async () => {
    const { root, roots } = await makeWorkspace();
    await writeDisk(root, 'artifacts/crlf.md', '# 标题\r\n\r\n正文\r\n');
    const service = makeService(roots);

    const doc = await service.readMarkdownFile({ ...EXAM, path: 'artifacts/crlf.md' });
    expect(doc.content).toBe('# 标题\n\n正文\n');
    expect(doc.content).not.toContain('\r');

    const saved = await service.saveMarkdownFile({
      ...EXAM,
      path: 'artifacts/crlf.md',
      content: '# 新标题\r\n\r\n新正文\r\n',
      expectedRevision: doc.revision
    });
    expect(saved.content).toBe('# 新标题\n\n新正文\n');
    expect(await fs.readFile(path.join(root, 'artifacts', 'crlf.md'), 'utf8')).toBe(
      '# 新标题\n\n新正文\n'
    );
  });

  it('toMarkdownEditorError 将底层权限/写满/缺失错误映射为固定可读中文且不泄漏原始信息', () => {
    const withCode = (code: string): NodeJS.ErrnoException =>
      Object.assign(new Error(`raw ${code} C:\\secret\\path`), { code });
    expect(toMarkdownEditorError(withCode('EACCES'), '兜底').message).toBe(ERRORS.permissionDenied);
    expect(toMarkdownEditorError(withCode('EPERM'), '兜底').message).toBe(ERRORS.permissionDenied);
    expect(toMarkdownEditorError(withCode('EROFS'), '兜底').message).toBe(ERRORS.permissionDenied);
    expect(toMarkdownEditorError(withCode('ENOSPC'), '兜底').message).toBe(ERRORS.writeFailed);
    expect(toMarkdownEditorError(withCode('EIO'), '兜底').message).toBe(ERRORS.writeFailed);
    expect(toMarkdownEditorError(withCode('ENOENT'), '兜底').message).toBe(ERRORS.missingFile);
    expect(toMarkdownEditorError(new Error('raw /secret/path'), '无法保存工作区文件').message).toBe(
      '无法保存工作区文件'
    );
    expect(toMarkdownEditorError(new Error(ERRORS.editConflict), '兜底').message).toBe(
      ERRORS.editConflict
    );
  });
});

describe('Markdown 编辑 IPC', () => {
  it('通过固定通道读写 Markdown，并拒绝不受信任来源', async () => {
    const { roots } = await makeWorkspace();
    const service = makeService(roots);
    const fake = createFakeIpcMain();
    const trusted = { senderFrame: { url: 'app://test' } };
    registerWorkspaceFilesIpc(fake.ipcMain, service, {
      isTrustedSender: (event) => event === trusted
    });

    expect(fake.channels).toEqual(
      expect.arrayContaining([
        IPC_CHANNELS.readMarkdownFile,
        IPC_CHANNELS.createMarkdownFile,
        IPC_CHANNELS.saveMarkdownFile
      ])
    );

    const created = (await fake.invoke(
      IPC_CHANNELS.createMarkdownFile,
      { ...EXAM, path: 'artifacts/ipc.md', content: '# IPC\n' },
      trusted
    )) as MarkdownEditorFile;
    expect(created.path).toBe('artifacts/ipc.md');

    const read = (await fake.invoke(
      IPC_CHANNELS.readMarkdownFile,
      { ...EXAM, path: 'artifacts/ipc.md' },
      trusted
    )) as MarkdownEditorFile;
    expect(read.content).toBe('# IPC\n');
    expect(read.revision).toBe(created.revision);

    const saved = (await fake.invoke(
      IPC_CHANNELS.saveMarkdownFile,
      {
        ...EXAM,
        path: 'artifacts/ipc.md',
        content: '# IPC 更新\n',
        expectedRevision: created.revision
      },
      trusted
    )) as MarkdownEditorFile;
    expect(saved.content).toBe('# IPC 更新\n');

    await expect(
      fake.invoke(
        IPC_CHANNELS.readMarkdownFile,
        { ...EXAM, path: 'artifacts/ipc.md' },
        { senderFrame: { url: 'https://evil.example' } }
      )
    ).rejects.toThrow('拒绝来自不受信任来源的请求');
    await expect(
      fake.invoke(
        IPC_CHANNELS.saveMarkdownFile,
        { ...EXAM, path: '../outside.md', content: '# x', expectedRevision: created.revision },
        { senderFrame: { url: 'https://evil.example' } }
      )
    ).rejects.toThrow('拒绝来自不受信任来源的请求');
  });
});
