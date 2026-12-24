import { promises as fs } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ArtifactService } from '../../src/main/backend/artifact-service';
import { ChatService } from '../../src/main/backend/chat-service';
import { ChatStateStore } from '../../src/main/backend/chat-state-store';
import { InMemoryCredentialStore } from '../../src/main/backend/credentials';
import { createMockAgentRuntime } from '../../src/main/backend/mock-agent-runtime';
import { createDefaultModeRegistry } from '../../src/main/backend/mode-runtime';
import { FileThreadRepository } from '../../src/main/backend/thread-repository';
import { resetDataRoot } from '../../src/main/backend/data-management';
import { HomePresetEntryService } from '../../src/main/backend/home-preset-entry';
import { createMockProviderAdapter } from '../../src/main/backend/mock-provider';
import { openPresetStore } from '../../src/main/backend/preset-store';
import { openSkillStore } from '../../src/main/backend/skill-store';
import { openTimerStore } from '../../src/main/backend/timer-store';
import { openWorkbenchStore } from '../../src/main/backend/workbench-store';
import type { ChatScope, ChatSnapshot } from '../../src/shared/chat';
import type { Snapshot, Workspace } from '../../src/shared/domain';
import { DEFAULT_PRESET_ID, type Preset } from '../../src/shared/presets';
import { createTempDir, pathExists, removeTempDir } from '../helpers/temp-dir';

function deferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const SCOPE: ChatScope = { mode: 'exam', workspaceId: 'ws-1' };

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await createTempDir('study-workbench-quiescence-');
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  for (const dir of tempDirs.splice(0)) {
    await removeTempDir(dir);
  }
});

