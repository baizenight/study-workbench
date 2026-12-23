import { promises as fs } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  registerArtifactIpc,
  type ArtifactIpcService,
  type ExportDialog,
  type HostShell
} from '../../src/main/backend/artifact-ipc';
import { ArtifactService } from '../../src/main/backend/artifact-service';
import type {
  ArtifactContent,
  ArtifactSnapshot,
  SaveArtifactResult
} from '../../src/shared/artifacts';
import type { ChatScope } from '../../src/shared/chat';
import { IPC_CHANNELS } from '../../src/shared/contract';
import { createFakeIpcMain } from '../helpers/fake-ipc';
import { createTempDir, removeTempDir } from '../helpers/temp-dir';

const SCOPE: ChatScope = { mode: 'exam', workspaceId: 'ws-1' };

const ARTIFACT_CHANNELS = [
  IPC_CHANNELS.listArtifacts,
  IPC_CHANNELS.saveArtifact,
  IPC_CHANNELS.readArtifact,
  IPC_CHANNELS.openArtifact,
  IPC_CHANNELS.exportArtifact
] as const;

const SNAPSHOT: ArtifactSnapshot = { artifacts: [] };
const SAVED: SaveArtifactResult = {
  artifact: {
    fileName: '笔记.md',
    title: '笔记',
    kind: 'markdown',
    sizeBytes: 4,
    updatedAt: '2026-01-01T00:00:00.000Z'
  },
  snapshot: {
    artifacts: [
      {
        fileName: '笔记.md',
        title: '笔记',
        kind: 'markdown',
        sizeBytes: 4,
        updatedAt: '2026-01-01T00:00:00.000Z'
      }
    ]
  }
};
const CONTENT: ArtifactContent = {
  artifact: SAVED.artifact,
  content: '# 笔记'
};

interface Fakes {
  service: ArtifactIpcService;
  mocks: {
    list: ReturnType<typeof vi.fn>;
    save: ReturnType<typeof vi.fn>;
    read: ReturnType<typeof vi.fn>;
    resolveExistingPath: ReturnType<typeof vi.fn>;
    exportTo: ReturnType<typeof vi.fn>;
  };
  shell: HostShell & { openPath: ReturnType<typeof vi.fn> };
  dialog: ExportDialog & { chooseExportPath: ReturnType<typeof vi.fn> };
}

function createFakes(): Fakes {
  const mocks = {
    list: vi.fn(async () => SNAPSHOT),
    save: vi.fn(async () => SAVED),
    read: vi.fn(async () => CONTENT),
    resolveExistingPath: vi.fn(async () => 'C:\\data\\workspaces\\exam\\ws-1\\artifacts\\笔记.md'),
    exportTo: vi.fn(async () => undefined)
  };
  const shell = {
    openPath: vi.fn(async () => '')
  };
  const dialog = {
    chooseExportPath: vi.fn(async () => null)
  };
  return {
    service: {
      list: mocks.list,
      save: mocks.save,
      read: mocks.read,
      resolveExistingPath: mocks.resolveExistingPath,
      exportTo: mocks.exportTo
    },
    mocks,
    shell,
    dialog
  };
}

function setup(trusted = true): {
  fakes: Fakes;
  fakeIpc: ReturnType<typeof createFakeIpcMain>;
} {
  const fakes = createFakes();
  const fakeIpc = createFakeIpcMain();
  registerArtifactIpc(fakeIpc.ipcMain, fakes.service, {
    isTrustedSender: () => trusted,
    shell: fakes.shell,
    exportDialog: fakes.dialog
  });
  return { fakes, fakeIpc };
}

