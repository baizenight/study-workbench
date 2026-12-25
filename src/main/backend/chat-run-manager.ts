import type { ChatScope, ChatStreamEvent, ChatMessage, ChatErrorCode } from '../../shared/chat';
import type { Preset, ToolPermissions } from '../../shared/presets';
import type { Skill } from '../../shared/skills';
import { describeError } from './error-utils';
import {
  selectPermittedRuntimeTools,
  type PermissionedRuntimeTool
} from './tool-permissions';
import { chatErrorMessage } from '../../shared/chat';
import type {
  AgentRuntime,
  AgentRuntimeMessage,
  AgentRuntimeModelConfig,
  AgentRuntimeToolEvent,
  ChatModelResolver
} from './agent-runtime';
import {
  AgentRuntimeError,
  isAbortError,
  messagesContainImageAttachment,
  visionCapabilityMissingMessage
} from './agent-runtime';
import { createRuntimeTools, type ArtifactToolStore } from './builtin-tools';
import { cloneMessage, cloneState, findThread, formatRunKey, formatScopeKey } from './chat-domain';
import { ChatStateStore, ScopeDeletedError } from './chat-state-store';

const TERMINAL_SAVE_ERROR_MESSAGE = '回答保存失败，请重试';

export interface ChatRunManagerOptions {
  store: ChatStateStore;
  now: () => string;
  onWarning?: (warning: string) => void;
}

export interface StartChatRunInput {
  scope: ChatScope;
  threadId: string;
  messageId: string;
  attempt: number;
  messages: AgentRuntimeMessage[];
  /** 本次运行所属模式注册的对话执行器。 */
  executor: AgentRuntime;
  /** 线程选择的模型配置；null/省略表示跟随默认模型。 */
  modelConfigId?: string | null;
  resolveModel?: ChatModelResolver;
  systemPrompt?: string;
  /** 当前线程生效的预设（只读快照），用于运行时按预设约束执行。 */
  preset?: Preset;
  /** 本次请求提供给模型的已启用自动触发技巧工具。 */
  autoSkills?: Skill[];
  /** 本次请求由用户手动调用的已启用技巧。 */
  invokedSkill?: Skill | null;
  /** 本次请求生效的预设工具权限；缺省视为全部关闭（fail-closed）。 */
  toolPermissions?: ToolPermissions;
  /** 产物文件存储端口；提供时 save_artifact 工具可用（仍受 artifact-write 权限门控）。 */
  artifactStore?: ArtifactToolStore;
  /** 本轮由用户显式触发启用的应用内工具（如资料检索）。 */
  extraTools?: readonly PermissionedRuntimeTool[];
  /** 回答完成前补齐缺失出处；返回要追加的后缀。 */
  finalizeAnswer?: (answer: string) => string;
}

type RunOutcome =
  | { status: 'complete' }
  | { status: 'stopped' }
  | { status: 'error'; errorCode: ChatErrorCode; errorMessage: string };

interface RunRecord {
  scope: ChatScope;
  scopeKey: string;
  runKey: string;
  controller: AbortController;
  promise: Promise<void>;
}

export class ChatRunManager {
  private readonly store: ChatStateStore;
  private readonly now: () => string;
  private readonly onWarning?: (warning: string) => void;
  private readonly runs = new Map<string, RunRecord>();
  private eventSink?: (event: ChatStreamEvent) => void;

  constructor(options: ChatRunManagerOptions) {
    this.store = options.store;
    this.now = options.now;
    this.onWarning = options.onWarning;
  }

  setEventSink(sink?: (event: ChatStreamEvent) => void): void {
    this.eventSink = sink;
  }

  hasActiveRun(scope: ChatScope, threadId: string): boolean {
    return this.runs.has(formatRunKey(scope, threadId));
  }

  startRun(input: StartChatRunInput): void {
    const scopeKey = formatScopeKey(input.scope);
    if (this.store.isDeleted(input.scope)) return;
    const runKey = formatRunKey(input.scope, input.threadId);
    const controller = new AbortController();
    const run: RunRecord = {
      scope: input.scope,
      scopeKey,
      runKey,
      controller,
      promise: Promise.resolve()
    };
    const promise = this.execute(run, input).finally(() => {
      if (this.runs.get(runKey) === run) {
        this.runs.delete(runKey);
      }
    });
    run.promise = promise;
    this.runs.set(runKey, run);
  }

  async stopThread(scope: ChatScope, threadId: string): Promise<void> {
    const run = this.runs.get(formatRunKey(scope, threadId));
    if (!run) return;
    run.controller.abort();
    await run.promise.catch(() => undefined);
  }

