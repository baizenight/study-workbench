import { randomUUID } from 'node:crypto';
import type {
  ChatMessage,
  ChatReference,
  ChatScope,
  ChatSnapshot,
  ChatStreamEvent,
  ChatThread
} from '../../shared/chat';
import { DEFAULT_THREAD_TITLE } from '../../shared/chat';
import type { ChatAttachment } from '../../shared/attachments';
import { isMode, type Mode } from '../../shared/domain';
import {
  DEFAULT_PRESET_ID,
  toolPermissionsFromPreset,
  type Preset,
  type ToolPermissions
} from '../../shared/presets';
import type { Skill } from '../../shared/skills';
import type { AgentRuntimeMessage, ChatModelResolver } from './agent-runtime';
import type { ArtifactToolStore } from './builtin-tools';
import type { ChatAttachmentStore } from './attachment-store';
import {
  buildRuntimeMessages,
  cloneMessage,
  cloneState,
  cloneThread,
  collectMessageAttachments,
  findThread,
  formatScopeKey,
  normalizeAttachmentInputs,
  normalizeChatReferences,
  normalizeContent,
  normalizeCreateTitle,
  normalizeRenameTitle,
  parseScope,
  parseThreadRequest,
  requireMessageId,
  requireModelConfigId,
  requirePresetSelectionId,
  requireRecord,
  resolveRetryTarget,
  toChatSnapshot
} from './chat-domain';
import { ChatRunManager } from './chat-run-manager';
import { ChatStateStore } from './chat-state-store';
import {
  buildAttachmentMaterial,
  buildDossierMaterial,
  detectExtraReferenceFocus,
  type FocusedMaterial
} from './material-references';
import { buildPresetPromptSections } from './preset-prompt';
import {
  createRetrievalTurn,
  detectReferenceTrigger,
  isMethodConsultationOnly,
  type ChatLibraryResolver,
  type RetrievalTurn
} from './reference-retrieval';
import { describeError } from './error-utils';
import {
  libraryListFailedError,
  ReferenceRetrievalError,
  referenceNotFoundError
} from './reference-errors';
import {
  buildManualSkillPromptSections,
  MANUAL_SKILL_SELECTION_ERROR,
  parseManualSkillId,
  selectRuntimeAutoSkills
} from './skill-prompt';
import {
  isLibrarySearchEnabled,
  LIBRARY_SEARCH_TOOL_PERMISSION
} from './tool-permissions';
import type { ModeChatRuntime, ModeRuntimeRegistry } from './mode-runtime';
import {
  createSystemPromptAssembler,
  type SystemPromptAssembler,
  type SystemPromptContext,
  type SystemPromptExtensionPoint
} from './system-prompt';
import type { ThreadRepository } from './thread-repository';

export type ChatPresetResolver = (
  presetId: string
) => Promise<Preset | null> | Preset | null;

interface PreparedChatTurn {
  toolPermissions: ToolPermissions;
  systemPrompt: string;
  presetModelConfigId: string | null;
  autoSkills: Skill[];
  invokedSkill: Skill | null;
  retrieval: RetrievalTurn | null;
}

/** 读取技巧库全部技巧；ChatService 只把已启用技巧按触发方式送入运行时请求。 */
export type ChatSkillResolver = () => Promise<Skill[]> | Skill[];