describe('存储 dispose closed 守卫与在途操作排空', () => {
  it('TimerStore：dispose 立即拒绝后续读写并排空已排队写盘', async () => {
    const dataRoot = await makeTempDir();
    let armed = false;
    let writeStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      writeStarted = resolve;
    });
    const gate = deferred<void>();
    const store = await openTimerStore({
      dataRoot,
      hooks: {
        beforeWrite: async () => {
          if (!armed) return;
          armed = false;
          writeStarted();
          await gate.promise;
        }
      }
    });
    await store.addSubject({ name: '数学' });

    armed = true;
    const pendingWrite = store.saveTimerSession({ session: null });
    await started;
    const disposePromise = store.dispose();
    await expect(store.getTimerSnapshot()).rejects.toThrow('计时存储已关闭');
    await expect(store.addSubject({ name: '英语' })).rejects.toThrow('计时存储已关闭');
    await expect(store.saveTimerSession({ session: null })).rejects.toThrow('计时存储已关闭');

    gate.resolve();
    await pendingWrite;
    await disposePromise;
    // dispose 幂等，且已排队的写入在排空前完成。
    await store.dispose();
    await expect(store.getTimerSnapshot()).rejects.toThrow('计时存储已关闭');
    const persisted = JSON.parse(await fs.readFile(path.join(dataRoot, 'timer.json'), 'utf8')) as {
      subjects: Array<{ name: string }>;
    };
    expect(persisted.subjects.map((subject) => subject.name)).toEqual(['数学']);
  });

  it('PresetStore：dispose 后拒绝后续读写并排空已排队写入', async () => {
    const dataRoot = await makeTempDir();
    let armed = false;
    let writeStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      writeStarted = resolve;
    });
    const gate = deferred<void>();
    const store = await openPresetStore({
      dataRoot,
      hooks: {
        beforeWrite: async () => {
          if (!armed) return;
          armed = false;
          writeStarted();
          await gate.promise;
        }
      }
    });

    armed = true;
    const pending = store.createPreset({
      name: '关闭前排队预设',
      description: '',
      icon: '📘',
      prompt: '请帮我复习',
      tools: [],
      outputConstraints: {
        maxCharacters: null,
        contentLimits: '',
        style: '',
        mustInclude: [],
        mustAvoid: []
      },
      defaultModelConfigId: null
    });
    await started;
    const disposePromise = store.dispose();
    await expect(store.getSnapshot()).rejects.toThrow('预设存储已关闭');
    await expect(store.getPreset('builtin-general')).rejects.toThrow('预设存储已关闭');
    await expect(
      store.createPreset({
        name: '关闭后新预设',
        description: '',
        icon: '📘',
        prompt: '不应写入',
        tools: [],
        outputConstraints: {
          maxCharacters: null,
          contentLimits: '',
          style: '',
          mustInclude: [],
          mustAvoid: []
        },
        defaultModelConfigId: null
      })
    ).rejects.toThrow('预设存储已关闭');

    gate.resolve();
    await pending;
    await disposePromise;
    await store.dispose();
    const persisted = JSON.parse(await fs.readFile(path.join(dataRoot, 'presets.json'), 'utf8')) as {
      presets: Array<{ name: string }>;
    };
    expect(persisted.presets.some((preset) => preset.name === '关闭前排队预设')).toBe(true);
    expect(persisted.presets.some((preset) => preset.name === '关闭后新预设')).toBe(false);
  });

  it('SkillStore：dispose 后拒绝后续读写并排空已排队写入', async () => {
    const dataRoot = await makeTempDir();
    let armed = false;
    let writeStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      writeStarted = resolve;
    });
    const gate = deferred<void>();
    const store = await openSkillStore({
      dataRoot,
      hooks: {
        beforeWrite: async () => {
          if (!armed) return;
          armed = false;
          writeStarted();
          await gate.promise;
        }
      }
    });

    armed = true;
    const pending = store.createSkill({
      name: '关闭前排队技巧',
      description: '排队写入',
      instruction: '按步骤讲清楚',
      trigger: 'manual',
      enabled: true
    });
    await started;
    const disposePromise = store.dispose();
    await expect(store.getSnapshot()).rejects.toThrow('技巧存储已关闭');
    await expect(store.getSkill('builtin-explain')).rejects.toThrow('技巧存储已关闭');
    await expect(
      store.createSkill({
        name: '关闭后新技巧',
        description: '',
        instruction: '不应写入',
        trigger: 'manual',
        enabled: true
      })
    ).rejects.toThrow('技巧存储已关闭');

    gate.resolve();
    await pending;
    await disposePromise;
    await store.dispose();
    const persisted = JSON.parse(await fs.readFile(path.join(dataRoot, 'skills.json'), 'utf8')) as {
      skills: Array<{ name: string }>;
    };
    expect(persisted.skills.some((skill) => skill.name === '关闭前排队技巧')).toBe(true);
    expect(persisted.skills.some((skill) => skill.name === '关闭后新技巧')).toBe(false);
  });

  it('ArtifactService：dispose 后在途保存被拒绝且重置后不重建旧产物目录', async () => {
    const dataRoot = await makeTempDir();
    const workspaceDir = path.join(dataRoot, 'workspaces', 'exam', 'ws-1');
    await fs.mkdir(workspaceDir, { recursive: true });
    let resolveWorkspaceGate!: (allowed: boolean) => void;
    let markStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      markStarted = resolve;
    });
    const gate = deferred<boolean>();
    const resolveWorkspace = vi.fn(async (mode: ChatScope['mode'], workspaceId: string) => {
      if (mode !== 'exam' || workspaceId !== 'ws-1') return false;
      markStarted();
      resolveWorkspaceGate = (allowed) => gate.resolve(allowed);
      return gate.promise;
    });
    const service = new ArtifactService({ dataRoot, resolveWorkspace });

    const inFlight = service.save(SCOPE, {
      title: '在途产物',
      kind: 'markdown',
      content: '# 在途产物\n'
    });
    await started;
    const disposePromise = service.dispose();
    await expect(service.list(SCOPE)).rejects.toThrow('产物服务已关闭');
    await expect(
      service.save(SCOPE, { title: '关闭后产物', kind: 'markdown', content: '# 不应写入' })
    ).rejects.toThrow('产物服务已关闭');
    await expect(service.read(SCOPE, '在途产物.md')).rejects.toThrow('产物服务已关闭');

    await resetDataRoot({ dataRoot });
    resolveWorkspaceGate(true);
    await expect(inFlight).rejects.toThrow('产物服务已关闭');
    await disposePromise;
    await service.dispose();
    expect(await pathExists(path.join(workspaceDir, 'artifacts'))).toBe(false);
  });

  it('ChatService / ChatStateStore：dispose 排空已进入作用域队列的线程写入并拒绝新请求', async () => {
    const dataRoot = await makeTempDir();
    await fs.mkdir(path.join(dataRoot, 'workspaces', 'exam', 'ws-1'), { recursive: true });
    let armed = false;
    let writeStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      writeStarted = resolve;
    });
    const gate = deferred<void>();
    const repository = new FileThreadRepository({
      dataRoot,
      hooks: {
        beforeWrite: async () => {
          if (!armed) return;
          armed = false;
          writeStarted();
          await gate.promise;
        }
      }
    });
    const service = new ChatService({
      repository,
      modes: createDefaultModeRegistry({
        examExecutor: createMockAgentRuntime({ chunkDelayMs: 0 })
      }),
      resolveWorkspace: async () => true
    });

    armed = true;
    const pendingCreate = service.createThread({
      mode: 'exam',
      workspaceId: 'ws-1',
      title: '在途线程创建'
    });
    await started;
    const disposePromise = service.dispose();
    await expect(
      service.createThread({ mode: 'exam', workspaceId: 'ws-1', title: '关闭后新线程' })
    ).rejects.toThrow('对话服务已关闭');
    let disposeResolved = false;
    void disposePromise.then(() => {
      disposeResolved = true;
    });
    await Promise.resolve();
    expect(disposeResolved).toBe(false);

    gate.resolve();
    await pendingCreate;
    await disposePromise;
    await service.dispose();
    await expect(
      service.createThread({ mode: 'exam', workspaceId: 'ws-1', title: '关闭后新线程' })
    ).rejects.toThrow('对话服务已关闭');
    // 既有只读快照仍可读取已落盘的终态，不破坏既有 chat 生命周期契约。
    expect((await service.getSnapshot({ mode: 'exam', workspaceId: 'ws-1' })).threads).toHaveLength(1);
    expect(JSON.parse(await fs.readFile(
      path.join(dataRoot, 'workspaces', 'exam', 'ws-1', 'threads', 'threads.json'),
      'utf8'
    )).threads).toHaveLength(1);
    const persisted = JSON.parse(
      await fs.readFile(path.join(dataRoot, 'workspaces', 'exam', 'ws-1', 'threads', 'threads.json'), 'utf8')
    ) as { threads: Array<{ title: string }> };
    expect(persisted.threads.some((thread) => thread.title === '在途线程创建')).toBe(true);

    const stateStore = new ChatStateStore({ repository });
    await stateStore.dispose();
    await stateStore.dispose();
    await expect(stateStore.get(SCOPE)).rejects.toThrow('对话状态存储已关闭');
  });

  it('WorkbenchStore：dispose 后拒绝后续读写并排空已入队的删除工作区操作', async () => {
    const dataRoot = await makeTempDir();
    let armed = false;
    let deleteStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      deleteStarted = resolve;
    });
    const gate = deferred<void>();
    const store = await openWorkbenchStore({
      dataRoot,
      credentialStore: new InMemoryCredentialStore(),
      providerAdapter: createMockProviderAdapter(),
      beforeWorkspaceDelete: async () => {
        if (!armed) return;
        armed = false;
        deleteStarted();
        await gate.promise;
      }
    });
    const created = await store.createWorkspace({ mode: 'exploration', name: '在途删除工作区' });
    const workspace = created.workspaces.find((item) => item.mode === 'exploration')!;
    const workspaceDir = path.join(dataRoot, 'workspaces', 'exploration', workspace.id);
    expect(await pathExists(workspaceDir)).toBe(true);

    armed = true;
    const pendingDelete = store.deleteWorkspace({ mode: 'exploration', id: workspace.id });
    await started;
    const disposePromise = store.dispose();
    await expect(store.getSnapshot()).rejects.toThrow('工作区存储已关闭');
    await expect(store.setTheme({ theme: 'light' })).rejects.toThrow('工作区存储已关闭');
    await expect(store.getTodos()).rejects.toThrow('工作区存储已关闭');

    gate.resolve();
    await pendingDelete;
    await disposePromise;
    await store.dispose();
    await expect(store.getSnapshot()).rejects.toThrow('工作区存储已关闭');
    expect(await pathExists(workspaceDir)).toBe(false);
  });

  it('HomePresetEntryService：已入队的进入请求被排空完成，同时拒绝 dispose 后的新请求', async () => {
    const now = '2026-12-23T00:00:00.000Z';
    const workspace: Workspace = {
      id: 'exam-1',
      name: '默认工作区',
      mode: 'exam',
      createdAt: now,
      updatedAt: now
    };
    const snapshot: Snapshot = {
      settings: { theme: 'dark', activeMode: 'exam', selectedWorkspaceByMode: { exam: 'exam-1' } },
      workspaces: [workspace],
      profile: { nickname: '', hasAvatar: false },
      modelConfigs: [],
      defaultModelConfigId: null
    };
    const preset = { id: 'builtin-math', name: '数学', builtin: true } as Preset;
    const chatSnapshot: ChatSnapshot = {
      mode: 'exam',
      workspaceId: 'exam-1',
      threads: [],
      activeThreadId: null
    };
    const createdThread = {
      id: 'thread-drained',
      title: '新对话',
      createdAt: now,
      updatedAt: now,
      messages: [],
      presetId: 'builtin-math'
    };
    const gate = deferred<void>();
    let snapshotCalls = 0;
    const service = new HomePresetEntryService({
      store: {
        getSnapshot: async () => {
          snapshotCalls += 1;
          if (snapshotCalls === 1) await gate.promise;
          return snapshot;
        },
        createWorkspace: async () => snapshot,
        selectWorkspace: async () => snapshot,
        setActiveMode: async () => snapshot
      },
      presets: {
        getPreset: async (id: string) => (id === preset.id ? preset : id === DEFAULT_PRESET_ID ? preset : null)
      },
      chat: {
        getSnapshot: async () => chatSnapshot,
        selectThread: async () => chatSnapshot,
        createThreadWithPreset: async () => ({
          ...chatSnapshot,
          threads: [createdThread],
          activeThreadId: createdThread.id
        })
      }
    });

    const pending = service.enterPreset({ presetId: 'builtin-math' });
    await Promise.resolve();
    const disposePromise = service.dispose();
    await expect(service.enterPreset({ presetId: 'builtin-math' })).rejects.toThrow(
      '主页预设入口服务已关闭'
    );
    gate.resolve();
    const result = await pending;
    expect(result.threadId).toBe('thread-drained');
    expect(result.createdThread).toBe(true);
    await disposePromise;
    await service.dispose();
    await expect(service.enterPreset({ presetId: 'builtin-math' })).rejects.toThrow(
      '主页预设入口服务已关闭'
    );
  });

  it('HomePresetEntryService：dispose 后拒绝新的入口请求', async () => {
    const service = new HomePresetEntryService({
      store: {
        getSnapshot: async () => {
          throw new Error('不应访问');
        },
        createWorkspace: async () => {
          throw new Error('不应访问');
        },
        selectWorkspace: async () => {
          throw new Error('不应访问');
        },
        setActiveMode: async () => {
          throw new Error('不应访问');
        }
      },
      presets: {
        getPreset: async () => null
      },
      chat: {
        getSnapshot: async () => {
          throw new Error('不应访问');
        },
        selectThread: async () => {
          throw new Error('不应访问');
        },
        createThreadWithPreset: async () => {
          throw new Error('不应访问');
        }
      }
    });
    await service.dispose();
    await service.dispose();
    await expect(service.enterPreset({ presetId: 'builtin-general' })).rejects.toThrow(
      '主页预设入口服务已关闭'
    );
  });
});