  /**
   * 修复无活动 run 的遗留 streaming 消息（例如历史状态或异常写入遗留），
   * 转为可重试的 stopped 终态并广播 message-updated。
   */
  async recoverOrphanStreaming(scope: ChatScope, threadId: string): Promise<void> {
    if (this.store.isDeleted(scope)) return;
    try {
      const result = await this.store.recoverStreaming(scope, {
        threadId,
        outcome: { status: 'stopped' },
        updatedAt: this.now()
      });
      this.emitRecoveredMessages(scope, threadId, result.recoveredMessages);
    } catch (error) {
      if (this.store.isDeleted(scope) || error instanceof ScopeDeletedError) return;
      this.warn(`对话线程孤儿流式消息修复失败：${describeError(error)}`);
    }
  }

  async abortScope(scope: ChatScope): Promise<void> {
    const scopeKey = formatScopeKey(scope);
    const matching = [...this.runs.values()].filter((run) => run.scopeKey === scopeKey);
    for (const run of matching) {
      run.controller.abort();
    }
    await Promise.all(matching.map((run) => run.promise.catch(() => undefined)));
  }

  async dispose(): Promise<void> {
    const all = [...this.runs.values()];
    for (const run of all) {
      run.controller.abort();
    }
    await Promise.all(all.map((run) => run.promise.catch(() => undefined)));
  }

  private async execute(run: RunRecord, input: StartChatRunInput): Promise<void> {
    const { scope, threadId, messageId, attempt, messages } = input;
    if (this.store.isDeleted(scope)) return;

    const started = await waitForRunStart(run.controller.signal);
    if (this.store.isDeleted(scope)) return;

    let outcome: RunOutcome;
    if (!started) {
      outcome = { status: 'stopped' };
    } else {
      outcome = await this.streamToOutcome(run, input);
    }

    if (this.store.isDeleted(scope)) return;
    await this.settle(run, { scope, threadId, messageId }, outcome);
  }

  private async streamToOutcome(run: RunRecord, input: StartChatRunInput): Promise<RunOutcome> {
    const { scope, threadId, messageId, attempt, messages } = input;
    let model: AgentRuntimeModelConfig | undefined;
    if (input.resolveModel) {
      try {
        model = await input.resolveModel(input.modelConfigId ?? null);
      } catch (error) {
        if (run.controller.signal.aborted) return { status: 'stopped' };
        if (error instanceof AgentRuntimeError) {
          return {
            status: 'error',
            errorCode: error.code,
            errorMessage: error.message || chatErrorMessage(error.code)
          };
        }
        return {
          status: 'error',
          errorCode: 'model-config',
          errorMessage: chatErrorMessage('model-config')
        };
      }
      if (run.controller.signal.aborted) return { status: 'stopped' };
      if (
        model !== undefined &&
        messagesContainImageAttachment(messages) &&
        !(model.capabilities ?? []).includes('vision')
      ) {
        return {
          status: 'error',
          errorCode: 'model-config',
          errorMessage: visionCapabilityMissingMessage(model.name)
        };
      }
    }

    const toolPermissions = input.toolPermissions ?? [];
    const builtinTools = createRuntimeTools({
      scope,
      permissions: toolPermissions,
      ...(input.artifactStore ? { artifactStore: input.artifactStore } : {}),
      ...(input.autoSkills ? { skills: input.autoSkills } : {}),
      ...(input.preset ? { preset: input.preset } : {})
    });
    const tools = [
      ...builtinTools,
      ...selectPermittedRuntimeTools(toolPermissions, input.extraTools ?? [])
    ];
    const appendDelta = async (delta: string): Promise<boolean> => {
      if (run.controller.signal.aborted || this.store.isDeleted(scope)) return false;
      const applied = await this.store.applyDelta(scope, threadId, messageId, delta);
      if (this.store.isDeleted(scope) || !applied || run.controller.signal.aborted) {
        return false;
      }
      this.emit(
        {
          type: 'message-delta',
          mode: scope.mode,
          workspaceId: scope.workspaceId,
          threadId,
          messageId,
          delta
        },
        scope
      );
      return true;
    };
    const onToolEvent = async (event: AgentRuntimeToolEvent): Promise<void> => {
      if (!event.displayMarkdown) return;
      await appendDelta(event.displayMarkdown);
    };

    try {
      let answer = '';
      for await (const delta of input.executor.stream({
        threadId,
        messages,
        attempt,
        signal: run.controller.signal,
        ...(input.systemPrompt !== undefined ? { systemPrompt: input.systemPrompt } : {}),
        ...(input.preset !== undefined ? { preset: input.preset } : {}),
        ...(input.invokedSkill !== undefined ? { invokedSkill: input.invokedSkill } : {}),
        ...(model !== undefined ? { model } : {}),
        scope,
        toolPermissions,
        tools,
        onToolEvent
      })) {
        if (run.controller.signal.aborted) break;
        if (typeof delta !== 'string' || delta.length === 0) continue;
        const applied = await appendDelta(delta);
        if (!applied) {
          if (run.controller.signal.aborted || this.store.isDeleted(scope)) {
            return { status: 'stopped' };
          }
          break;
        }
        answer += delta;
      }
      if (run.controller.signal.aborted) {
        return { status: 'stopped' };
      }
      const suffix = input.finalizeAnswer ? input.finalizeAnswer(answer) : '';
      if (suffix.length > 0) {
        const applied = await appendDelta(suffix);
        if (!applied && (run.controller.signal.aborted || this.store.isDeleted(scope))) {
          return { status: 'stopped' };
        }
      }
      return { status: 'complete' };
    } catch (error) {
      if (this.store.isDeleted(scope)) return { status: 'stopped' };
      if (run.controller.signal.aborted || isAbortError(error)) {
        return { status: 'stopped' };
      }
      if (error instanceof AgentRuntimeError) {
        return {
          status: 'error',
          errorCode: error.code,
          errorMessage: error.message || chatErrorMessage(error.code)
        };
      }
      return {
        status: 'error',
        errorCode: 'unknown',
        errorMessage: chatErrorMessage('unknown')
      };
    }
  }

