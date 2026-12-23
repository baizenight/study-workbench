import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AgentRuntime, AgentRuntimeRequest } from '../../src/main/backend/agent-runtime';
import {
  EXPLORATION_CHAT_UNAVAILABLE_REASON,
  ModeChatUnavailableError,
  ModeRuntimeRegistry,
  createDefaultModeRegistry
} from '../../src/main/backend/mode-runtime';
import {
  CHAT_BASE_SYSTEM_PROMPT,
  type SystemPromptExtensionPoint
} from '../../src/main/backend/system-prompt';
import {
  EXAM_SCOPE,
  EXPLORATION_SCOPE,
  createChatHarness,
  createControllableRuntime,
  disposeActiveChatHarnesses
} from '../helpers/chat-harness';

afterEach(disposeActiveChatHarnesses);

function createRecordingExecutor(label: string): {
  executor: AgentRuntime;
  requests: AgentRuntimeRequest[];
} {
  const requests: AgentRuntimeRequest[] = [];
  return {
    requests,
    executor: {
      async *stream(request) {
        requests.push(request);
        yield `${label}回答`;
      }
    }
  };
}

describe('ModeRuntimeRegistry 模式运行时扩展点', () => {
  it('默认注册备考模式执行器，探索模式处于未开放状态并给出明确原因', async () => {
    const exam = createRecordingExecutor('备考');
    const presets: SystemPromptExtensionPoint = {
      collect: () => [{ id: 'exam-preset', content: '备考预设' }]
    };
    const registry = createDefaultModeRegistry({
      examExecutor: exam.executor,
      examPresets: presets,
      examSkills: { collect: () => [{ id: 'exam-skill', content: '备考技能' }] }
    });

    expect(registry.isChatAvailable('exam')).toBe(true);
    expect(registry.isChatAvailable('exploration')).toBe(false);
    expect(registry.get('exam')).toMatchObject({ mode: 'exam' });
    expect(registry.get('exploration')).toMatchObject({ mode: 'exploration' });

    const examChat = registry.requireChat('exam');
    expect(examChat.executor).toBe(exam.executor);
    expect(examChat.basePrompt).toBe(CHAT_BASE_SYSTEM_PROMPT);
    expect(examChat.presets).toBe(presets);

    expect(() => registry.requireChat('exploration')).toThrow(ModeChatUnavailableError);
    expect(() => registry.requireChat('exploration')).toThrow(EXPLORATION_CHAT_UNAVAILABLE_REASON);
  });

  it('可以注册全新模式及其基础提示词、预设扩展点与对话执行器，不依赖备考硬编码', async () => {
    type TestMode = 'exam' | 'exploration' | 'research';
    const registry = new ModeRuntimeRegistry<TestMode>();
    const presets: SystemPromptExtensionPoint = {
      collect: () => [{ id: 'research-preset', content: '先提出假设再验证' }]
    };
    const executor = createRecordingExecutor('研究').executor;

    const returned = registry.register({
      mode: 'research',
      chat: { executor, basePrompt: '你是研究助手。', presets }
    });

    expect(returned).toBe(registry);
    expect(registry.isChatAvailable('research')).toBe(true);
    const chat = registry.requireChat('research');
    expect(chat.executor).toBe(executor);
    expect(chat.basePrompt).toBe('你是研究助手。');
    expect(chat.presets).toBe(presets);
    expect(chat.skills).toBeUndefined();

    registry.register({
      mode: 'idle' as TestMode,
      chat: null,
      unavailableReason: '该模式尚未开放对话'
    });
    expect(registry.isChatAvailable('idle' as TestMode)).toBe(false);
    expect(() => registry.requireChat('idle' as TestMode)).toThrow('该模式尚未开放对话');
  });

  it('拒绝重复、空模式、缺少原因或缺少执行器的非法注册，并明确报告未注册模式', () => {
    const registry = new ModeRuntimeRegistry<'exam' | 'other'>();
    const executor = createRecordingExecutor('x').executor;

    expect(() => registry.register(null as never)).toThrow('模式定义无效');
    expect(() =>
      registry.register({ mode: '   ' as 'exam', chat: null, unavailableReason: 'x' })
    ).toThrow('模式无效');
    expect(() =>
      registry.register({ mode: 'other', chat: null })
    ).toThrow('未开放对话的模式必须说明原因');
    expect(() =>
      registry.register({
        mode: 'other',
        chat: { basePrompt: '提示' } as never
      })
    ).toThrow('对话执行器');
    expect(() =>
      registry.register({ mode: 'other', chat: { executor } as never })
    ).toThrow('基础提示词');

    registry.register({ mode: 'exam', chat: { executor, basePrompt: '提示' } });
    expect(() =>
      registry.register({ mode: 'exam', chat: { executor, basePrompt: '提示' } })
    ).toThrow('模式已注册');

    expect(() => registry.get('other')).toThrow('模式未注册');
    expect(registry.tryGet('other')).toBeUndefined();
    expect(() => registry.requireChat('other')).toThrow('模式未注册');
  });
});