export interface ChatServiceOptions {
  repository: ThreadRepository;
  /** 显式注入共享状态存储（组合/测试用）；省略时按 repository 新建。 */
  store?: ChatStateStore;
  /** 模式能力注册表；对话执行器、基础提示词与预设均按模式从这里解析。 */
  modes: ModeRuntimeRegistry<Mode>;
  resolveWorkspace: (mode: Mode, workspaceId: string) => Promise<boolean> | boolean;
  /** 主进程模型解析器（读取模型配置与凭据）；省略时真实运行时会报配置缺失。 */
  resolveModel?: ChatModelResolver;
  /** 模型选择校验（可选）；默认只校验 ID 格式，由解析器处理失效配置。 */
  hasModelConfig?: (configId: string) => Promise<boolean> | boolean;
  /**
   * 预设解析器（读取预设库）；系统提示词、输出约束、默认模型与工具权限统一来自同一次解析。
   * 未提供或解析不到预设时工具权限全部关闭（fail-closed）。
   */
  resolvePreset?: ChatPresetResolver;
  /** 技巧解析器（读取技巧库）；提供后自动触发技巧作为工具、手动技巧按请求注入。 */
  resolveSkills?: ChatSkillResolver;
  /** 系统提示词拼装器覆盖（测试用）；省略时按当前模式的基础提示词、模式扩展点与线程预设拼装。 */
  systemPromptAssembler?: SystemPromptAssembler;
  /** 当前工作区资料库解析器（文件名/标题触发判断与按需检索）；省略时资料检索工具不可用。 */
  resolveLibrary?: ChatLibraryResolver;
  /** 当前工作区附件存储（落盘/读取/失败清理）；省略时无法发送或重放附件。 */
  attachmentStore?: ChatAttachmentStore;
  /** 读取当前工作区《学习档案.md》正文；仅在用户显式引用学习档案时调用。 */
  resolveDossier?: (scope: ChatScope) => Promise<string>;
  /** 工作区产物文件写入端口；提供时 save_artifact 工具可用（仍受 artifact-write 权限控制）。 */
  artifactStore?: ArtifactToolStore;
  makeId?: () => string;
  now?: () => string;
  onStreamEvent?: (event: ChatStreamEvent) => void;
  onWarning?: (warning: string) => void;
}

const ACTIVE_RUN_ERROR = '当前对话正在生成回答，请先停止';

export class ChatService {
  private readonly resolveWorkspace: ChatServiceOptions['resolveWorkspace'];
  private readonly resolveModel?: ChatModelResolver;
  private readonly hasModelConfig?: ChatServiceOptions['hasModelConfig'];
  private readonly modes: ModeRuntimeRegistry<Mode>;
  private readonly resolvePreset?: ChatPresetResolver;
  private readonly resolveSkills?: ChatSkillResolver;
  private readonly systemPromptAssembler?: SystemPromptAssembler;
  private readonly resolveLibrary?: ChatLibraryResolver;
  private readonly attachmentStore?: ChatAttachmentStore;
  private readonly resolveDossier?: ChatServiceOptions['resolveDossier'];
  private readonly artifactStore?: ArtifactToolStore;
  private readonly makeId: () => string;
  private readonly now: () => string;
  private readonly onWarning?: (warning: string) => void;
  private readonly store: ChatStateStore;
  private readonly runs: ChatRunManager;
  private readonly scopeOps = new Map<string, Promise<void>>();
  private disposed = false;
  private disposePromise: Promise<void> | null = null;

  constructor(options: ChatServiceOptions) {
    this.resolveWorkspace = options.resolveWorkspace;
    this.resolveModel = options.resolveModel;
    this.hasModelConfig = options.hasModelConfig;
    this.modes = options.modes;
    this.resolvePreset = options.resolvePreset;
    this.resolveSkills = options.resolveSkills;
    this.systemPromptAssembler = options.systemPromptAssembler;
    this.resolveLibrary = options.resolveLibrary;
    this.attachmentStore = options.attachmentStore;
    this.resolveDossier = options.resolveDossier;
    this.artifactStore = options.artifactStore;
    this.makeId = options.makeId ?? randomUUID;
    this.now = options.now ?? (() => new Date().toISOString());
    this.onWarning = options.onWarning;
    this.store =
      options.store ??
      new ChatStateStore({
        repository: options.repository,
        ...(options.onWarning ? { onWarning: options.onWarning } : {})
      });
    this.runs = new ChatRunManager({
      store: this.store,
      now: this.now,
      ...(options.onWarning ? { onWarning: options.onWarning } : {})
    });
    this.runs.setEventSink(options.onStreamEvent);
  }

  setEventSink(sink: ((event: ChatStreamEvent) => void) | undefined): void {
    this.runs.setEventSink(sink);
  }

  async getSnapshot(input: unknown): Promise<ChatSnapshot> {
    const scope = await this.resolveScope(parseScope(input));
    const state = await this.store.get(scope);
    return toChatSnapshot(scope, state);
  }

  async createThread(input: unknown): Promise<ChatSnapshot> {
    return this.createThreadRecord(input);
  }

