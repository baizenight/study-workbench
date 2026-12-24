import { promises as fs } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ArtifactService } from '../../src/main/backend/artifact-service';
import { resetDataRoot } from '../../src/main/backend/data-management';
import { HomePresetEntryService } from '../../src/main/backend/home-preset-entry';
import { openPresetStore } from '../../src/main/backend/preset-store';
import { openSkillStore } from '../../src/main/backend/skill-store';
import { openTimerStore } from '../../src/main/backend/timer-store';
import type { ChatScope } from '../../src/shared/chat';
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
