import { promises as fs } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openWorkbenchStore, type WorkbenchStore } from '../../src/main/backend/workbench-store';
import { createTempDir, pathExists, removeTempDir } from '../helpers/temp-dir';

function sequentialIds(prefix = 'ws'): () => string {
  let counter = 0;
  return () => `${prefix}-${(counter += 1)}`;
}

describe('工作台数据存储', () => {
  let dataRoot: string;

  beforeEach(async () => {
    dataRoot = await createTempDir();
  });

  afterEach(async () => {
    await removeTempDir(dataRoot);
  });

  it('首次启动时自动创建默认备考工作区，并建立约定的工作区目录布局', async () => {
    const store = await openWorkbenchStore({ dataRoot });
    const snapshot = await store.getSnapshot();

    expect(snapshot.settings.theme).toBe('dark');
    expect(snapshot.settings.activeMode).toBe('exam');

    const examWorkspaces = snapshot.workspaces.filter((workspace) => workspace.mode === 'exam');
    expect(examWorkspaces).toHaveLength(1);
    expect(examWorkspaces[0]?.name).toBe('默认工作区');
    expect(snapshot.settings.selectedWorkspaceByMode.exam).toBe(examWorkspaces[0]?.id);
    expect(snapshot.workspaces.filter((workspace) => workspace.mode === 'exploration')).toHaveLength(0);

    const workspaceId = examWorkspaces[0]!.id;
    const workspaceDir = path.join(dataRoot, 'workspaces', 'exam', workspaceId);

    const meta = JSON.parse(await fs.readFile(path.join(workspaceDir, 'workspace.json'), 'utf8'));
    expect(meta).toMatchObject({ id: workspaceId, name: '默认工作区', mode: 'exam' });

    await expect(fs.stat(path.join(workspaceDir, '学习档案.md'))).resolves.toBeTruthy();
    await expect(fs.stat(path.join(workspaceDir, 'library', 'INDEX.md'))).resolves.toBeTruthy();
    await expect(fs.stat(path.join(workspaceDir, 'artifacts'))).resolves.toBeTruthy();
    const threads = JSON.parse(await fs.readFile(path.join(workspaceDir, 'threads', 'threads.json'), 'utf8'));
    expect(threads).toEqual({ threads: [] });

    const settings = JSON.parse(await fs.readFile(path.join(dataRoot, 'settings.json'), 'utf8'));
    expect(settings).toMatchObject({
      theme: 'dark',
      activeMode: 'exam',
      selectedWorkspaceByMode: { exam: workspaceId }
    });
  });

  it('按模式隔离新建工作区，并自动选中新工作区', async () => {
    const store = await openWorkbenchStore({ dataRoot, makeId: sequentialIds() });

    const afterExploration = await store.createWorkspace({ mode: 'exploration', name: '论文阅读' });
    const explorationWorkspaces = afterExploration.workspaces.filter((workspace) => workspace.mode === 'exploration');
    expect(explorationWorkspaces).toHaveLength(1);
    expect(explorationWorkspaces[0]?.name).toBe('论文阅读');
    expect(afterExploration.settings.selectedWorkspaceByMode.exploration).toBe(explorationWorkspaces[0]?.id);
    expect(afterExploration.settings.selectedWorkspaceByMode.exam).toBe('ws-1');
    expect(afterExploration.settings.activeMode).toBe('exam');

    const afterExam = await store.createWorkspace({ mode: 'exam', name: '期末数学' });
    const examWorkspaces = afterExam.workspaces.filter((workspace) => workspace.mode === 'exam');
    expect(examWorkspaces).toHaveLength(2);
    const created = examWorkspaces.find((workspace) => workspace.name === '期末数学');
    expect(created?.mode).toBe('exam');
    expect(afterExam.settings.selectedWorkspaceByMode.exam).toBe(created?.id);
    expect(afterExam.settings.selectedWorkspaceByMode.exploration).toBe(explorationWorkspaces[0]?.id);

    await expect(fs.stat(path.join(dataRoot, 'workspaces', 'exploration', explorationWorkspaces[0]!.id))).resolves.toBeTruthy();
    await expect(fs.stat(path.join(dataRoot, 'workspaces', 'exam', created!.id))).resolves.toBeTruthy();
  });

  it('重命名持久化到工作区元数据且不改变目录标识', async () => {
    let tick = 0;
    const store = await openWorkbenchStore({
      dataRoot,
      makeId: sequentialIds(),
      now: () => `2026-12-22T00:00:0${tick++}.000Z`
    });

    const renamed = await store.renameWorkspace({ mode: 'exam', id: 'ws-1', name: '  高数冲刺  ' });
    const workspace = renamed.workspaces.find((candidate) => candidate.id === 'ws-1');
    expect(workspace?.name).toBe('高数冲刺');
    expect(renamed.workspaces).toHaveLength(1);

    const meta = JSON.parse(
      await fs.readFile(path.join(dataRoot, 'workspaces', 'exam', 'ws-1', 'workspace.json'), 'utf8')
    );
    expect(meta.name).toBe('高数冲刺');
    expect(meta.updatedAt).not.toBe(meta.createdAt);

    const snapshotAgain = await store.getSnapshot();
    snapshotAgain.workspaces[0]!.name = '被外部修改';
    expect((await store.getSnapshot()).workspaces[0]?.name).toBe('高数冲刺');
  });

  it('删除工作区会清理目录、更新选中项，并删除最后一个备考工作区后自动补回默认工作区', async () => {
    const store = await openWorkbenchStore({ dataRoot, makeId: sequentialIds() });

    const withSecondExam = await store.createWorkspace({ mode: 'exam', name: '线性代数' });
    const secondId = withSecondExam.workspaces.find((workspace) => workspace.name === '线性代数')!.id;
    expect(secondId).toBe('ws-2');

    const afterDeleteSecond = await store.deleteWorkspace({ mode: 'exam', id: secondId });
    expect(afterDeleteSecond.workspaces.map((workspace) => workspace.id)).toEqual(['ws-1']);
    expect(afterDeleteSecond.settings.selectedWorkspaceByMode.exam).toBe('ws-1');
    expect(await pathExists(path.join(dataRoot, 'workspaces', 'exam', secondId))).toBe(false);

    const afterDeleteLast = await store.deleteWorkspace({ mode: 'exam', id: 'ws-1' });
    const examWorkspaces = afterDeleteLast.workspaces.filter((workspace) => workspace.mode === 'exam');
    expect(examWorkspaces).toHaveLength(1);
    expect(examWorkspaces[0]?.name).toBe('默认工作区');
    expect(examWorkspaces[0]?.id).not.toBe('ws-1');
    expect(afterDeleteLast.settings.selectedWorkspaceByMode.exam).toBe(examWorkspaces[0]?.id);
    expect(await pathExists(path.join(dataRoot, 'workspaces', 'exam', 'ws-1'))).toBe(false);
  });

  it('删除探索工作区不会自动创建默认探索工作区', async () => {
    const store = await openWorkbenchStore({ dataRoot, makeId: sequentialIds() });
    const created = await store.createWorkspace({ mode: 'exploration', name: '读书笔记' });
    const explorationId = created.workspaces.find((workspace) => workspace.mode === 'exploration')!.id;

    const afterDelete = await store.deleteWorkspace({ mode: 'exploration', id: explorationId });
    expect(afterDelete.workspaces.filter((workspace) => workspace.mode === 'exploration')).toHaveLength(0);
    expect(afterDelete.settings.selectedWorkspaceByMode.exploration).toBeUndefined();
  });

  it('重启后设置、选中项与工作区数据仍然存在', async () => {
    const first = await openWorkbenchStore({ dataRoot, makeId: sequentialIds() });
    await first.createWorkspace({ mode: 'exploration', name: '论文阅读' });
    await first.renameWorkspace({ mode: 'exam', id: 'ws-1', name: '高数冲刺' });
    await first.setTheme({ theme: 'light' });
    await first.setActiveMode({ mode: 'exploration' });
    await first.selectWorkspace({ mode: 'exam', id: 'ws-1' });

    const second = await openWorkbenchStore({ dataRoot, makeId: sequentialIds('unused') });
    const snapshot = await second.getSnapshot();
    expect(snapshot.settings).toEqual({
      theme: 'light',
      activeMode: 'exploration',
      selectedWorkspaceByMode: { exam: 'ws-1', exploration: 'ws-2' }
    });
    expect(snapshot.workspaces.map((workspace) => ({ id: workspace.id, name: workspace.name, mode: workspace.mode }))).toEqual([
      { id: 'ws-1', name: '高数冲刺', mode: 'exam' },
      { id: 'ws-2', name: '论文阅读', mode: 'exploration' }
    ]);
  });

  it('选中工作区必须存在且属于当前模式，切换模式与主题会持久化', async () => {
    const store = await openWorkbenchStore({ dataRoot, makeId: sequentialIds() });
    await store.createWorkspace({ mode: 'exploration', name: '论文阅读' });

    await expect(store.selectWorkspace({ mode: 'exam', id: 'ws-2' })).rejects.toThrow('工作区不存在');
    await expect(store.selectWorkspace({ mode: 'exploration', id: 'missing' })).rejects.toThrow('工作区不存在');
    await expect(store.renameWorkspace({ mode: 'exam', id: 'ws-2', name: '越权重命名' })).rejects.toThrow('工作区不存在');
    await expect(store.deleteWorkspace({ mode: 'exam', id: 'ws-2' })).rejects.toThrow('工作区不存在');
    const untouched = await store.getSnapshot();
    expect(untouched.workspaces.find((workspace) => workspace.id === 'ws-2')?.name).toBe('论文阅读');

    const afterSelect = await store.selectWorkspace({ mode: 'exploration', id: 'ws-2' });
    expect(afterSelect.settings.selectedWorkspaceByMode.exploration).toBe('ws-2');

    const afterMode = await store.setActiveMode({ mode: 'exploration' });
    expect(afterMode.settings.activeMode).toBe('exploration');
    const afterTheme = await store.setTheme({ theme: 'light' });
    expect(afterTheme.settings.theme).toBe('light');

    const saved = JSON.parse(await fs.readFile(path.join(dataRoot, 'settings.json'), 'utf8'));
    expect(saved).toMatchObject({
      theme: 'light',
      activeMode: 'exploration',
      selectedWorkspaceByMode: { exam: 'ws-1', exploration: 'ws-2' }
    });
  });

  it('拒绝非法名称、非法模式、非法主题与未知工作区', async () => {
    const store = await openWorkbenchStore({ dataRoot, makeId: sequentialIds() });

    await expect(store.createWorkspace({ mode: 'exam', name: '   ' })).rejects.toThrow('工作区名称不能为空');
    await expect(store.createWorkspace({ mode: 'exam', name: 'a'.repeat(61) })).rejects.toThrow(
      '工作区名称不能超过 60 个字符'
    );
    await expect(store.createWorkspace({ mode: 'exam', name: 'bad\u0000name' })).rejects.toThrow(
      '工作区名称不能包含控制字符'
    );
    await expect(store.createWorkspace({ mode: 'exam', name: 123 as unknown as string })).rejects.toThrow(
      '工作区名称必须是文本'
    );
    await expect(store.createWorkspace({ mode: 'other' as never, name: 'x' })).rejects.toThrow('工作区模式无效');
    await expect(store.setActiveMode({ mode: 'other' as never })).rejects.toThrow('工作区模式无效');
    await expect(store.setTheme({ theme: 'blue' as never })).rejects.toThrow('主题无效');
    await expect(store.renameWorkspace({ mode: 'other' as never, id: 'ws-1', name: 'x' })).rejects.toThrow(
      '工作区模式无效'
    );
    await expect(store.deleteWorkspace({ mode: 'other' as never, id: 'ws-1' })).rejects.toThrow('工作区模式无效');
    await expect(store.renameWorkspace({ mode: 'exam', id: 'missing', name: 'x' })).rejects.toThrow('工作区不存在');
    await expect(store.renameWorkspace({ mode: 'exam', id: 'ws-1', name: '' })).rejects.toThrow('工作区名称不能为空');
    await expect(store.deleteWorkspace({ mode: 'exam', id: '../exam' })).rejects.toThrow('工作区不存在');
    await expect(store.selectWorkspace({ mode: 'exam', id: '..' })).rejects.toThrow('工作区不存在');

    const snapshot = await store.getSnapshot();
    expect(snapshot.workspaces).toHaveLength(1);
    expect(snapshot.workspaces[0]?.name).toBe('默认工作区');
  });

  it('工作区名称中的路径片段只作为显示文本，不会在数据目录之外创建文件', async () => {
    const store = await openWorkbenchStore({ dataRoot, makeId: sequentialIds() });
    const created = await store.createWorkspace({ mode: 'exploration', name: '../../逃逸\\evil' });
    const workspace = created.workspaces.find((candidate) => candidate.mode === 'exploration')!;
    expect(workspace.name).toBe('../../逃逸\\evil');
    expect(workspace.id).toBe('ws-2');

    const workspaceDir = path.join(dataRoot, 'workspaces', 'exploration', 'ws-2');
    await expect(fs.stat(workspaceDir)).resolves.toBeTruthy();
    expect(await pathExists(path.join(dataRoot, '..', '逃逸'))).toBe(false);
    expect(await pathExists(path.join(path.dirname(dataRoot), 'evil'))).toBe(false);
    expect(await pathExists(path.join(dataRoot, 'workspaces', 'evil'))).toBe(false);

    const renamed = await store.renameWorkspace({ mode: 'exploration', id: 'ws-2', name: '../..' });
    expect(renamed.workspaces.find((candidate) => candidate.id === 'ws-2')?.name).toBe('../..');
    await expect(fs.stat(path.join(workspaceDir, 'workspace.json'))).resolves.toBeTruthy();
  });

  it('损坏的设置文件会回退为默认设置而不阻止启动', async () => {
    await fs.writeFile(path.join(dataRoot, 'settings.json'), '{ not json', 'utf8');
    const store: WorkbenchStore = await openWorkbenchStore({ dataRoot, makeId: sequentialIds() });
    const snapshot = await store.getSnapshot();
    expect(snapshot.settings.theme).toBe('dark');
    expect(snapshot.settings.activeMode).toBe('exam');
    expect(snapshot.workspaces).toHaveLength(1);
  });
});