  /** 主页进入预设时使用：新建对话线程并在创建时即绑定指定预设（原子写入，避免短暂落回默认预设）。 */
  async createThreadWithPreset(input: unknown, presetId: string): Promise<ChatSnapshot> {
    const normalizedPresetId = requirePresetSelectionId(presetId);
    if (this.resolvePreset) {
      const preset = await this.resolvePreset(normalizedPresetId);
      if (!preset) throw new Error('预设不存在');
    }
    return this.createThreadRecord(input, normalizedPresetId);
  }

  private async createThreadRecord(input: unknown, presetId?: string): Promise<ChatSnapshot> {
    const record = requireRecord(input);
    const title = normalizeCreateTitle(record.title);
    const scope = await this.resolveScope(parseScope(record));
    return this.withScopeOp(scope, async () => {
      const now = this.now();
      const thread: ChatThread = {
        id: this.makeId(),
        title,
        createdAt: now,
        updatedAt: now,
        messages: [],
        ...(presetId ? { presetId } : {})
      };
      const state = await this.store.mutate(scope, (current) => ({
        threads: [...current.threads, cloneThread(thread)],
        activeThreadId: thread.id
      }));
      return toChatSnapshot(scope, state);
    });
  }

  async renameThread(input: unknown): Promise<ChatSnapshot> {
    const record = requireRecord(input);
    const { scope: rawScope, threadId } = parseThreadRequest(record);
    const title = normalizeRenameTitle(record.title);
    const scope = await this.resolveScope(rawScope);
    return this.withScopeOp(scope, async () => {
      const now = this.now();
      const state = await this.store.mutate(scope, (current) => {
        const thread = findThread(current, threadId);
        const nextThread = { ...cloneThread(thread), title, updatedAt: now };
        return {
          threads: current.threads.map((item) => (item.id === threadId ? nextThread : item)),
          activeThreadId: current.activeThreadId
        };
      });
      return toChatSnapshot(scope, state);
    });
  }

  async selectThread(input: unknown): Promise<ChatSnapshot> {
    const { scope: rawScope, threadId } = parseThreadRequest(requireRecord(input));
    const scope = await this.resolveScope(rawScope);
    return this.withScopeOp(scope, async () => {
      const state = await this.store.mutate(scope, (current) => {
        findThread(current, threadId);
        return {
          threads: current.threads.map((thread) => cloneThread(thread)),
          activeThreadId: threadId
        };
      });
      return toChatSnapshot(scope, state);
    });
  }

  async deleteThread(input: unknown): Promise<ChatSnapshot> {
    const { scope: rawScope, threadId } = parseThreadRequest(requireRecord(input));
    const scope = await this.resolveScope(rawScope);
    return this.withScopeOp(scope, async () => {
      const current = await this.store.get(scope);
      findThread(current, threadId);
      await this.runs.stopThread(scope, threadId);
      const state = await this.store.mutate(scope, (latest) => {
        const threads = latest.threads
          .filter((thread) => thread.id !== threadId)
          .map((thread) => cloneThread(thread));
        const activeThreadId =
          latest.activeThreadId === threadId
            ? (threads.at(-1)?.id ?? null)
            : latest.activeThreadId;
        return { threads, activeThreadId };
      });
      return toChatSnapshot(scope, state);
    });
  }

  async selectModel(input: unknown): Promise<ChatSnapshot> {
    const record = requireRecord(input);
    const { scope: rawScope, threadId } = parseThreadRequest(record);
    const scope = await this.resolveScope(rawScope);
    const modelConfigId = requireModelConfigId(record.modelConfigId);
    if (modelConfigId !== null && this.hasModelConfig) {
      const exists = await this.hasModelConfig(modelConfigId);
      if (!exists) throw new Error('模型配置不存在');
    }
    return this.withScopeOp(scope, async () => {
      this.assertNoActiveRun(scope, threadId);
      const now = this.now();
      const state = await this.store.mutate(scope, (current) => {
        const thread = findThread(current, threadId);
        const nextThread = cloneThread(thread);
        if (modelConfigId === null) {
          delete nextThread.modelConfigId;
        } else {
          nextThread.modelConfigId = modelConfigId;
        }
        nextThread.updatedAt = now;
        return {
          threads: current.threads.map((item) => (item.id === threadId ? nextThread : item)),
          activeThreadId: current.activeThreadId
        };
      });
      return toChatSnapshot(scope, state);
    });
  }

