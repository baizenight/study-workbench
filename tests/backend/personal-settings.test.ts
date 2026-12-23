import { promises as fs } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  InMemoryCredentialStore,
  KEYRING_UNAVAILABLE_MESSAGE,
  KeyringCredentialStore,
  modelApiKeyAccount,
  type CredentialStore,
  type KeyringEntryLike
} from '../../src/main/backend/credentials';
import { createMockProviderAdapter } from '../../src/main/backend/mock-provider';
import {
  createProviderAdapter,
  type ProviderAdapter,
  type ProviderCallConfig
} from '../../src/main/backend/provider-adapter';
import { openWorkbenchStore } from '../../src/main/backend/workbench-store';
import { MAX_AVATAR_BYTES } from '../../src/shared/domain';
import { createWorkbenchHarness } from '../helpers/workbench-harness';
import { createTempDir, pathExists, removeTempDir } from '../helpers/temp-dir';

const keyringLoader = vi.hoisted(() =>
  vi.fn(() => {
    throw new Error('native keyring module should not be loaded');
  })
);

vi.mock('@napi-rs/keyring', () => {
  keyringLoader();
  return {
    Entry: class Entry {}
  };
});

const PIXEL_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/p9sAAAAASUVORK5CYII=';
const PIXEL_PNG_BYTES = Buffer.from(PIXEL_PNG_BASE64, 'base64');
const PIXEL_PNG_DATA_URL = `data:image/png;base64,${PIXEL_PNG_BASE64}`;

const SAMPLE_GIF = Buffer.concat([
  Buffer.from('GIF89a', 'latin1'),
  Buffer.from([0x01, 0x00, 0x01, 0x00, 0x00, 0x00, 0x00, 0x3b])
]);
const SAMPLE_JPEG = Buffer.from([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0xff, 0xd9
]);
const SAMPLE_WEBP = Buffer.concat([
  Buffer.from('RIFF', 'latin1'),
  Buffer.from([0x1a, 0x00, 0x00, 0x00]),
  Buffer.from('WEBP', 'latin1'),
  Buffer.from('VP8 ', 'latin1'),
  Buffer.from([0x00, 0x00, 0x00, 0x00])
]);

function sequentialIds(prefix = 'id'): () => string {
  let counter = 0;
  return () => `${prefix}-${(counter += 1)}`;
}

function dataUrl(mime: string, bytes: Buffer): string {
  return `data:${mime};base64,${bytes.toString('base64')}`;
}

interface TestStoreOptions {
  makeId?: () => string;
  now?: () => string;
  credentialStore?: CredentialStore;
  providerAdapter?: ProviderAdapter;
}

async function openStore<TCredentialStore extends CredentialStore = InMemoryCredentialStore>(
  dataRoot: string,
  options: Omit<TestStoreOptions, 'credentialStore'> & { credentialStore?: TCredentialStore } = {}
) {
  const credentialStore = (options.credentialStore ?? new InMemoryCredentialStore()) as TCredentialStore;
  const providerAdapter = options.providerAdapter ?? createMockProviderAdapter();
  const store = await openWorkbenchStore({
    dataRoot,
    credentialStore,
    providerAdapter,
    ...(options.makeId ? { makeId: options.makeId } : {}),
    ...(options.now ? { now: options.now } : {})
  });
  return { store, credentialStore, providerAdapter };
}

async function readModelsJson(dataRoot: string): Promise<{ text: string; data: any }> {
  const text = await fs.readFile(path.join(dataRoot, 'models.json'), 'utf8');
  return { text, data: JSON.parse(text) };
}

async function readProfileJson(dataRoot: string): Promise<any> {
  return JSON.parse(await fs.readFile(path.join(dataRoot, 'profile.json'), 'utf8'));
}

async function listFilesRecursive(root: string): Promise<string[]> {
  const files: string[] = [];
  const walk = async (dir: string): Promise<void> => {
    const entries = await fs.readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        await walk(fullPath);
      } else if (entry.isFile()) {
        files.push(fullPath);
      }
    }
  };
  await walk(root);
  return files;
}

const BASE_MODEL_INPUT = {
  name: '测试配置',
  providerTemplateId: 'deepseek' as const,
  baseUrl: 'https://api.deepseek.com/v1',
  model: 'deepseek-chat',
  apiKey: 'sk-valid'
};

describe('个人资料与头像', () => {
  let dataRoot: string;

  beforeEach(async () => {
    dataRoot = await createTempDir();
  });

  afterEach(async () => {
    await removeTempDir(dataRoot);
  });

  it('初始快照包含默认个人资料与空模型配置，且不污染既有 settings 结构', async () => {
    const { store } = await openStore(dataRoot);
    const snapshot = await store.getSnapshot();

    expect(snapshot.profile).toEqual({ nickname: '', hasAvatar: false });
    expect(snapshot.modelConfigs).toEqual([]);
    expect(snapshot.defaultModelConfigId).toBeNull();
    expect(Object.keys(snapshot.settings).sort()).toEqual([
      'activeMode',
      'selectedWorkspaceByMode',
      'theme'
    ]);
    expect(snapshot.settings.theme).toBe('dark');
    expect(snapshot.settings.activeMode).toBe('exam');
    expect(await store.getProfileAvatar()).toBeNull();
  });

  it('昵称保存会 trim、校验长度与控制字符，重启后保留', async () => {
    const { store } = await openStore(dataRoot, { makeId: sequentialIds('id') });

    const saved = await store.updateProfile({ nickname: '  小南梁  ' });
    expect(saved.profile).toEqual({ nickname: '小南梁', hasAvatar: false });
    expect(await readProfileJson(dataRoot)).toEqual({ nickname: '小南梁', avatar: null });

    await expect(store.updateProfile({ nickname: 123 as never })).rejects.toThrow('昵称必须是文本');
    await expect(store.updateProfile(null)).rejects.toThrow('参数无效');
    await expect(store.updateProfile({ nickname: 'a'.repeat(25) })).rejects.toThrow(
      '昵称不能超过 24 个字符'
    );
    await expect(store.updateProfile({ nickname: 'bad\u0000name' })).rejects.toThrow(
      '昵称不能包含控制字符'
    );
    await expect(store.updateProfile({ nickname: 'line\nbreak' })).rejects.toThrow(
      '昵称不能包含控制字符'
    );
    expect((await store.getSnapshot()).profile.nickname).toBe('小南梁');

    const emojiNickname = '😀'.repeat(24);
    const emojiSaved = await store.updateProfile({ nickname: `  ${emojiNickname}  ` });
    expect(emojiSaved.profile.nickname).toBe(emojiNickname);
    expect([...emojiSaved.profile.nickname]).toHaveLength(24);

    const cleared = await store.updateProfile({ nickname: '   ' });
    expect(cleared.profile.nickname).toBe('');

    await store.updateProfile({ nickname: '重启保留' });
    const { store: reopened } = await openStore(dataRoot, { makeId: sequentialIds('id2') });
    expect((await reopened.getSnapshot()).profile).toEqual({ nickname: '重启保留', hasAvatar: false });
  });

  it('合法头像可保存、读取、重启保留，并在切换格式时清理旧文件', async () => {
    const { store } = await openStore(dataRoot, { makeId: sequentialIds('id') });

    const saved = await store.setProfileAvatar({ dataUrl: PIXEL_PNG_DATA_URL });
    expect(saved.profile).toEqual({ nickname: '', hasAvatar: true });
    expect(await store.getProfileAvatar()).toBe(PIXEL_PNG_DATA_URL);

    const avatarFile = path.join(dataRoot, 'profile', 'avatar.png');
    expect((await fs.readFile(avatarFile)).equals(PIXEL_PNG_BYTES)).toBe(true);
    expect(await readProfileJson(dataRoot)).toEqual({
      nickname: '',
      avatar: { fileName: 'avatar.png', mimeType: 'image/png' }
    });

    const renamed = await store.updateProfile({ nickname: '头像用户' });
    expect(renamed.profile).toEqual({ nickname: '头像用户', hasAvatar: true });
    expect(await readProfileJson(dataRoot)).toEqual({
      nickname: '头像用户',
      avatar: { fileName: 'avatar.png', mimeType: 'image/png' }
    });

    const { store: reopened } = await openStore(dataRoot);
    expect((await reopened.getSnapshot()).profile).toEqual({ nickname: '头像用户', hasAvatar: true });
    expect(await reopened.getProfileAvatar()).toBe(PIXEL_PNG_DATA_URL);
    expect(await pathExists(avatarFile)).toBe(true);

    const samples: Array<[string, Buffer, string]> = [
      ['image/gif', SAMPLE_GIF, 'avatar.gif'],
      ['image/jpeg', SAMPLE_JPEG, 'avatar.jpg'],
      ['image/webp', SAMPLE_WEBP, 'avatar.webp'],
      ['image/png', PIXEL_PNG_BYTES, 'avatar.png']
    ];

    for (const [mime, bytes, fileName] of samples) {
      const nextUrl = dataUrl(mime, bytes);
      const updated = await reopened.setProfileAvatar({ dataUrl: nextUrl });
      expect(updated.profile.hasAvatar).toBe(true);
      expect(await reopened.getProfileAvatar()).toBe(nextUrl);
      const profileDir = path.join(dataRoot, 'profile');
      expect(await fs.readdir(profileDir)).toEqual([fileName]);
      expect((await fs.readFile(path.join(profileDir, fileName))).equals(bytes)).toBe(true);
      const profileJson = await readProfileJson(dataRoot);
      expect(profileJson.avatar).toEqual({ fileName, mimeType: mime });
    }
  });

  it('拒绝非法头像 data URL、格式不符与超过 1 MiB 的图片，并保持原头像不变', async () => {
    const { store } = await openStore(dataRoot);
    const gifUrl = dataUrl('image/gif', SAMPLE_GIF);
    await store.setProfileAvatar({ dataUrl: gifUrl });

    const invalidInputs: Array<{ input: unknown; pattern: RegExp }> = [
      {
        input: {
          dataUrl: `data:image/svg+xml;base64,${Buffer.from(
            '<svg xmlns="http://www.w3.org/2000/svg"></svg>'
          ).toString('base64')}`
        },
        pattern: /头像/
      },
      {
        input: { dataUrl: `data:text/plain;base64,${Buffer.from('hello').toString('base64')}` },
        pattern: /头像/
      },
      { input: { dataUrl: dataUrl('image/png', SAMPLE_GIF) }, pattern: /格式不符/ },
      { input: { dataUrl: dataUrl('image/jpeg', PIXEL_PNG_BYTES) }, pattern: /格式不符/ },
      { input: { dataUrl: dataUrl('image/webp', Buffer.from('RIFF0000NOPE')) }, pattern: /格式不符/ },
      { input: { dataUrl: '' }, pattern: /头像/ },
      { input: { dataUrl: 'data:image/png;base64,' }, pattern: /头像/ },
      { input: { dataUrl: 'data:image/png;base64,====' }, pattern: /头像/ },
      { input: { dataUrl: PIXEL_PNG_DATA_URL.replace('base64,', 'base64, ') }, pattern: /头像/ },
      { input: { dataUrl: `${PIXEL_PNG_DATA_URL}\n` }, pattern: /头像/ },
      { input: { dataUrl: 123 }, pattern: /头像/ },
      { input: {}, pattern: /头像/ }
    ];

    for (const { input, pattern } of invalidInputs) {
      await expect(store.setProfileAvatar(input)).rejects.toThrow(pattern);
    }

    await expect(store.setProfileAvatar(null)).rejects.toThrow('参数无效');

    const oversizedBytes = Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      Buffer.alloc(MAX_AVATAR_BYTES)
    ]);
    await expect(
      store.setProfileAvatar({ dataUrl: dataUrl('image/png', oversizedBytes) })
    ).rejects.toThrow(/1 MB/);

    const snapshot = await store.getSnapshot();
    expect(snapshot.profile.hasAvatar).toBe(true);
    expect(await store.getProfileAvatar()).toBe(gifUrl);
    expect(await fs.readdir(path.join(dataRoot, 'profile'))).toEqual(['avatar.gif']);
  });

  it('传 null 移除头像并删除文件，重复移除保持幂等且重启后无头像', async () => {
    const { store } = await openStore(dataRoot);
    await store.setProfileAvatar({ dataUrl: PIXEL_PNG_DATA_URL });
    await store.updateProfile({ nickname: '保留昵称' });

    const removed = await store.setProfileAvatar({ dataUrl: null });
    expect(removed.profile).toEqual({ nickname: '保留昵称', hasAvatar: false });
    expect(await store.getProfileAvatar()).toBeNull();
    expect(await pathExists(path.join(dataRoot, 'profile', 'avatar.png'))).toBe(false);
    expect(await readProfileJson(dataRoot)).toEqual({ nickname: '保留昵称', avatar: null });

    const removedAgain = await store.setProfileAvatar({ dataUrl: null });
    expect(removedAgain.profile).toEqual({ nickname: '保留昵称', hasAvatar: false });

    const { store: reopened } = await openStore(dataRoot);
    expect((await reopened.getSnapshot()).profile).toEqual({
      nickname: '保留昵称',
      hasAvatar: false
    });
    expect(await reopened.getProfileAvatar()).toBeNull();
  });

  it('损坏的 profile.json、非法头像元数据、缺失或损坏的头像文件都安全回退', async () => {
    await fs.writeFile(path.join(dataRoot, 'profile.json'), '{ not valid json', 'utf8');
    const { store: brokenJsonStore } = await openStore(dataRoot);
    expect((await brokenJsonStore.getSnapshot()).profile).toEqual({
      nickname: '',
      hasAvatar: false
    });
    expect(await brokenJsonStore.getProfileAvatar()).toBeNull();

    await fs.writeFile(
      path.join(dataRoot, 'profile.json'),
      JSON.stringify({
        nickname: '  有效昵称  ',
        avatar: { fileName: '../escape.png', mimeType: 'image/png' }
      }),
      'utf8'
    );
    const { store: traversalStore } = await openStore(dataRoot);
    expect((await traversalStore.getSnapshot()).profile).toEqual({
      nickname: '有效昵称',
      hasAvatar: false
    });
    expect(await traversalStore.getProfileAvatar()).toBeNull();

    await fs.writeFile(
      path.join(dataRoot, 'profile.json'),
      JSON.stringify({
        nickname: '缺文件',
        avatar: { fileName: 'avatar.png', mimeType: 'image/png' }
      }),
      'utf8'
    );
    const { store: missingFileStore } = await openStore(dataRoot);
    expect((await missingFileStore.getSnapshot()).profile).toEqual({
      nickname: '缺文件',
      hasAvatar: false
    });
    expect(await missingFileStore.getProfileAvatar()).toBeNull();

    const profileDir = path.join(dataRoot, 'profile');
    await fs.mkdir(profileDir, { recursive: true });
    await fs.writeFile(path.join(profileDir, 'avatar.png'), Buffer.from('not a png'), 'latin1');
    const { store: corruptFileStore } = await openStore(dataRoot);
    expect((await corruptFileStore.getSnapshot()).profile).toEqual({
      nickname: '缺文件',
      hasAvatar: false
    });
    expect(await corruptFileStore.getProfileAvatar()).toBeNull();
  });
});

