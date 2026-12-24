import { describe, expect, it } from 'vitest';
import { HomePresetEntryService } from '../../src/main/backend/home-preset-entry';
import { createWorkbenchHarness, type WorkbenchHarness } from '../helpers/workbench-harness';
import { DEFAULT_WORKSPACE_NAME, type Mode, type Snapshot, type Workspace } from '../../src/shared/domain';
import { DEFAULT_PRESET_ID, type Preset } from '../../src/shared/presets';
import type { ChatSnapshot, ChatThread } from '../../src/shared/chat';

interface ThreadSeed {
  id: string;
  updatedAt: string;
  presetId?: string;
}

function workspace(id: string, mode: Mode, overrides: Partial<Workspace> = {}): Workspace {
  return {
    id,
    name: id,
    mode,
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
    ...overrides
  };
}

function thread(seed: ThreadSeed): ChatThread {
  return {
    id: seed.id,
    title: seed.id,
    createdAt: seed.updatedAt,
    updatedAt: seed.updatedAt,
    messages: [],
    ...(seed.presetId ? { presetId: seed.presetId } : {})
  };
}

function preset(id: string, name = id): Preset {
  return { id, name, builtin: true } as Preset;
}

interface FakeOptions {
  workspaces?: Workspace[];
  selectedWorkspaceByMode?: Partial<Record<Mode, string>>;
  activeMode?: Mode;
  presets?: string[];
  threads?: Record<string, ThreadSeed[]>;
  activeThreads?: Record<string, string | null>;
}

