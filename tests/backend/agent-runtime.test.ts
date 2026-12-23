import { describe, expect, it, vi } from 'vitest';
import {
  AgentRuntimeError,
  isAbortError,
  type AgentRuntime,
  type AgentRuntimeRequest
} from '../../src/main/backend/agent-runtime';
import {
  createMockAgentRuntime,
  type MockAgentRuntimeOptions
} from '../../src/main/backend/mock-agent-runtime';
import { chatErrorMessage, type ChatErrorCode } from '../../src/shared/chat';

function createRequest(overrides: Partial<AgentRuntimeRequest> = {}): AgentRuntimeRequest {
  return {
    threadId: 'thread-1',
    messages: [{ role: 'user', content: '请解释牛顿第二定律' }],
    attempt: 1,
    signal: new AbortController().signal,
    ...overrides
  };
}

async function collectChunks(stream: AsyncIterable<string>): Promise<string[]> {
  const chunks: string[] = [];
  for await (const chunk of stream) {
    chunks.push(chunk);
  }
  return chunks;
}

async function captureRejection(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('预期 Promise 被拒绝，但它成功了');
}

async function expectAbortRejection(promise: Promise<unknown>): Promise<void> {
  const error = await captureRejection(promise);
  expect(isAbortError(error)).toBe(true);
  expect((error as Error).name).toBe('AbortError');
}