  async selectPreset(input: unknown): Promise<ChatSnapshot> {
    const record = requireRecord(input);
    const { scope: rawScope, threadId } = parseThreadRequest(record);
    const presetId = requirePresetSelectionId(record.presetId);
    if (this.resolvePreset) {
      const preset = await this.resolvePreset(presetId);
      if (!preset) throw new Error('预设不存在');
    }
    const scope = await this.resolveScope(rawScope);
    return this.withScopeOp(scope, async () => {
      this.assertNoActiveRun(scope, threadId);
      const now = this.now();
      const state = await this.store.mutate(scope, (current) => {
        const thread = findThread(current, threadId);
        const nextThread = cloneThread(thread);
        nextThread.presetId = presetId;
        nextThread.updatedAt = now;
        return {
          threads: current.threads.map((item) => (item.id === threadId ? nextThread : item)),
          activeThreadId: current.activeThreadId
        };
      });
      return toChatSnapshot(scope, state);
    });
  }

  async sendMessage(input: unknown): Promise<ChatSnapshot> {
    const record = requireRecord(input);
    const { scope: rawScope, threadId } = parseThreadRequest(record);
    const attachmentInputs = normalizeAttachmentInputs(record.attachments);
    const content = normalizeContent(record.content, {
      allowEmpty: attachmentInputs.length > 0
    });
    const references = normalizeChatReferences(record.references);
    const manualSkillId = parseManualSkillId(record.skillId);
    const scope = await this.resolveScope(rawScope);
    return this.withScopeOp(scope, async () => {
      this.assertNoActiveRun(scope, threadId);
      const modeChat = this.modes.requireChat(scope.mode);
      const currentThreadState = await this.store.get(scope);
      const threadBefore = findThread(currentThreadState, threadId);
      const preset = await this.resolvePresetForThread(threadBefore);
      const { autoSkills, invokedSkill } = await this.resolveRequestSkills(preset, manualSkillId);
      let savedAttachments: ChatAttachment[] = [];
      if (attachmentInputs.length > 0) {
        if (!this.attachmentStore) throw new Error('附件功能不可用');
        try {
          savedAttachments = await this.attachmentStore.save(scope, attachmentInputs);
        } catch (error) {
          throw error instanceof Error ? error : new Error('保存附件失败');
        }
      }
      let savedCleaned = false;
      try {
        let prepared: PreparedChatTurn;
        try {
          prepared = await this.prepareTurn({
            scope,
            modeChat,
            threadId,
            preset,
            content,
            references,
            attachments: savedAttachments,
            autoSkills,
            invokedSkill
          });
        } catch (error) {
          await this.removeAttachmentsQuietly(scope, savedAttachments);
          throw error;
        }
        const now = this.now();
        const userMessage: ChatMessage = {
          id: this.makeId(),
          role: 'user',
          content,
          status: 'complete',
          createdAt: now,
          ...(references.length > 0 ? { references } : {}),
          ...(savedAttachments.length > 0 ? { attachments: savedAttachments } : {})
        };
        const assistantMessage: ChatMessage = {
          id: this.makeId(),
          role: 'assistant',
          content: '',
          status: 'streaming',
          createdAt: now,
          attempt: 1,
          replyToMessageId: userMessage.id
        };
        let bytesByAttachmentId: Map<string, Uint8Array>;
        try {
          bytesByAttachmentId = await this.loadAttachmentBytes(scope, [
            ...collectMessageAttachments(threadBefore.messages),
            ...savedAttachments
          ]);
        } catch (error) {
          await this.removeAttachmentsQuietly(scope, savedAttachments);
          savedCleaned = true;
          throw error;
        }
        let runtimeMessages: AgentRuntimeMessage[] = [];
        let modelConfigId: string | null = null;
        const state = await this.store.mutate(scope, (current) => {
          this.assertNoActiveRun(scope, threadId);
          const thread = findThread(current, threadId);
          modelConfigId = thread.modelConfigId ?? prepared.presetModelConfigId;
          runtimeMessages = buildRuntimeMessages(
            [...thread.messages, userMessage],
            bytesByAttachmentId
          );
          const nextMessages = [
            ...thread.messages.map((message) => cloneMessage(message)),
            cloneMessage(userMessage),
            cloneMessage(assistantMessage)
          ];
          const nextThread = {
            ...cloneThread(thread),
            messages: nextMessages,
            updatedAt: now
          };
          return {
            threads: current.threads.map((item) => (item.id === threadId ? nextThread : item)),
            activeThreadId: current.activeThreadId ?? threadId
          };
        });
        this.startRunForTurn({
          scope,
          threadId,
          messageId: assistantMessage.id,
          attempt: 1,
          messages: runtimeMessages,
          executor: modeChat.executor,
          modelConfigId,
          preset,
          prepared
        });
        return toChatSnapshot(scope, state);
      } catch (error) {
        if (savedAttachments.length > 0 && !savedCleaned) {
          // prepareTurn 或消息落盘前失败时清理已保存的附件，避免孤儿文件。
          const persisted = await this.hasUserMessageWithAttachments(scope, threadId, savedAttachments);
          if (!persisted) await this.removeAttachmentsQuietly(scope, savedAttachments);
        }
        throw error;
      }
    });
  }