  private async settle(
    run: RunRecord,
    input: { scope: ChatScope; threadId: string; messageId: string },
    outcome: RunOutcome
  ): Promise<void> {
    const { scope, threadId, messageId } = input;
    try {
      const state = await this.store.mutate(scope, (current) => {
        const next = cloneState(current);
        const thread = findThread(next, threadId);
        const message = thread.messages.find((item) => item.id === messageId);
        if (!message) throw new Error('消息不存在');
        message.status = outcome.status;
        if (outcome.status === 'error') {
          message.errorCode = outcome.errorCode;
          message.errorMessage = outcome.errorMessage;
        } else {
          delete message.errorCode;
          delete message.errorMessage;
        }
        thread.updatedAt = this.now();
        return next;
      });
      if (this.store.isDeleted(scope)) return;
      const thread = state.threads.find((item) => item.id === threadId);
      const message = thread?.messages.find((item) => item.id === messageId);
      if (message) {
        this.emit(
          {
            type: 'message-updated',
            mode: scope.mode,
            workspaceId: scope.workspaceId,
            threadId,
            message
          },
          scope
        );
      }
    } catch (error) {
      if (this.store.isDeleted(scope) || error instanceof ScopeDeletedError) return;
      this.warn(`对话线程终态保存失败：${describeError(error)}`);
      await this.recoverAfterFailedCommit(scope, threadId, messageId);
    }
  }

  private async recoverAfterFailedCommit(
    scope: ChatScope,
    threadId: string,
    messageId: string
  ): Promise<void> {
    try {
      if (this.store.isDeleted(scope)) return;
      const result = await this.store.recoverStreaming(scope, {
        threadId,
        messageId,
        outcome: {
          status: 'error',
          errorCode: 'unknown',
          errorMessage: TERMINAL_SAVE_ERROR_MESSAGE
        },
        updatedAt: this.now()
      });
      this.emitRecoveredMessages(scope, threadId, result.recoveredMessages);
    } catch (error) {
      if (this.store.isDeleted(scope) || error instanceof ScopeDeletedError) return;
      this.warn(`对话线程终态恢复失败：${describeError(error)}`);
    }
  }

  private emitRecoveredMessages(
    scope: ChatScope,
    threadId: string,
    messages: ChatMessage[]
  ): void {
    for (const message of messages) {
      this.emit(
        {
          type: 'message-updated',
          mode: scope.mode,
          workspaceId: scope.workspaceId,
          threadId,
          message: cloneMessage(message)
        },
        scope
      );
    }
  }

  private emit(event: ChatStreamEvent, scope: ChatScope): void {
    if (this.store.isDeleted(scope)) return;
    try {
      this.eventSink?.(event);
    } catch (error) {
      this.warn(`对话流事件订阅回调异常：${describeError(error)}`);
    }
  }

  private warn(message: string): void {
    this.onWarning?.(message);
  }
}

function waitForRunStart(signal: AbortSignal): Promise<boolean> {
  return new Promise((resolve) => {
    if (signal.aborted) {
      resolve(false);
      return;
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    const onAbort = (): void => {
      if (timer !== undefined) clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
      resolve(false);
    };
    signal.addEventListener('abort', onAbort, { once: true });
    timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve(true);
    }, 0);
    timer.unref?.();
  });
}