function createFakes(options: FakeOptions = {}) {
  let presets = new Map((options.presets ?? [DEFAULT_PRESET_ID, 'builtin-math', 'builtin-language']).map((id) => [id, preset(id)]));
  let workspaces = (options.workspaces ?? [workspace('exam-1', 'exam')]).map((item) => ({ ...item }));
  let selected = { ...(options.selectedWorkspaceByMode ?? { exam: workspaces.find((w) => w.mode === 'exam')?.id }) };
  let activeMode: Mode = options.activeMode ?? 'exam';
  let createdWorkspaceCount = 0;
  let createdThreadCount = 0;
  const storeCalls: Array<{ method: string; input: unknown }> = [];
  const chatCalls: Array<{ method: string; input: unknown; presetId?: string }> = [];
  const readScopes: string[] = [];
  const threads = new Map<string, ChatThread[]>();
  const activeThreads = new Map<string, string | null>();
  for (const [key, seeds] of Object.entries(options.threads ?? {})) {
    const [mode, workspaceId] = key.split(':');
    const scopeKey = `${mode}:${workspaceId}`;
    threads.set(scopeKey, seeds.map(thread));
    activeThreads.set(scopeKey, seeds[0]?.id ?? null);
  }
  for (const [key, value] of Object.entries(options.activeThreads ?? {})) {
    activeThreads.set(key, value);
  }

  const snapshot = (): Snapshot => ({
    settings: { theme: 'dark', activeMode, selectedWorkspaceByMode: { ...selected } },
    workspaces: workspaces.map((item) => ({ ...item })),
    profile: { nickname: '', hasAvatar: false },
    modelConfigs: [],
    defaultModelConfigId: null
  });

  const chatSnapshot = (mode: Mode, workspaceId: string): ChatSnapshot => {
    const key = `${mode}:${workspaceId}`;
    return {
      mode,
      workspaceId,
      threads: (threads.get(key) ?? []).map((item) => ({ ...item, messages: [] })),
      activeThreadId: activeThreads.get(key) ?? null
    };
  };

  const store = {
    getSnapshot: async (): Promise<Snapshot> => {
      storeCalls.push({ method: 'getSnapshot', input: undefined });
      return snapshot();
    },
    createWorkspace: async (input: unknown): Promise<Snapshot> => {
      storeCalls.push({ method: 'createWorkspace', input });
      const record = input as { mode: Mode; name: string };
      createdWorkspaceCount += 1;
      const created = workspace(`created-${createdWorkspaceCount}`, record.mode, {
        name: record.name,
        createdAt: `2026-12-2${createdWorkspaceCount}T00:00:00.000Z`,
        updatedAt: `2026-12-2${createdWorkspaceCount}T00:00:00.000Z`
      });
      workspaces = [...workspaces, created];
      selected = { ...selected, [record.mode]: created.id };
      return snapshot();
    },
    selectWorkspace: async (input: unknown): Promise<Snapshot> => {
      storeCalls.push({ method: 'selectWorkspace', input });
      const record = input as { mode: Mode; id: string };
      if (!workspaces.some((item) => item.id === record.id && item.mode === record.mode)) {
        throw new Error('工作区不存在');
      }
      selected = { ...selected, [record.mode]: record.id };
      return snapshot();
    },
    setActiveMode: async (input: unknown): Promise<Snapshot> => {
      storeCalls.push({ method: 'setActiveMode', input });
      activeMode = (input as { mode: Mode }).mode;
      return snapshot();
    }
  };

  const chat = {
    getSnapshot: async (input: unknown): Promise<ChatSnapshot> => {
      chatCalls.push({ method: 'getSnapshot', input });
      const scope = input as { mode: Mode; workspaceId: string };
      if (scope.mode !== 'exam') {
        throw new Error(`探索模式不应参与预设进入：${scope.mode}`);
      }
      readScopes.push(`${scope.mode}:${scope.workspaceId}`);
      return chatSnapshot(scope.mode, scope.workspaceId);
    },
    selectThread: async (input: unknown): Promise<ChatSnapshot> => {
      chatCalls.push({ method: 'selectThread', input });
      const record = input as { mode: Mode; workspaceId: string; threadId: string };
      if (record.mode !== 'exam') throw new Error('模式隔离失效');
      const key = `${record.mode}:${record.workspaceId}`;
      const current = threads.get(key) ?? [];
      if (!current.some((item) => item.id === record.threadId)) throw new Error('对话线程不存在');
      activeThreads.set(key, record.threadId);
      return chatSnapshot(record.mode, record.workspaceId);
    },
    createThreadWithPreset: async (input: unknown, presetId: string): Promise<ChatSnapshot> => {
      chatCalls.push({ method: 'createThreadWithPreset', input, presetId });
      const record = input as { mode: Mode; workspaceId: string };
      if (record.mode !== 'exam') throw new Error('模式隔离失效');
      createdThreadCount += 1;
      const key = `${record.mode}:${record.workspaceId}`;
      const created: ChatThread = {
        id: `new-thread-${createdThreadCount}`,
        title: '新对话',
        createdAt: '2026-12-24T00:00:00.000Z',
        updatedAt: '2026-12-24T00:00:00.000Z',
        messages: [],
        presetId
      };
      threads.set(key, [...(threads.get(key) ?? []), created]);
      activeThreads.set(key, created.id);
      return chatSnapshot(record.mode, record.workspaceId);
    }
  };

  const presetsPort = {
    getPreset: async (id: string): Promise<Preset | null> => presets.get(id) ?? null
  };

  const service = new HomePresetEntryService({
    store,
    presets: presetsPort,
    chat
  });

  return {
    service,
    storeCalls,
    chatCalls,
    readScopes,
    setPresets(ids: string[]) {
      presets = new Map(ids.map((id) => [id, preset(id)]));
    },
    snapshot,
    currentThreads(key: string) {
      return threads.get(key) ?? [];
    },
    activeThreadId(key: string) {
      return activeThreads.get(key) ?? null;
    }
  };
}