  async retryMessage(input: unknown): Promise<ChatSnapshot> {
    const record = requireRecord(input);
    const { scope: rawScope, threadId } = parseThreadRequest(record);
    const targetMessageId = requireMessageId(record.messageId);
    const scope = await this.resolveScope(rawScope);
    return this.withScopeOp(scope, async () => {
      this.assertNoActiveRun(scope, threadId);
      const modeChat = this.modes.requireChat(scope.mode);
      const currentThreadState = await this.store.get(scope);
      const threadBefore = findThread(currentThreadState, threadId);
      const preset = await this.resolvePresetForThread(threadBefore);
      const retryPreview = resolveRetryTarget(threadBefore, targetMessageId);
      const retryReferences = normalizeChatReferences(retryPreview.userMessage.references);
      const retryAttachments = retryPreview.userMessage.attachments ?? [];
      const { autoSkills, invokedSkill } = await this.resolveRequestSkills(preset, null);
      const prepared = await this.prepareTurn({
        scope,
        modeChat,
        threadId,
        preset,
        content: retryPreview.userMessage.content,
        references: retryReferences,
        attachments: retryAttachments,
        autoSkills,
        invokedSkill
      });
      const retryBytes = await this.loadAttachmentBytes(
        scope,
        collectMessageAttachments(retryPreview.contextMessages)
      );
      const now = this.now();
      const newMessageId = this.makeId();
      let attempt = 1;
      let runtimeMessages: AgentRuntimeMessage[] = [];
      let modelConfigId: string | null = null;
      const state = await this.store.mutate(scope, (current) => {
        this.assertNoActiveRun(scope, threadId);
        const thread = findThread(current, threadId);
        const resolved = resolveRetryTarget(thread, targetMessageId);
        modelConfigId = thread.modelConfigId ?? prepared.presetModelConfigId;
        attempt = (resolved.target.attempt ?? 1) + 1;
        runtimeMessages = buildRuntimeMessages(resolved.contextMessages, retryBytes);
        const assistantMessage: ChatMessage = {
          id: newMessageId,
          role: 'assistant',
          content: '',
          status: 'streaming',
          createdAt: now,
          attempt,
          replyToMessageId: resolved.userMessage.id
        };
        const nextThread = {
          ...cloneThread(thread),
          messages: [...thread.messages.map((message) => cloneMessage(message)), assistantMessage],
          updatedAt: now
        };
        return {
          threads: current.threads.map((item) => (item.id === threadId ? nextThread : item)),
          activeThreadId: current.activeThreadId ?? threadId
        };
      });
      this.startRunForTurn({
        scope,
        threadId,
        messageId: newMessageId,
        attempt,
        messages: runtimeMessages,
        executor: modeChat.executor,
        modelConfigId,
        preset,
        prepared
      });
      return toChatSnapshot(scope, state);
    });
  }

  async stopMessage(input: unknown): Promise<ChatSnapshot> {
    const { scope: rawScope, threadId } = parseThreadRequest(requireRecord(input));
    const scope = await this.resolveScope(rawScope);
    return this.withScopeOp(scope, async () => {
      const current = await this.store.get(scope);
      findThread(current, threadId);
      if (this.runs.hasActiveRun(scope, threadId)) {
        await this.runs.stopThread(scope, threadId);
      }
      await this.runs.recoverOrphanStreaming(scope, threadId);
      const state = await this.store.get(scope);
      return toChatSnapshot(scope, state);
    });
  }

