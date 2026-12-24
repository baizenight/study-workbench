import { promises as fs } from 'node:fs';
import path from 'node:path';
import { strFromU8, unzipSync } from 'fflate';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { InMemoryCredentialStore, modelApiKeyAccount } from '../../src/main/backend/credentials';
import {
  DataManagementService,
  createDataBackup,
  resetDataRoot
} from '../../src/main/backend/data-management';
import { registerDataManagementIpc } from '../../src/main/backend/data-management-ipc';
import { createWorkbenchApi } from '../../src/preload/api';
import { IPC_CHANNELS } from '../../src/shared/contract';
import { createHash } from 'node:crypto';
import { createDefaultProfile } from '../../src/shared/domain';
import { createTimerSession } from '../../src/shared/timer-engine';
import { createFakeIpcMain } from '../helpers/fake-ipc';
import { createTempDir, pathExists, removeTempDir } from '../helpers/temp-dir';
import { createWorkbenchHarness, type WorkbenchHarness } from '../helpers/workbench-harness';

const SENTINEL_KEY = 'sk-ticket21-BACKUP-SENTINEL-9f3a7c-DO-NOT-LEAK';
const PIXEL_PNG_DATA_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/p9sAAAAASUVORK5CYII=';

interface ArchiveContent {
  entries: Record<string, Uint8Array>;
  manifest: {
    format: string;
    version: number;
    createdAt: string;
    files: Array<{ path: string; bytes: number; sha256: string }>;
  };
}

function readArchive(destinationPath: string, bytes: Buffer): ArchiveContent {
  const entries = unzipSync(new Uint8Array(bytes));
  const manifestRaw = entries['manifest.json'];
  if (!manifestRaw) throw new Error(`归档缺少 manifest.json：${destinationPath}`);
  return {
    entries,
    manifest: JSON.parse(strFromU8(manifestRaw))
  };
}

async function listRelativeFiles(root: string): Promise<string[]> {
  const files: string[] = [];
  const walk = async (dir: string, prefix: string): Promise<void> => {
    const entries = await fs.readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
      const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        await walk(fullPath, relative);
      } else if (entry.isFile()) {
        files.push(relative);
      }
    }
  };
  await walk(root, '');
  return files;
}

async function createJunction(target: string, linkPath: string): Promise<boolean> {
  try {
    await fs.symlink(target, linkPath, 'junction');
    return true;
  } catch {
    return false;
  }
}