describe('createMockAgentRuntime', () => {
  it('按顺序逐块产出默认回答，拼接结果包含用户问题与尝试次数', async () => {
    const runtime = createMockAgentRuntime({ chunkDelayMs: 0 });
    const request = createRequest({
      messages: [{ role: 'user', content: '请解释牛顿第二定律' }],
      attempt: 1
    });

    const iterator = runtime.stream(request)[Symbol.asyncIterator]();
    const chunks: string[] = [];
    for (;;) {
      const next = await iterator.next();
      if (next.done) break;
      expect(typeof next.value).toBe('string');
      expect(next.value.length).toBeGreaterThan(0);
      chunks.push(next.value);
    }

    expect(chunks.length).toBeGreaterThan(1);
    const fullText = chunks.join('');
    expect(fullText).toContain('请解释牛顿第二定律');
    expect(fullText).toContain('第1次');
  });

  it('attempt 递增会产生不同回答，并明确提到对应尝试次数', async () => {
    const runtime = createMockAgentRuntime({ chunkDelayMs: 0 });
    const first = (await collectChunks(runtime.stream(createRequest({ attempt: 1 })))).join('');
    const second = (await collectChunks(runtime.stream(createRequest({ attempt: 2 })))).join('');

    expect(first).not.toBe(second);
    expect(first).toContain('第1次');
    expect(second).toContain('第2次');
    expect(second).toContain('请解释牛顿第二定律');
  });

  it('只根据最后一条用户消息决定默认回答', async () => {
    const runtime = createMockAgentRuntime({ chunkDelayMs: 0 });
    const fullText = (
      await collectChunks(
        runtime.stream(
          createRequest({
            messages: [
              { role: 'user', content: '旧问题' },
              { role: 'assistant', content: '旧回答' },
              { role: 'user', content: '新问题' },
              { role: 'assistant', content: '稍后的助手消息' }
            ]
          })
        )
      )
    ).join('');

    expect(fullText).toContain('新问题');
    expect(fullText).not.toContain('旧问题');
  });

  it('不传选项时使用默认延迟完成流式输出', async () => {
    const runtime = createMockAgentRuntime();
    const chunks = await collectChunks(runtime.stream(createRequest()));
    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks.join('')).toContain('请解释牛顿第二定律');
  });

  it('可作为 AgentRuntime 接口使用', async () => {
    const runtime: AgentRuntime = createMockAgentRuntime({ chunkDelayMs: 0 });
    const chunks = await collectChunks(runtime.stream(createRequest()));
    expect(chunks.length).toBeGreaterThan(0);
  });

  it('开始前已中止时抛出 AbortError，且不产出任何分块', async () => {
    const controller = new AbortController();
    controller.abort();
    const runtime = createMockAgentRuntime({ chunkDelayMs: 0 });
    const iterator = runtime
      .stream(createRequest({ signal: controller.signal }))
      [Symbol.asyncIterator]();

    await expectAbortRejection(iterator.next());
    const after = await iterator.next();
    expect(after.done).toBe(true);
  });

  it('中止优先于失败模拟，且不会调用自定义 fail', async () => {
    const controller = new AbortController();
    controller.abort();
    const fail = vi.fn((): ChatErrorCode => 'unknown');
    const runtime = createMockAgentRuntime({ chunkDelayMs: 0, fail });
    const request = createRequest({
      messages: [{ role: 'user', content: '[network] 模拟网络错误' }],
      signal: controller.signal
    });

    await expectAbortRejection(collectChunks(runtime.stream(request)));
    expect(fail).not.toHaveBeenCalled();
  });

  it('分块之间中止时停止后续分块并抛出 AbortError', async () => {
    const controller = new AbortController();
    const runtime = createMockAgentRuntime({
      chunkDelayMs: 20,
      chunks: () => ['第一块', '第二块', '第三块', '第四块']
    });
    const seen: string[] = [];
    const consume = async (): Promise<void> => {
      for await (const chunk of runtime.stream(
        createRequest({ signal: controller.signal })
      )) {
        seen.push(chunk);
        controller.abort();
      }
    };

    await expectAbortRejection(consume());
    expect(seen).toEqual(['第一块']);
  }, 2000);

  it('等待分块延迟期间中止可立即取消，不等待计时器到期', async () => {
    const controller = new AbortController();
    const runtime = createMockAgentRuntime({
      chunkDelayMs: 10_000,
      chunks: () => ['第一块', '第二块', '第三块']
    });
    const seen: string[] = [];
    const consume = (async (): Promise<void> => {
      for await (const chunk of runtime.stream(
        createRequest({ signal: controller.signal })
      )) {
        seen.push(chunk);
        if (seen.length === 1) {
          setTimeout(() => controller.abort(), 10);
        }
      }
    })();

    const startedAt = Date.now();
    await expectAbortRejection(consume);
    const elapsed = Date.now() - startedAt;

    expect(seen).toEqual(['第一块']);
    expect(elapsed).toBeLessThan(1000);
  }, 2000);

  it('分块产出间隙检查中止信号，不再产出后续分块', async () => {
    const controller = new AbortController();
    const runtime = createMockAgentRuntime({
      chunkDelayMs: 0,
      chunks: () => ['一', '二', '三']
    });
    const iterator = runtime
      .stream(createRequest({ signal: controller.signal }))
      [Symbol.asyncIterator]();

    const first = await iterator.next();
    expect(first).toEqual({ done: false, value: '一' });

    controller.abort();
    await expectAbortRejection(iterator.next());
    const after = await iterator.next();
    expect(after.done).toBe(true);
  });

  const failureTriggers: ReadonlyArray<[string, ChatErrorCode]> = [
    ['[network]', 'network'],
    ['模拟网络错误', 'network'],
    ['[auth]', 'auth'],
    ['模拟鉴权错误', 'auth'],
    ['[model-not-found]', 'model-not-found'],
    ['模拟模型不存在', 'model-not-found']
  ];

  it.each(failureTriggers)(
    '默认失败触发词 %s 抛出带中文提示的 %s 错误',
    async (trigger, code) => {
      const runtime = createMockAgentRuntime({ chunkDelayMs: 0 });
      const request = createRequest({
        messages: [{ role: 'user', content: `请回答：${trigger}` }]
      });

      const error = await captureRejection(collectChunks(runtime.stream(request)));

      expect(error).toBeInstanceOf(AgentRuntimeError);
      const runtimeError = error as AgentRuntimeError;
      expect(runtimeError.name).toBe('AgentRuntimeError');
      expect(runtimeError.code).toBe(code);
      expect(runtimeError.message).toBe(chatErrorMessage(code));
      expect(runtimeError.message.length).toBeGreaterThan(0);
      expect(isAbortError(runtimeError)).toBe(false);
    }
  );

  it('失败发生在产出任何分块之前', async () => {
    const runtime = createMockAgentRuntime({
      chunkDelayMs: 0,
      chunks: () => ['不应出现']
    });
    const iterator = runtime
      .stream(createRequest({ messages: [{ role: 'user', content: '[auth] 触发鉴权错误' }] }))
      [Symbol.asyncIterator]();

    const error = await captureRejection(iterator.next());
    expect(error).toBeInstanceOf(AgentRuntimeError);
    expect((error as AgentRuntimeError).code).toBe('auth');
  });

  it('失败触发词只检查最后一条用户消息', async () => {
    const runtime = createMockAgentRuntime({ chunkDelayMs: 0 });
    const request = createRequest({
      messages: [
        { role: 'user', content: '[network] 之前的问题' },
        { role: 'assistant', content: '[auth] 之前的回答' },
        { role: 'user', content: '正常的新问题' }
      ]
    });

    const chunks = await collectChunks(runtime.stream(request));
    expect(chunks.join('')).toContain('正常的新问题');
  });

  it('自定义 fail 可强制任意错误码（含 unknown），并覆盖默认触发结果', async () => {
    const fail = vi.fn((): ChatErrorCode => 'unknown');
    const options: MockAgentRuntimeOptions = { chunkDelayMs: 0, fail };
    const runtime = createMockAgentRuntime(options);
    const request = createRequest({
      messages: [{ role: 'user', content: '[network] 正常内容' }]
    });

    const error = await captureRejection(collectChunks(runtime.stream(request)));

    expect(error).toBeInstanceOf(AgentRuntimeError);
    expect((error as AgentRuntimeError).code).toBe('unknown');
    expect((error as AgentRuntimeError).message).toBe(chatErrorMessage('unknown'));
    expect(fail).toHaveBeenCalledTimes(1);
    expect(fail).toHaveBeenCalledWith(request);
  });

  it('自定义 fail 返回 null 时回退到默认失败判定', async () => {
    const runtime = createMockAgentRuntime({ chunkDelayMs: 0, fail: () => null });
    const request = createRequest({
      messages: [{ role: 'user', content: '模拟鉴权错误' }]
    });

    const error = await captureRejection(collectChunks(runtime.stream(request)));
    expect(error).toBeInstanceOf(AgentRuntimeError);
    expect((error as AgentRuntimeError).code).toBe('auth');
  });

  it('自定义 chunks 覆盖默认分块并按顺序产出', async () => {
    const chunks = vi.fn((request: AgentRuntimeRequest) => [
      `问题:${request.messages.at(-1)?.content ?? ''}`,
      `尝试:${request.attempt}`
    ]);
    const runtime = createMockAgentRuntime({ chunkDelayMs: 0, chunks });
    const request = createRequest({
      attempt: 2,
      messages: [{ role: 'user', content: '自定义问题' }]
    });

    const result = await collectChunks(runtime.stream(request));

    expect(result).toEqual(['问题:自定义问题', '尝试:2']);
    expect(chunks).toHaveBeenCalledTimes(1);
    expect(chunks).toHaveBeenCalledWith(request);
  });

  it('自定义 chunks 返回空数组时不产出任何分块', async () => {
    const runtime = createMockAgentRuntime({ chunkDelayMs: 0, chunks: () => [] });
    await expect(collectChunks(runtime.stream(createRequest()))).resolves.toEqual([]);
  });
});