  async discardWorkspaceScope(mode: Mode, workspaceId: string): Promise<void> {
    if (!isMode(mode) || typeof workspaceId !== 'string' || workspaceId.length === 0) return;
    const scope: ChatScope = { mode, workspaceId };
    const scopeKey = formatScopeKey(scope);
    this.store.markScopeDeleted(scope);
    await this.runs.abortScope(scope);
    const pending = this.scopeOps.get(scopeKey);
    if (pending) {
      await pending.catch(() => undefined);
    }
    await this.store.waitForIdle(scope);
    this.scopeOps.delete(scopeKey);
  }

  dispose(): Promise<void> {
    this.disposed = true;
    this.disposePromise ??= (async () => {
      await this.runs.dispose();
      // 排空已进入串行作用域队列的线程读写（如重命名/删除/选择）；disposed 后不再接受新操作，
      // 完成后再关闭 ChatStateStore，确保 dispose 返回后不会再有 threads.json 回写。
      await Promise.allSettled([...this.scopeOps.values()]);
      this.scopeOps.clear();
      await this.store.drain();
    })();
    return this.disposePromise;
  }

  private assertNoActiveRun(scope: ChatScope, threadId: string): void {
    if (this.runs.hasActiveRun(scope, threadId)) {
      throw new Error(ACTIVE_RUN_ERROR);
    }
  }

  private async resolvePresetForThread(thread: ChatThread): Promise<Preset | null> {
    // 无解析器时返回 null，工具权限全部关闭（fail-closed）；缺失预设回退默认预设。
    if (!this.resolvePreset) return null;
    const requestedId = thread.presetId ?? DEFAULT_PRESET_ID;
    let preset = await this.resolvePreset(requestedId);
    if (!preset && requestedId !== DEFAULT_PRESET_ID) {
      preset = await this.resolvePreset(DEFAULT_PRESET_ID);
    }
    return preset ?? null;
  }

  private async prepareTurn(input: {
    scope: ChatScope;
    modeChat: ModeChatRuntime;
    threadId: string;
    preset: Preset | null;
    content: string;
    references: readonly ChatReference[];
    attachments: readonly ChatAttachment[];
    autoSkills: Skill[];
    invokedSkill: Skill | null;
  }): Promise<PreparedChatTurn> {
    const baseSystemPrompt = await this.assembleSystemPrompt(input.modeChat, {
      threadId: input.threadId,
      ...(input.preset ? { preset: input.preset } : {}),
      ...(input.invokedSkill ? { invokedSkill: input.invokedSkill } : {})
    });
    const retrieval = await this.prepareRetrieval(
      input.scope,
      input.content,
      input.references,
      input.attachments,
      input.preset
    );
    return {
      toolPermissions: input.preset ? toolPermissionsFromPreset(input.preset) : [],
      systemPrompt: retrieval
        ? `${baseSystemPrompt}\n\n${retrieval.systemPromptSuffix}`
        : baseSystemPrompt,
      presetModelConfigId: input.preset?.defaultModelConfigId ?? null,
      autoSkills: input.autoSkills,
      invokedSkill: input.invokedSkill,
      retrieval
    };
  }

  private startRunForTurn(input: {
    scope: ChatScope;
    threadId: string;
    messageId: string;
    attempt: number;
    messages: AgentRuntimeMessage[];
    executor: ModeChatRuntime['executor'];
    modelConfigId: string | null;
    preset: Preset | null;
    prepared: PreparedChatTurn;
  }): void {
    const { prepared, preset } = input;
    const retrieval = prepared.retrieval;
    this.runs.startRun({
      scope: input.scope,
      threadId: input.threadId,
      messageId: input.messageId,
      attempt: input.attempt,
      messages: input.messages,
      executor: input.executor,
      modelConfigId: input.modelConfigId,
      systemPrompt: prepared.systemPrompt,
      autoSkills: prepared.autoSkills,
      invokedSkill: prepared.invokedSkill,
      ...(preset ? { preset } : {}),
      toolPermissions: prepared.toolPermissions,
      ...(this.artifactStore ? { artifactStore: this.artifactStore } : {}),
      ...(retrieval
        ? {
            extraTools: retrieval.tools.map((tool) => ({
              tool,
              permission: LIBRARY_SEARCH_TOOL_PERMISSION
            })),
            finalizeAnswer: retrieval.finalizeAnswer
          }
        : {}),
      ...(this.resolveModel ? { resolveModel: this.resolveModel } : {})
    });
  }

