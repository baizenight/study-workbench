import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openWorkbenchStore } from '../../src/main/backend/workbench-store';
import { InMemoryCredentialStore } from '../../src/main/backend/credentials';
import { createMockProviderAdapter } from '../../src/main/backend/mock-provider';
import { createIpcSenderGuard, registerWorkbenchIpc } from '../../src/main/backend/ipc';
import { registerChatIpc } from '../../src/main/backend/chat-ipc';
import { ChatService } from '../../src/main/backend/chat-service';
import { HomePresetEntryService } from '../../src/main/backend/home-preset-entry';
import { registerHomePresetIpc } from '../../src/main/backend/home-preset-ipc';
import { createMockAgentRuntime } from '../../src/main/backend/mock-agent-runtime';
import { createDefaultModeRegistry } from '../../src/main/backend/mode-runtime';
import { FileThreadRepository } from '../../src/main/backend/thread-repository';
import { openTimerStore } from '../../src/main/backend/timer-store';
import { registerTimerIpc } from '../../src/main/backend/timer-ipc';
import { openWhiteNoiseStore } from '../../src/main/backend/white-noise-store';
import { registerArtifactIpc } from '../../src/main/backend/artifact-ipc';
import { ArtifactService } from '../../src/main/backend/artifact-service';
import { registerWhiteNoiseIpc } from '../../src/main/backend/white-noise-ipc';
import { openPresetStore } from '../../src/main/backend/preset-store';
import { registerPresetIpc } from '../../src/main/backend/preset-ipc';
import { openInspirationService } from '../../src/main/backend/inspiration-service';
import { registerInspirationIpc } from '../../src/main/backend/inspiration-ipc';
import {
  createInspirationModelResolver,
  createInspirationSourceResolver
} from '../../src/main/backend/inspiration-runtime';
import { createMockInspirationModelClient } from '../../src/main/backend/inspiration-model-client';
import { openSkillStore } from '../../src/main/backend/skill-store';
import { registerSkillIpc } from '../../src/main/backend/skill-ipc';
import { WorkspaceFileService } from '../../src/main/backend/workspace-files';
import { registerWorkspaceFilesIpc } from '../../src/main/backend/workspace-files-ipc';
import { DataManagementService } from '../../src/main/backend/data-management';
import { registerDataManagementIpc } from '../../src/main/backend/data-management-ipc';
import { createWorkbenchApi } from '../../src/preload/api';
import {
  BOOT_THEME_CHANNEL,
  IPC_CHANNELS,
  WINDOW_CONTROL_CHANNELS,
  WORKBENCH_EVENT_LISTENERS
} from '../../src/shared/contract';
import type { Snapshot } from '../../src/shared/domain';
import {
  createEmptyTimerSnapshot,
  toLocalDateKey,
  type ActiveTimerSession,
  type TimerRecord
} from '../../src/shared/timer';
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

function createTestChatService(dataRoot: string, store: Awaited<ReturnType<typeof openTestStore>>) {
  return new ChatService({
    repository: new FileThreadRepository({ dataRoot }),
    modes: createDefaultModeRegistry({
      examExecutor: createMockAgentRuntime({ chunkDelayMs: 0 })
    }),
    resolveWorkspace: async (mode, workspaceId) => {
      const snapshot = await store.getSnapshot();
      return snapshot.workspaces.some(
        (workspace) => workspace.id === workspaceId && workspace.mode === mode
      );
    }
  });
}

function createTestInspirationService(
  dataRoot: string,
  store: Awaited<ReturnType<typeof openTestStore>>,
  timerStore: Awaited<ReturnType<typeof openTimerStore>>,
  presetStore: Awaited<ReturnType<typeof openPresetStore>>
) {
  return openInspirationService({
    dataRoot,
    resolveModel: createInspirationModelResolver(store),
    resolveSource: createInspirationSourceResolver({ dataRoot, timerStore, presetStore }),
    modelClient: createMockInspirationModelClient()
  });
}

function createTestArtifactService(dataRoot: string, store: Awaited<ReturnType<typeof openTestStore>>) {
  return new ArtifactService({
    dataRoot,
    resolveWorkspace: async (mode, workspaceId) => {
      const snapshot = await store.getSnapshot();
      return snapshot.workspaces.some(
        (workspace) => workspace.id === workspaceId && workspace.mode === mode
      );
    }
  });
}