describe('模型配置 CRUD、默认模型与凭据', () => {
  let dataRoot: string;

  beforeEach(async () => {
    dataRoot = await createTempDir();
  });

  afterEach(async () => {
    await removeTempDir(dataRoot);
  });

  it('创建模型配置会规范化字段、保存凭据、首条自动默认，第二条不改变默认', async () => {
    let clock = '2026-12-22T10:00:00.000Z';
    const { store, credentialStore } = await openStore(dataRoot, {
      makeId: sequentialIds('cfg'),
      now: () => clock
    });

    const created = await store.createModelConfig({
      name: '  DeepSeek 日常  ',
      providerTemplateId: 'deepseek',
      baseUrl: 'https://api.deepseek.com/v1///',
      model: '  deepseek-chat  ',
      apiKey: '  sk-deepseek-secret  '
    });
    const config = created.modelConfigs[0]!;

    expect(config).toMatchObject({
      name: 'DeepSeek 日常',
      providerTemplateId: 'deepseek',
      baseUrl: 'https://api.deepseek.com/v1',
      model: 'deepseek-chat',
      hasApiKey: true,
      createdAt: clock,
      updatedAt: clock
    });
    expect(config.id).toMatch(/^cfg-/);
    expect(created.defaultModelConfigId).toBe(config.id);
    expect(await credentialStore.getSecret(modelApiKeyAccount(config.id))).toBe(
      'sk-deepseek-secret'
    );
    expect(credentialStore.entries()).toEqual([
      [modelApiKeyAccount(config.id), 'sk-deepseek-secret']
    ]);

    const models = await readModelsJson(dataRoot);
    expect(models.data).toEqual({
      defaultModelConfigId: config.id,
      configs: [
        {
          id: config.id,
          name: 'DeepSeek 日常',
          providerTemplateId: 'deepseek',
          baseUrl: 'https://api.deepseek.com/v1',
          model: 'deepseek-chat',
          hasApiKey: true,
          capabilities: [],
          createdAt: clock,
          updatedAt: clock
        }
      ]
    });
    expect(Object.keys(models.data.configs[0]).sort()).toEqual([
      'baseUrl',
      'capabilities',
      'createdAt',
      'hasApiKey',
      'id',
      'model',
      'name',
      'providerTemplateId',
      'updatedAt'
    ]);
    expect(models.text).not.toContain('sk-deepseek-secret');
    expect(models.text).not.toContain('"apiKey"');

    const snapshotCopy = await store.getSnapshot();
    snapshotCopy.modelConfigs[0]!.name = '外部修改';
    snapshotCopy.profile.nickname = '外部修改';
    const fresh = await store.getSnapshot();
    expect(fresh.modelConfigs[0]!.name).toBe('DeepSeek 日常');
    expect(fresh.profile.nickname).toBe('');

    clock = '2026-12-22T10:01:00.000Z';
    const afterSecond = await store.createModelConfig({
      name: '本地 Ollama',
      providerTemplateId: 'ollama',
      baseUrl: 'http://localhost:11434/v1/',
      model: 'qwen2.5:7b'
    });
    expect(afterSecond.modelConfigs).toHaveLength(2);
    expect(afterSecond.defaultModelConfigId).toBe(config.id);
    const ollama = afterSecond.modelConfigs[1]!;
    expect(ollama).toMatchObject({
      providerTemplateId: 'ollama',
      baseUrl: 'http://localhost:11434/v1',
      hasApiKey: false
    });
    expect(credentialStore.entries()).toHaveLength(1);

    const afterThird = await store.createModelConfig({
      name: '本地带 Key',
      providerTemplateId: 'ollama',
      baseUrl: 'http://localhost:11434/v1',
      model: 'llama3',
      apiKey: 'sk-local-optional'
    });
    const third = afterThird.modelConfigs[2]!;
    expect(third.hasApiKey).toBe(true);
    expect(await credentialStore.getSecret(modelApiKeyAccount(third.id))).toBe(
      'sk-local-optional'
    );
    expect(afterThird.defaultModelConfigId).toBe(config.id);
  });

  it('首条配置即使无需 API Key 也会自动成为默认模型', async () => {
    const { store, credentialStore } = await openStore(dataRoot);
    const created = await store.createModelConfig({
      name: '本地 Ollama',
      providerTemplateId: 'ollama',
      baseUrl: 'http://localhost:11434/v1',
      model: 'qwen2.5:7b'
    });
    const config = created.modelConfigs[0]!;
    expect(config.hasApiKey).toBe(false);
    expect(created.defaultModelConfigId).toBe(config.id);
    expect(credentialStore.entries()).toEqual([]);
  });

  it('拒绝非法名称、未知模板、非法 URL、模型名与 API Key', async () => {
    const { store, credentialStore } = await openStore(dataRoot);

    await expect(store.createModelConfig(null)).rejects.toThrow('参数无效');
    await expect(store.createModelConfig({ ...BASE_MODEL_INPUT, name: '   ' })).rejects.toThrow(
      '模型配置名称不能为空'
    );
    await expect(
      store.createModelConfig({ ...BASE_MODEL_INPUT, name: 123 as never })
    ).rejects.toThrow('模型配置名称必须是文本');
    await expect(
      store.createModelConfig({ ...BASE_MODEL_INPUT, name: 'a'.repeat(61) })
    ).rejects.toThrow('模型配置名称不能超过 60 个字符');
    await expect(
      store.createModelConfig({ ...BASE_MODEL_INPUT, name: 'bad\u0000name' })
    ).rejects.toThrow('模型配置名称不能包含控制字符');

    await expect(
      store.createModelConfig({ ...BASE_MODEL_INPUT, providerTemplateId: 'unknown' as never })
    ).rejects.toThrow('未知的服务商模板');

    await expect(
      store.createModelConfig({ ...BASE_MODEL_INPUT, baseUrl: 'ftp://example.com/v1' })
    ).rejects.toThrow('Base URL 必须使用 http 或 https 协议');
    await expect(
      store.createModelConfig({
        ...BASE_MODEL_INPUT,
        baseUrl: 'https://example.com/v1?api_key=1'
      })
    ).rejects.toThrow('Base URL 不能包含查询参数');
    await expect(
      store.createModelConfig({
        ...BASE_MODEL_INPUT,
        baseUrl: 'https://user:pass@example.com/v1'
      })
    ).rejects.toThrow('Base URL 不能包含用户名或密码');
    await expect(
      store.createModelConfig({ ...BASE_MODEL_INPUT, baseUrl: '   ' })
    ).rejects.toThrow('请填写 Base URL');
    await expect(
      store.createModelConfig({ ...BASE_MODEL_INPUT, baseUrl: 'https://example.com/v1#frag' })
    ).rejects.toThrow('Base URL 不能包含片段标识');

    await expect(store.createModelConfig({ ...BASE_MODEL_INPUT, model: '   ' })).rejects.toThrow(
      '模型名称不能为空'
    );
    await expect(
      store.createModelConfig({ ...BASE_MODEL_INPUT, model: 'a'.repeat(121) })
    ).rejects.toThrow('模型名称不能超过 120 个字符');
    await expect(
      store.createModelConfig({ ...BASE_MODEL_INPUT, model: 'bad\nmodel' })
    ).rejects.toThrow('模型名称不能包含控制字符');

    const { apiKey: _omitted, ...withoutKey } = BASE_MODEL_INPUT;
    await expect(store.createModelConfig(withoutKey)).rejects.toThrow('请填写 API Key');
    await expect(
      store.createModelConfig({ ...BASE_MODEL_INPUT, apiKey: '   ' })
    ).rejects.toThrow('请填写 API Key');
    await expect(
      store.createModelConfig({ ...BASE_MODEL_INPUT, apiKey: 123 as never })
    ).rejects.toThrow('API Key 必须是文本');
    await expect(
      store.createModelConfig({ ...BASE_MODEL_INPUT, apiKey: 'sk-bad\nkey' })
    ).rejects.toThrow('API Key 不能包含控制字符');
    await expect(
      store.createModelConfig({ ...BASE_MODEL_INPUT, apiKey: 'a'.repeat(4097) })
    ).rejects.toThrow('API Key 不能超过 4096 个字符');

    const snapshot = await store.getSnapshot();
    expect(snapshot.modelConfigs).toEqual([]);
    expect(snapshot.defaultModelConfigId).toBeNull();
    expect(credentialStore.entries()).toEqual([]);
  });

  it('setDefaultModel 更新默认模型并持久化，重启后仍是默认', async () => {
    const { store, credentialStore } = await openStore(dataRoot);

    const first = (
      await store.createModelConfig({
        name: '一号',
        providerTemplateId: 'deepseek',
        baseUrl: 'https://api.deepseek.com/v1',
        model: 'deepseek-chat',
        apiKey: 'sk-one'
      })
    ).modelConfigs[0]!;
    const afterSecond = await store.createModelConfig({
      name: '二号',
      providerTemplateId: 'openai',
      baseUrl: 'https://api.openai.com/v1',
      model: 'gpt-4o-mini',
      apiKey: 'sk-two'
    });
    const second = afterSecond.modelConfigs[1]!;
    expect(afterSecond.defaultModelConfigId).toBe(first.id);

    const selected = await store.setDefaultModel({ id: second.id });
    expect(selected.defaultModelConfigId).toBe(second.id);
    expect((await readModelsJson(dataRoot)).data.defaultModelConfigId).toBe(second.id);

    await expect(store.setDefaultModel({ id: 'missing' })).rejects.toThrow('模型配置不存在');
    await expect(store.setDefaultModel({})).rejects.toThrow('模型配置不存在');
    await expect(store.setDefaultModel(null)).rejects.toThrow('参数无效');

    const { store: reopened } = await openStore(dataRoot, { credentialStore });
    const afterRestart = await reopened.getSnapshot();
    expect(afterRestart.modelConfigs).toEqual(selected.modelConfigs);
    expect(afterRestart.defaultModelConfigId).toBe(second.id);
    expect((await readModelsJson(dataRoot)).data.defaultModelConfigId).toBe(second.id);
  });

  it('update 留空 API Key 保留旧凭据，提供新 Key 则替换，并更新 updatedAt', async () => {
    let clock = '2026-12-22T09:00:00.000Z';
    const seen: ProviderCallConfig[] = [];
    const providerAdapter = createMockProviderAdapter({
      handler: (config) => {
        seen.push(config);
        return { ok: true, message: '连接成功', latencyMs: 5 };
      }
    });
    const { store, credentialStore } = await openStore(dataRoot, {
      now: () => clock,
      providerAdapter
    });

    const created = await store.createModelConfig({
      name: 'DeepSeek',
      providerTemplateId: 'deepseek',
      baseUrl: 'https://api.deepseek.com/v1',
      model: 'deepseek-chat',
      apiKey: 'sk-old-key'
    });
    const original = created.modelConfigs[0]!;

    clock = '2026-12-22T09:05:00.000Z';
    const updated = await store.updateModelConfig({
      id: original.id,
      name: '  DeepSeek 新名称  ',
      providerTemplateId: 'deepseek',
      baseUrl: 'https://api.deepseek.com/v1/',
      model: '  deepseek-reasoner  '
    });
    const afterUpdate = updated.modelConfigs[0]!;
    expect(afterUpdate).toMatchObject({
      id: original.id,
      name: 'DeepSeek 新名称',
      providerTemplateId: 'deepseek',
      baseUrl: 'https://api.deepseek.com/v1',
      model: 'deepseek-reasoner',
      hasApiKey: true,
      createdAt: original.createdAt,
      updatedAt: '2026-12-22T09:05:00.000Z'
    });
    expect(await credentialStore.getSecret(modelApiKeyAccount(original.id))).toBe('sk-old-key');
    expect(credentialStore.entries()).toEqual([[modelApiKeyAccount(original.id), 'sk-old-key']]);

    clock = '2026-12-22T09:06:00.000Z';
    const blankKeyUpdate = await store.updateModelConfig({
      id: original.id,
      name: 'DeepSeek 空白保留',
      providerTemplateId: 'deepseek',
      baseUrl: 'https://api.deepseek.com/v1',
      model: 'deepseek-chat',
      apiKey: '   '
    });
    expect(blankKeyUpdate.modelConfigs[0]!.hasApiKey).toBe(true);
    expect(await credentialStore.getSecret(modelApiKeyAccount(original.id))).toBe('sk-old-key');

    const testWithOldKey = await store.testModelConnection({
      configId: original.id,
      providerTemplateId: 'deepseek',
      baseUrl: 'https://api.deepseek.com/v1',
      model: 'deepseek-chat'
    });
    expect(testWithOldKey).toEqual({ ok: true, message: '连接成功', latencyMs: 5 });
    expect(seen.at(-1)?.apiKey).toBe('sk-old-key');

    clock = '2026-12-22T09:07:00.000Z';
    const replaced = await store.updateModelConfig({
      id: original.id,
      name: 'DeepSeek 新 Key',
      providerTemplateId: 'deepseek',
      baseUrl: 'https://api.deepseek.com/v1',
      model: 'deepseek-chat',
      apiKey: '  sk-new-key  '
    });
    expect(replaced.modelConfigs[0]!.hasApiKey).toBe(true);
    expect(await credentialStore.getSecret(modelApiKeyAccount(original.id))).toBe('sk-new-key');
    expect(credentialStore.entries()).toEqual([[modelApiKeyAccount(original.id), 'sk-new-key']]);

    await store.testModelConnection({
      configId: original.id,
      providerTemplateId: 'deepseek',
      baseUrl: 'https://api.deepseek.com/v1',
      model: 'deepseek-chat'
    });
    expect(seen.at(-1)?.apiKey).toBe('sk-new-key');

    const models = await readModelsJson(dataRoot);
    expect(models.text).not.toContain('sk-old-key');
    expect(models.text).not.toContain('sk-new-key');
    expect(models.text).not.toContain('"apiKey"');
  });

  it('更新模板为需要 API Key 且无可用 Key 时报错，提供新 Key 可迁移，已有 Key 可保留', async () => {
    const { store, credentialStore } = await openStore(dataRoot);

    const created = await store.createModelConfig({
      name: '本地',
      providerTemplateId: 'ollama',
      baseUrl: 'http://localhost:11434/v1',
      model: 'qwen2.5:7b'
    });
    const local = created.modelConfigs[0]!;
    expect(local.hasApiKey).toBe(false);

    await expect(
      store.updateModelConfig({
        id: local.id,
        name: '改成云端',
        providerTemplateId: 'openai',
        baseUrl: 'https://api.openai.com/v1',
        model: 'gpt-4o-mini'
      })
    ).rejects.toThrow('请填写 API Key');
    expect((await store.getSnapshot()).modelConfigs[0]).toEqual(local);

    const migrated = await store.updateModelConfig({
      id: local.id,
      name: '改成云端',
      providerTemplateId: 'openai',
      baseUrl: 'https://api.openai.com/v1',
      model: 'gpt-4o-mini',
      apiKey: 'sk-migrated'
    });
    expect(migrated.modelConfigs[0]).toMatchObject({
      providerTemplateId: 'openai',
      hasApiKey: true
    });
    expect(await credentialStore.getSecret(modelApiKeyAccount(local.id))).toBe('sk-migrated');

    const switchedBack = await store.updateModelConfig({
      id: local.id,
      name: '切回本地',
      providerTemplateId: 'ollama',
      baseUrl: 'http://localhost:11434/v1',
      model: 'qwen2.5:7b',
      apiKey: ''
    });
    // A1：端点/模板变化后旧 Key 绝不静默迁移；免 Key 模板自动移除旧凭据。
    expect(switchedBack.modelConfigs[0]!.hasApiKey).toBe(false);
    expect(await credentialStore.getSecret(modelApiKeyAccount(local.id))).toBeNull();

    await expect(
      store.updateModelConfig({
        id: 'not-exist',
        name: 'x',
        providerTemplateId: 'ollama',
        baseUrl: 'http://localhost:11434/v1',
        model: 'qwen2.5:7b'
      })
    ).rejects.toThrow('模型配置不存在');
    await expect(
      store.updateModelConfig({
        id: local.id,
        name: '   ',
        providerTemplateId: 'ollama',
        baseUrl: 'http://localhost:11434/v1',
        model: 'qwen2.5:7b'
      })
    ).rejects.toThrow('模型配置名称不能为空');
  });

  it('删除配置会清理凭据，删除默认配置时回退到剩余第一条或 null', async () => {
    const { store, credentialStore } = await openStore(dataRoot);

    const first = (
      await store.createModelConfig({
        name: 'A',
        providerTemplateId: 'deepseek',
        baseUrl: 'https://api.deepseek.com/v1',
        model: 'deepseek-chat',
        apiKey: 'sk-a'
      })
    ).modelConfigs[0]!;
    const second = (
      await store.createModelConfig({
        name: 'B',
        providerTemplateId: 'openai',
        baseUrl: 'https://api.openai.com/v1',
        model: 'gpt-4o-mini',
        apiKey: 'sk-b'
      })
    ).modelConfigs[1]!;
    const thirdSnap = await store.createModelConfig({
      name: 'C',
      providerTemplateId: 'ollama',
      baseUrl: 'http://localhost:11434/v1',
      model: 'qwen2.5:7b'
    });
    const third = thirdSnap.modelConfigs[2]!;
    expect(thirdSnap.defaultModelConfigId).toBe(first.id);
    expect(credentialStore.entries()).toHaveLength(2);

    const afterSecond = await store.deleteModelConfig({ id: second.id });
    expect(afterSecond.modelConfigs.map((config) => config.id)).toEqual([first.id, third.id]);
    expect(afterSecond.defaultModelConfigId).toBe(first.id);
    expect(credentialStore.has(modelApiKeyAccount(second.id))).toBe(false);
    expect(credentialStore.has(modelApiKeyAccount(first.id))).toBe(true);
    expect((await readModelsJson(dataRoot)).data.configs.map((c: any) => c.id)).toEqual([
      first.id,
      third.id
    ]);

    const afterFirst = await store.deleteModelConfig({ id: first.id });
    expect(afterFirst.modelConfigs.map((config) => config.id)).toEqual([third.id]);
    expect(afterFirst.defaultModelConfigId).toBe(third.id);
    expect(credentialStore.entries()).toEqual([]);
    expect((await readModelsJson(dataRoot)).data.defaultModelConfigId).toBe(third.id);

    const afterThird = await store.deleteModelConfig({ id: third.id });
    expect(afterThird.modelConfigs).toEqual([]);
    expect(afterThird.defaultModelConfigId).toBeNull();
    expect((await readModelsJson(dataRoot)).data).toEqual({
      defaultModelConfigId: null,
      configs: []
    });

    await expect(store.deleteModelConfig({ id: third.id })).rejects.toThrow('模型配置不存在');
    await expect(store.deleteModelConfig({ id: 'missing' })).rejects.toThrow('模型配置不存在');
    await expect(store.deleteModelConfig(null)).rejects.toThrow('参数无效');
  });

  it('删除配置时凭据已不存在也能成功（宽容删除）', async () => {
    const { store, credentialStore } = await openStore(dataRoot);
    const config = (
      await store.createModelConfig({
        name: '凭据丢失',
        providerTemplateId: 'deepseek',
        baseUrl: 'https://api.deepseek.com/v1',
        model: 'deepseek-chat',
        apiKey: 'sk-temporary'
      })
    ).modelConfigs[0]!;
    await credentialStore.deleteSecret(modelApiKeyAccount(config.id));

    const afterDelete = await store.deleteModelConfig({ id: config.id });
    expect(afterDelete.modelConfigs).toEqual([]);
    expect(afterDelete.defaultModelConfigId).toBeNull();
    expect(credentialStore.entries()).toEqual([]);
  });

  it('重启后模型配置、默认项与已保存 Key 均保留并可继续用于连接测试', async () => {
    const { store, credentialStore } = await openStore(dataRoot);
    const first = (
      await store.createModelConfig({
        name: 'DeepSeek',
        providerTemplateId: 'deepseek',
        baseUrl: 'https://api.deepseek.com/v1',
        model: 'deepseek-chat',
        apiKey: 'sk-persisted'
      })
    ).modelConfigs[0]!;
    const second = (
      await store.createModelConfig({
        name: 'OpenAI',
        providerTemplateId: 'openai',
        baseUrl: 'https://api.openai.com/v1',
        model: 'gpt-4o-mini',
        apiKey: 'sk-second'
      })
    ).modelConfigs[1]!;
    await store.setDefaultModel({ id: second.id });

    const { store: reopened, credentialStore: reopenedCredentials } = await openStore(dataRoot, {
      credentialStore
    });
    const snapshot = await reopened.getSnapshot();
    expect(snapshot.modelConfigs).toEqual([first, second]);
    expect(snapshot.defaultModelConfigId).toBe(second.id);
    expect(reopenedCredentials.entries()).toEqual([
      [modelApiKeyAccount(first.id), 'sk-persisted'],
      [modelApiKeyAccount(second.id), 'sk-second']
    ]);

    const result = await reopened.testModelConnection({
      configId: second.id,
      providerTemplateId: 'openai',
      baseUrl: 'https://api.openai.com/v1',
      model: 'gpt-4o-mini'
    });
    expect(result).toEqual({ ok: true, message: '连接成功', latencyMs: 8 });
  });

  it('API Key 不落明文到数据目录任何文件，快照与错误信息也不包含 secret', async () => {
    const secrets = ['sk-plain-secret-AAA', 'sk-plain-secret-BBB', 'sk-plain-secret-invalid'];
    const { store, credentialStore } = await openStore(dataRoot);
    await store.setProfileAvatar({ dataUrl: PIXEL_PNG_DATA_URL });

    const config = (
      await store.createModelConfig({
        name: '明文扫描',
        providerTemplateId: 'deepseek',
        baseUrl: 'https://api.deepseek.com/v1',
        model: 'deepseek-chat',
        apiKey: `  ${secrets[0]}  `
      })
    ).modelConfigs[0]!;
    await store.updateModelConfig({
      id: config.id,
      name: '明文扫描 2',
      providerTemplateId: 'deepseek',
      baseUrl: 'https://api.deepseek.com/v1',
      model: 'deepseek-chat',
      apiKey: secrets[1]
    });

    let errorMessage = '';
    try {
      await store.createModelConfig({
        name: '错误配置',
        providerTemplateId: 'deepseek',
        baseUrl: 'https://bad.example/v1?token=1',
        model: 'deepseek-chat',
        apiKey: secrets[2]
      });
    } catch (error) {
      errorMessage = error instanceof Error ? error.message : String(error);
    }
    expect(errorMessage).toContain('Base URL 不能包含查询参数');
    for (const secret of secrets) {
      expect(errorMessage).not.toContain(secret);
    }

    const snapshot = await store.getSnapshot();
    const serialized = JSON.stringify(snapshot);
    for (const secret of secrets) {
      expect(serialized).not.toContain(secret);
    }
    expect(snapshot.profile.hasAvatar).toBe(true);

    const models = await readModelsJson(dataRoot);
    expect(models.text).not.toContain('"apiKey"');
    for (const secret of secrets) {
      expect(models.text).not.toContain(secret);
    }

    const files = await listFilesRecursive(dataRoot);
    expect(files.length).toBeGreaterThan(0);
    for (const file of files) {
      const data = await fs.readFile(file);
      for (const secret of secrets) {
        expect(data.indexOf(Buffer.from(secret, 'utf8'))).toBe(-1);
      }
    }

    expect(await credentialStore.getSecret(modelApiKeyAccount(config.id))).toBe(secrets[1]);
  });

  it('testModelConnection 使用 mock 适配器给出成功/失败原因并校验输入', async () => {
    const { store } = await openStore(dataRoot);

    const success = await store.testModelConnection({
      providerTemplateId: 'openai',
      baseUrl: 'https://api.openai.com/v1/',
      model: ' gpt-4o-mini ',
      apiKey: 'sk-valid'
    });
    expect(success).toEqual({ ok: true, message: '连接成功', latencyMs: 8 });

    const invalidKey = await store.testModelConnection({
      providerTemplateId: 'openai',
      baseUrl: 'https://api.openai.com/v1',
      model: 'gpt-4o-mini',
      apiKey: 'invalid-key'
    });
    expect(invalidKey).toEqual({
      ok: false,
      code: 'invalid-api-key',
      message: 'API Key 无效或已过期'
    });

    const network = await store.testModelConnection({
      providerTemplateId: 'openai',
      baseUrl: 'http://127.0.0.1:1/v1',
      model: 'gpt-4o-mini',
      apiKey: 'sk-valid'
    });
    expect(network.ok).toBe(false);
    expect(network.code).toBe('network');
    expect(network.message).toContain('无法连接');

    const timeout = await store.testModelConnection({
      providerTemplateId: 'openai',
      baseUrl: 'https://timeout.example/v1',
      model: 'gpt-4o-mini',
      apiKey: 'sk-valid'
    });
    expect(timeout.ok).toBe(false);
    expect(timeout.code).toBe('timeout');

    const serverError = await store.testModelConnection({
      providerTemplateId: 'openai',
      baseUrl: 'https://server-error.example/v1',
      model: 'gpt-4o-mini',
      apiKey: 'sk-valid'
    });
    expect(serverError.ok).toBe(false);
    expect(serverError.code).toBe('server-error');

    await expect(store.testModelConnection(null)).rejects.toThrow('参数无效');
    await expect(
      store.testModelConnection({
        providerTemplateId: 'unknown' as never,
        baseUrl: 'https://api.openai.com/v1',
        model: 'gpt-4o-mini',
        apiKey: 'sk-valid'
      })
    ).rejects.toThrow('未知的服务商模板');
    await expect(
      store.testModelConnection({
        providerTemplateId: 'openai',
        baseUrl: 'ftp://api.openai.com/v1',
        model: 'gpt-4o-mini',
        apiKey: 'sk-valid'
      })
    ).rejects.toThrow('Base URL 必须使用 http 或 https 协议');
    await expect(
      store.testModelConnection({
        providerTemplateId: 'openai',
        baseUrl: 'https://api.openai.com/v1',
        model: '   ',
        apiKey: 'sk-valid'
      })
    ).rejects.toThrow('模型名称不能为空');
    await expect(
      store.testModelConnection({
        providerTemplateId: 'openai',
        baseUrl: 'https://api.openai.com/v1',
        model: 'gpt-4o-mini'
      })
    ).rejects.toThrow('请填写 API Key');
    await expect(
      store.testModelConnection({
        providerTemplateId: 'openai',
        baseUrl: 'https://api.openai.com/v1',
        model: 'gpt-4o-mini',
        apiKey: '',
        configId: 'missing'
      })
    ).rejects.toThrow('模型配置不存在');
    await expect(
      store.testModelConnection({
        providerTemplateId: 'openai',
        baseUrl: 'https://api.openai.com/v1',
        model: 'gpt-4o-mini',
        configId: 'missing'
      })
    ).rejects.toThrow('模型配置不存在');

    const ollama = await store.testModelConnection({
      providerTemplateId: 'ollama',
      baseUrl: 'http://localhost:11434/v1',
      model: 'qwen2.5:7b'
    });
    expect(ollama.ok).toBe(true);
  });

  it('testModelConnection 使用已保存 Key、草稿新 Key 优先，并保持存储中的 Key 不变', async () => {
    const seen: ProviderCallConfig[] = [];
    const providerAdapter = createMockProviderAdapter({
      handler: (config) => {
        seen.push(config);
        return { ok: true, message: '连接成功', latencyMs: 3 };
      }
    });
    const { store, credentialStore } = await openStore(dataRoot, { providerAdapter });

    const config = (
      await store.createModelConfig({
        name: 'OpenAI',
        providerTemplateId: 'openai',
        baseUrl: 'https://api.openai.com/v1',
        model: 'gpt-4o-mini',
        apiKey: 'sk-saved-key'
      })
    ).modelConfigs[0]!;
    const local = (
      await store.createModelConfig({
        name: '本地',
        providerTemplateId: 'ollama',
        baseUrl: 'http://localhost:11434/v1',
        model: 'qwen2.5:7b'
      })
    ).modelConfigs[1]!;

    const viaSaved = await store.testModelConnection({
      configId: config.id,
      providerTemplateId: 'openai',
      baseUrl: 'https://api.openai.com/v1/',
      model: ' gpt-4o-mini '
    });
    expect(viaSaved).toEqual({ ok: true, message: '连接成功', latencyMs: 3 });
    expect(seen.at(-1)).toEqual({
      providerTemplateId: 'openai',
      baseUrl: 'https://api.openai.com/v1',
      model: 'gpt-4o-mini',
      apiKey: 'sk-saved-key'
    });

    await store.testModelConnection({
      configId: config.id,
      providerTemplateId: 'openai',
      baseUrl: 'https://api.openai.com/v1',
      model: 'gpt-4o-mini',
      apiKey: '   '
    });
    expect(seen.at(-1)?.apiKey).toBe('sk-saved-key');

    await store.testModelConnection({
      configId: config.id,
      providerTemplateId: 'openai',
      baseUrl: 'https://api.openai.com/v1',
      model: 'gpt-4o-mini',
      apiKey: '  sk-draft-key  '
    });
    expect(seen.at(-1)?.apiKey).toBe('sk-draft-key');
    expect(await credentialStore.getSecret(modelApiKeyAccount(config.id))).toBe('sk-saved-key');

    await expect(
      store.testModelConnection({
        configId: local.id,
        providerTemplateId: 'openai',
        baseUrl: 'https://api.openai.com/v1',
        model: 'gpt-4o-mini'
      })
    ).rejects.toThrow('请填写 API Key');

    const localResult = await store.testModelConnection({
      configId: local.id,
      providerTemplateId: 'ollama',
      baseUrl: 'http://localhost:11434/v1',
      model: 'qwen2.5:7b'
    });
    expect(localResult).toEqual({ ok: true, message: '连接成功', latencyMs: 3 });
    expect(seen.at(-1)?.apiKey).toBeNull();

    await credentialStore.deleteSecret(modelApiKeyAccount(config.id));
    const missingSavedKey = await store.testModelConnection({
      configId: config.id,
      providerTemplateId: 'openai',
      baseUrl: 'https://api.openai.com/v1',
      model: 'gpt-4o-mini'
    });
    expect(missingSavedKey).toMatchObject({
      ok: false,
      code: 'invalid-config',
      message: '已保存的 API Key 不存在，请重新填写或清除后重试'
    });
  });

  it('适配器或凭据存储抛错时返回可读失败结果/错误且不泄漏 Key', async () => {
    const throwingAdapter: ProviderAdapter = {
      async testConnection() {
        throw new Error('adapter exploded');
      }
    };
    const { store: throwingStore } = await openStore(dataRoot, {
      providerAdapter: throwingAdapter
    });
    const result = await throwingStore.testModelConnection({
      providerTemplateId: 'openai',
      baseUrl: 'https://api.openai.com/v1',
      model: 'gpt-4o-mini',
      apiKey: 'sk-throw-secret'
    });
    expect(result).toMatchObject({ ok: false, code: 'unknown' });
    expect(result.message).toContain('连接测试失败');
    expect(result.message).not.toContain('sk-throw-secret');

    const echoingAdapter: ProviderAdapter = {
      async testConnection(config) {
        return { ok: true, message: `bad key: ${config.apiKey}` };
      }
    };
    const { store: echoStore } = await openStore(dataRoot, { providerAdapter: echoingAdapter });
    const echoed = await echoStore.testModelConnection({
      providerTemplateId: 'openai',
      baseUrl: 'https://api.openai.com/v1',
      model: 'gpt-4o-mini',
      apiKey: 'sk-echo-secret'
    });
    expect(echoed.ok).toBe(false);
    expect(echoed.message).not.toContain('sk-echo-secret');

    const failingReadStore: CredentialStore = {
      async setSecret() {},
      async getSecret() {
        throw new Error('native failed for sk-saved-leak');
      },
      async deleteSecret() {}
    };
    const { store: failingReadWorkbench } = await openStore(dataRoot, {
      credentialStore: failingReadStore
    });
    const savedConfig = (
      await failingReadWorkbench.createModelConfig({
        name: '读取失败',
        providerTemplateId: 'openai',
        baseUrl: 'https://api.openai.com/v1',
        model: 'gpt-4o-mini',
        apiKey: 'sk-saved-leak'
      })
    ).modelConfigs[0]!;
    const readFailure = await failingReadWorkbench.testModelConnection({
      configId: savedConfig.id,
      providerTemplateId: 'openai',
      baseUrl: 'https://api.openai.com/v1',
      model: 'gpt-4o-mini'
    });
    expect(readFailure.ok).toBe(false);
    expect(readFailure.message).toContain('无法读取已保存的 API Key');
    expect(readFailure.message).not.toContain('sk-saved-leak');

    const failingSetStore: CredentialStore = {
      async setSecret() {
        throw new Error('保存失败 sk-set-secret');
      },
      async getSecret() {
        return null;
      },
      async deleteSecret() {}
    };
    const { store: failingSetWorkbench } = await openStore(dataRoot, {
      credentialStore: failingSetStore
    });
    const beforeFailedCreate = await failingSetWorkbench.getSnapshot();
    let setError: Error | null = null;
    try {
      await failingSetWorkbench.createModelConfig({
        name: '写入失败',
        providerTemplateId: 'openai',
        baseUrl: 'https://api.openai.com/v1',
        model: 'gpt-4o-mini',
        apiKey: 'sk-set-secret'
      });
    } catch (error) {
      setError = error as Error;
    }
    expect(setError?.message).toContain('无法保存 API Key');
    expect(setError?.message).not.toContain('sk-set-secret');
    expect((await failingSetWorkbench.getSnapshot()).modelConfigs).toEqual(
      beforeFailedCreate.modelConfigs
    );
  });
});