describe('ChatService 模式对话边界', () => {
  it('探索模式在默认注册下拒绝所有对话操作，且不读取仓库、不解析工作区、不调用执行器', async () => {
    const h = createChatHarness();
    const explorationScope = { mode: 'exploration', workspaceId: 'ws-2' } as const;
    const withThread = { ...explorationScope, threadId: 'thread-1' };

    const attempts = [
      () => h.service.getSnapshot(explorationScope),
      () => h.service.createThread({ ...explorationScope, title: '探索对话' }),
      () => h.service.renameThread({ ...withThread, title: '新标题' }),
      () => h.service.selectThread(withThread),
      () => h.service.deleteThread(withThread),
      () => h.service.selectModel({ ...withThread, modelConfigId: null }),
      () => h.service.sendMessage({ ...withThread, content: '你好' }),
      () => h.service.retryMessage({ ...withThread, messageId: 'message-1' }),
      () => h.service.stopMessage(withThread)
    ];
    for (const attempt of attempts) {
      await expect(attempt()).rejects.toThrow(EXPLORATION_CHAT_UNAVAILABLE_REASON);
    }

    expect(h.repository.reads).toEqual([]);
    expect(h.repository.writes).toEqual([]);
    expect(h.resolveWorkspaceCalls).toEqual([]);
    expect(h.runtime.requests).toEqual([]);
    expect(h.events.events).toEqual([]);

    await expect(h.service.discardWorkspaceScope('exploration', 'ws-2')).resolves.toBeUndefined();
    await expect(h.service.getSnapshot(EXAM_SCOPE)).resolves.toMatchObject({
      mode: 'exam',
      workspaceId: 'ws-1',
      threads: []
    });
  });

  it('为模式配置独立执行器、预设与技能后，对话请求路由到该模式执行器且系统提示词按模式拼装', async () => {
    const exam = createControllableRuntime();
    const exploration = createControllableRuntime();
    const presetCollect = vi.fn(() => [{ id: 'preset-1', content: '预设：先列出关键概念' }]);
    const skillCollect = vi.fn(() => [{ id: 'skill-1', content: '技能：画概念图' }]);
    const registry = createDefaultModeRegistry({
      examExecutor: exam,
      explorationChat: {
        executor: exploration,
        basePrompt: '你是探索学习助手。',
        presets: { collect: presetCollect },
        skills: { collect: skillCollect }
      }
    });

    const h = createChatHarness({ runtime: exam, modes: registry });
    const created = await h.service.createThread({ ...EXPLORATION_SCOPE, title: '自由探索' });
    const threadId = created.activeThreadId!;
    await h.service.sendMessage({
      ...EXPLORATION_SCOPE,
      threadId,
      content: '这个概念是什么？'
    });

    const call = await exploration.waitForCall(0);
    expect(call.request.threadId).toBe(threadId);
    expect(call.request.systemPrompt).toBe(
      '你是探索学习助手。\n\n预设：先列出关键概念\n\n技能：画概念图'
    );
    expect(presetCollect).toHaveBeenCalledWith({ threadId });
    expect(skillCollect).toHaveBeenCalledWith({ threadId });
    expect(exam.requests).toEqual([]);

    call.push('探索回答');
    call.finish();
    await call.done;
    await vi.waitFor(async () => {
      const snapshot = await h.service.getSnapshot(EXPLORATION_SCOPE);
      expect(snapshot.threads[0]?.messages[1]).toMatchObject({
        role: 'assistant',
        status: 'complete',
        content: '探索回答'
      });
    });
  });

  it('retryMessage 仍使用所属模式的执行器与提示词，不串用备考执行器', async () => {
    const exam = createControllableRuntime();
    const exploration = createControllableRuntime();
    const registry = createDefaultModeRegistry({
      examExecutor: exam,
      explorationChat: {
        executor: exploration,
        basePrompt: '探索重试提示',
        presets: { collect: () => [{ id: 'retry-preset', content: '重试预设' }] }
      }
    });
    const h = createChatHarness({ runtime: exam, modes: registry });
    const created = await h.service.createThread({ ...EXPLORATION_SCOPE, title: '重试探索' });
    const threadId = created.activeThreadId!;
    await h.service.sendMessage({ ...EXPLORATION_SCOPE, threadId, content: '第一问' });
    const firstCall = await exploration.waitForCall(0);
    firstCall.fail(new Error('网络失败'));
    await firstCall.done;
    let assistantId = '';
    await vi.waitFor(async () => {
      const snapshot = await h.service.getSnapshot(EXPLORATION_SCOPE);
      const assistant = snapshot.threads[0]?.messages[1];
      expect(assistant).toMatchObject({ status: 'error' });
      assistantId = assistant!.id;
    });

    await h.service.retryMessage({
      ...EXPLORATION_SCOPE,
      threadId,
      messageId: assistantId
    });
    const retryCall = await exploration.waitForCall(1);
    expect(retryCall.request.attempt).toBe(2);
    expect(retryCall.request.systemPrompt).toBe('探索重试提示\n\n重试预设');
    expect(exam.requests).toEqual([]);
    retryCall.push('重试版');
    retryCall.finish();
    await retryCall.done;
    await vi.waitFor(async () => {
      const snapshot = await h.service.getSnapshot(EXPLORATION_SCOPE);
      expect(snapshot.threads[0]?.messages.at(-1)).toMatchObject({
        role: 'assistant',
        status: 'complete',
        content: '重试版',
        attempt: 2
      });
    });
  });

  it('完成一段探索对话后备考执行器仍独立工作，两个模式互不串用执行器', async () => {
    const exam = createControllableRuntime();
    const exploration = createControllableRuntime();
    const registry = createDefaultModeRegistry({
      examExecutor: exam,
      explorationChat: { executor: exploration, basePrompt: '探索提示' }
    });
    const h = createChatHarness({ runtime: exam, modes: registry });
    const createdExam = await h.service.createThread(EXAM_SCOPE);
    await h.service.sendMessage({
      ...EXAM_SCOPE,
      threadId: createdExam.activeThreadId!,
      content: '备考问题'
    });
    const examCall = await exam.waitForCall(0);
    expect(examCall.request.systemPrompt).toBe(CHAT_BASE_SYSTEM_PROMPT);
    expect(exploration.requests).toEqual([]);
    examCall.push('备考回答');
    examCall.finish();
    await examCall.done;

    const createdExploration = await h.service.createThread(EXPLORATION_SCOPE);
    await h.service.sendMessage({
      ...EXPLORATION_SCOPE,
      threadId: createdExploration.activeThreadId!,
      content: '探索问题'
    });
    const explorationCall = await exploration.waitForCall(0);
    expect(explorationCall.request.systemPrompt).toBe('探索提示');
    expect(exam.requests).toHaveLength(1);
    explorationCall.push('探索回答');
    explorationCall.finish();
    await explorationCall.done;
  });
});
