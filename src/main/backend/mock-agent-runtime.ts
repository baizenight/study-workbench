import type { ChatErrorCode } from '../../shared/chat';
import {
  AgentRuntimeError,
  type AgentRuntime,
  type AgentRuntimeMessage,
  type AgentRuntimeRequest
} from './agent-runtime';

export interface MockToolCallDirective {
  name: string;
  input: unknown;
}

export interface MockAgentRuntimeOptions {
  chunkDelayMs?: number;
  chunks?: (request: AgentRuntimeRequest) => string[];
  fail?: (request: AgentRuntimeRequest) => ChatErrorCode | null | undefined;
  /** 可选：在流式文本前按顺序调用 request.tools；缺失的工具会报错，便于验证权限门控。 */
  toolCalls?: (request: AgentRuntimeRequest) => MockToolCallDirective[];
}

const DEFAULT_CHUNK_DELAY_MS = 5;

const DEFAULT_FAILURE_TRIGGERS: ReadonlyArray<{
  readonly code: ChatErrorCode;
  readonly markers: readonly string[];
}> = [
  { code: 'network', markers: ['[network]', '模拟网络错误'] },
  { code: 'auth', markers: ['[auth]', '模拟鉴权错误'] },
  { code: 'model-not-found', markers: ['[model-not-found]', '模拟模型不存在'] }
];

function createAbortError(): Error {
  const error = new Error('已取消生成');
  error.name = 'AbortError';
  return error;
}

function throwIfAborted(signal: AbortSignal): void {
  if (signal.aborted) {
    throw createAbortError();
  }
}

function delay(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) {
    return Promise.reject(createAbortError());
  }
  if (ms <= 0) {
    return Promise.resolve();
  }

  return new Promise<void>((resolve, reject) => {
    const onAbort = (): void => {
      clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
      reject(createAbortError());
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

function findLastUserContent(messages: readonly AgentRuntimeMessage[]): string {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message?.role === 'user') {
      return message.content;
    }
  }
  return '';
}

function detectDefaultFailure(request: AgentRuntimeRequest): ChatErrorCode | null {
  const content = findLastUserContent(request.messages);
  for (const trigger of DEFAULT_FAILURE_TRIGGERS) {
    if (trigger.markers.some((marker) => content.includes(marker))) {
      return trigger.code;
    }
  }
  return null;
}

function createDefaultChunks(prompt: string, attempt: number): string[] {
  return [
    `关于「${prompt}」的第${attempt}次回答：`,
    '这是',
    '基于',
    '模拟',
    '运行时的',
    '流式回答',
    `（第${attempt}次）。`
  ];
}

export function createMockAgentRuntime(options: MockAgentRuntimeOptions = {}): AgentRuntime {
  const chunkDelayMs = options.chunkDelayMs ?? DEFAULT_CHUNK_DELAY_MS;

  return {
    async *stream(request: AgentRuntimeRequest): AsyncGenerator<string, void, undefined> {
      throwIfAborted(request.signal);

      const failureCode = options.fail?.(request) ?? detectDefaultFailure(request);
      if (failureCode !== null && failureCode !== undefined) {
        throw new AgentRuntimeError(failureCode);
      }

      throwIfAborted(request.signal);

      const toolCalls = options.toolCalls?.(request) ?? [];
      for (let index = 0; index < toolCalls.length; index += 1) {
        throwIfAborted(request.signal);
        const call = toolCalls[index];
        if (!call) continue;
        const tool = request.tools?.find((candidate) => candidate.name === call.name);
        if (!tool) {
          throw new AgentRuntimeError('unknown', `工具不可用：${call.name}`);
        }
        const result = await tool.execute(call.input);
        throwIfAborted(request.signal);
        if (request.onToolEvent) {
          await request.onToolEvent({
            type: 'tool-result',
            toolName: call.name,
            toolCallId: `mock-tool-${index + 1}`,
            output: result.output,
            ...(result.displayMarkdown !== undefined
              ? { displayMarkdown: result.displayMarkdown }
              : {})
          });
        }
      }

      throwIfAborted(request.signal);

      const prompt = findLastUserContent(request.messages);
      const chunks = options.chunks
        ? [...options.chunks(request)]
        : createDefaultChunks(prompt, request.attempt);

      for (let index = 0; index < chunks.length; index += 1) {
        throwIfAborted(request.signal);
        if (index > 0) {
          await delay(chunkDelayMs, request.signal);
          throwIfAborted(request.signal);
        }
        const chunk = chunks[index];
        if (chunk !== undefined) {
          yield chunk;
        }
      }
    }
  };
}