describe('损坏的 models.json 安全回退', () => {
  let dataRoot: string;

  beforeEach(async () => {
    dataRoot = await createTempDir();
  });

  afterEach(async () => {
    await removeTempDir(dataRoot);
  });

  it('非法 JSON 回退为空模型列表且仍可继续创建配置', async () => {
    await fs.writeFile(path.join(dataRoot, 'models.json'), '{ not valid json', 'utf8');
    const { store } = await openStore(dataRoot);
    const snapshot = await store.getSnapshot();
    expect(snapshot.modelConfigs).toEqual([]);
    expect(snapshot.defaultModelConfigId).toBeNull();
    expect(snapshot.workspaces.length).toBeGreaterThan(0);

    const created = await store.createModelConfig({
      name: '恢复后',
      providerTemplateId: 'ollama',
      baseUrl: 'http://localhost:11434/v1',
      model: 'qwen2.5:7b'
    });
    expect(created.modelConfigs).toHaveLength(1);
    expect(created.defaultModelConfigId).toBe(created.modelConfigs[0]!.id);
  });

  it('字段缺失或非法条目被丢弃，默认项不存在时回退到第一条有效配置', async () => {
    const validEntry = {
      id: 'cfg-valid',
      name: '有效配置',
      providerTemplateId: 'ollama',
      baseUrl: 'http://localhost:11434/v1/',
      model: 'qwen2.5:7b',
      hasApiKey: false,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z'
    };
    const raw = {
      defaultModelConfigId: 'ghost',
      configs: [
        { ...validEntry, id: 'cfg-bad-template', providerTemplateId: 'nope' },
        { ...validEntry, id: 'cfg-bad-url', baseUrl: 'ftp://example.com/v1' },
        { ...validEntry, id: 'cfg-bad-name', name: '   ' },
        { ...validEntry, id: 'cfg-bad-model', model: '' },
        { ...validEntry, id: 'cfg-bad-key', hasApiKey: 'yes' },
        { ...validEntry, id: '../escape' },
        null,
        'not-an-object',
        { id: 'cfg-missing-fields' },
        validEntry,
        { ...validEntry, name: '重复 Id' }
      ]
    };
    await fs.writeFile(path.join(dataRoot, 'models.json'), JSON.stringify(raw), 'utf8');
    const { store } = await openStore(dataRoot);
    const snapshot = await store.getSnapshot();
    expect(snapshot.modelConfigs).toEqual([
      {
        ...validEntry,
        baseUrl: 'http://localhost:11434/v1',
        capabilities: []
      }
    ]);
    expect(snapshot.defaultModelConfigId).toBe('cfg-valid');
    expect((await store.getSnapshot()).profile).toEqual({ nickname: '', hasAvatar: false });

    await fs.writeFile(
      path.join(dataRoot, 'models.json'),
      JSON.stringify({ defaultModelConfigId: 'cfg-valid', configs: 'not-an-array' }),
      'utf8'
    );
    const { store: reopened } = await openStore(dataRoot);
    const afterReopen = await reopened.getSnapshot();
    expect(afterReopen.modelConfigs).toEqual([]);
    expect(afterReopen.defaultModelConfigId).toBeNull();
  });
});

