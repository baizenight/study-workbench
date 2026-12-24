import { promises as fs } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  AgentRuntimeError,
  type AgentRuntimeModelConfig
} from '../../src/main/backend/agent-runtime';
import {
  InMemoryCredentialStore,
  modelApiKeyAccount,
  type CredentialStore
} from '../../src/main/backend/credentials';
import { createMockProviderAdapter } from '../../src/main/backend/mock-provider';
import { openWorkbenchStore, type WorkbenchStore } from '../../src/main/backend/workbench-store';
import type { Snapshot } from '../../src/shared/domain';
import { createTempDir, removeTempDir } from '../helpers/temp-dir';

const DEEPSEEK = {
  providerTemplateId: 'deepseek' as const,
  baseUrl: 'https://api.deepseek.com/v1',
  model: 'deepseek-chat'
};

const OPENAI = {
  providerTemplateId: 'openai' as const,
  baseUrl: 'https://api.openai.com/v1',
  model: 'gpt-4o-mini'
};

const OLLAMA = {
  providerTemplateId: 'ollama' as const,
  baseUrl: 'http://localhost:11434/v1',
  model: 'qwen2.5:7b'
};

const READ_FAILURE_MESSAGE =
  '无法读取模型「读取失败」的 API Key，请在「个人 → 模型设置」中重新填写 API Key，或检查 Windows 凭据管理器是否可用';

async function listFilesRecursive(root: string): Promise<string[]> {
  const files: string[] = [];
  for (const entry of await fs.readdir(root, { withFileTypes: true })) {
    const fullPath = path.join(root, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await listFilesRecursive(fullPath)));
    } else if (entry.isFile()) {
      files.push(fullPath);
    }
  }
  return files;
}