const ARTIFACT_IPC_DEFAULTS = {
  shell: { openPath: async () => '' },
  exportDialog: { chooseExportPath: async () => null }
};
const DATA_MANAGEMENT_IPC_DEFAULTS = {
  shell: { openPath: async () => '' },
  backupDialog: { chooseBackupPath: async () => null },
  onReset: async () => {
    throw new Error('测试不应触发重置');
  }
};
function makePausedPomodoroSession(subjectId: string, subjectName: string): ActiveTimerSession {
  const startedAt = '2020-01-01T01:00:00.000Z';
  return {
    mode: 'pomodoro',
    subjectId,
    subjectName,
    status: 'paused',
    startedAt,
    accumulatedMs: 60_000,
    runAnchorMs: null,
    countdownMs: 0,
    pomodoroFocusMs: 30 * 60 * 1000,
    pomodoroRestMs: 5 * 60 * 1000,
    phase: 'focus',
    phaseStartedAt: startedAt,
    round: 1,
    lastActiveAtMs: Date.parse('2020-01-01T01:01:00.000Z')
  };
}

function makePomodoroRecord(subjectId: string, subjectName: string): TimerRecord {
  const startedAt = '2020-01-01T01:00:00.000Z';
  return {
    id: 'rec-1',
    subjectId,
    subjectName,
    mode: 'pomodoro',
    startedAt,
    endedAt: '2020-01-01T01:10:00.000Z',
    effectiveSeconds: 600,
    date: toLocalDateKey(startedAt)
  };
}