describe('KeyringCredentialStore', () => {
  function createFakeKeyring() {
    const saved = new Map<string, string>();
    const entryCalls: Array<{ service: string; account: string }> = [];
    const entries = new Map<
      string,
      {
        entry: KeyringEntryLike;
        setPassword: ReturnType<typeof vi.fn>;
        getPassword: ReturnType<typeof vi.fn>;
        deletePassword: ReturnType<typeof vi.fn>;
      }
    >();
    const createEntry = vi.fn((service: string, account: string) => {
      entryCalls.push({ service, account });
      const key = `${service}\u0000${account}`;
      let record = entries.get(key);
      if (!record) {
        const setPassword = vi.fn((secret: string) => {
          saved.set(key, secret);
        });
        const getPassword = vi.fn(() => saved.get(key) ?? null);
        const deletePassword = vi.fn(() => saved.delete(key));
        const entry: KeyringEntryLike = { setPassword, getPassword, deletePassword };
        record = { entry, setPassword, getPassword, deletePassword };
        entries.set(key, record);
      }
      return record.entry;
    });
    return { createEntry, saved, entryCalls, entries };
  }

  it('默认 service 与账号透传，set/get/delete 映射到 Entry 方法', async () => {
    const fake = createFakeKeyring();
    const store = new KeyringCredentialStore({ createEntry: fake.createEntry });

    await store.setSecret('model-api-key:cfg-1', 'sk-keyring-secret');
    expect(fake.createEntry).toHaveBeenCalledWith('study-workbench', 'model-api-key:cfg-1');
    expect(fake.entryCalls).toEqual([{ service: 'study-workbench', account: 'model-api-key:cfg-1' }]);

    const entryKey = 'study-workbench\u0000model-api-key:cfg-1';
    expect(fake.entries.get(entryKey)?.setPassword).toHaveBeenCalledWith('sk-keyring-secret');
    expect(await store.getSecret('model-api-key:cfg-1')).toBe('sk-keyring-secret');
    expect(fake.entries.get(entryKey)?.getPassword).toHaveBeenCalled();

    expect(await store.getSecret('model-api-key:missing')).toBeNull();
    expect(fake.entries.get('study-workbench\u0000model-api-key:missing')?.getPassword).toHaveBeenCalled();

    await store.deleteSecret('model-api-key:cfg-1');
    expect(fake.entries.get(entryKey)?.deletePassword).toHaveBeenCalled();
    expect(await store.getSecret('model-api-key:cfg-1')).toBeNull();

    await expect(store.deleteSecret('model-api-key:cfg-1')).resolves.toBeUndefined();
  });

  it('支持覆盖 service 与直接注入工厂函数', async () => {
    const fake = createFakeKeyring();

    const custom = new KeyringCredentialStore({
      service: 'custom-service',
      createEntry: fake.createEntry
    });
    await custom.setSecret('acct', 'sk-custom');
    expect(fake.createEntry).toHaveBeenLastCalledWith('custom-service', 'acct');

    const withServiceCtor = new KeyringCredentialStore('another-service', fake.createEntry);
    await withServiceCtor.setSecret('acct-2', 'sk-another');
    expect(fake.createEntry).toHaveBeenLastCalledWith('another-service', 'acct-2');

    const directFactory = new KeyringCredentialStore(fake.createEntry);
    await directFactory.setSecret('acct-3', 'sk-direct');
    expect(fake.createEntry).toHaveBeenLastCalledWith('study-workbench', 'acct-3');
  });

  it('deletePassword 返回 false 或抛出 not-found 都视为删除成功', async () => {
    const makeStore = (deletePassword: () => boolean) =>
      new KeyringCredentialStore({
        createEntry: () => ({
          setPassword() {},
          getPassword() {
            return null;
          },
          deletePassword
        })
      });

    await expect(makeStore(() => false).deleteSecret('acct')).resolves.toBeUndefined();
    await expect(
      makeStore(() => {
        throw new Error('Credential not found');
      }).deleteSecret('acct')
    ).resolves.toBeUndefined();
    await expect(
      makeStore(() => {
        throw new Error('No entry');
      }).deleteSecret('acct')
    ).resolves.toBeUndefined();
  });

  it('原生错误与工厂错误被包装为可读中文且绝不包含 secret', async () => {
    const secret = 'sk-never-leak-this';
    const failingEntry: KeyringEntryLike = {
      setPassword() {
        throw new Error(`failed to save ${secret}`);
      },
      getPassword() {
        throw new Error(`failed to read ${secret}`);
      },
      deletePassword() {
        throw new Error(`failed to delete ${secret}`);
      }
    };
    const store = new KeyringCredentialStore({ createEntry: () => failingEntry });

    for (const operation of [
      () => store.setSecret('acct', secret),
      () => store.getSecret('acct'),
      () => store.deleteSecret('acct')
    ]) {
      let caught: Error | null = null;
      try {
        await operation();
      } catch (error) {
        caught = error as Error;
      }
      expect(caught?.message).toBe(KEYRING_UNAVAILABLE_MESSAGE);
      expect(caught?.message).not.toContain(secret);
    }

    const factoryFailure = new KeyringCredentialStore({
      createEntry: () => {
        throw new Error(`factory failed for ${secret}`);
      }
    });
    await expect(factoryFailure.setSecret('acct', secret)).rejects.toThrow(
      KEYRING_UNAVAILABLE_MESSAGE
    );
    let factoryError: Error | null = null;
    try {
      await factoryFailure.getSecret('acct');
    } catch (error) {
      factoryError = error as Error;
    }
    expect(factoryError?.message).toBe(KEYRING_UNAVAILABLE_MESSAGE);
    expect(factoryError?.message).not.toContain(secret);
  });

  it('构造时不会加载原生 keyring 模块，默认工厂仅在真正访问凭据时惰性加载', async () => {
    keyringLoader.mockClear();

    const constructed = new KeyringCredentialStore();
    const withOptions = new KeyringCredentialStore({ service: 'demo' });
    expect(keyringLoader).not.toHaveBeenCalled();
    expect(constructed).toBeInstanceOf(KeyringCredentialStore);
    expect(withOptions).toBeInstanceOf(KeyringCredentialStore);

    const secret = 'sk-lazy-secret';
    let caught: Error | null = null;
    try {
      await constructed.setSecret('acct', secret);
    } catch (error) {
      caught = error as Error;
    }
    expect(caught?.message).toBe(KEYRING_UNAVAILABLE_MESSAGE);
    expect(caught?.message).not.toContain(secret);
    expect(keyringLoader).toHaveBeenCalled();
  });
});