  private async prepareRetrieval(
    scope: ChatScope,
    content: string,
    references: readonly ChatReference[],
    attachments: readonly ChatAttachment[],
    preset: Preset | null
  ): Promise<RetrievalTurn | null> {
    if (!isLibrarySearchEnabled(preset)) return null;
    const libraryReferences = references.filter(
      (reference) => reference.kind === undefined || reference.kind === 'library'
    );
    if (!this.resolveLibrary && libraryReferences.length > 0) throw referenceNotFoundError();
    if (references.length === 0 && isMethodConsultationOnly(content)) return null;

    let libraryEntries: Awaited<ReturnType<ChatLibraryResolver['listEntries']>> = [];
    if (this.resolveLibrary) {
      try {
        libraryEntries = await this.resolveLibrary.listEntries(scope);
      } catch (error) {
        throw libraryListFailedError(error);
      }
    }
    const libraryTrigger = detectReferenceTrigger(content, libraryReferences, libraryEntries);
    const extra = detectExtraReferenceFocus(content, references, attachments);
    const triggered = libraryTrigger.triggered || extra.attachmentFocus.length > 0 || extra.dossierFocus !== null;
    if (!triggered) return null;

    const now = this.now();
    const synthetic: FocusedMaterial[] = [];
    if (extra.dossierFocus) {
      let markdown: string;
      try {
        if (!this.resolveDossier) throw new Error('学习档案读取端口不可用');
        markdown = await this.resolveDossier(scope);
      } catch (error) {
        throw new ReferenceRetrievalError(
          'library-read-failed',
          `读取学习档案失败：${describeError(error)}`
        );
      }
      synthetic.push(buildDossierMaterial(markdown, now));
    }
    if (extra.attachmentFocus.length > 0) {
      const byId = new Map(attachments.map((attachment) => [attachment.id, attachment]));
      for (const focus of extra.attachmentFocus) {
        const attachment = byId.get(focus.entryId);
        if (!attachment) throw referenceNotFoundError();
        let text: string | null = null;
        if (attachment.kind === 'text') {
          if (!this.attachmentStore) throw new ReferenceRetrievalError('library-read-failed', '读取附件失败：附件功能不可用');
          const bytes = await this.attachmentStore.read(scope, attachment);
          text = new TextDecoder('utf-8').decode(bytes);
        }
        synthetic.push(buildAttachmentMaterial(attachment, text, now));
      }
    }

    const entries = [...libraryEntries, ...synthetic.map((item) => item.entry)];
    const trigger = {
      ...libraryTrigger,
      triggered: true,
      focused: [
        ...libraryTrigger.focused,
        ...extra.attachmentFocus,
        ...(extra.dossierFocus ? [extra.dossierFocus] : [])
      ]
    };
    const syntheticMarkdown = new Map(synthetic.map((item) => [item.entry.id, item.markdown]));
    const allowedEntryIds = [
      ...(libraryTrigger.allowAllEntries ? libraryEntries.map((entry) => entry.id) : []),
      ...trigger.focused.map((focus) => focus.entryId)
    ];
    return createRetrievalTurn({
      entries,
      trigger,
      allowedEntryIds,
      readDigest: async (entryId) => {
        const material = syntheticMarkdown.get(entryId);
        if (material !== undefined) return material;
        if (!this.resolveLibrary) throw referenceNotFoundError();
        return this.resolveLibrary.readDigest(scope, entryId);
      }
    });
  }

  private async removeAttachmentsQuietly(
    scope: ChatScope,
    attachments: readonly ChatAttachment[]
  ): Promise<void> {
    if (attachments.length === 0 || !this.attachmentStore) return;
    try {
      await this.attachmentStore.remove(scope, attachments);
    } catch (error) {
      this.onWarning?.(`清理附件失败：${describeError(error)}`);
    }
  }

  private async loadAttachmentBytes(
    scope: ChatScope,
    attachments: readonly ChatAttachment[]
  ): Promise<Map<string, Uint8Array>> {
    const bytes = new Map<string, Uint8Array>();
    if (attachments.length === 0) return bytes;
    if (!this.attachmentStore) throw new Error('附件功能不可用');
    for (const attachment of attachments) {
      if (bytes.has(attachment.id)) continue;
      bytes.set(attachment.id, await this.attachmentStore.read(scope, attachment));
    }
    return bytes;
  }