describe('typed IPC 约定与 preload API', () => {
  let dataRoot: string;

  beforeEach(async () => {
    dataRoot = await createTempDir();
  });

  afterEach(async () => {
    await removeTempDir(dataRoot);
  });

  it('主进程注册全部工作台与计时通道，preload API 通过通道驱动真实存储', async () => {
    const store = await openTestStore(dataRoot);
    const timerStore = await openTimerStore({ dataRoot });
    const chatService = createTestChatService(dataRoot, store);
    const whiteNoiseStore = await openWhiteNoiseStore({ dataRoot });
    const artifactService = createTestArtifactService(dataRoot, store);
    const presetStore = await openPresetStore({ dataRoot });
    const skillStore = await openSkillStore({ dataRoot });
    const workspaceFiles = new WorkspaceFileService({
      resolveWorkspaceRoot: (scope) => store.resolveWorkspaceRoot(scope)
    });
    const inspirationService = await createTestInspirationService(
      dataRoot,
      store,
      timerStore,
      presetStore
    );
    const homePresetEntryService = new HomePresetEntryService({
      store,
      presets: presetStore,
      chat: chatService
    });
    const { ipcMain, invoke, channels } = createFakeIpcMain();
    const onAppCloseConfirmed = vi.fn();
    registerWorkbenchIpc(ipcMain, store, TRUST_ALL);
    registerTimerIpc(ipcMain, timerStore, { ...TRUST_ALL, onAppCloseConfirmed });
    registerChatIpc(ipcMain, chatService, { ...TRUST_ALL, sendEvent: () => undefined });
    registerWhiteNoiseIpc(ipcMain, whiteNoiseStore, TRUST_ALL);
    registerArtifactIpc(ipcMain, artifactService, { ...TRUST_ALL, ...ARTIFACT_IPC_DEFAULTS });
    registerPresetIpc(ipcMain, presetStore, TRUST_ALL);
    registerSkillIpc(ipcMain, skillStore, TRUST_ALL);
    registerWorkspaceFilesIpc(ipcMain, workspaceFiles, TRUST_ALL);
    registerInspirationIpc(ipcMain, inspirationService, TRUST_ALL);
    registerHomePresetIpc(ipcMain, homePresetEntryService, TRUST_ALL);
    registerDataManagementIpc(ipcMain, new DataManagementService({ dataRoot }), {
      ...TRUST_ALL,
      ...DATA_MANAGEMENT_IPC_DEFAULTS
    });

    const expectedChannels = Object.values(IPC_CHANNELS);
    const expectedChannelCount = Object.keys(IPC_CHANNELS).length;
    expect(channels).toHaveLength(expectedChannelCount);
    expect(new Set(channels).size).toBe(expectedChannelCount);
    expect([...channels].sort()).toEqual([...expectedChannels].sort());
    expect(channels).toEqual(Object.values(IPC_CHANNELS));
    expect(new Set(channels)).toEqual(new Set(expectedChannels));
    for (const channel of expectedChannels) {
      expect(channels).toContain(channel);
    }
    expect(channels).not.toContain(BOOT_THEME_CHANNEL);
    for (const channel of Object.values(WINDOW_CONTROL_CHANNELS)) {
      expect(channels).not.toContain(channel);
    }

    const api = createWorkbenchApi(invoke);
    // 工作台 API 方法与 IPC_CHANNELS 一一对应，额外仅允许 WORKBENCH_EVENT_LISTENERS 固定事件订阅器。
    const eventListenerKeys = Object.keys(WORKBENCH_EVENT_LISTENERS);
    expect(Object.keys(api).sort()).toEqual(
      [...Object.keys(IPC_CHANNELS), ...eventListenerKeys].sort()
    );
    expect(Object.keys(api)).toHaveLength(expectedChannelCount + eventListenerKeys.length);
    const unsubscribeAppClose = api.onAppCloseRequest(() => undefined);
    expect(typeof unsubscribeAppClose).toBe('function');
    unsubscribeAppClose();
    const unsubscribeChatStream = api.onChatStream(() => undefined);
    expect(typeof unsubscribeChatStream).toBe('function');
    unsubscribeChatStream();
    const unsubscribeWorkspaceFiles = api.onWorkspaceFilesChanged(() => undefined);
    expect(typeof unsubscribeWorkspaceFiles).toBe('function');
    unsubscribeWorkspaceFiles();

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

    const emptyTimer = await api.getTimerSnapshot();
    expect(emptyTimer.subjects).toEqual([]);
    expect(emptyTimer.records).toEqual([]);
    expect(emptyTimer.activeSession).toBeNull();
    expect(emptyTimer.settings.mode).toBe('stopwatch');

    const withSubject = await api.addSubject({ name: '  高等数学  ' });
    const subject = withSubject.subjects[0]!;
    expect(subject.name).toBe('高等数学');
    expect(withSubject.settings.selectedSubjectId).toBeNull();

    const timerSettings = await api.updateTimerSettings({
      mode: 'pomodoro',
      pomodoroFocusMinutes: 30,
      selectedSubjectId: subject.id
    });
    expect(timerSettings.settings).toMatchObject({
      mode: 'pomodoro',
      pomodoroFocusMinutes: 30,
      selectedSubjectId: subject.id
    });

    const session = makePausedPomodoroSession(subject.id, '旧科目名');
    const savedSession = await api.saveTimerSession({ session });
    expect(savedSession.activeSession).toEqual({
      ...session,
      subjectName: '高等数学'
    });

    const record = makePomodoroRecord(subject.id, '高等数学');
    const committed = await api.commitTimerRecords({ records: [record], session: null });
    expect(committed.records).toEqual([record]);
    expect(committed.activeSession).toBeNull();

    const renamedSubject = await api.renameSubject({ id: subject.id, name: '高数' });
    expect(renamedSubject.subjects[0]?.name).toBe('高数');
    expect(renamedSubject.records[0]?.subjectName).toBe('高数');

    const deletedSubject = await api.deleteSubject({ id: subject.id });
    expect(deletedSubject.subjects).toEqual([]);
    expect(deletedSubject.settings.selectedSubjectId).toBeNull();
    expect(deletedSubject.records).toHaveLength(1);
    expect(deletedSubject.records[0]?.subjectName).toBe('高数');

    const initialArtifacts = await api.listArtifacts({ mode: 'exam', workspaceId: exam.id });
    expect(initialArtifacts.artifacts).toEqual([]);
    const savedArtifact = await api.saveArtifact({
      mode: 'exam',
      workspaceId: exam.id,
      title: '复习笔记',
      kind: 'markdown',
      content: '# 复习笔记'
    });
    expect(savedArtifact.artifact).toMatchObject({
      fileName: '复习笔记.md',
      title: '复习笔记',
      kind: 'markdown'
    });
    expect(
      await api.readArtifact({ mode: 'exam', workspaceId: exam.id, fileName: '复习笔记.md' })
    ).toMatchObject({ content: '# 复习笔记' });
    await expect(
      api.exportArtifact({ mode: 'exam', workspaceId: exam.id, fileName: '复习笔记.md' })
    ).resolves.toEqual({ exported: false });

    const presetSnapshot = await api.getPresetSnapshot();
    expect(presetSnapshot.presets.length).toBeGreaterThan(0);
    const enteredHomePreset = await api.enterHomePreset({ presetId: 'builtin-math' });
    expect(enteredHomePreset).toMatchObject({
      presetId: 'builtin-math',
      createdWorkspace: false,
      createdThread: true,
      quickStart: null
    });
    expect(enteredHomePreset.snapshot.settings.activeMode).toBe('exam');
    expect(
      enteredHomePreset.chat.threads.find((thread) => thread.id === enteredHomePreset.threadId)
    ).toMatchObject({ presetId: 'builtin-math' });
    const reenteredHomePreset = await api.enterHomePreset({ presetId: 'builtin-math' });
    expect(reenteredHomePreset).toMatchObject({
      workspaceId: enteredHomePreset.workspaceId,
      threadId: enteredHomePreset.threadId,
      createdThread: false
    });
    await expect(api.enterHomePreset({ presetId: 'missing-preset' })).rejects.toThrow('预设不存在');
    const workspaceFilesSnapshot = await api.getWorkspaceFiles({
      mode: 'exam',
      workspaceId: exam.id
    });
    expect(workspaceFilesSnapshot).toMatchObject({ mode: 'exam', workspaceId: exam.id });
    expect(Array.isArray(workspaceFilesSnapshot.files)).toBe(true);
    const watchedSnapshot = await api.watchWorkspaceFiles({
      mode: 'exam',
      workspaceId: exam.id
    });
    expect(watchedSnapshot.workspaceId).toBe(exam.id);
    await expect(
      api.unwatchWorkspaceFiles({ mode: 'exam', workspaceId: exam.id })
    ).resolves.toBeUndefined();

    await expect(api.confirmAppClose()).resolves.toBeUndefined();
    expect(onAppCloseConfirmed).toHaveBeenCalledTimes(1);
    await inspirationService.dispose();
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
    const presetStore = await openPresetStore({ dataRoot });
    const chatService = createTestChatService(dataRoot, store);
    const homePresetEntryService = new HomePresetEntryService({
      store,
      presets: presetStore,
      chat: chatService
    });
    const home = createFakeIpcMain();
    registerHomePresetIpc(home.ipcMain, homePresetEntryService, TRUST_ALL);
    const homeApi = createWorkbenchApi(home.invoke);
    await expect(homeApi.enterHomePreset({ presetId: '' })).rejects.toThrow('预设选择无效');
    await expect(homeApi.enterHomePreset({ presetId: 'missing-preset' })).rejects.toThrow(
      '预设不存在'
    );
    await expect(homeApi.enterHomePreset(null as never)).rejects.toThrow('参数无效');
  });

  it('未注册的通道不会被 preload API 之外的方式暴露', async () => {
    const { invoke } = createFakeIpcMain();
    await expect(invoke('workbench:unknown')).rejects.toThrow('未注册的通道');
  });

  it('关窗确认通道仅在可信来源下触发主进程回调', async () => {
    const store = await openTimerStore({ dataRoot });
    const onAppCloseConfirmed = vi.fn();
    const trusted = createFakeIpcMain();
    registerTimerIpc(trusted.ipcMain, store, {
      isTrustedSender: () => true,
      onAppCloseConfirmed
    });
    const trustedApi = createWorkbenchApi(trusted.invoke);
    await trustedApi.confirmAppClose();
    expect(onAppCloseConfirmed).toHaveBeenCalledTimes(1);

    const untrusted = createFakeIpcMain();
    const onUntrustedConfirm = vi.fn();
    registerTimerIpc(untrusted.ipcMain, store, {
      isTrustedSender: () => false,
      onAppCloseConfirmed: onUntrustedConfirm
    });
    const untrustedApi = createWorkbenchApi(untrusted.invoke);
    await expect(untrustedApi.confirmAppClose()).rejects.toThrow('拒绝来自不受信任来源的请求');
    expect(onUntrustedConfirm).not.toHaveBeenCalled();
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

  it('不受信任来源的调用在进入存储层前被全部通道与 API 方法拒绝', async () => {
    const store = await openTestStore(dataRoot);
    const timerStore = await openTimerStore({ dataRoot });
    const chatService = createTestChatService(dataRoot, store);
    const whiteNoiseStore = await openWhiteNoiseStore({ dataRoot });
    const artifactService = createTestArtifactService(dataRoot, store);
    const presetStore = await openPresetStore({ dataRoot });
    const skillStore = await openSkillStore({ dataRoot });
    const workspaceFiles = new WorkspaceFileService({
      resolveWorkspaceRoot: (scope) => store.resolveWorkspaceRoot(scope)
    });
    const inspirationService = await createTestInspirationService(
      dataRoot,
      store,
      timerStore,
      presetStore
    );
    const homePresetEntryService = new HomePresetEntryService({
      store,
      presets: presetStore,
      chat: chatService
    });
    const { ipcMain, invoke } = createFakeIpcMain();
    const onAppCloseConfirmed = vi.fn();
    const isTrustedSender = createIpcSenderGuard({
      productionIndexUrl: 'file:///D:/app/dist/renderer/index.html'
    });
    registerWorkbenchIpc(ipcMain, store, { isTrustedSender });
    registerTimerIpc(ipcMain, timerStore, { isTrustedSender, onAppCloseConfirmed });
    registerChatIpc(ipcMain, chatService, { isTrustedSender, sendEvent: () => undefined });
    registerWhiteNoiseIpc(ipcMain, whiteNoiseStore, { isTrustedSender });
    registerArtifactIpc(ipcMain, artifactService, {
      isTrustedSender,
      ...ARTIFACT_IPC_DEFAULTS
    });
    registerPresetIpc(ipcMain, presetStore, { isTrustedSender });
    registerSkillIpc(ipcMain, skillStore, { isTrustedSender });
    registerWorkspaceFilesIpc(ipcMain, workspaceFiles, { isTrustedSender });
    registerInspirationIpc(ipcMain, inspirationService, { isTrustedSender });
    registerHomePresetIpc(ipcMain, homePresetEntryService, { isTrustedSender });
    registerDataManagementIpc(ipcMain, new DataManagementService({ dataRoot }), {
      isTrustedSender,
      ...DATA_MANAGEMENT_IPC_DEFAULTS
    });
    const rejection = '拒绝来自不受信任来源的请求';

    const channels = Object.values(IPC_CHANNELS);
    for (const channel of channels) {
      await expect(invoke(channel, undefined)).rejects.toThrow(rejection);
    }

    const api = createWorkbenchApi(invoke);
    const eventListenerKeys = new Set(Object.keys(WORKBENCH_EVENT_LISTENERS));
    const apiMethodKeys = Object.keys(api).filter((key) => !eventListenerKeys.has(key));
    expect(apiMethodKeys).toHaveLength(channels.length);
    for (const key of apiMethodKeys) {
      const method = (api as unknown as Record<string, (payload: unknown) => Promise<unknown>>)[key]!;
      await expect(method({ id: 'x' })).rejects.toThrow(rejection);
    }

    expect(onAppCloseConfirmed).not.toHaveBeenCalled();
    expect((await store.getSnapshot()).settings.theme).toBe('dark');
    expect(await store.getTodos()).toEqual({ items: [] });
    expect(await timerStore.getTimerSnapshot()).toEqual(createEmptyTimerSnapshot());
    await workspaceFiles.dispose();
    await inspirationService.dispose();
  });

  it('每个成功返回快照的通道都会调用 onSnapshot，失败的调用、待办与非快照通道不调用', async () => {
    const store = await openTestStore(dataRoot);
    const { ipcMain, invoke } = createFakeIpcMain();
    const received: Snapshot[] = [];
    registerWorkbenchIpc(ipcMain, store, {
      isTrustedSender: () => true,
      onSnapshot: (snapshot) => received.push(snapshot)
    });
    const api = createWorkbenchApi(invoke);

    const initial = await api.getSnapshot();
    expect(received).toEqual([initial]);

    const created = await api.createWorkspace({ mode: 'exploration', name: '论文阅读' });
    expect(received.at(-1)).toEqual(created);
    const workspace = created.workspaces.find((item) => item.mode === 'exploration')!;

    const renamed = await api.renameWorkspace({ mode: 'exploration', id: workspace.id, name: '文献综述' });
    expect(received.at(-1)).toEqual(renamed);

    const selected = await api.selectWorkspace({ mode: 'exploration', id: workspace.id });
    expect(received.at(-1)).toEqual(selected);

    const modeChanged = await api.setActiveMode({ mode: 'exploration' });
    expect(received.at(-1)).toEqual(modeChanged);

    const themeChanged = await api.setTheme({ theme: 'light' });
    expect(received.at(-1)).toEqual(themeChanged);

    const deleted = await api.deleteWorkspace({ mode: 'exploration', id: workspace.id });
    expect(received.at(-1)).toEqual(deleted);
    expect(received).toHaveLength(7);

    await expect(api.createWorkspace({ mode: 'exam', name: '   ' })).rejects.toThrow('工作区名称不能为空');
    expect(received).toHaveLength(7);

    const withTodo = await api.createTodo({ title: '复习线代' });
    await api.getTodos();
    await api.updateTodo({ id: withTodo.items[0]!.id, title: '复习线性代数' });
    await api.setTodoCompleted({ id: withTodo.items[0]!.id, completed: true });
    await api.deleteTodo({ id: withTodo.items[0]!.id });
    expect(received).toHaveLength(7);

    const profileUpdated = await api.updateProfile({ nickname: '小南梁' });
    expect(received.at(-1)).toEqual(profileUpdated);
    expect(received).toHaveLength(8);

    const avatarUpdated = await api.setProfileAvatar({ dataUrl: PIXEL_PNG_DATA_URL });
    expect(received.at(-1)).toEqual(avatarUpdated);
    expect(received).toHaveLength(9);

    const firstConfigSnapshot = await api.createModelConfig({
      name: '测试配置 A',
      providerTemplateId: 'ollama',
      baseUrl: 'http://localhost:11434/v1',
      model: 'qwen2.5:7b'
    });
    expect(received.at(-1)).toEqual(firstConfigSnapshot);
    expect(received).toHaveLength(10);
    const firstId = firstConfigSnapshot.modelConfigs[0]!.id;

    const secondConfigSnapshot = await api.createModelConfig({
      name: '测试配置 B',
      providerTemplateId: 'ollama',
      baseUrl: 'http://localhost:11434/v1',
      model: 'qwen2.5:7b'
    });
    expect(received.at(-1)).toEqual(secondConfigSnapshot);
    expect(received).toHaveLength(11);
    const secondId = secondConfigSnapshot.modelConfigs[1]!.id;

    const updatedConfig = await api.updateModelConfig({
      id: firstId,
      name: '测试配置 A2',
      providerTemplateId: 'ollama',
      baseUrl: 'http://localhost:11434/v1',
      model: 'qwen2.5:7b'
    });
    expect(received.at(-1)).toEqual(updatedConfig);
    expect(received).toHaveLength(12);

    const defaultChanged = await api.setDefaultModel({ id: secondId });
    expect(received.at(-1)).toEqual(defaultChanged);
    expect(received).toHaveLength(13);

    const configDeleted = await api.deleteModelConfig({ id: secondId });
    expect(received.at(-1)).toEqual(configDeleted);
    expect(received).toHaveLength(14);

    const beforeNonSnapshot = received.length;
    expect(await api.getProfileAvatar()).toBe(PIXEL_PNG_DATA_URL);
    expect(
      await api.testModelConnection({
        providerTemplateId: 'openai',
        baseUrl: 'https://api.openai.com/v1',
        model: 'gpt-4o-mini',
        apiKey: 'sk-test'
      })
    ).toMatchObject({ ok: true });
    expect(received).toHaveLength(beforeNonSnapshot);
  });

  it('不受信任来源即使配置了 onSnapshot 也不会触发回调', async () => {
    const store = await openWorkbenchStore({ dataRoot });
    const { ipcMain, invoke } = createFakeIpcMain();
    const onSnapshot = vi.fn();
    registerWorkbenchIpc(ipcMain, store, { isTrustedSender: () => false, onSnapshot });
    const api = createWorkbenchApi(invoke);

    await expect(api.setTheme({ theme: 'light' })).rejects.toThrow('拒绝来自不受信任来源的请求');
    expect(onSnapshot).not.toHaveBeenCalled();
    expect((await store.getSnapshot()).settings.theme).toBe('dark');
  });
});