describe('产物 IPC 注册与信任边界', () => {
  it('只注册 5 个产物通道', () => {
    const { fakeIpc } = setup();
    expect(fakeIpc.channels).toHaveLength(ARTIFACT_CHANNELS.length);
    expect([...fakeIpc.channels].sort()).toEqual([...ARTIFACT_CHANNELS].sort());
    expect(new Set(fakeIpc.channels)).toEqual(new Set(ARTIFACT_CHANNELS));
  });

  it('不受信任来源调用任何产物通道都被拒绝，不进入服务与系统对话框', async () => {
    const { fakes, fakeIpc } = setup(false);
    const payloads = [
      { ...SCOPE },
      { ...SCOPE, fileName: '笔记.md' },
      { ...SCOPE, title: '笔记', kind: 'markdown', content: '# 笔记' }
    ];
    for (const channel of ARTIFACT_CHANNELS) {
      for (const payload of payloads) {
        await expect(fakeIpc.invoke(channel, payload)).rejects.toThrow(
          '拒绝来自不受信任来源的请求'
        );
      }
    }
    expect(fakes.mocks.list).not.toHaveBeenCalled();
    expect(fakes.mocks.save).not.toHaveBeenCalled();
    expect(fakes.mocks.read).not.toHaveBeenCalled();
    expect(fakes.mocks.resolveExistingPath).not.toHaveBeenCalled();
    expect(fakes.mocks.exportTo).not.toHaveBeenCalled();
    expect(fakes.shell.openPath).not.toHaveBeenCalled();
    expect(fakes.dialog.chooseExportPath).not.toHaveBeenCalled();
  });

  it('信任守卫先于参数校验执行，并收到原始事件对象', async () => {
    const fakes = createFakes();
    const fakeIpc = createFakeIpcMain();
    const seen: unknown[] = [];
    const trustedEvent = { senderFrame: { url: 'file:///app/index.html', parent: null } };
    const untrustedEvent = { senderFrame: { url: 'https://evil.example', parent: null } };
    registerArtifactIpc(fakeIpc.ipcMain, fakes.service, {
      isTrustedSender: (event) => {
        seen.push(event);
        return event === trustedEvent;
      },
      shell: fakes.shell,
      exportDialog: fakes.dialog
    });

    await expect(
      fakeIpc.invoke(IPC_CHANNELS.listArtifacts, null, untrustedEvent)
    ).rejects.toThrow('拒绝来自不受信任来源的请求');
    const snapshot = await fakeIpc.invoke(IPC_CHANNELS.listArtifacts, SCOPE, trustedEvent);
    expect(snapshot).toEqual(SNAPSHOT);
    expect(seen).toEqual([untrustedEvent, trustedEvent]);
  });

  it('list/save/read 将渲染层 payload 转换为 scope 并委托给服务', async () => {
    const { fakes, fakeIpc } = setup();

    const snapshot = await fakeIpc.invoke(IPC_CHANNELS.listArtifacts, {
      mode: 'exploration',
      workspaceId: 'ws-9',
      extraIgnored: true
    });
    expect(snapshot).toEqual(SNAPSHOT);
    expect(fakes.mocks.list).toHaveBeenCalledWith({ mode: 'exploration', workspaceId: 'ws-9' });

    const saved = await fakeIpc.invoke(IPC_CHANNELS.saveArtifact, {
      mode: 'exam',
      workspaceId: 'ws-1',
      title: '笔记',
      kind: 'markdown',
      content: '# 笔记'
    });
    expect(saved).toEqual(SAVED);
    expect(fakes.mocks.save).toHaveBeenCalledWith(SCOPE, {
      title: '笔记',
      kind: 'markdown',
      content: '# 笔记'
    });

    const content = await fakeIpc.invoke(IPC_CHANNELS.readArtifact, {
      mode: 'exam',
      workspaceId: 'ws-1',
      fileName: '笔记.md'
    });
    expect(content).toEqual(CONTENT);
    expect(fakes.mocks.read).toHaveBeenCalledWith(SCOPE, '笔记.md');
    expect(fakes.mocks.resolveExistingPath).not.toHaveBeenCalled();
  });

  it('openArtifact 用后端解析的绝对路径调用 shell.openPath；失败时抛出带原因的错误', async () => {
    const { fakes, fakeIpc } = setup();
    const resolved = 'C:\\data\\workspaces\\exam\\ws-1\\artifacts\\笔记.md';
    fakes.mocks.resolveExistingPath.mockResolvedValue(resolved);
    fakes.shell.openPath.mockResolvedValue('');

    const result = await fakeIpc.invoke(IPC_CHANNELS.openArtifact, {
      ...SCOPE,
      fileName: '笔记.md'
    });
    expect(result).toBeUndefined();
    expect(fakes.mocks.resolveExistingPath).toHaveBeenCalledWith(SCOPE, '笔记.md');
    expect(fakes.shell.openPath).toHaveBeenCalledWith(resolved);

    fakes.mocks.resolveExistingPath.mockClear();
    fakes.shell.openPath.mockClear();
    fakes.mocks.resolveExistingPath.mockRejectedValue(new Error('产物文件不存在'));
    await expect(
      fakeIpc.invoke(IPC_CHANNELS.openArtifact, { ...SCOPE, fileName: '不存在.md' })
    ).rejects.toThrow('产物文件不存在');
    expect(fakes.shell.openPath).not.toHaveBeenCalled();

    fakes.mocks.resolveExistingPath.mockResolvedValue(resolved);
    fakes.shell.openPath.mockResolvedValue('没有可用的默认应用');
    await expect(
      fakeIpc.invoke(IPC_CHANNELS.openArtifact, { ...SCOPE, fileName: '笔记.md' })
    ).rejects.toThrow('无法打开产物文件：没有可用的默认应用');
  });

  it('exportArtifact 校验产物存在，把安全文件名交给保存对话框；取消返回 exported:false', async () => {
    const { fakes, fakeIpc } = setup();
    fakes.dialog.chooseExportPath.mockResolvedValue(null);

    const result = await fakeIpc.invoke(IPC_CHANNELS.exportArtifact, {
      ...SCOPE,
      fileName: '笔记.md'
    });
    expect(result).toEqual({ exported: false });
    expect(fakes.mocks.resolveExistingPath).toHaveBeenCalledWith(SCOPE, '笔记.md');
    expect(fakes.dialog.chooseExportPath).toHaveBeenCalledWith('笔记.md');
    expect(fakes.mocks.exportTo).not.toHaveBeenCalled();
    expect(fakes.shell.openPath).not.toHaveBeenCalled();

    // 产物不存在时不应弹出保存对话框
    fakes.dialog.chooseExportPath.mockClear();
    fakes.mocks.resolveExistingPath.mockRejectedValueOnce(new Error('产物文件不存在'));
    await expect(
      fakeIpc.invoke(IPC_CHANNELS.exportArtifact, { ...SCOPE, fileName: '不存在.md' })
    ).rejects.toThrow('产物文件不存在');
    expect(fakes.dialog.chooseExportPath).not.toHaveBeenCalled();
    expect(fakes.mocks.exportTo).not.toHaveBeenCalled();
  });

  it('exportArtifact 用户选定目标后调用 exportTo 并返回 exported:true', async () => {
    const { fakes, fakeIpc } = setup();
    const destination = path.join('D:\\导出目录', '笔记.md');
    fakes.dialog.chooseExportPath.mockResolvedValue(destination);

    const result = await fakeIpc.invoke(IPC_CHANNELS.exportArtifact, {
      ...SCOPE,
      fileName: '笔记.md'
    });
    expect(result).toEqual({ exported: true });
    expect(fakes.mocks.resolveExistingPath).toHaveBeenCalledWith(SCOPE, '笔记.md');
    expect(fakes.dialog.chooseExportPath).toHaveBeenCalledWith('笔记.md');
    expect(fakes.mocks.exportTo).toHaveBeenCalledWith(SCOPE, '笔记.md', destination);

    fakes.dialog.chooseExportPath.mockResolvedValue(destination);
    fakes.mocks.exportTo.mockRejectedValueOnce(new Error('导出产物文件失败'));
    await expect(
      fakeIpc.invoke(IPC_CHANNELS.exportArtifact, { ...SCOPE, fileName: '笔记.md' })
    ).rejects.toThrow('导出产物文件失败');
  });

  it('拒绝非法 payload，且不进入服务', async () => {
    const { fakes, fakeIpc } = setup();
    const invalidPayloads: unknown[] = [
      undefined,
      null,
      'scope',
      42,
      [],
      {},
      { mode: 'exam' },
      { workspaceId: 'ws-1' },
      { mode: 'bad', workspaceId: 'ws-1' },
      { mode: 1, workspaceId: 'ws-1' },
      { mode: 'exam', workspaceId: 123 },
      { mode: 'exam', workspaceId: '   ' }
    ];
    for (const channel of [
      IPC_CHANNELS.listArtifacts,
      IPC_CHANNELS.readArtifact,
      IPC_CHANNELS.openArtifact,
      IPC_CHANNELS.exportArtifact
    ]) {
      for (const payload of invalidPayloads) {
        await expect(fakeIpc.invoke(channel, payload)).rejects.toThrow(/参数无效|工作区/);
      }
    }
    for (const channel of [
      IPC_CHANNELS.readArtifact,
      IPC_CHANNELS.openArtifact,
      IPC_CHANNELS.exportArtifact
    ]) {
      await expect(
        fakeIpc.invoke(channel, { ...SCOPE, fileName: 123 })
      ).rejects.toThrow('参数无效');
      await expect(
        fakeIpc.invoke(channel, { ...SCOPE, fileName: '' })
      ).rejects.toThrow('参数无效');
      await expect(
        fakeIpc.invoke(channel, { ...SCOPE, fileName: null })
      ).rejects.toThrow('参数无效');
    }

    for (const payload of invalidPayloads) {
      await expect(fakeIpc.invoke(IPC_CHANNELS.saveArtifact, payload)).rejects.toThrow(
        /参数无效|工作区/
      );
    }
    const validSave = { ...SCOPE, title: '标题', kind: 'markdown', content: '内容' };
    const badSaves: unknown[] = [
      { ...validSave, title: 123 },
      { ...validSave, title: null },
      { ...validSave, kind: 'html' },
      { ...validSave, kind: undefined },
      { ...validSave, content: 123 },
      { ...validSave, content: null },
      { ...validSave, content: undefined }
    ];
    for (const payload of badSaves) {
      await expect(fakeIpc.invoke(IPC_CHANNELS.saveArtifact, payload)).rejects.toThrow(
        /参数无效|产物类型无效/
      );
    }

    expect(fakes.mocks.list).not.toHaveBeenCalled();
    expect(fakes.mocks.save).not.toHaveBeenCalled();
    expect(fakes.mocks.read).not.toHaveBeenCalled();
    expect(fakes.mocks.resolveExistingPath).not.toHaveBeenCalled();
    expect(fakes.mocks.exportTo).not.toHaveBeenCalled();
    expect(fakes.shell.openPath).not.toHaveBeenCalled();
    expect(fakes.dialog.chooseExportPath).not.toHaveBeenCalled();
  });

  it('服务与对话框抛出的错误经 IPC 以 rejected promise 传播', async () => {
    const { fakes, fakeIpc } = setup();
    fakes.mocks.list.mockRejectedValueOnce(new Error('工作区不存在或已被删除'));
    await expect(fakeIpc.invoke(IPC_CHANNELS.listArtifacts, SCOPE)).rejects.toThrow(
      '工作区不存在或已被删除'
    );

    fakes.mocks.save.mockRejectedValueOnce(new Error('产物文件内容过大'));
    await expect(
      fakeIpc.invoke(IPC_CHANNELS.saveArtifact, {
        ...SCOPE,
        title: '过大',
        kind: 'markdown',
        content: 'x'
      })
    ).rejects.toThrow('产物文件内容过大');

    fakes.mocks.read.mockRejectedValueOnce(new Error('产物文件名不合法'));
    await expect(
      fakeIpc.invoke(IPC_CHANNELS.readArtifact, { ...SCOPE, fileName: '../x.md' })
    ).rejects.toThrow('产物文件名不合法');

    fakes.dialog.chooseExportPath.mockRejectedValueOnce(new Error('对话框不可用'));
    await expect(
      fakeIpc.invoke(IPC_CHANNELS.exportArtifact, { ...SCOPE, fileName: '笔记.md' })
    ).rejects.toThrow('对话框不可用');
  });
});

