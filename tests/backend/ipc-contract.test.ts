import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openWorkbenchStore } from '../../src/main/backend/workbench-store';
import { InMemoryCredentialStore } from '../../src/main/backend/credentials';
import { createMockProviderAdapter } from '../../src/main/backend/mock-provider';
import { createIpcSenderGuard, registerWorkbenchIpc } from '../../src/main/backend/ipc';
import { createWorkbenchApi } from '../../src/preload/api';
import { IPC_CHANNELS } from '../../src/shared/contract';
import { createFakeIpcMain } from '../helpers/fake-ipc';
import { createTempDir, removeTempDir } from '../helpers/temp-dir';

const TRUST_ALL = { isTrustedSender: () => true };

const PIXEL_PNG_DATA_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/p9sAAAAASUVORK5CYII=';

async function openTestStore(dataRoot: string) {
  return openWorkbenchStore({
    dataRoot,
    credentialStore: new InMemoryCredentialStore(),
    providerAdapter: createMockProviderAdapter()
  });
}

describe('typed IPC 约定与 preload API', () => {
  let dataRoot: string;

  beforeEach(async () => {
    dataRoot = await createTempDir();
  });

  afterEach(async () => {
    await removeTempDir(dataRoot);
  });

  it('主进程注册全部工作台通道，preload API 通过通道驱动真实存储', async () => {
    const store = await openTestStore(dataRoot);
    const { ipcMain, invoke, channels } = createFakeIpcMain();
    registerWorkbenchIpc(ipcMain, store, TRUST_ALL);

    expect(channels).toEqual(Object.values(IPC_CHANNELS));
    expect(new Set(channels).size).toBe(channels.length);

    const api = createWorkbenchApi(invoke);
    expect(Object.keys(api).sort()).toEqual(
      [
        'getSnapshot',
        'createWorkspace',
        'renameWorkspace',
        'deleteWorkspace',
        'selectWorkspace',
        'setActiveMode',
        'setTheme',
        'getProfileAvatar',
        'updateProfile',
        'setProfileAvatar',
        'createModelConfig',
        'updateModelConfig',
        'deleteModelConfig',
        'setDefaultModel',
        'testModelConnection',
        'getTodos',
        'createTodo',
        'updateTodo',
        'setTodoCompleted',
        'deleteTodo'
      ].sort()
    );

    const initial = await api.getSnapshot();
    expect(initial.workspaces.filter((workspace) => workspace.mode === 'exam')).toHaveLength(1);

    const withExploration = await api.createWorkspace({ mode: 'exploration', name: '论文阅读' });
    const exploration = withExploration.workspaces.find((workspace) => workspace.mode === 'exploration')!;
    expect(exploration.name).toBe('论文阅读');
    expect(withExploration.settings.selectedWorkspaceByMode.exploration).toBe(exploration.id);

    const renamed = await api.renameWorkspace({ mode: 'exploration', id: exploration.id, name: '文献综述' });
    expect(renamed.workspaces.find((workspace) => workspace.id === exploration.id)?.name).toBe('文献综述');

    const exam = renamed.workspaces.find((workspace) => workspace.mode === 'exam')!;
    const selected = await api.selectWorkspace({ mode: 'exam', id: exam.id });
    expect(selected.settings.selectedWorkspaceByMode.exam).toBe(exam.id);

    const explorationMode = await api.setActiveMode({ mode: 'exploration' });
    expect(explorationMode.settings.activeMode).toBe('exploration');

    const lightTheme = await api.setTheme({ theme: 'light' });
    expect(lightTheme.settings.theme).toBe('light');

    const deleted = await api.deleteWorkspace({ mode: 'exploration', id: exploration.id });
    expect(deleted.workspaces.some((workspace) => workspace.id === exploration.id)).toBe(false);
    expect(deleted.settings.selectedWorkspaceByMode.exploration).toBeUndefined();

    expect(await api.getTodos()).toEqual({ items: [] });
    const withTodo = await api.createTodo({ title: '  复习线代  ', date: '2026-12-22' });
    const todo = withTodo.items[0]!;
    expect(todo).toMatchObject({ title: '复习线代', createdOn: '2026-12-22', completed: false });

    const renamedTodo = await api.updateTodo({ id: todo.id, title: '复习线性代数' });
    expect(renamedTodo.items[0]?.title).toBe('复习线性代数');

    const completedTodo = await api.setTodoCompleted({ id: todo.id, completed: true, date: '2026-12-22' });
    expect(completedTodo.items[0]).toMatchObject({
      completed: true,
      completedOn: '2026-12-22'
    });

    const uncompletedTodo = await api.setTodoCompleted({ id: todo.id, completed: false });
    expect(uncompletedTodo.items[0]).toMatchObject({
      completed: false,
      completedOn: null,
      completedAt: null
    });

    const afterDeleteTodo = await api.deleteTodo({ id: todo.id });
    expect(afterDeleteTodo).toEqual({ items: [] });
  });

  it('个人资料与模型配置通道可通过 IPC 往返并返回快照', async () => {
    const store = await openTestStore(dataRoot);
    const { ipcMain, invoke } = createFakeIpcMain();
    registerWorkbenchIpc(ipcMain, store, TRUST_ALL);
    const api = createWorkbenchApi(invoke);

    expect(await api.getProfileAvatar()).toBeNull();

    const withNickname = await api.updateProfile({ nickname: '  小南梁  ' });
    expect(withNickname.profile).toEqual({ nickname: '小南梁', hasAvatar: false });

    const withAvatar = await api.setProfileAvatar({ dataUrl: PIXEL_PNG_DATA_URL });
    expect(withAvatar.profile.hasAvatar).toBe(true);
    expect(await api.getProfileAvatar()).toBe(PIXEL_PNG_DATA_URL);

    const created = await api.createModelConfig({
      name: 'DeepSeek 日常',
      providerTemplateId: 'deepseek',
      baseUrl: 'https://api.deepseek.com/v1/',
      model: 'deepseek-chat',
      apiKey: 'sk-ipc-secret'
    });
    const config = created.modelConfigs[0]!;
    expect(config.baseUrl).toBe('https://api.deepseek.com/v1');
    expect(config.hasApiKey).toBe(true);
    expect(created.defaultModelConfigId).toBe(config.id);

    const connection = await api.testModelConnection({
      configId: config.id,
      providerTemplateId: 'deepseek',
      baseUrl: config.baseUrl,
      model: config.model
    });
    expect(connection).toEqual({ ok: true, message: '连接成功', latencyMs: 8 });

    const cleared = await api.setProfileAvatar({ dataUrl: null });
    expect(cleared.profile.hasAvatar).toBe(false);
    expect(await api.getProfileAvatar()).toBeNull();
  });

  it('通道拒绝非法输入时，渲染进程收到带领域错误信息的拒绝', async () => {
    const store = await openTestStore(dataRoot);
    const { ipcMain, invoke } = createFakeIpcMain();
    registerWorkbenchIpc(ipcMain, store, TRUST_ALL);
    const api = createWorkbenchApi(invoke);

    await expect(api.createWorkspace({ mode: 'exam', name: '   ' })).rejects.toThrow('工作区名称不能为空');
    await expect(api.deleteWorkspace({ mode: 'exam', id: 'does-not-exist' })).rejects.toThrow('工作区不存在');
    await expect(api.updateProfile({ nickname: 'a'.repeat(25) })).rejects.toThrow('昵称不能超过 24 个字符');
    await expect(
      api.createModelConfig({
        name: '缺 Key',
        providerTemplateId: 'openai',
        baseUrl: 'https://api.openai.com/v1',
        model: 'gpt-4o-mini'
      })
    ).rejects.toThrow('请填写 API Key');
    await expect(api.deleteModelConfig({ id: 'missing' })).rejects.toThrow('模型配置不存在');
    await expect(api.createTodo({ title: '   ' })).rejects.toThrow('待办内容不能为空');
    await expect(api.deleteTodo({ id: 'does-not-exist' })).rejects.toThrow('待办不存在');
  });

  it('未注册的通道不会被 preload API 之外的方式暴露', async () => {
    const { invoke } = createFakeIpcMain();
    await expect(invoke('workbench:unknown')).rejects.toThrow('未注册的通道');
  });

  it('只信任主帧且地址通过导航白名单的 IPC 调用', async () => {
    const guard = createIpcSenderGuard({
      productionIndexUrl: 'file:///D:/app/dist/renderer/index.html'
    });

    expect(
      guard({
        senderFrame: { url: 'file:///D:/app/dist/renderer/index.html#/home', parent: null }
      })
    ).toBe(true);
    expect(
      guard({
        senderFrame: { url: 'file:///D:/app/dist/renderer/index.html', parent: { url: 'about:blank' } }
      })
    ).toBe(false);
    expect(guard({ senderFrame: { url: 'https://example.com/', parent: null } })).toBe(false);
    expect(guard({ senderFrame: null })).toBe(false);
    expect(guard({})).toBe(false);
    expect(guard(null)).toBe(false);
  });

  it('不受信任来源的调用在进入存储层前被拒绝', async () => {
    const store = await openTestStore(dataRoot);
    const { ipcMain, invoke } = createFakeIpcMain();
    registerWorkbenchIpc(ipcMain, store, { isTrustedSender: () => false });
    const api = createWorkbenchApi(invoke);

    await expect(api.getSnapshot()).rejects.toThrow('拒绝来自不受信任来源的请求');
    await expect(api.createWorkspace({ mode: 'exam', name: '越权' })).rejects.toThrow('拒绝来自不受信任来源的请求');
    await expect(api.getProfileAvatar()).rejects.toThrow('拒绝来自不受信任来源的请求');
    await expect(api.updateProfile({ nickname: '越权' })).rejects.toThrow('拒绝来自不受信任来源的请求');
    await expect(api.getTodos()).rejects.toThrow('拒绝来自不受信任来源的请求');
    await expect(api.createTodo({ title: '越权' })).rejects.toThrow('拒绝来自不受信任来源的请求');
    await expect(api.setTodoCompleted({ id: 'x', completed: true })).rejects.toThrow('拒绝来自不受信任来源的请求');
    await expect(api.deleteTodo({ id: 'x' })).rejects.toThrow('拒绝来自不受信任来源的请求');
  });

  it('全部已注册通道在进入存储层前都会拒绝不受信任来源（逐通道覆盖，不依赖抽样）', async () => {
    const store = await openTestStore(dataRoot);
    const { ipcMain, invoke, channels } = createFakeIpcMain();
    registerWorkbenchIpc(ipcMain, store, { isTrustedSender: () => false });

    expect(channels).toEqual(Object.values(IPC_CHANNELS));
    expect(Object.keys(IPC_CHANNELS)).toHaveLength(20);
    for (const channel of Object.values(IPC_CHANNELS)) {
      await expect(invoke(channel, {}), channel).rejects.toThrow('拒绝来自不受信任来源的请求');
    }

    const guardedStoreCalls: string[] = [];
    const spyStore = new Proxy(store, {
      get(target, property, receiver) {
        const value = Reflect.get(target, property, receiver);
        if (typeof value === 'function') {
          return (...args: unknown[]) => {
            guardedStoreCalls.push(String(property));
            return value.apply(target, args);
          };
        }
        return value;
      }
    });
    const { ipcMain: blockedIpc, invoke: blockedInvoke } = createFakeIpcMain();
    registerWorkbenchIpc(blockedIpc, spyStore, { isTrustedSender: () => false });
    for (const channel of Object.values(IPC_CHANNELS)) {
      await expect(blockedInvoke(channel, {})).rejects.toThrow('拒绝来自不受信任来源的请求');
    }
    expect(guardedStoreCalls).toEqual([]);
  });
});