describe('主页进入预设的领域解析规则', () => {
  it('显式预设：在备考模式内跨工作区选中最新的该预设对话，忽略探索工作区并切到备考模式', async () => {
    const fakes = createFakes({
      workspaces: [
        workspace('exam-1', 'exam'),
        workspace('exam-2', 'exam'),
        workspace('explore-1', 'exploration')
      ],
      selectedWorkspaceByMode: { exam: 'exam-1', exploration: 'explore-1' },
      activeMode: 'exploration',
      threads: {
        'exam:exam-1': [
          { id: 't-old-math', presetId: 'builtin-math', updatedAt: '2026-12-20T08:00:00.000Z' },
          { id: 't-newer-language', presetId: 'builtin-language', updatedAt: '2026-12-22T08:00:00.000Z' }
        ],
        'exam:exam-2': [
          { id: 't-math-2', presetId: 'builtin-math', updatedAt: '2026-12-21T08:00:00.000Z' }
        ],
        'exploration:explore-1': [
          { id: 't-explore-math', presetId: 'builtin-math', updatedAt: '2026-12-25T08:00:00.000Z' }
        ]
      }
    });

    const result = await fakes.service.enterPreset({ presetId: 'builtin-math' });

    expect(result).toMatchObject({
      presetId: 'builtin-math',
      workspaceId: 'exam-2',
      threadId: 't-math-2',
      createdWorkspace: false,
      createdThread: false,
      quickStart: null
    });
    expect(result.snapshot.settings.activeMode).toBe('exam');
    expect(result.snapshot.settings.selectedWorkspaceByMode.exam).toBe('exam-2');
    expect(result.chat).toMatchObject({ mode: 'exam', workspaceId: 'exam-2', activeThreadId: 't-math-2' });
    expect(fakes.chatCalls.some((call) => call.method === 'selectThread')).toBe(true);
    expect(fakes.chatCalls.some((call) => call.method === 'createThreadWithPreset')).toBe(false);
    expect(fakes.readScopes).toEqual(['exam:exam-1', 'exam:exam-2']);
  });

  it('显式预设：没有该预设对话时在最近使用的备考工作区新建并选中该预设', async () => {
    const fakes = createFakes({
      workspaces: [workspace('exam-1', 'exam'), workspace('exam-2', 'exam')],
      selectedWorkspaceByMode: { exam: 'exam-1' },
      activeMode: 'exam',
      threads: {
        'exam:exam-2': [
          { id: 't-other', presetId: 'builtin-language', updatedAt: '2026-12-23T08:00:00.000Z' }
        ]
      }
    });

    const result = await fakes.service.enterPreset({ presetId: 'builtin-math' });

    expect(result).toMatchObject({
      presetId: 'builtin-math',
      workspaceId: 'exam-1',
      createdWorkspace: false,
      createdThread: true
    });
    expect(result.threadId).toMatch(/^new-thread-/);
    expect(fakes.chatCalls.find((call) => call.method === 'createThreadWithPreset')).toMatchObject({
      method: 'createThreadWithPreset',
      input: { mode: 'exam', workspaceId: 'exam-1' },
      presetId: 'builtin-math'
    });
    expect(fakes.currentThreads('exam:exam-1').at(-1)).toMatchObject({ presetId: 'builtin-math' });
  });

  it('没有备考工作区时自动创建「默认工作区」并在其中新建预设对话', async () => {
    const fakes = createFakes({
      workspaces: [workspace('explore-1', 'exploration')],
      selectedWorkspaceByMode: { exploration: 'explore-1' },
      activeMode: 'exploration',
      threads: {
        'exploration:explore-1': [
          { id: 't-explore-math', presetId: 'builtin-math', updatedAt: '2026-12-23T08:00:00.000Z' }
        ]
      }
    });

    const result = await fakes.service.enterPreset({ presetId: 'builtin-math' });

    expect(fakes.storeCalls.find((call) => call.method === 'createWorkspace')).toEqual({
      method: 'createWorkspace',
      input: { mode: 'exam', name: DEFAULT_WORKSPACE_NAME }
    });
    expect(result).toMatchObject({
      workspaceId: 'created-1',
      createdWorkspace: true,
      createdThread: true,
      presetId: 'builtin-math'
    });
    expect(result.snapshot.settings.activeMode).toBe('exam');
    expect(result.snapshot.settings.selectedWorkspaceByMode.exam).toBe('created-1');
    expect(result.snapshot.workspaces.find((w) => w.id === 'created-1')?.name).toBe(DEFAULT_WORKSPACE_NAME);
    expect(fakes.readScopes).toEqual([]);
  });

  it('快速开始：取最近一次使用的备考预设并跳到它最近的对话', async () => {
    const fakes = createFakes({
      workspaces: [workspace('exam-1', 'exam'), workspace('exam-2', 'exam'), workspace('explore-1', 'exploration')],
      selectedWorkspaceByMode: { exam: 'exam-1', exploration: 'explore-1' },
      threads: {
        'exam:exam-1': [
          { id: 't-language', presetId: 'builtin-language', updatedAt: '2026-12-21T08:00:00.000Z' }
        ],
        'exam:exam-2': [
          { id: 't-math-a', presetId: 'builtin-math', updatedAt: '2026-12-22T08:00:00.000Z' },
          { id: 't-math-b', presetId: 'builtin-math', updatedAt: '2026-12-23T08:00:00.000Z' }
        ],
        'exploration:explore-1': [
          { id: 't-explore-newest', presetId: 'builtin-general', updatedAt: '2026-12-25T08:00:00.000Z' }
        ]
      }
    });

    const result = await fakes.service.enterPreset({});

    expect(result).toMatchObject({
      presetId: 'builtin-math',
      workspaceId: 'exam-2',
      threadId: 't-math-b',
      createdThread: false,
      quickStart: { kind: 'recent', skippedPresetIds: [] }
    });
    expect(result.snapshot.settings.activeMode).toBe('exam');
    expect(result.snapshot.settings.selectedWorkspaceByMode.exam).toBe('exam-2');
  });

  it('快速开始：最近线程的预设已删除时跳过并回退到下一个仍存在的最远使用预设', async () => {
    const fakes = createFakes({
      workspaces: [workspace('exam-1', 'exam')],
      threads: {
        'exam:exam-1': [
          { id: 't-language', presetId: 'builtin-language', updatedAt: '2026-12-20T08:00:00.000Z' },
          { id: 't-deleted', presetId: 'custom-deleted', updatedAt: '2026-12-24T08:00:00.000Z' }
        ]
      }
    });

    const result = await fakes.service.enterPreset({ presetId: null });

    expect(result).toMatchObject({
      presetId: 'builtin-language',
      workspaceId: 'exam-1',
      threadId: 't-language',
      quickStart: { kind: 'recent', skippedPresetIds: ['custom-deleted'] }
    });
  });

  it('快速开始：没有任何可用最近预设时显式降级到默认预设，并记录被跳过的已删除预设', async () => {
    const fakes = createFakes({
      workspaces: [workspace('exam-1', 'exam')],
      threads: {
        'exam:exam-1': [
          { id: 't-deleted', presetId: 'custom-deleted', updatedAt: '2026-12-24T08:00:00.000Z' }
        ]
      }
    });

    const result = await fakes.service.enterPreset({});

    expect(result).toMatchObject({
      presetId: DEFAULT_PRESET_ID,
      quickStart: { kind: 'default', skippedPresetIds: ['custom-deleted'] },
      createdThread: true,
      createdWorkspace: false
    });
    expect(fakes.currentThreads('exam:exam-1').at(-1)).toMatchObject({ presetId: DEFAULT_PRESET_ID });
  });

  it('快速开始：空对话列表走默认预设降级，且连默认预设也不存在时拒绝且不写入', async () => {
    const empty = createFakes({ threads: {} });
    const result = await empty.service.enterPreset({});
    expect(result).toMatchObject({
      presetId: DEFAULT_PRESET_ID,
      quickStart: { kind: 'default', skippedPresetIds: [] },
      createdThread: true
    });

    const noPresets = createFakes({ threads: {}, presets: [] });
    await expect(noPresets.service.enterPreset({})).rejects.toThrow('预设不存在');
    expect(noPresets.storeCalls.some((call) => call.method === 'createWorkspace')).toBe(false);
    expect(noPresets.chatCalls.some((call) => call.method === 'createThreadWithPreset')).toBe(false);
    expect(noPresets.storeCalls.some((call) => call.method === 'setActiveMode')).toBe(false);
  });

  it('显式预设在空 ID、非法 ID、不存在的预设与非对象请求时拒绝且不产生副作用', async () => {
    const fakes = createFakes();
    await expect(fakes.service.enterPreset({ presetId: '' })).rejects.toThrow('预设选择无效');
    await expect(fakes.service.enterPreset({ presetId: 'bad id!' })).rejects.toThrow('预设选择无效');
    await expect(fakes.service.enterPreset({ presetId: 123 })).rejects.toThrow('预设选择无效');
    await expect(fakes.service.enterPreset({ presetId: 'missing-preset' })).rejects.toThrow('预设不存在');
    await expect(fakes.service.enterPreset(undefined)).rejects.toThrow('参数无效');
    await expect(fakes.service.enterPreset(null)).rejects.toThrow('参数无效');
    await expect(fakes.service.enterPreset('builtin-math')).rejects.toThrow('参数无效');
    expect(fakes.storeCalls).toEqual([]);
    expect(fakes.chatCalls).toEqual([]);
  });
});