describe('数据管理：备份与重置后端', () => {
  let harness: WorkbenchHarness | null = null;
  let tempDirs: string[];

  beforeEach(() => {
    harness = null;
    tempDirs = [];
  });

  afterEach(async () => {
    if (harness) {
      await harness.dispose();
      harness = null;
    }
    for (const dir of tempDirs) {
      await removeTempDir(dir);
    }
    tempDirs = [];
  });

  async function makeTempDir(): Promise<string> {
    const dir = await createTempDir('study-workbench-data-mgmt-');
    tempDirs.push(dir);
    return dir;
  }

  async function seedApplicationData(active: WorkbenchHarness): Promise<{
    explorationWorkspaceId: string;
    modelConfigId: string;
  }> {
    const snapshot = await active.api.updateProfile({ nickname: '备份测试用户' });
    await active.api.setProfileAvatar({ dataUrl: PIXEL_PNG_DATA_URL });
    const withModel = await active.api.createModelConfig({
      name: '备份模型配置',
      providerTemplateId: 'openai',
      baseUrl: 'https://api.openai.com/v1',
      model: 'gpt-4o-mini',
      apiKey: SENTINEL_KEY
    });
    const createdModel = withModel.modelConfigs.find((config) => config.name === '备份模型配置');
    if (!createdModel) throw new Error('未能创建模型配置');
    await active.api.createTodo({ title: '备份待办事项', date: '2026-12-24' });
    const withSubject = await active.api.addSubject({ name: '数学' });
    const subjectId = withSubject.subjects[0]!.id;
    await active.api.updateTimerSettings({ mode: 'countdown', countdownMinutes: 25, selectedSubjectId: subjectId });
    const withExploration = await active.api.createWorkspace({
      mode: 'exploration',
      name: '备份探索工作区'
    });
    const exploration = withExploration.workspaces.find(
      (workspace) => workspace.mode === 'exploration'
    )!;
    expect(snapshot.profile.nickname).toBe('备份测试用户');

    const examWorkspace = withExploration.workspaces.find((workspace) => workspace.mode === 'exam')!;
    const examRoot = path.join(active.dataRoot, 'workspaces', 'exam', examWorkspace.id);
    await fs.mkdir(path.join(examRoot, 'library', 'sources'), { recursive: true });
    await fs.mkdir(path.join(examRoot, 'artifacts'), { recursive: true });
    await fs.mkdir(path.join(examRoot, 'threads'), { recursive: true });
    await fs.writeFile(path.join(examRoot, 'library', 'sources', 'note.md'), '# 资料源文件\n', 'utf8');
    await fs.writeFile(path.join(examRoot, 'artifacts', 'answer.md'), '# 产物文件\n', 'utf8');
    await fs.writeFile(
      path.join(examRoot, 'threads', 'threads.json'),
      `${JSON.stringify({ version: 1, threads: [] }, null, 2)}\n`,
      'utf8'
    );
    await fs.writeFile(
      path.join(active.dataRoot, 'inspiration.json'),
      `${JSON.stringify({ version: 1, cache: null }, null, 2)}\n`,
      'utf8'
    );
    await fs.writeFile(
      path.join(active.dataRoot, 'white-noise.json'),
      `${JSON.stringify({ version: 1, tracks: [] }, null, 2)}\n`,
      'utf8'
    );
    await fs.mkdir(path.join(active.dataRoot, 'white-noise', 'audio'), { recursive: true });
    await fs.writeFile(
      path.join(active.dataRoot, 'white-noise', 'audio', 'tone.bin'),
      Buffer.from([0, 1, 2, 3, 4, 5])
    );

    // 故意注入凭据类文件与密钥字段，验证备份绝不会带出。
    await fs.writeFile(
      path.join(active.dataRoot, 'credentials.json'),
      JSON.stringify({ apiKey: SENTINEL_KEY }),
      'utf8'
    );
    await fs.writeFile(path.join(active.dataRoot, 'server.key'), `key:${SENTINEL_KEY}`, 'utf8');
    const modelsPath = path.join(active.dataRoot, 'models.json');
    const modelsRaw = JSON.parse(await fs.readFile(modelsPath, 'utf8')) as Record<string, unknown>;
    const configs = modelsRaw.configs as Array<Record<string, unknown>>;
    configs[0] = {
      ...configs[0],
      apiKey: SENTINEL_KEY,
      secret: SENTINEL_KEY,
      auth: { accessToken: SENTINEL_KEY, keep: 'kept-value' }
    };
    await fs.writeFile(modelsPath, `${JSON.stringify(modelsRaw, null, 2)}\n`, 'utf8');

    return { explorationWorkspaceId: exploration.id, modelConfigId: createdModel.id };
  }

  it('导出备份包含应用数据与清单，JSON 脱敏且归档不含明文 API Key 与凭据文件', async () => {
    harness = await createWorkbenchHarness();
    const { modelConfigId } = await seedApplicationData(harness);
    expect(harness.credentialStore.has(modelApiKeyAccount(modelConfigId))).toBe(true);

    const destinationDir = await makeTempDir();
    const destination = path.join(destinationDir, 'backup.zip');
    const now = new Date('2026-12-24T10:20:30.000Z');
    const service = new DataManagementService({ dataRoot: harness.dataRoot, now: () => now });
    expect(service.getInfo()).toEqual({
      dataRoot: harness.dataRoot,
      workspaceRoot: path.join(harness.dataRoot, 'workspaces')
    });

    const exportedPath = await service.exportBackup(destination);
    expect(exportedPath).toBe(destination);
    const archiveBytes = await fs.readFile(destination);
    const { entries, manifest } = readArchive(destination, archiveBytes);
    const paths = Object.keys(entries).sort();

    expect(manifest.format).toBe('study-workbench-backup');
    expect(manifest.version).toBe(1);
    expect(manifest.createdAt).toBe(now.toISOString());
    expect(paths).toContain('manifest.json');
    const dataPaths = paths.filter((entry) => entry !== 'manifest.json');
    expect(manifest.files.map((file) => file.path)).toEqual(dataPaths);
    expect(manifest.files.length).toBeGreaterThan(0);
    for (const file of manifest.files) {
      expect(file.bytes).toBe(entries[file.path]!.byteLength);
      expect(file.sha256).toMatch(/^[0-9a-f]{64}$/);
    }

    for (const expected of [
      'settings.json',
      'todos.json',
      'models.json',
      'presets.json',
      'skills.json',
      'timer.json',
      'inspiration.json',
      'white-noise.json',
      'profile.json',
      'white-noise/audio/tone.bin'
    ]) {
      expect(paths, `归档应包含 ${expected}`).toContain(expected);
    }
    expect(paths.some((entry) => entry.startsWith('profile/'))).toBe(true);
    expect(paths.some((entry) => entry.endsWith('/workspace.json'))).toBe(true);
    expect(paths.some((entry) => entry.endsWith('/学习档案.md'))).toBe(true);
    expect(paths.some((entry) => entry.endsWith('/library/sources/note.md'))).toBe(true);
    expect(paths.some((entry) => entry.endsWith('/artifacts/answer.md'))).toBe(true);
    expect(paths.some((entry) => entry.endsWith('/threads/threads.json'))).toBe(true);

    // 归档任何成员与整个归档字节都不含明文 Key。
    for (const entryPath of paths) {
      expect(entryPath).not.toMatch(/credential|secret|\.key$|\.pem$|\.p12$|\.pfx$/i);
      expect(Buffer.from(entries[entryPath]!).indexOf(Buffer.from(SENTINEL_KEY))).toBe(-1);
    }
    expect(archiveBytes.indexOf(Buffer.from(SENTINEL_KEY))).toBe(-1);

    const models = JSON.parse(strFromU8(entries['models.json']!)) as {
      configs: Array<Record<string, unknown>>;
    };
    const archivedConfig = models.configs.find((config) => config.name === '备份模型配置')!;
    expect(archivedConfig).toBeDefined();
    expect(archivedConfig.hasApiKey).toBe(true);
    expect(archivedConfig).not.toHaveProperty('apiKey');
    expect(archivedConfig).not.toHaveProperty('secret');
    expect(archivedConfig.auth).toEqual({ keep: 'kept-value' });
    expect(strFromU8(entries['models.json']!)).not.toContain('accessToken');

    const profile = JSON.parse(strFromU8(entries['profile.json']!)) as { nickname: string };
    expect(profile.nickname).toBe('备份测试用户');
    const todos = JSON.parse(strFromU8(entries['todos.json']!)) as {
      items: Array<{ title: string }>;
    };
    expect(todos.items.some((item) => item.title === '备份待办事项')).toBe(true);
    const timer = JSON.parse(strFromU8(entries['timer.json']!)) as {
      subjects: Array<{ name: string }>;
    };
    expect(timer.subjects.some((subject) => subject.name === '数学')).toBe(true);
  });

  it('空数据目录也能导出仅含清单的合法归档', async () => {
    const dataRoot = await makeTempDir();
    const destinationDir = await makeTempDir();
    const destination = path.join(destinationDir, 'empty.zip');
    const service = new DataManagementService({
      dataRoot,
      now: () => new Date('2026-12-24T00:00:00.000Z')
    });
    await service.exportBackup(destination);
    const bytes = await fs.readFile(destination);
    const { entries, manifest } = readArchive(destination, bytes);
    expect(Object.keys(entries)).toEqual(['manifest.json']);
    expect(manifest.files).toEqual([]);
    expect(manifest.format).toBe('study-workbench-backup');
  });

  it('导出失败不会留下半成品归档或临时文件，取消时返回未导出', async () => {
    const dataRoot = await makeTempDir();
    const destinationDir = await makeTempDir();
    await fs.writeFile(path.join(dataRoot, 'settings.json'), '{}', 'utf8');
    const existingDirectory = path.join(destinationDir, 'existing-dir');
    await fs.mkdir(existingDirectory);
    await expect(
      createDataBackup({ dataRoot, destinationPath: existingDirectory })
    ).rejects.toThrow();
    expect((await fs.readdir(destinationDir)).sort()).toEqual(['existing-dir']);

    const missingParentDestination = path.join(destinationDir, 'missing-parent', 'backup.zip');
    await expect(
      createDataBackup({ dataRoot, destinationPath: missingParentDestination })
    ).rejects.toThrow();
    expect((await fs.readdir(destinationDir)).sort()).toEqual(['existing-dir']);

    const blocker = path.join(destinationDir, 'blocker-file');
    await fs.writeFile(blocker, 'not a directory', 'utf8');
    await expect(
      createDataBackup({ dataRoot, destinationPath: path.join(blocker, 'backup.zip') })
    ).rejects.toThrow();
    expect((await fs.readdir(destinationDir)).sort()).toEqual(['blocker-file', 'existing-dir']);
  });

  it('导出拒绝相对路径、数据目录内目标、符号链接与根路径', async () => {
    const dataRoot = await makeTempDir();
    const outside = await makeTempDir();
    await fs.writeFile(path.join(dataRoot, 'settings.json'), '{}', 'utf8');
    const service = new DataManagementService({ dataRoot });

    await expect(service.exportBackup('relative.zip')).rejects.toThrow('备份目标路径无效');
    await expect(
      service.exportBackup(path.join(dataRoot, 'nested', '..', 'leak.zip'))
    ).rejects.toThrow('备份文件不能保存到数据目录内');
    expect(await pathExists(path.join(dataRoot, 'leak.zip'))).toBe(false);
    // 名称以 `..` 开头但仍在数据目录内的路径（如 `<root>/..outside/x.zip`）也必须拒绝。
    const dotDotPrefixDestination = path.join(dataRoot, '..outside', 'backup.zip');
    await expect(service.exportBackup(dotDotPrefixDestination)).rejects.toThrow(
      '备份文件不能保存到数据目录内'
    );
    expect(await pathExists(path.dirname(dotDotPrefixDestination))).toBe(false);

    const linkPath = path.join(dataRoot, 'linked-outside');
    const created = await createJunction(outside, linkPath);
    expect(created).toBe(true);
    const destination = path.join(outside, 'should-not-exist.zip');
    await expect(service.exportBackup(destination)).rejects.toThrow('符号链接');
    expect(await pathExists(destination)).toBe(false);

    await expect(resetDataRoot({ dataRoot: path.parse(dataRoot).root })).rejects.toThrow('数据目录无效');
    await expect(resetDataRoot({ dataRoot: '   ' })).rejects.toThrow('数据目录无效');
  });

  it('resetDataRoot 仅清空数据目录内容并拒绝含符号链接的数据目录', async () => {
    const dataRoot = await makeTempDir();
    const outside = await makeTempDir();
    await fs.mkdir(path.join(dataRoot, 'workspaces', 'exam', 'w1'), { recursive: true });
    await fs.writeFile(path.join(dataRoot, 'workspaces', 'exam', 'w1', 'workspace.json'), '{}', 'utf8');
    await fs.writeFile(path.join(dataRoot, 'settings.json'), '{"theme":"light"}', 'utf8');
    await fs.writeFile(path.join(outside, 'keep.txt'), 'keep me', 'utf8');

    const linkPath = path.join(dataRoot, 'linked');
    expect(await createJunction(outside, linkPath)).toBe(true);
    await expect(resetDataRoot({ dataRoot })).rejects.toThrow('符号链接');
    // 拒绝时必须尚未删除任何内容。
    expect(await pathExists(path.join(dataRoot, 'settings.json'))).toBe(true);
    expect(await pathExists(path.join(outside, 'keep.txt'))).toBe(true);
    await fs.unlink(linkPath);

    await resetDataRoot({ dataRoot });
    expect(await pathExists(dataRoot)).toBe(true);
    expect(await fs.readdir(dataRoot)).toEqual([]);
    expect(await fs.readFile(path.join(outside, 'keep.txt'), 'utf8')).toBe('keep me');
  });

  it('重置后重开 store 得到默认初始状态、无磁盘残留，且不删除系统凭据条目', async () => {
    harness = await createWorkbenchHarness();
    const { explorationWorkspaceId, modelConfigId } = await seedApplicationData(harness);
    await harness.api.setTheme({ theme: 'light' });
    await harness.api.setActiveMode({ mode: 'exploration' });
    const account = modelApiKeyAccount(modelConfigId);
    const credentialBefore = harness.credentialStore.getSecret(account);
    expect(await credentialBefore).toBe(SENTINEL_KEY);
    // 预置内存态：服务端持有旧快照/线程/主题。
    expect((await harness.api.getSnapshot()).settings.theme).toBe('light');

    const resetSnapshot = await harness.api.resetData();
    expect(resetSnapshot.settings.theme).toBe('dark');
    expect(resetSnapshot.settings.activeMode).toBe('exam');
    expect(resetSnapshot.profile).toEqual(createDefaultProfile());
    expect(resetSnapshot.modelConfigs).toEqual([]);
    expect(resetSnapshot.defaultModelConfigId).toBeNull();
    expect(resetSnapshot.workspaces).toHaveLength(1);
    expect(resetSnapshot.workspaces[0]).toMatchObject({ mode: 'exam', name: '默认工作区' });
    expect(resetSnapshot.workspaces.some((workspace) => workspace.id === explorationWorkspaceId)).toBe(false);

    // 重开后各 store 均为默认状态，不读到旧内存/磁盘数据。
    expect(await harness.api.getSnapshot()).toEqual(resetSnapshot);
    expect(await harness.api.getTodos()).toEqual({ items: [] });
    expect(await harness.api.getProfileAvatar()).toBeNull();
    const timer = await harness.api.getTimerSnapshot();
    expect(timer.subjects).toEqual([]);
    expect(timer.records).toEqual([]);
    expect(timer.activeSession).toBeNull();
    const presets = await harness.api.getPresetSnapshot();
    expect(presets.presets.some((preset) => preset.builtin)).toBe(true);
    const skills = await harness.api.getSkillSnapshot();
    expect(skills.skills.some((skill) => skill.builtin)).toBe(true);

    const files = await listRelativeFiles(harness.dataRoot);
    expect(files.some((file) => /profile\/(avatar)/.test(file))).toBe(false);
    expect(files.some((file) => file.includes(explorationWorkspaceId))).toBe(false);
    for (const file of files) {
      const content = await fs.readFile(path.join(harness.dataRoot, file), 'utf8').catch(() => '');
      expect(content).not.toContain('备份测试用户');
      expect(content).not.toContain('备份模型配置');
      expect(content).not.toContain('备份待办事项');
      expect(content).not.toContain(SENTINEL_KEY);
    }
    const modelsPath = path.join(harness.dataRoot, 'models.json');
    if (await pathExists(modelsPath)) {
      const models = JSON.parse(await fs.readFile(modelsPath, 'utf8')) as { configs?: unknown[] };
      expect(models.configs ?? []).toEqual([]);
    }
    const todosPath = path.join(harness.dataRoot, 'todos.json');
    if (await pathExists(todosPath)) {
      const todos = JSON.parse(await fs.readFile(todosPath, 'utf8')) as { items?: unknown[] };
      expect(todos.items ?? []).toEqual([]);
    }

    // Windows 凭据（此处为注入的内存凭据存储）条目必须保留，重置不负责清除 Key。
    expect(harness.credentialStore.has(account)).toBe(true);
    expect(await harness.credentialStore.getSecret(account)).toBe(SENTINEL_KEY);
  });

  it('IPC 校验可信来源与输入，打开文件夹只打开后端计算的固定目录', async () => {
    const dataRoot = await makeTempDir();
    const shellCalls: Array<{ path: string }> = [];
    const onReset = vi.fn(async () => {
      throw new Error('不应触发');
    });
    const dialog = vi.fn(async () => null);
    const { ipcMain, invoke } = createFakeIpcMain();
    registerDataManagementIpc(
      ipcMain,
      new DataManagementService({ dataRoot }),
      {
        isTrustedSender: () => false,
        shell: {
          openPath: async (target) => {
            shellCalls.push({ path: target });
            return '';
          }
        },
        backupDialog: { chooseBackupPath: dialog },
        onReset
      }
    );
    const untrusted = createWorkbenchApi(invoke);
    await expect(untrusted.getDataManagementInfo()).rejects.toThrow('拒绝来自不受信任来源的请求');
    await expect(untrusted.openDataFolder({ target: 'data' })).rejects.toThrow('拒绝来自不受信任来源的请求');
    await expect(untrusted.exportDataBackup()).rejects.toThrow('拒绝来自不受信任来源的请求');
    await expect(untrusted.resetData()).rejects.toThrow('拒绝来自不受信任来源的请求');
    expect(shellCalls).toEqual([]);
    expect(dialog).not.toHaveBeenCalled();
    expect(onReset).not.toHaveBeenCalled();

    const { ipcMain: trustedIpc, invoke: trustedInvoke } = createFakeIpcMain();
    registerDataManagementIpc(
      trustedIpc,
      new DataManagementService({ dataRoot }),
      {
        isTrustedSender: () => true,
        shell: {
          openPath: async (target) => {
            shellCalls.push({ path: target });
            return target.endsWith('blocked') ? '拒绝访问' : '';
          }
        },
        backupDialog: { chooseBackupPath: dialog },
        onReset
      }
    );
    const api = createWorkbenchApi(trustedInvoke);
    expect(await api.getDataManagementInfo()).toEqual({
      dataRoot,
      workspaceRoot: path.join(dataRoot, 'workspaces')
    });
    await api.openDataFolder({ target: 'data' });
    await api.openDataFolder({ target: 'workspaces' });
    expect(shellCalls).toEqual([
      { path: dataRoot },
      { path: path.join(dataRoot, 'workspaces') }
    ]);
    await expect(api.openDataFolder({ target: 'data', path: 'C:\\Windows' } as never)).rejects.toThrow('参数无效');
    await expect(api.openDataFolder({ target: '..\\outside' } as never)).rejects.toThrow('数据目录类型无效');
    await expect(api.openDataFolder({ path: 'C:\\Windows' } as never)).rejects.toThrow('参数无效');
    expect(shellCalls).toHaveLength(2);
    await expect(trustedInvoke(IPC_CHANNELS.openDataFolder, { target: 'data' })).resolves.toBeUndefined();
  });

  it('IPC 导出由主进程保存对话框决定目标，取消不落盘，拒绝渲染层传路径', async () => {
    const dataRoot = await makeTempDir();
    const destinationDir = await makeTempDir();
    await fs.writeFile(path.join(dataRoot, 'settings.json'), '{}', 'utf8');
    const destination = path.join(destinationDir, 'from-dialog.zip');
    const calls: Array<{ defaultFileName: string; destinationPath: string | null }> = [];
    let nextPath: string | null = destination;
    const { ipcMain, invoke, channels } = createFakeIpcMain();
    registerDataManagementIpc(
      ipcMain,
      new DataManagementService({
        dataRoot,
        now: () => new Date('2026-12-24T08:09:10.000Z')
      }),
      {
        isTrustedSender: () => true,
        shell: { openPath: async () => '' },
        backupDialog: {
          chooseBackupPath: async (defaultFileName) => {
            calls.push({ defaultFileName, destinationPath: nextPath });
            return nextPath;
          }
        },
        onReset: async () => {
          throw new Error('不应触发');
        }
      }
    );
    expect(channels).toEqual([
      IPC_CHANNELS.getDataManagementInfo,
      IPC_CHANNELS.openDataFolder,
      IPC_CHANNELS.exportDataBackup,
      IPC_CHANNELS.resetData
    ]);
    const api = createWorkbenchApi(invoke);

    const exported = await api.exportDataBackup();
    expect(exported).toEqual({ exported: true, filePath: destination });
    expect(calls[0]!.defaultFileName).toBe('study-workbench-backup-20261224T080910Z.zip');
    expect(await pathExists(destination)).toBe(true);

    nextPath = null;
    const cancelled = await api.exportDataBackup();
    expect(cancelled).toEqual({ exported: false });
    expect(calls[1]!.destinationPath).toBeNull();

    const dialogCountBefore = calls.length;
    await expect(
      invoke(IPC_CHANNELS.exportDataBackup, { destinationPath: path.join(destinationDir, 'evil.zip') })
    ).rejects.toThrow('参数无效');
    await expect(invoke(IPC_CHANNELS.resetData, { dataRoot: destinationDir })).rejects.toThrow('参数无效');
    await expect(invoke(IPC_CHANNELS.getDataManagementInfo, { path: 'C:\\' })).rejects.toThrow('参数无效');
    expect(calls).toHaveLength(dialogCountBefore);
  });

  it('IPC 打开文件夹失败返回可读错误', async () => {
    const dataRoot = await makeTempDir();
    const { ipcMain, invoke } = createFakeIpcMain();
    registerDataManagementIpc(
      ipcMain,
      new DataManagementService({ dataRoot }),
      {
        isTrustedSender: () => true,
        shell: { openPath: async () => '拒绝访问' },
        backupDialog: { chooseBackupPath: async () => null },
        onReset: async () => {
          throw new Error('不应触发');
        }
      }
    );
    const api = createWorkbenchApi(invoke);
    await expect(api.openDataFolder({ target: 'data' })).rejects.toThrow('无法打开文件夹：拒绝访问');
  });

  it('harness 中通过 IPC 导出与重置：对话框可注入、重置后 API 仍可用且状态一致', async () => {
    const destinationDir = await makeTempDir();
    const destination = path.join(destinationDir, 'harness-export.zip');
    harness = await createWorkbenchHarness(undefined, { backupExportPath: destination });
    await harness.api.createTodo({ title: 'harness 待办', date: '2026-12-24' });

    const exported = await harness.api.exportDataBackup();
    expect(exported).toEqual({ exported: true, filePath: destination });
    expect(await pathExists(destination)).toBe(true);
    expect(harness.backupExportCalls).toHaveLength(1);
    expect(harness.backupExportCalls[0]!.destinationPath).toBe(destination);
    expect(harness.backupExportCalls[0]!.defaultFileName).toMatch(
      /^study-workbench-backup-\d{8}T\d{6}Z\.zip$/
    );
    expect((await harness.api.getTodos()).items).toHaveLength(1);

    const reset = await harness.api.resetData();
    expect(reset.settings.theme).toBe('dark');
    expect((await harness.api.getTodos()).items).toEqual([]);
    expect((await harness.api.getSnapshot()).workspaces.map((workspace) => workspace.name)).toEqual([
      '默认工作区'
    ]);
  });

  it('用户目录内容按原始字节完整备份：资料库凭据同名文件与工作区 JSON 字段不被清理或改写', async () => {
    harness = await createWorkbenchHarness();
    await harness.api.createModelConfig({
      name: '反向完整性测试模型',
      providerTemplateId: 'openai',
      baseUrl: 'https://api.openai.com/v1',
      model: 'gpt-4o-mini',
      apiKey: SENTINEL_KEY
    });
    const snapshot = await harness.api.getSnapshot();
    const examWorkspace = snapshot.workspaces.find((workspace) => workspace.mode === 'exam')!;
    const workspaceRoot = path.join(harness.dataRoot, 'workspaces', 'exam', examWorkspace.id);
    const sourcesDir = path.join(workspaceRoot, 'library', 'sources');
    const artifactsDir = path.join(workspaceRoot, 'artifacts');
    await fs.mkdir(sourcesDir, { recursive: true });
    await fs.mkdir(artifactsDir, { recursive: true });

    const userFiles: Array<{ relative: string; absolute: string; bytes: Buffer }> = [
      {
        relative: `workspaces/exam/${examWorkspace.id}/library/sources/credentials.md`,
        absolute: path.join(sourcesDir, 'credentials.md'),
        bytes: Buffer.from('# 用户资料 credentials\n合法内容不应被跳过\n', 'utf8')
      },
      {
        relative: `workspaces/exam/${examWorkspace.id}/library/sources/secret.pdf`,
        absolute: path.join(sourcesDir, 'secret.pdf'),
        bytes: Buffer.from([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x37, 0x00, 0xff, 0x10, 0x20])
      },
      {
        relative: `workspaces/exam/${examWorkspace.id}/library/sources/apikey.md`,
        absolute: path.join(sourcesDir, 'apikey.md'),
        bytes: Buffer.from('apikey 同名资料不是密钥文件\n', 'utf8')
      },
      {
        relative: `workspaces/exam/${examWorkspace.id}/library/sources/credentials.json`,
        absolute: path.join(sourcesDir, 'credentials.json'),
        bytes: Buffer.from('{"token":"library-keep","secret":"library-secret"}\n', 'utf8')
      },
      {
        // 用户资料文件名以 .tmp 结尾但不是应用原子写临时文件，必须保留。
        relative: `workspaces/exam/${examWorkspace.id}/library/sources/草稿.tmp`,
        absolute: path.join(sourcesDir, '草稿.tmp'),
        bytes: Buffer.from('用户临时命名资料也必须完整备份\n', 'utf8')
      },
      {
        relative: `workspaces/exam/${examWorkspace.id}/artifacts/function.json`,
        absolute: path.join(artifactsDir, 'function.json'),
        bytes: Buffer.from(
          '{"expressions":["x^2"],"token":"keep-token","secret":"keep-secret","password":"keep-password","nested":{"accessToken":"keep-access","cookie":"keep-cookie","note":"原样保留"}}'
        )
      },
      {
        relative: `workspaces/exam/${examWorkspace.id}/artifacts/geometry.json`,
        absolute: path.join(artifactsDir, 'geometry.json'),
        bytes: Buffer.from('{\r\n  "points": [],\r\n  "token": "keep-crlf"\r\n}\r\n', 'utf8')
      }
    ];
    for (const file of userFiles) {
      await fs.writeFile(file.absolute, file.bytes);
    }
    // 顶层应用目录中的凭据文件仍应跳过，但不能波及用户目录里的同名文件。
    await fs.writeFile(
      path.join(harness.dataRoot, 'credentials.json'),
      JSON.stringify({ apiKey: SENTINEL_KEY }),
      'utf8'
    );
    await fs.writeFile(path.join(harness.dataRoot, 'server.key'), `key:${SENTINEL_KEY}`, 'utf8');

    const destinationDir = await makeTempDir();
    const destination = path.join(destinationDir, 'user-content.zip');
    const service = new DataManagementService({ dataRoot: harness.dataRoot });
    await service.exportBackup(destination);
    const archiveBytes = await fs.readFile(destination);
    const { entries, manifest } = readArchive(destination, archiveBytes);
    const paths = Object.keys(entries);

    for (const file of userFiles) {
      expect(paths, `归档应包含用户文件 ${file.relative}`).toContain(file.relative);
      expect(
        Buffer.from(entries[file.relative]!).equals(file.bytes),
        `用户文件必须按原始字节备份：${file.relative}`
      ).toBe(true);
      const manifestEntry = manifest.files.find((item) => item.path === file.relative);
      expect(manifestEntry?.bytes).toBe(file.bytes.byteLength);
      expect(manifestEntry?.sha256).toBe(createHash('sha256').update(file.bytes).digest('hex'));
    }
    expect(paths).not.toContain('credentials.json');
    expect(paths).not.toContain('server.key');
    expect(Buffer.from(entries['models.json']!).indexOf(Buffer.from(SENTINEL_KEY))).toBe(-1);
    expect(archiveBytes.indexOf(Buffer.from(SENTINEL_KEY))).toBe(-1);
  });

  it('重置后主页预设入口指向重开的新 store 并可正常进入预设对话', async () => {
    harness = await createWorkbenchHarness();
    const before = await harness.api.getSnapshot();
    const oldWorkspace = before.workspaces.find((workspace) => workspace.mode === 'exam')!;
    const oldEntry = await harness.api.enterHomePreset({ presetId: 'builtin-math' });
    expect(oldEntry.createdThread).toBe(true);
    expect(oldEntry.workspaceId).toBe(oldWorkspace.id);
    const oldThreadId = oldEntry.threadId;

    const resetSnapshot = await harness.api.resetData();
    expect(resetSnapshot.workspaces).toHaveLength(1);
    expect(resetSnapshot.workspaces[0]!.name).toBe('默认工作区');

    const entered = await harness.api.enterHomePreset({ presetId: 'builtin-math' });
    expect(entered.presetId).toBe('builtin-math');
    expect(entered.createdThread).toBe(true);
    expect(entered.threadId).not.toBe(oldThreadId);
    const current = await harness.api.getSnapshot();
    expect(entered.snapshot).toEqual(current);
    expect(current.workspaces.some((workspace) => workspace.id === entered.workspaceId)).toBe(true);
    expect(entered.chat.threads.some((thread) => thread.id === entered.threadId)).toBe(true);
    const threadsPath = path.join(
      harness.dataRoot,
      'workspaces',
      entered.snapshot.workspaces.find((workspace) => workspace.id === entered.workspaceId)!.mode,
      entered.workspaceId,
      'threads',
      'threads.json'
    );
    const persisted = JSON.parse(await fs.readFile(threadsPath, 'utf8')) as {
      threads: Array<{ id: string }>;
    };
    expect(persisted.threads.some((thread) => thread.id === entered.threadId)).toBe(true);
    expect(persisted.threads.some((thread) => thread.id === oldThreadId)).toBe(false);
  });

  it('运行中计时写入与重置并发后不复活旧 timer.json 或旧会话，新快照为默认状态', async () => {
    harness = await createWorkbenchHarness();
    const withSubject = await harness.api.addSubject({ name: '数学' });
    const subject = withSubject.subjects[0]!;
    const initialTimer = await harness.api.getTimerSnapshot();
    const runningSession = createTimerSession({
      mode: initialTimer.settings.mode,
      subject,
      settings: initialTimer.settings,
      nowMs: Date.now()
    });
    await harness.api.saveTimerSession({ session: runningSession });
    expect((await harness.api.getTimerSnapshot()).activeSession?.status).toBe('running');

    const staleWrites = Array.from({ length: 5 }, () =>
      harness!.api
        .saveTimerSession({ session: runningSession })
        .then(
          () => ({ ok: true as const }),
          (error: unknown) => ({ ok: false as const, error })
        )
    );
    const resetSnapshot = await harness.api.resetData();
    await Promise.all(staleWrites);

    expect(resetSnapshot.settings.theme).toBe('dark');
    const after = await harness.api.getTimerSnapshot();
    expect(after.subjects).toEqual([]);
    expect(after.records).toEqual([]);
    expect(after.activeSession).toBeNull();
    expect(await pathExists(path.join(harness.dataRoot, 'timer.json'))).toBe(false);
    const snapshotAfter = await harness.api.getSnapshot();
    expect(snapshotAfter.workspaces).toHaveLength(1);
    expect(snapshotAfter.workspaces[0]!.name).toBe('默认工作区');
  });

  it('服务 resolveFolder 只接受固定枚举，不返回任意路径', () => {
    const service = new DataManagementService({ dataRoot: path.join('C:', 'data-root') });
    expect(service.resolveFolder('data')).toBe(path.resolve(path.join('C:', 'data-root')));
    expect(service.resolveFolder('workspaces')).toBe(
      path.join(path.resolve(path.join('C:', 'data-root')), 'workspaces')
    );
    expect(() => service.resolveFolder('..' as never)).toThrow('数据目录类型无效');
    expect(() => service.resolveFolder('C:\\Windows' as never)).toThrow('数据目录类型无效');
  });
});