describe('产物 IPC 与真实 ArtifactService 集成', () => {
  const cleanups: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      await cleanups.pop()!().catch(() => undefined);
    }
  });

  it('经 IPC 完成保存、列表、读取、打开与导出到选定文件', async () => {
    const dataRoot = await createTempDir('artifact-ipc-test-');
    cleanups.push(() => removeTempDir(dataRoot));
    await fs.mkdir(path.join(dataRoot, 'workspaces', 'exam', 'ws-1'), { recursive: true });
    const destinationDir = await createTempDir('artifact-ipc-out-');
    cleanups.push(() => removeTempDir(destinationDir));

    const service = new ArtifactService({
      dataRoot,
      resolveWorkspace: async (mode, workspaceId) =>
        mode === 'exam' && workspaceId === 'ws-1'
    });
    const fakeIpc = createFakeIpcMain();
    const opened: string[] = [];
    const dialogCalls: string[] = [];
    let chosenDestination: string | null = path.join(destinationDir, '导出.md');
    registerArtifactIpc(fakeIpc.ipcMain, service, {
      isTrustedSender: () => true,
      shell: {
        openPath: async (filePath) => {
          opened.push(filePath);
          return '';
        }
      },
      exportDialog: {
        chooseExportPath: async (defaultFileName) => {
          dialogCalls.push(defaultFileName);
          return chosenDestination;
        }
      }
    });

    const saved = (await fakeIpc.invoke(IPC_CHANNELS.saveArtifact, {
      mode: 'exam',
      workspaceId: 'ws-1',
      title: 'IPC 笔记',
      kind: 'markdown',
      content: '# 来自 IPC\n'
    })) as SaveArtifactResult;
    expect(saved.artifact.fileName).toBe('IPC-笔记.md');

    const snapshot = (await fakeIpc.invoke(
      IPC_CHANNELS.listArtifacts,
      SCOPE
    )) as ArtifactSnapshot;
    expect(snapshot.artifacts.map((a) => a.fileName)).toEqual(['IPC-笔记.md']);

    const content = (await fakeIpc.invoke(IPC_CHANNELS.readArtifact, {
      ...SCOPE,
      fileName: 'IPC-笔记.md'
    })) as ArtifactContent;
    expect(content.content).toBe('# 来自 IPC\n');

    await fakeIpc.invoke(IPC_CHANNELS.openArtifact, { ...SCOPE, fileName: 'IPC-笔记.md' });
    expect(opened).toHaveLength(1);
    expect(path.isAbsolute(opened[0]!)).toBe(true);
    expect(opened[0]!.endsWith(path.join('artifacts', 'IPC-笔记.md'))).toBe(true);

    const exported = await fakeIpc.invoke(IPC_CHANNELS.exportArtifact, {
      ...SCOPE,
      fileName: 'IPC-笔记.md'
    });
    expect(exported).toEqual({ exported: true });
    expect(dialogCalls).toEqual(['IPC-笔记.md']);
    expect(await fs.readFile(path.join(destinationDir, '导出.md'), 'utf8')).toBe(
      '# 来自 IPC\n'
    );

    chosenDestination = null;
    const canceled = await fakeIpc.invoke(IPC_CHANNELS.exportArtifact, {
      ...SCOPE,
      fileName: 'IPC-笔记.md'
    });
    expect(canceled).toEqual({ exported: false });

    await expect(
      fakeIpc.invoke(IPC_CHANNELS.readArtifact, { ...SCOPE, fileName: '../secret.md' })
    ).rejects.toThrow('产物文件名不合法');
    await expect(
      fakeIpc.invoke(IPC_CHANNELS.listArtifacts, { mode: 'exam', workspaceId: 'ws-missing' })
    ).rejects.toThrow('工作区不存在或已被删除');
  });
});