describe('回归：测试连接不阻塞队列、已保存 Key 防转发与持久化失败回滚', () => {
  let dataRoot: string;

  beforeEach(async () => {
    dataRoot = await createTempDir();
  });

  afterEach(async () => {
    await removeTempDir(dataRoot);
  });

  it('testModelConnection 的网络调用不占用全局串行队列，等待慢端点时主题切换仍立即完成', async () => {
    let markStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      markStarted = resolve;
    });
    let release!: (result: { ok: boolean; message: string; latencyMs?: number }) => void;
    const deferred = new Promise<{ ok: boolean; message: string; latencyMs?: number }>((resolve) => {
      release = resolve;
    });
    const slowAdapter: ProviderAdapter = {
      async testConnection(config) {
        expect(config.apiKey).toBe('sk-slow-secret');
        markStarted();
        return deferred;
      }
    };
    const { store } = await openStore(dataRoot, { providerAdapter: slowAdapter });

    const pendingTest = store.testModelConnection({
      providerTemplateId: 'openai',
      baseUrl: 'https://api.openai.com/v1',
      model: 'gpt-4o-mini',
      apiKey: 'sk-slow-secret'
    });
    await started;

    const themeSnapshot = await Promise.race([
      store.setTheme({ theme: 'light' }),
      new Promise<never>((_resolve, reject) => {
        setTimeout(() => reject(new Error('setTheme 被慢速连接测试阻塞')), 250);
      })
    ]);
    expect(themeSnapshot.settings.theme).toBe('light');

    release({ ok: true, message: '连接成功', latencyMs: 12 });
    await expect(pendingTest).resolves.toEqual({ ok: true, message: '连接成功', latencyMs: 12 });
    expect((await store.getSnapshot()).settings.theme).toBe('light');
  });

  it('已保存 Key 只能发往其绑定的服务商与端点；修改端点或用显式新 Key 才允许测试', async () => {
    const calls: ProviderCallConfig[] = [];
    const recordingAdapter: ProviderAdapter = {
      async testConnection(config) {
        calls.push(config);
        return { ok: true, message: '连接成功', latencyMs: 3 };
      }
    };
    const { store, credentialStore } = await openStore(dataRoot, {
      providerAdapter: recordingAdapter
    });
    const created = await store.createModelConfig({
      ...BASE_MODEL_INPUT,
      apiKey: 'sk-bound-saved-key'
    });
    const configId = created.modelConfigs[0]!.id;
    expect(await credentialStore.getSecret(modelApiKeyAccount(configId))).toBe(
      'sk-bound-saved-key'
    );

    await expect(
      store.testModelConnection({
        configId,
        providerTemplateId: 'deepseek',
        baseUrl: 'https://evil.example/v1',
        model: 'deepseek-chat'
      })
    ).rejects.toThrow('修改服务商或 Base URL 后，请重新填写 API Key 再测试连接');
    await expect(
      store.testModelConnection({
        configId,
        providerTemplateId: 'custom',
        baseUrl: 'https://api.deepseek.com/v1',
        model: 'deepseek-chat'
      })
    ).rejects.toThrow('修改服务商或 Base URL 后，请重新填写 API Key 再测试连接');
    expect(calls).toHaveLength(0);
    expect(await credentialStore.getSecret(modelApiKeyAccount(configId))).toBe(
      'sk-bound-saved-key'
    );

    const normalizedSameEndpoint = await store.testModelConnection({
      configId,
      providerTemplateId: 'deepseek',
      baseUrl: 'https://api.deepseek.com/v1/',
      model: 'deepseek-chat'
    });
    expect(normalizedSameEndpoint.ok).toBe(true);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      providerTemplateId: 'deepseek',
      baseUrl: 'https://api.deepseek.com/v1',
      apiKey: 'sk-bound-saved-key'
    });

    const explicitNewKey = await store.testModelConnection({
      configId,
      providerTemplateId: 'deepseek',
      baseUrl: 'https://other.example/v1',
      model: 'deepseek-chat',
      apiKey: 'sk-explicit-new-key'
    });
    expect(explicitNewKey.ok).toBe(true);
    expect(calls).toHaveLength(2);
    expect(calls[1]).toMatchObject({
      baseUrl: 'https://other.example/v1',
      apiKey: 'sk-explicit-new-key'
    });
    expect(await credentialStore.getSecret(modelApiKeyAccount(configId))).toBe(
      'sk-bound-saved-key'
    );
  });

  it('models.json 持久化失败时：创建清理新凭据、更新恢复旧凭据、删除恢复凭据与配置', async () => {
    const { store, credentialStore } = await openStore(dataRoot, {
      makeId: sequentialIds('cfg')
    });

    await fs.rm(path.join(dataRoot, 'models.json'), { force: true, recursive: true });
    await fs.mkdir(path.join(dataRoot, 'models.json'));
    await expect(store.createModelConfig(BASE_MODEL_INPUT)).rejects.toThrow();
    expect(credentialStore.entries()).toEqual([]);
    expect((await store.getSnapshot()).modelConfigs).toEqual([]);
    expect(await pathExists(path.join(dataRoot, 'models.json'))).toBe(true);
    await fs.rm(path.join(dataRoot, 'models.json'), { force: true, recursive: true });

    const created = await store.createModelConfig({
      ...BASE_MODEL_INPUT,
      apiKey: 'sk-original-key'
    });
    const config = created.modelConfigs[0]!;
    const account = modelApiKeyAccount(config.id);

    await fs.rm(path.join(dataRoot, 'models.json'), { force: true, recursive: true });
    await fs.mkdir(path.join(dataRoot, 'models.json'));

    await expect(
      store.updateModelConfig({
        id: config.id,
        name: '更新后',
        providerTemplateId: config.providerTemplateId,
        baseUrl: config.baseUrl,
        model: 'deepseek-reasoner',
        apiKey: 'sk-new-key'
      })
    ).rejects.toThrow();
    expect(await credentialStore.getSecret(account)).toBe('sk-original-key');
    const afterFailedUpdate = await store.getSnapshot();
    expect(afterFailedUpdate.modelConfigs[0]).toMatchObject({
      id: config.id,
      model: 'deepseek-chat',
      hasApiKey: true
    });

    await expect(store.deleteModelConfig({ id: config.id })).rejects.toThrow();
    expect(await credentialStore.getSecret(account)).toBe('sk-original-key');
    expect((await store.getSnapshot()).modelConfigs.map((item) => item.id)).toEqual([config.id]);
  });

  it('更新 Key 时若无法读取旧 Key，会在覆盖前中止并保持原凭据与配置不变', async () => {
    const inner = new InMemoryCredentialStore();
    let failRead = false;
    let setCalls = 0;
    const guardedStore: CredentialStore = {
      async setSecret(account, secret) {
        setCalls += 1;
        await inner.setSecret(account, secret);
      },
      async getSecret(account) {
        if (failRead) throw new Error('native read failed for sk-old-secret');
        return inner.getSecret(account);
      },
      async deleteSecret(account) {
        await inner.deleteSecret(account);
      }
    };
    const { store } = await openStore(dataRoot, { credentialStore: guardedStore });
    const created = await store.createModelConfig({
      ...BASE_MODEL_INPUT,
      apiKey: 'sk-old-secret'
    });
    const config = created.modelConfigs[0]!;
    expect(setCalls).toBe(1);

    failRead = true;
    let caught: Error | null = null;
    try {
      await store.updateModelConfig({
        id: config.id,
        name: config.name,
        providerTemplateId: config.providerTemplateId,
        baseUrl: config.baseUrl,
        model: config.model,
        apiKey: 'sk-replacement-secret'
      });
    } catch (error) {
      caught = error as Error;
    }
    expect(caught?.message).toContain('无法读取已保存的 API Key');
    expect(caught?.message).not.toContain('sk-old-secret');
    expect(caught?.message).not.toContain('sk-replacement-secret');
    expect(setCalls).toBe(1);
    failRead = false;
    expect(await inner.getSecret(modelApiKeyAccount(config.id))).toBe('sk-old-secret');
    expect((await store.getSnapshot()).modelConfigs[0]).toMatchObject({
      id: config.id,
      name: config.name,
      hasApiKey: true
    });
  });

  it('移除头像时 profile.json 持久化失败则保持头像与文件；清理旧头像不会误删未知 avatar.* 文件', async () => {
    const { store } = await openStore(dataRoot, { makeId: sequentialIds('id') });
    await store.setProfileAvatar({ dataUrl: PIXEL_PNG_DATA_URL });
    expect(await store.getProfileAvatar()).toBe(PIXEL_PNG_DATA_URL);

    await fs.rm(path.join(dataRoot, 'profile.json'), { force: true });
    await fs.mkdir(path.join(dataRoot, 'profile.json'));
    await expect(store.setProfileAvatar({ dataUrl: null })).rejects.toThrow();
    expect((await store.getSnapshot()).profile.hasAvatar).toBe(true);
    expect(await store.getProfileAvatar()).toBe(PIXEL_PNG_DATA_URL);
    expect(await pathExists(path.join(dataRoot, 'profile', 'avatar.png'))).toBe(true);
    await fs.rm(path.join(dataRoot, 'profile.json'), { force: true, recursive: true });

    const backupPath = path.join(dataRoot, 'profile', 'avatar.backup');
    await fs.writeFile(backupPath, 'keep-me', 'utf8');
    await store.setProfileAvatar({ dataUrl: dataUrl('image/jpeg', SAMPLE_JPEG) });
    expect(await pathExists(path.join(dataRoot, 'profile', 'avatar.jpg'))).toBe(true);
    expect(await pathExists(path.join(dataRoot, 'profile', 'avatar.png'))).toBe(false);
    expect(await pathExists(backupPath)).toBe(true);
    expect((await readProfileJson(dataRoot)).avatar).toMatchObject({ fileName: 'avatar.jpg' });
  });
});