describe('主页进入预设：真实存储 + IPC 契约集成', () => {
  let harness: WorkbenchHarness;

  async function openHarness(): Promise<WorkbenchHarness> {
    let tick = 0;
    harness = await createWorkbenchHarness(undefined, {
      chatNow: () => {
        tick += 1;
        return `2026-12-${String(10 + tick).padStart(2, '0')}T08:00:00.000Z`;
      }
    });
    return harness;
  }

  it('重复进入同一预设复用最近对话；跨工作区按最新对话选中；快速开始跟随最近使用的预设', async () => {
    await openHarness();
    try {
      const first = await harness.api.enterHomePreset({ presetId: 'builtin-math' });
      expect(first).toMatchObject({
        presetId: 'builtin-math',
        createdThread: true,
        createdWorkspace: false,
        quickStart: null
      });
      expect(first.snapshot.settings.activeMode).toBe('exam');
      expect(first.chat.threads.find((item) => item.id === first.threadId)?.presetId).toBe('builtin-math');
      expect(first.chat.threads.find((item) => item.id === first.threadId)?.title).toBe('新对话');
      await expect(
        harness.api.createChatThread({ mode: 'exam', workspaceId: first.workspaceId, title: '   ' })
      ).rejects.toThrow('对话标题不能为空');

      const second = await harness.api.enterHomePreset({ presetId: 'builtin-math' });
      expect(second.createdThread).toBe(false);
      expect(second.threadId).toBe(first.threadId);

      const secondWorkspace = await harness.api.createWorkspace({ mode: 'exam', name: '第二个备考工作区' });
      const workspace2 = secondWorkspace.workspaces.find((item) => item.name === '第二个备考工作区')!;
      const createdThread = await harness.api.createChatThread({
        mode: 'exam',
        workspaceId: workspace2.id,
        title: '线代冲刺'
      });
      const thread2 = createdThread.threads.find((item) => item.title === '线代冲刺')!;
      await harness.api.selectChatPreset({
        mode: 'exam',
        workspaceId: workspace2.id,
        threadId: thread2.id,
        presetId: 'builtin-math'
      });

      const latestMath = await harness.api.enterHomePreset({ presetId: 'builtin-math' });
      expect(latestMath).toMatchObject({
        workspaceId: workspace2.id,
        threadId: thread2.id,
        createdThread: false
      });
      expect(latestMath.snapshot.settings.selectedWorkspaceByMode.exam).toBe(workspace2.id);
      const chat = await harness.api.getChatSnapshot({ mode: 'exam', workspaceId: workspace2.id });
      expect(chat.activeThreadId).toBe(thread2.id);

      await harness.api.selectChatPreset({
        mode: 'exam',
        workspaceId: workspace2.id,
        threadId: thread2.id,
        presetId: 'builtin-language'
      });
      const quick = await harness.api.enterHomePreset({});
      expect(quick).toMatchObject({
        presetId: 'builtin-language',
        workspaceId: workspace2.id,
        threadId: thread2.id,
        createdThread: false,
        quickStart: { kind: 'recent', skippedPresetIds: [] }
      });
      await expect(harness.api.enterHomePreset({ presetId: 'missing' })).rejects.toThrow('预设不存在');
    } finally {
      await harness.dispose();
    }
  });

  it('快速开始在没有对话时使用默认预设创建对话并可跨重启持久化', async () => {
    await openHarness();
    let workspaceId = '';
    let threadId = '';
    try {
      const result = await harness.api.enterHomePreset({});
      expect(result).toMatchObject({
        presetId: DEFAULT_PRESET_ID,
        createdWorkspace: false,
        createdThread: true,
        quickStart: { kind: 'default', skippedPresetIds: [] }
      });
      workspaceId = result.workspaceId;
      threadId = result.threadId;

      await harness.restart();
      const chat = await harness.api.getChatSnapshot({ mode: 'exam', workspaceId });
      expect(chat.activeThreadId).toBe(threadId);
      expect(chat.threads.find((item) => item.id === threadId)?.presetId).toBe(DEFAULT_PRESET_ID);
      const again = await harness.api.enterHomePreset({ presetId: DEFAULT_PRESET_ID });
      expect(again).toMatchObject({ workspaceId, threadId, createdThread: false });
    } finally {
      await harness.dispose();
    }
  });
});
