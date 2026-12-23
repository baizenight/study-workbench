import { afterEach, describe, expect, it } from 'vitest';
import type {
  AgentRuntimeModelConfig,
  ChatModelResolver
} from '../../src/main/backend/agent-runtime';
import { AgentRuntimeError } from '../../src/main/backend/agent-runtime';
import {
  CHAT_BASE_SYSTEM_PROMPT,
  createSystemPromptAssembler
} from '../../src/main/backend/system-prompt';
import { chatErrorMessage, type ChatSnapshot } from '../../src/shared/chat';
import {
  EXAM_SCOPE,
  createChatHarness,
  disposeActiveChatHarnesses,
  type ChatHarness
} from '../helpers/chat-harness';
import { createTempDir, removeTempDir } from '../helpers/temp-dir';

afterEach(disposeActiveChatHarnesses);

function model(
  configId: string,
  overrides: Partial<AgentRuntimeModelConfig> = {}
): AgentRuntimeModelConfig {
  return {
    configId,
    name: `模型-${configId}`,
    providerTemplateId: 'openai',
    baseUrl: 'https://api.openai.com/v1',
    model: `model-${configId}`,
    apiKey: `key-${configId}`,
    ...overrides
  };
}

function createResolver(models: Record<string, AgentRuntimeModelConfig>, defaultId = 'model-a'): ChatModelResolver {
  return async (configId) => {
    const id = configId ?? defaultId;
    const found = models[id];
    if (!found) throw new AgentRuntimeError('model-config', '所选模型配置已失效，请在输入区重新选择模型后重试');
    return found;
  };
}

async function completeTurn(h: ChatHarness, callIndex: number, chunks: string[]): Promise<void> {
  const call = await h.runtime.waitForCall(callIndex);
  for (const chunk of chunks) call.push(chunk);
  call.finish();
  const assistantId = (await h.getSnapshot()).threads[0]!.messages.at(-1)!.id;
  await h.events.waitFor(
    (event) => event.type === 'message-updated' && event.message.id === assistantId && event.message.status === 'complete'
  );
}