describe('对话模型解析 resolveChatModel', () => {
  let dataRoot: string;
  const opened: WorkbenchStore[] = [];

  beforeEach(async () => {
    opened.length = 0;
    dataRoot = await createTempDir();
  });

  afterEach(async () => {
    for (const store of opened) {
      await store.dispose();
    }
    await removeTempDir(dataRoot);
  });

  async function openStore(
    root = dataRoot,
    credentialStore: CredentialStore = new InMemoryCredentialStore()
  ): Promise<{ store: WorkbenchStore; credentialStore: CredentialStore }> {
    const store = await openWorkbenchStore({
      dataRoot: root,
      credentialStore,
      providerAdapter: createMockProviderAdapter()
    });
    opened.push(store);
    return { store, credentialStore };
  }

  async function createConfig(
    store: WorkbenchStore,
    input: Record<string, unknown>
  ): Promise<{ id: string; snapshot: Snapshot }> {
    const snapshot = await store.createModelConfig(input);
    const config = snapshot.modelConfigs.find(
      (candidate) => candidate.name === String(input.name).trim()
    );
    if (!config) throw new Error(`config not created: ${String(input.name)}`);
    return { id: config.id, snapshot };
  }

  async function expectModelError(
    operation: Promise<unknown>,
    expectedMessage: string
  ): Promise<AgentRuntimeError> {
    let caught: unknown;
    try {
      await operation;
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(AgentRuntimeError);
    const runtimeError = caught as AgentRuntimeError;
    expect(runtimeError.code).toBe('model-config');
    expect(runtimeError.message).toBe(expectedMessage);
    return runtimeError;
  }

  it('显式模型 ID 返回对应配置与凭据，传 null 返回默认模型', async () => {
    const { store, credentialStore } = await openStore();
    const deepseek = await createConfig(store, {
      name: 'DeepSeek 对话',
      ...DEEPSEEK,
      apiKey: 'sk-deepseek-key'
    });
    const openai = await createConfig(store, {
      name: 'OpenAI 对话',
      ...OPENAI,
      apiKey: 'sk-openai-key'
    });

    await expect(store.resolveChatModel(deepseek.id)).resolves.toEqual({
      configId: deepseek.id,
      name: 'DeepSeek 对话',
      providerTemplateId: 'deepseek',
      baseUrl: 'https://api.deepseek.com/v1',
      model: 'deepseek-chat',
      apiKey: 'sk-deepseek-key',
      capabilities: []
    } satisfies AgentRuntimeModelConfig);
    await expect(store.resolveChatModel(null)).resolves.toMatchObject({
      configId: deepseek.id,
      apiKey: 'sk-deepseek-key'
    });

    await store.setDefaultModel({ id: openai.id });
    await expect(store.resolveChatModel(null)).resolves.toEqual({
      configId: openai.id,
      name: 'OpenAI 对话',
      providerTemplateId: 'openai',
      baseUrl: 'https://api.openai.com/v1',
      model: 'gpt-4o-mini',
      apiKey: 'sk-openai-key',
      capabilities: []
    } satisfies AgentRuntimeModelConfig);
    await expect(store.resolveChatModel(deepseek.id)).resolves.toMatchObject({
      configId: deepseek.id,
      apiKey: 'sk-deepseek-key'
    });

    await credentialStore.setSecret(modelApiKeyAccount(deepseek.id), '  sk-trimmed-key  ');
    await expect(store.resolveChatModel(deepseek.id)).resolves.toMatchObject({
      apiKey: 'sk-trimmed-key'
    });
  });

  it('显式 ID 缺失或已删除时报所选模型失效且不回退默认', async () => {
    const { store } = await openStore();
    const first = await createConfig(store, { name: '第一模型', ...DEEPSEEK, apiKey: 'sk-first' });
    const second = await createConfig(store, { name: '第二模型', ...OPENAI, apiKey: 'sk-second' });

    await expectModelError(
      store.resolveChatModel('missing-config'),
      '所选模型配置已失效，请在输入区重新选择模型后重试'
    );

    await store.deleteModelConfig({ id: first.id });
    await expectModelError(
      store.resolveChatModel(first.id),
      '所选模型配置已失效，请在输入区重新选择模型后重试'
    );
    await expect(store.resolveChatModel(null)).resolves.toMatchObject({
      configId: second.id,
      apiKey: 'sk-second'
    });
  });

  it('未配置默认模型与默认配置已失效时给出可读引导', async () => {
    const { store } = await openStore();
    await expectModelError(
      store.resolveChatModel(null),
      '尚未配置默认模型，请先在「个人 → 模型设置」中添加并配置默认模型'
    );

    const created = await createConfig(store, { name: '本地模型', ...OLLAMA });
    // 公开 API 会在加载/删除时修复失效默认项；直接模拟默认项指向不存在配置的残留状态。
    (store as unknown as { defaultModelConfigId: string | null }).defaultModelConfigId =
      'stale-default';
    await expectModelError(
      store.resolveChatModel(null),
      '默认模型配置已失效，请在「个人 → 模型设置」中重新选择默认模型'
    );
    await expect(store.resolveChatModel(created.id)).resolves.toMatchObject({
      configId: created.id,
      apiKey: null
    });
  });

  it('配置标记有 Key 但凭据缺失或空白时报 API Key 缺失', async () => {
    const { store, credentialStore } = await openStore();
    const created = await createConfig(store, {
      name: '已删除凭据',
      ...DEEPSEEK,
      apiKey: 'sk-will-be-gone'
    });
    const account = modelApiKeyAccount(created.id);
    const expected = '模型「已删除凭据」的 API Key 缺失，请在「个人 → 模型设置」中重新填写 API Key';

    await credentialStore.deleteSecret(account);
    await expectModelError(store.resolveChatModel(created.id), expected);

    await credentialStore.setSecret(account, '   ');
    await expectModelError(store.resolveChatModel(created.id), expected);
  });

  it('需要 Key 的模板但配置未填写 Key 时报可读错误', async () => {
    const { store } = await openStore();
    const created = await createConfig(store, { name: '无 Key 配置', ...OLLAMA });
    const updated = await store.updateModelConfig({
      id: created.id,
      name: '无 Key 配置',
      ...DEEPSEEK,
      clearApiKey: true
    });
    expect(updated.modelConfigs.find((candidate) => candidate.id === created.id)).toMatchObject({
      hasApiKey: false,
      providerTemplateId: 'deepseek'
    });

    await expectModelError(
      store.resolveChatModel(created.id),
      '模型「无 Key 配置」尚未填写 API Key，请在「个人 → 模型设置」中填写 API Key'
    );
  });

  it('凭据读取失败转换为中文 AgentRuntimeError 且不泄漏密钥', async () => {
    const inner = new InMemoryCredentialStore();
    let mode: 'ok' | 'english' | 'chinese' = 'ok';
    const credentialStore: CredentialStore = {
      setSecret: (account, secret) => inner.setSecret(account, secret),
      deleteSecret: (account) => inner.deleteSecret(account),
      getSecret: async (account) => {
        if (mode === 'english') {
          throw new Error(`keyring exploded while reading ${account} for sk-secret-leak-123`);
        }
        if (mode === 'chinese') {
          throw new Error('凭据服务暂时不可用，请稍后重试 sk-secret-leak-123');
        }
        return inner.getSecret(account);
      }
    };
    const { store } = await openStore(dataRoot, credentialStore);
    const created = await createConfig(store, {
      name: '读取失败',
      ...DEEPSEEK,
      apiKey: 'sk-secret-leak-123'
    });

    mode = 'english';
    const fallbackError = await expectModelError(store.resolveChatModel(created.id), READ_FAILURE_MESSAGE);
    expect(fallbackError.message).toMatch(/[\u4e00-\u9fff]/);
    expect(fallbackError.message).not.toContain('sk-secret-leak-123');

    mode = 'chinese';
    const chineseError = await expectModelError(
      store.resolveChatModel(created.id),
      READ_FAILURE_MESSAGE
    );
    expect(chineseError.message).toMatch(/[\u4e00-\u9fff]/);
    expect(chineseError.message).not.toContain('sk-secret-leak-123');
    expect(chineseError.message).not.toContain('凭据服务暂时不可用');
  });

  it('无需 API Key 的模板在未填写 Key 时返回 apiKey 为 null', async () => {
    const { store } = await openStore();
    const ollama = await createConfig(store, { name: '本地 Ollama', ...OLLAMA });
    await expect(store.resolveChatModel(ollama.id)).resolves.toEqual({
      configId: ollama.id,
      name: '本地 Ollama',
      providerTemplateId: 'ollama',
      baseUrl: 'http://localhost:11434/v1',
      model: 'qwen2.5:7b',
      apiKey: null,
      capabilities: []
    } satisfies AgentRuntimeModelConfig);
    await expect(store.resolveChatModel(null)).resolves.toMatchObject({
      configId: ollama.id,
      apiKey: null
    });

    const custom = await createConfig(store, {
      name: '自定义端点',
      providerTemplateId: 'custom',
      baseUrl: 'https://example.com/v1',
      model: 'my-model'
    });
    await expect(store.resolveChatModel(custom.id)).resolves.toMatchObject({
      configId: custom.id,
      name: '自定义端点',
      providerTemplateId: 'custom',
      baseUrl: 'https://example.com/v1',
      model: 'my-model',
      apiKey: null
    });
  });

  it('模板无效时映射为模型配置错误', async () => {
    const { store } = await openStore();
    const created = await createConfig(store, { name: '异常模板', ...OLLAMA });
    const state = store as unknown as {
      modelConfigs: Array<{ id: string; providerTemplateId: string }>;
    };
    const config = state.modelConfigs.find((candidate) => candidate.id === created.id);
    config!.providerTemplateId = 'removed-template';

    await expectModelError(
      store.resolveChatModel(created.id),
      '模型配置模板无效，请在「个人 → 模型设置」中重新选择服务商'
    );
  });

  it('解析模型不会把 API Key 写入快照或磁盘文件', async () => {
    const { store } = await openStore();
    const secret = 'sk-never-persist-or-snapshot';
    const created = await createConfig(store, {
      name: '保密配置',
      ...DEEPSEEK,
      apiKey: secret
    });

    const resolved = await store.resolveChatModel(null);
    expect(resolved.apiKey).toBe(secret);

    const snapshotJson = JSON.stringify(await store.getSnapshot());
    expect(snapshotJson).not.toContain(secret);
    expect((await store.getSnapshot()).modelConfigs[0]).toMatchObject({
      id: created.id,
      hasApiKey: true
    });

    for (const file of await listFilesRecursive(dataRoot)) {
      const content = await fs.readFile(file);
      expect(content.includes(Buffer.from(secret, 'utf8')), file).toBe(false);
    }
  });
});