  private async hasUserMessageWithAttachments(
    scope: ChatScope,
    threadId: string,
    attachments: readonly ChatAttachment[]
  ): Promise<boolean> {
    if (attachments.length === 0) return false;
    try {
      const state = await this.store.get(scope);
      const thread = state.threads.find((item) => item.id === threadId);
      if (!thread) return false;
      const ids = new Set(attachments.map((attachment) => attachment.id));
      return thread.messages.some(
        (message) =>
          message.role === 'user' &&
          (message.attachments ?? []).some((attachment) => ids.has(attachment.id))
      );
    } catch {
      return false;
    }
  }

  private async resolveScope(rawScope: ChatScope): Promise<ChatScope> {
    this.modes.requireChat(rawScope.mode);
    if (this.store.isDeleted(rawScope)) {
      throw new Error('工作区不存在');
    }
    const exists = await this.resolveWorkspace(rawScope.mode, rawScope.workspaceId);
    if (!exists || this.store.isDeleted(rawScope)) {
      throw new Error('工作区不存在');
    }
    return rawScope;
  }

  private assembleSystemPrompt(
    modeChat: ModeChatRuntime,
    context: SystemPromptContext
  ): Promise<string> {
    if (this.systemPromptAssembler) {
      return this.systemPromptAssembler(context);
    }

    const presetExtensions: SystemPromptExtensionPoint[] = [];
    if (modeChat.presets) presetExtensions.push(modeChat.presets);
    if (this.resolvePreset) {
      presetExtensions.push({
        collect: (promptContext) =>
          promptContext.preset ? buildPresetPromptSections(promptContext.preset) : []
      });
    }
    const presets: SystemPromptExtensionPoint | undefined =
      presetExtensions.length === 0
        ? undefined
        : {
            collect: async (promptContext) => {
              const sections = [];
              for (const extension of presetExtensions) {
                sections.push(...(await extension.collect(promptContext)));
              }
              return sections;
            }
          };

    const skills: SystemPromptExtensionPoint | undefined =
      modeChat.skills || this.resolveSkills
        ? {
            collect: async (promptContext) => {
              const sections = [];
              if (modeChat.skills) {
                sections.push(...(await modeChat.skills.collect(promptContext)));
              }
              if (this.resolveSkills && promptContext.invokedSkill) {
                sections.push(...buildManualSkillPromptSections(promptContext.invokedSkill));
              }
              return sections;
            }
          }
        : undefined;

    const assembler = createSystemPromptAssembler({
      basePrompt: modeChat.basePrompt,
      ...(presets ? { presets } : {}),
      ...(skills ? { skills } : {})
    });
    return assembler(context);
  }

  private async resolveRequestSkills(
    preset: Preset | null,
    manualSkillId: string | null
  ): Promise<{ autoSkills: Skill[]; invokedSkill: Skill | null }> {
    if (!this.resolveSkills) {
      if (manualSkillId !== null) throw new Error(MANUAL_SKILL_SELECTION_ERROR);
      return { autoSkills: [], invokedSkill: null };
    }
    const skills = await this.resolveSkills();
    const invokedSkill =
      manualSkillId === null
        ? null
        : (skills.find(
            (skill) => skill.id === manualSkillId && skill.enabled
          ) ?? null);
    if (manualSkillId !== null && invokedSkill === null) {
      throw new Error(MANUAL_SKILL_SELECTION_ERROR);
    }
    return {
      autoSkills: selectRuntimeAutoSkills(skills, preset),
      invokedSkill
    };
  }

  private async withScopeOp<T>(scope: ChatScope, task: () => Promise<T>): Promise<T> {
    if (this.disposed) {
      throw new Error('对话服务已关闭');
    }
    const key = formatScopeKey(scope);
    const previous = this.scopeOps.get(key) ?? Promise.resolve();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const tail = previous.then(() => gate);
    this.scopeOps.set(key, tail);
    await previous;
    try {
      return await task();
    } finally {
      release();
      if (this.scopeOps.get(key) === tail) {
        this.scopeOps.delete(key);
      }
    }
  }
}