describe('对话模型切换与上下文保留', () => {
  it('线程未选模型时使用默认模型，并在运行时请求中携带模型配置与系统提示词', async () => {
    const models = { 'model-a': model('model-a') };
    const h = createChatHarness({ resolveModel: createResolver(models) });
    const created = await h.service.createThread({ ...EXAM_SCOPE, title: '默认模型' });
    const threadId = created.activeThreadId!;
    const sent = await h.service.sendMessage({ ...EXAM_SCOPE, threadId, content: '第一问' });
    const call = await h.runtime.waitForCall(0);
    expect(call.request.model).toEqual(models['model-a']);
    expect(call.request.systemPrompt).toBe(CHAT_BASE_SYSTEM_PROMPT.trim());
    expect(call.request.messages).toEqual([{ role: 'user', content: '第一问' }]);
    expect(sent.threads[0]?.modelConfigId).toBeUndefined();
    await completeTurn(h, 0, ['第一答']);
  });

  it('切换模型后后续消息使用新模型且保留完整历史上下文', async () => {
    const models = {
      'model-a': model('model-a'),
      'model-b': model('model-b', { model: 'gpt-model-b', name: '模型 B' })
    };
    const h = createChatHarness({ resolveModel: createResolver(models) });
    const created = await h.service.createThread({ ...EXAM_SCOPE, title: '多轮' });
    const threadId = created.activeThreadId!;

    await h.service.sendMessage({ ...EXAM_SCOPE, threadId, content: '第一问' });
    await completeTurn(h, 0, ['第一答']);
    expect(h.runtime.requests[0]?.model?.configId).toBe('model-a');

    const selected = await h.service.selectModel({
      ...EXAM_SCOPE,
      threadId,
      modelConfigId: 'model-b'
    });
    expect(selected.threads[0]?.modelConfigId).toBe('model-b');

    await h.service.sendMessage({ ...EXAM_SCOPE, threadId, content: '第二问' });
    const secondCall = await h.runtime.waitForCall(1);
    expect(secondCall.request.model).toMatchObject({
      configId: 'model-b',
      name: '模型 B',
      model: 'gpt-model-b',
      apiKey: 'key-model-b'
    });
    expect(secondCall.request.messages).toEqual([
      { role: 'user', content: '第一问' },
      { role: 'assistant', content: '第一答' },
      { role: 'user', content: '第二问' }
    ]);
    await completeTurn(h, 1, ['第二答']);

    const cleared = await h.service.selectModel({ ...EXAM_SCOPE, threadId, modelConfigId: null });
    expect(cleared.threads[0]?.modelConfigId).toBeUndefined();
    await h.service.sendMessage({ ...EXAM_SCOPE, threadId, content: '第三问' });
    const thirdCall = await h.runtime.waitForCall(2);
    expect(thirdCall.request.model?.configId).toBe('model-a');
    expect(thirdCall.request.messages).toHaveLength(5);
    await completeTurn(h, 2, ['第三答']);
  });

  it('模型选择持久化，重启后仍保留所选模型并继续生效', async () => {
    const dataRoot = await createTempDir();
    try {
      const models = { 'model-a': model('model-a'), 'model-b': model('model-b') };
      const h = createChatHarness({ scope: EXAM_SCOPE, resolveModel: createResolver(models) });
      const created = await h.service.createThread({ ...EXAM_SCOPE, title: '持久化' });
      const threadId = created.activeThreadId!;
      await h.service.sendMessage({ ...EXAM_SCOPE, threadId, content: '旧模型问题' });
      await completeTurn(h, 0, ['旧模型回答']);
      await h.service.selectModel({ ...EXAM_SCOPE, threadId, modelConfigId: 'model-b' });

      await h.restart();
      const snapshot = await h.getSnapshot();
      expect(snapshot.threads[0]?.modelConfigId).toBe('model-b');
      await h.service.sendMessage({ ...EXAM_SCOPE, threadId, content: '重启后问题' });
      const call = await h.runtime.waitForCall(1);
      expect(call.request.model?.configId).toBe('model-b');
      expect(call.request.messages).toEqual([
        { role: 'user', content: '旧模型问题' },
        { role: 'assistant', content: '旧模型回答' },
        { role: 'user', content: '重启后问题' }
      ]);
      await completeTurn(h, 1, ['重启后回答']);
    } finally {
      await removeTempDir(dataRoot);
    }
  });

  it('文件仓储写入并重新读取线程模型选择', async () => {
    const dataRoot = await createTempDir();
    try {
      const { createFileChatHarness } = await import('../helpers/chat-harness');
      const models = { 'model-a': model('model-a'), 'model-b': model('model-b') };
      const h = createFileChatHarness(dataRoot, { resolveModel: createResolver(models) });
      const created = await h.service.createThread({ ...EXAM_SCOPE, title: '文件持久化' });
      const threadId = created.activeThreadId!;
      await h.service.selectModel({ ...EXAM_SCOPE, threadId, modelConfigId: 'model-b' });
      const stored = await h.storedState();
      expect(stored.threads[0]?.modelConfigId).toBe('model-b');
      await h.restart();
      const snapshot = await h.getSnapshot();
      expect(snapshot.threads[0]?.modelConfigId).toBe('model-b');
      await h.dispose();
    } finally {
      await removeTempDir(dataRoot);
    }
  });

  it('selectModel 校验线程、模型 ID 与配置存在性，并拒绝生成中切换', async () => {
    const models = { 'model-a': model('model-a'), 'model-b': model('model-b') };
    const h = createChatHarness({
      resolveModel: createResolver(models),
      hasModelConfig: (id) => id === 'model-b'
    });
    const created = await h.service.createThread({ ...EXAM_SCOPE, title: '校验' });
    const threadId = created.activeThreadId!;
    await expect(
      h.service.selectModel({ ...EXAM_SCOPE, threadId: 'missing', modelConfigId: 'model-b' })
    ).rejects.toThrow('对话线程不存在');
    await expect(
      h.service.selectModel({ ...EXAM_SCOPE, threadId, modelConfigId: undefined })
    ).rejects.toThrow('模型选择无效');
    await expect(
      h.service.selectModel({ ...EXAM_SCOPE, threadId, modelConfigId: '../bad' })
    ).rejects.toThrow('模型选择无效');
    await expect(
      h.service.selectModel({ ...EXAM_SCOPE, threadId, modelConfigId: 'model-a' })
    ).rejects.toThrow('模型配置不存在');
    expect(h.repository.getPersistedState(EXAM_SCOPE).threads[0]?.modelConfigId).toBeUndefined();

    await h.service.sendMessage({ ...EXAM_SCOPE, threadId, content: '生成中' });
    await h.runtime.waitForCall(0);
    await expect(
      h.service.selectModel({ ...EXAM_SCOPE, threadId, modelConfigId: 'model-b' })
    ).rejects.toThrow('当前对话正在生成回答，请先停止');
  });

  it('模型解析失败时生成可重试错误，重试成功后使用模型并保留上下文', async () => {
    const modelB = model('model-b');
    let attempt = 0;
    const resolveModel: ChatModelResolver = async () => {
      attempt += 1;
      if (attempt === 1) {
        throw new AgentRuntimeError('model-config', '尚未配置默认模型，请先在「个人 → 模型设置」中添加并配置默认模型');
      }
      return modelB;
    };
    const h = createChatHarness({ resolveModel });
    const created = await h.service.createThread({ ...EXAM_SCOPE, title: '重试模型' });
    const threadId = created.activeThreadId!;
    await h.service.sendMessage({ ...EXAM_SCOPE, threadId, content: '需要重试' });
    const failed = await h.events.waitFor(
      (event) =>
        event.type === 'message-updated' &&
        event.message.role === 'assistant' &&
        event.message.status === 'error'
    );
    if (failed.type !== 'message-updated') throw new Error('unexpected event');
    expect(failed.message.errorCode).toBe('model-config');
    expect(failed.message.errorMessage).toBe(
      '尚未配置默认模型，请先在「个人 → 模型设置」中添加并配置默认模型'
    );
    expect(h.runtime.requests).toHaveLength(0);

    await h.service.retryMessage({
      ...EXAM_SCOPE,
      threadId,
      messageId: failed.message.id
    });
    const retryCall = await h.runtime.waitForCall(0);
    expect(retryCall.request.model?.configId).toBe('model-b');
    expect(retryCall.request.attempt).toBe(2);
    expect(retryCall.request.messages).toEqual([{ role: 'user', content: '需要重试' }]);
    await completeTurn(h, 0, ['重试成功']);
    const snapshot = await h.getSnapshot();
    expect(snapshot.threads[0]!.messages.map((m) => m.status)).toEqual([
      'complete',
      'error',
      'complete'
    ]);
  });

  it('模型解析器抛出的未知异常不会泄露原始消息或密钥', async () => {
    const secret = 'sk-secret-value-12345';
    const h = createChatHarness({
      resolveModel: async () => {
        throw new Error(`读取失败 ${secret} body=敏感响应`);
      }
    });
    const created = await h.service.createThread({ ...EXAM_SCOPE, title: '脱敏' });
    const threadId = created.activeThreadId!;
    await h.service.sendMessage({ ...EXAM_SCOPE, threadId, content: '你好' });
    const updated = await h.events.waitFor(
      (event) => event.type === 'message-updated' && event.message.role === 'assistant'
    );
    if (updated.type !== 'message-updated') throw new Error('unexpected event');
    expect(updated.message.status).toBe('error');
    expect(updated.message.errorCode).toBe('model-config');
    expect(updated.message.errorMessage).toBe(chatErrorMessage('model-config'));
    const serialized = JSON.stringify(await h.getSnapshot());
    expect(serialized).not.toContain(secret);
    expect(serialized).not.toContain('敏感响应');
    expect(h.runtime.requests).toHaveLength(0);
  });

  it('自定义系统提示词拼装结果进入运行时请求，且不自动注入档案或资料库内容', async () => {
    const customAssembler = createSystemPromptAssembler({
      basePrompt: '基础配置',
      presets: { collect: () => [{ id: 'preset', content: '预设片段' }] },
      skills: { collect: () => [{ id: 'skill', content: '技能片段' }] }
    });
    const h = createChatHarness({
      resolveModel: createResolver({ 'model-a': model('model-a') }),
      systemPromptAssembler: customAssembler
    });
    const created = await h.service.createThread({ ...EXAM_SCOPE, title: '提示词' });
    const threadId = created.activeThreadId!;
    await h.service.sendMessage({
      ...EXAM_SCOPE,
      threadId,
      content: '学习档案.md 与图书馆里的内容请勿自动注入'
    });
    const call = await h.runtime.waitForCall(0);
    expect(call.request.systemPrompt).toBe('基础配置\n\n预设片段\n\n技能片段');
    expect(call.request.systemPrompt).not.toContain('学习档案.md 与图书馆');
    await completeTurn(h, 0, ['完成']);
  });
});