describe('返工回归：A1/A3/A5/A6/A7', () => {
  let dataRoot: string;

  beforeEach(async () => {
    dataRoot = await createTempDir();
  });

  afterEach(async () => {
    await removeTempDir(dataRoot);
  });

  it('A1：修改模板/Base URL 且留空 Key 时拒绝并保留旧凭据；明确不迁移旧 Key，新 Key 才可保存', async () => {
    const seen: ProviderCallConfig[] = [];
    const recordingAdapter: ProviderAdapter = {
      async testConnection(config) {
        seen.push(config);
        return { ok: true, message: '连接成功', latencyMs: 2 };
      }
    };
    const { store, credentialStore } = await openStore(dataRoot, {
      providerAdapter: recordingAdapter
    });
    const created = await store.createModelConfig({
      name: 'OpenAI',
      providerTemplateId: 'openai',
      baseUrl: 'https://api.openai.com/v1',
      model: 'gpt-4o-mini',
      apiKey: 'sk-old-endpoint-key'
    });
    const config = created.modelConfigs[0]!;
    const account = modelApiKeyAccount(config.id);

    for (const change of [
      { providerTemplateId: 'deepseek' as const, baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat' },
      { providerTemplateId: 'openai' as const, baseUrl: 'https://proxy.example/v1', model: 'gpt-4o-mini' }
    ]) {
      await expect(
        store.updateModelConfig({
          id: config.id,
          name: config.name,
          ...change,
          apiKey: ''
        })
      ).rejects.toThrow('修改服务商或 Base URL 后，请重新填写 API Key');
      const unchanged = (await store.getSnapshot()).modelConfigs[0]!;
      expect(unchanged).toMatchObject({
        providerTemplateId: 'openai',
        baseUrl: 'https://api.openai.com/v1',
        hasApiKey: true
      });
      expect(await credentialStore.getSecret(account)).toBe('sk-old-endpoint-key');
    }

    // 切到不需要 Key 的 custom（不同端点）且留空：旧 Key 自动清理，不保留也不发送。
    const switchedCustom = await store.updateModelConfig({
      id: config.id,
      name: '自定义端点',
      providerTemplateId: 'custom',
      baseUrl: 'https://new-endpoint.example/v1',
      model: 'custom-model',
      apiKey: ''
    });
    expect(switchedCustom.modelConfigs[0]).toMatchObject({
      providerTemplateId: 'custom',
      baseUrl: 'https://new-endpoint.example/v1',
      model: 'custom-model',
      hasApiKey: false
    });
    expect(await credentialStore.getSecret(account)).toBeNull();

    const result = await store.testModelConnection({
      configId: config.id,
      providerTemplateId: 'custom',
      baseUrl: 'https://new-endpoint.example/v1',
      model: 'custom-model'
    });
    expect(result.ok).toBe(true);
    expect(seen.at(-1)).toMatchObject({
      providerTemplateId: 'custom',
      baseUrl: 'https://new-endpoint.example/v1',
      apiKey: null
    });

    // 提供新 Key 迁移回需要 Key 的服务商即可成功。
    const migrated = await store.updateModelConfig({
      id: config.id,
      name: 'DeepSeek',
      providerTemplateId: 'deepseek',
      baseUrl: 'https://api.deepseek.com/v1',
      model: 'deepseek-chat',
      apiKey: 'sk-new-endpoint-key'
    });
    expect(migrated.modelConfigs[0]).toMatchObject({ hasApiKey: true });
    expect(await credentialStore.getSecret(account)).toBe('sk-new-endpoint-key');
  });

  it('A7：显式清除已保存 Key（clearApiKey）删除凭据并更新状态；冲突参数与无 Key 场景处理正确', async () => {
    const { store, credentialStore } = await openStore(dataRoot, {
      makeId: sequentialIds('cfg')
    });
    const created = await store.createModelConfig({
      name: '可清除',
      providerTemplateId: 'openai',
      baseUrl: 'https://api.openai.com/v1',
      model: 'gpt-4o-mini',
      apiKey: 'sk-clear-me'
    });
    const config = created.modelConfigs[0]!;
    const account = modelApiKeyAccount(config.id);
    expect(await credentialStore.getSecret(account)).toBe('sk-clear-me');

    await expect(
      store.updateModelConfig({
        id: config.id,
        name: config.name,
        providerTemplateId: config.providerTemplateId,
        baseUrl: config.baseUrl,
        model: config.model,
        apiKey: 'sk-both',
        clearApiKey: true
      })
    ).rejects.toThrow('不能同时填写并清除 API Key');
    expect(await credentialStore.getSecret(account)).toBe('sk-clear-me');

    const cleared = await store.updateModelConfig({
      id: config.id,
      name: config.name,
      providerTemplateId: config.providerTemplateId,
      baseUrl: config.baseUrl,
      model: config.model,
      clearApiKey: true
    });
    expect(cleared.modelConfigs[0]!.hasApiKey).toBe(false);
    expect(await credentialStore.getSecret(account)).toBeNull();
    expect((await readModelsJson(dataRoot)).text).not.toContain('sk-clear-me');
    await expect(
      store.testModelConnection({
        configId: config.id,
        providerTemplateId: 'openai',
        baseUrl: 'https://api.openai.com/v1',
        model: 'gpt-4o-mini'
      })
    ).rejects.toThrow('请填写 API Key');

    // 已无 Key 时再次清除保持幂等。
    const clearedAgain = await store.updateModelConfig({
      id: config.id,
      name: config.name,
      providerTemplateId: config.providerTemplateId,
      baseUrl: config.baseUrl,
      model: config.model,
      clearApiKey: true
    });
    expect(clearedAgain.modelConfigs[0]!.hasApiKey).toBe(false);
  });

  it('A7：加载时清理被丢弃合法配置的孤儿凭据，并校正 hasApiKey 与真实凭据状态不一致', async () => {
    const credentialStore = new InMemoryCredentialStore([
      [modelApiKeyAccount('cfg-orphan'), 'sk-orphan-secret'],
      [modelApiKeyAccount('cfg-missing-secret'), 'sk-ignored']
    ]);
    const base = {
      name: '配置',
      providerTemplateId: 'openai',
      baseUrl: 'https://api.openai.com/v1',
      model: 'gpt-4o-mini',
      hasApiKey: true,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z'
    };
    await fs.writeFile(
      path.join(dataRoot, 'models.json'),
      JSON.stringify({
        defaultModelConfigId: 'cfg-valid',
        configs: [
          { ...base, id: 'cfg-orphan', baseUrl: 'ftp://bad.example/v1' },
          { ...base, id: '../escape' },
          { ...base, id: 'cfg-valid', name: '有效但缺 Key' }
        ]
      }),
      'utf8'
    );
    const { store } = await openStore(dataRoot, { credentialStore });
    const snapshot = await store.getSnapshot();
    expect(snapshot.modelConfigs).toHaveLength(1);
    expect(snapshot.modelConfigs[0]).toMatchObject({ id: 'cfg-valid', hasApiKey: false });
    expect(credentialStore.has(modelApiKeyAccount('cfg-orphan'))).toBe(false);
    expect(credentialStore.has(modelApiKeyAccount('../escape'))).toBe(false);

    // 凭据真实存在时保持 hasApiKey: true
    const realStore = new InMemoryCredentialStore([
      [modelApiKeyAccount('cfg-valid'), 'sk-real']
    ]);
    const { store: reopened } = await openStore(dataRoot, { credentialStore: realStore });
    expect((await reopened.getSnapshot()).modelConfigs[0]).toMatchObject({
      id: 'cfg-valid',
      hasApiKey: true
    });
  });

  it('A3：61 个 emoji 的模型名可按码点保存并通过真实适配器测试连接', async () => {
    const seenModels: string[] = [];
    const adapter = createProviderAdapter({
      fetchImpl: async (_input, init) => {
        const body = JSON.parse(String(init?.body)) as { model: string };
        seenModels.push(body.model);
        return new Response(
          JSON.stringify({
            id: 'chatcmpl-emoji',
            object: 'chat.completion',
            choices: [{ index: 0, message: { role: 'assistant', content: 'pong' } }]
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
    });
    const { store } = await openStore(dataRoot, { providerAdapter: adapter });
    const emojiModel = '😀'.repeat(61);
    expect([...emojiModel].length).toBe(61);
    expect(emojiModel.length).toBe(122);
    const created = await store.createModelConfig({
      name: 'Emoji 模型',
      providerTemplateId: 'openai',
      baseUrl: 'https://api.openai.com/v1',
      model: emojiModel,
      apiKey: 'sk-emoji'
    });
    const config = created.modelConfigs[0]!;
    expect(config.model).toBe(emojiModel);
    const result = await store.testModelConnection({
      configId: config.id,
      providerTemplateId: config.providerTemplateId,
      baseUrl: config.baseUrl,
      model: emojiModel
    });
    expect(result.ok).toBe(true);
    expect(seenModels).toEqual([emojiModel]);
  });

  it('A5：profile.json / models.json 读取遇到非 ENOENT/SyntaxError 的 I/O 错误时初始化失败，不静默回退覆盖', async () => {
    const profilePath = path.join(dataRoot, 'profile.json');
    await fs.mkdir(profilePath);
    await expect(openStore(dataRoot)).rejects.toThrow();
    expect((await fs.stat(profilePath)).isDirectory()).toBe(true);
    await fs.rm(profilePath, { recursive: true, force: true });

    const modelsPath = path.join(dataRoot, 'models.json');
    await fs.mkdir(modelsPath);
    await expect(openStore(dataRoot)).rejects.toThrow();
    expect((await fs.stat(modelsPath)).isDirectory()).toBe(true);
    await fs.rm(modelsPath, { recursive: true, force: true });

    // 确认非法 JSON（SyntaxError）仍按既有策略安全回退。
    await fs.writeFile(profilePath, '{ broken', 'utf8');
    await fs.writeFile(modelsPath, '{ broken', 'utf8');
    const { store } = await openStore(dataRoot);
    const snapshot = await store.getSnapshot();
    expect(snapshot.profile).toEqual({ nickname: '', hasAvatar: false });
    expect(snapshot.modelConfigs).toEqual([]);
  });

  it('A6：远程 http 被拒绝，回环/局域网 http 允许；链路本地与云元数据地址一律阻断', async () => {
    const { store } = await openStore(dataRoot);
    await expect(
      store.createModelConfig({
        name: '公网明文',
        providerTemplateId: 'custom',
        baseUrl: 'http://api.example.com/v1',
        model: 'gpt-4o-mini',
        apiKey: 'sk-must-not-leak'
      })
    ).rejects.toThrow('远程 Base URL 必须使用 https 协议');

    for (const baseUrl of [
      'http://localhost:11434/v1',
      'http://127.0.0.1:11434/v1',
      'http://[::1]:11434/v1',
      'http://192.168.1.20:11434/v1',
      'http://10.0.0.8:11434/v1',
      'http://172.20.1.2:11434/v1'
    ]) {
      const created = await store.createModelConfig({
        name: `允许 ${baseUrl}`,
        providerTemplateId: 'ollama',
        baseUrl,
        model: 'qwen2.5:7b'
      });
      expect(created.modelConfigs.at(-1)!.baseUrl).toContain('http://');
    }

    for (const baseUrl of [
      'http://169.254.169.254/latest',
      'https://169.254.169.254/latest',
      'http://metadata.google.internal/computeMetadata/v1',
      'https://metadata.google.internal/computeMetadata/v1',
      'http://[fe80::1]:11434/v1',
      'https://[fd00:ec2::254]/latest'
    ]) {
      await expect(
        store.createModelConfig({
          name: '禁止地址',
          providerTemplateId: 'custom',
          baseUrl,
          model: 'm'
        })
      ).rejects.toThrow('Base URL 不允许访问链路本地或云元数据地址');
    }
  });
});

describe('测试 harness 默认替身', () => {
  it('默认注入内存凭据存储与 mock 提供者，restart 后复用同一凭据存储', async () => {
    const harness = await createWorkbenchHarness();
    try {
      const created = await harness.api.createModelConfig({
        name: 'Harness 配置',
        providerTemplateId: 'deepseek',
        baseUrl: 'https://api.deepseek.com/v1',
        model: 'deepseek-chat',
        apiKey: 'sk-harness-secret'
      });
      const id = created.modelConfigs[0]!.id;
      expect(await harness.credentialStore.getSecret(modelApiKeyAccount(id))).toBe(
        'sk-harness-secret'
      );

      await harness.restart();
      const result = await harness.api.testModelConnection({
        configId: id,
        providerTemplateId: 'deepseek',
        baseUrl: 'https://api.deepseek.com/v1',
        model: 'deepseek-chat'
      });
      expect(result).toEqual({ ok: true, message: '连接成功', latencyMs: 8 });
      expect((await harness.api.getSnapshot()).modelConfigs).toHaveLength(1);
    } finally {
      await harness.dispose();
    }
  });
});
