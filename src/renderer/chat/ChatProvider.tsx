import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode
} from 'react';
import {
  AssistantRuntimeProvider,
  MessageNotSentError,
  useExternalStoreRuntime,
  type AppendMessage,
  type ExternalStoreAdapter,
  type MessageStatus,
  type ThreadMessageLike
} from '@assistant-ui/react';
import { type ChatAttachment, type ChatAttachmentInput } from '../../shared/attachments';
import type {
  ChatMessage,
  ChatReference,
  ChatScope,
  ChatSnapshot,
  ChatStreamEvent,
  ChatThread
} from '../../shared/chat';
import { selectedWorkspaceForMode, type ModelConfig, type Snapshot } from '../../shared/domain';
import { getUserFacingErrorMessage } from '../error-message';
import { usePendingAttachments, type PendingChatAttachment } from './usePendingAttachments';

export interface ChatActions {
  createThread(title?: string): Promise<ChatSnapshot>;
  renameThread(threadId: string, title: string): Promise<ChatSnapshot>;
  deleteThread(threadId: string): Promise<ChatSnapshot>;
  selectThread(threadId: string): Promise<ChatSnapshot>;
  selectModel(modelConfigId: string | null): Promise<ChatSnapshot>;
  selectPreset(presetId: string): Promise<ChatSnapshot>;
  sendMessage(
    content: string,
    references?: ChatReference[],
    skillId?: string | null,
    attachments?: ChatAttachmentInput[]
  ): Promise<ChatSnapshot>;
  stopMessage(): Promise<ChatSnapshot>;
  retryMessage(messageId: string): Promise<ChatSnapshot>;
  reload(): Promise<void>;
}

export interface ChatContextValue {
  scope: ChatScope | null;
  snapshot: ChatSnapshot | null;
  loading: boolean;
  error: string | null;
  actions: ChatActions;
  modelConfigs: ModelConfig[];
  defaultModelConfigId: string | null;
  sending: boolean;
  runtimeError: string | null;
  clearRuntimeError(): void;
  /** 本轮待发送的显式资料引用（仅元数据，不含正文）。 */
  pendingReferences: ChatReference[];
  /** entryId → 资料标题，仅用于引用标签展示。 */
  referenceLabels: Record<string, string>;
  addReference(reference: ChatReference, label?: string): void;
  removeReference(reference: ChatReference): void;
  /** 本轮待发送的附件（含二进制内容，不在快照中持久化；发送后由主进程落盘并写入消息元数据）。 */
  pendingAttachments: PendingChatAttachment[];
  /** 校验并追加附件；返回被拒绝的提示列表（不抛错）。 */
  addAttachmentFiles(files: readonly File[]): Promise<string[]>;
  removeAttachment(localId: string): void;
  manualSkillId: string | null;
  setManualSkillId(skillId: string | null): void;
}

export type { PendingChatAttachment } from './usePendingAttachments';

const ChatContext = createContext<ChatContextValue | null>(null);
const EMPTY_MESSAGES: ChatMessage[] = [];
const FALLBACK_ACTION_ERROR = '操作失败，请重试';

function scopeKeyOf(scope: ChatScope): string {
  return `${scope.mode}:${scope.workspaceId}`;
}

function mergeMessages(previous: ChatMessage[], next: ChatMessage[]): ChatMessage[] {
  const previousById = new Map(previous.map((message) => [message.id, message]));
  return next.map((message) => {
    const older = previousById.get(message.id);
    if (
      older &&
      message.status === 'streaming' &&
      older.status === 'streaming' &&
      older.content.length > message.content.length &&
      older.content.startsWith(message.content)
    ) {
      return older;
    }
    return message;
  });
}

function mergeSnapshot(previous: ChatSnapshot, next: ChatSnapshot): ChatSnapshot {
  const previousThreads = new Map(previous.threads.map((thread) => [thread.id, thread]));
  const threads = next.threads.map((thread) => {
    const older = previousThreads.get(thread.id);
    if (!older) return thread;
    return { ...thread, messages: mergeMessages(older.messages, thread.messages) };
  });
  return { ...next, threads };
}

function applyStreamEvent(previous: ChatSnapshot | null, event: ChatStreamEvent): ChatSnapshot | null {
  if (
    previous === null ||
    previous.mode !== event.mode ||
    previous.workspaceId !== event.workspaceId
  ) {
    return previous;
  }
  let changed = false;
  const threads: ChatThread[] = previous.threads.map((thread) => {
    if (thread.id !== event.threadId) return thread;
    if (event.type === 'message-delta') {
      const messages = thread.messages.map((message) => {
        if (message.id !== event.messageId || message.status !== 'streaming') return message;
        changed = true;
        return { ...message, content: message.content + event.delta };
      });
      return changed ? { ...thread, messages } : thread;
    }
    const messages = thread.messages.map((message) => {
      if (message.id !== event.message.id) return message;
      changed = true;
      return event.message;
    });
    return changed ? { ...thread, messages } : thread;
  });
  return changed ? { ...previous, threads } : previous;
}

function messageStatusOf(status: ChatMessage['status']): MessageStatus {
  switch (status) {
    case 'complete':
      return { type: 'complete', reason: 'stop' };
    case 'streaming':
      return { type: 'running' };
    case 'stopped':
      return { type: 'incomplete', reason: 'cancelled' };
    case 'error':
      return { type: 'incomplete', reason: 'error' };
  }
}

function parseMessageDate(value: string): Date | undefined {
  const timestamp = Date.parse(value);
  return Number.isNaN(timestamp) ? undefined : new Date(timestamp);
}

function convertChatMessage(message: ChatMessage): ThreadMessageLike {
  const createdAt = parseMessageDate(message.createdAt);
  const custom: Record<string, unknown> = { chatStatus: message.status };
  if (message.errorCode !== undefined) {
    custom.errorCode = message.errorCode;
  }
  if (message.errorMessage !== undefined) {
    custom.errorMessage = message.errorMessage;
  }
  if (message.attachments !== undefined && message.attachments.length > 0) {
    custom.attachments = message.attachments;
  }
  if (message.references !== undefined && message.references.length > 0) {
    custom.references = message.references;
  }
  if (message.role === 'assistant') {
    return {
      id: message.id,
      role: 'assistant',
      content: message.content,
      ...(createdAt === undefined ? {} : { createdAt }),
      status: messageStatusOf(message.status),
      metadata: { custom }
    };
  }
  return {
    id: message.id,
    role: 'user',
    content: message.content,
    ...(createdAt === undefined ? {} : { createdAt }),
    metadata: { custom }
  };
}

function appendMessageText(message: AppendMessage): string {
  const texts: string[] = [];
  for (const part of message.content) {
    if (part.type === 'text' && typeof part.text === 'string') {
      texts.push(part.text);
    }
  }
  return texts.join('');
}

export function ChatProvider({
  snapshot: workspaceSnapshot,
  children
}: {
  snapshot: Snapshot;
  children: ReactNode;
}): React.JSX.Element {
  const mode = workspaceSnapshot.settings.activeMode;
  const workspace = selectedWorkspaceForMode(workspaceSnapshot, mode);
  const workspaceId = workspace?.id ?? null;
  const scope = useMemo<ChatScope | null>(
    () => (mode === 'exam' && workspaceId !== null ? { mode, workspaceId } : null),
    [mode, workspaceId]
  );
  const currentScopeKey = scope === null ? null : scopeKeyOf(scope);
  const [chatSnapshot, setChatSnapshot] = useState<ChatSnapshot | null>(null);
  const [loading, setLoading] = useState<boolean>(scope !== null);
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [runtimeError, setRuntimeError] = useState<string | null>(null);
  const [pendingReferences, setPendingReferences] = useState<ChatReference[]>([]);
  const [referenceLabels, setReferenceLabels] = useState<Record<string, string>>({});
  const {
    pendingAttachments,
    getPendingAttachments,
    addAttachmentFiles,
    removeAttachment,
    releaseSentAttachments
  } = usePendingAttachments(currentScopeKey);
  const [manualSkillId, setManualSkillIdState] = useState<string | null>(null);
  const manualSkillIdRef = useRef<string | null>(null);
  const setManualSkillId = useCallback((skillId: string | null) => {
    manualSkillIdRef.current = skillId;
    setManualSkillIdState(skillId);
  }, []);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const clearRuntimeError = useCallback(() => setRuntimeError(null), []);
  const scopeRef = useRef<ChatScope | null>(scope);
  scopeRef.current = scope;
  const pendingReferencesRef = useRef<ChatReference[]>(pendingReferences);
  pendingReferencesRef.current = pendingReferences;

  const addReference = useCallback((reference: ChatReference, label?: string) => {
    if (label && label.trim().length > 0) {
      setReferenceLabels((previous) =>
        previous[reference.entryId] === label
          ? previous
          : { ...previous, [reference.entryId]: label.trim() }
      );
    }
    setPendingReferences((previous) => {
      const kind = reference.kind === 'library' ? undefined : reference.kind;
      const key = `${kind ?? ''}\u0000${reference.entryId}\u0000${reference.locator ?? ''}`;
      if (
        previous.length >= 10 ||
        previous.some(
          (item) =>
            `${item.kind ?? ''}\u0000${item.entryId}\u0000${item.locator ?? ''}` === key
        )
      ) {
        return previous;
      }
      const next: ChatReference = {
        ...(kind === undefined ? {} : { kind }),
        entryId: reference.entryId,
        ...(reference.locator === undefined ? {} : { locator: reference.locator })
      };
      return [...previous, next];
    });
  }, []);

  const removeReference = useCallback((reference: ChatReference) => {
    setPendingReferences((previous) =>
      previous.filter(
        (item) =>
          !(
            (item.kind ?? 'library') === (reference.kind ?? 'library') &&
            item.entryId === reference.entryId &&
            (item.locator ?? '') === (reference.locator ?? '')
          )
      )
    );
  }, []);

  useEffect(() => {
    setPendingReferences([]);
    setReferenceLabels({});
    setRuntimeError(null);
  }, [currentScopeKey]);

  useEffect(() => {
    if (scope === null) {
      setChatSnapshot(null);
      setLoading(false);
      setError(null);
      return;
    }
    let cancelled = false;
    setChatSnapshot(null);
    setLoading(true);
    setError(null);
    void (async () => {
      try {
        const next = await window.workbench.getChatSnapshot(scope);
        if (!cancelled) {
          setChatSnapshot(next);
        }
      } catch (loadError) {
        if (!cancelled) {
          setError(getUserFacingErrorMessage(loadError, '无法载入对话线程'));
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
    // scopeKey 由 mode/workspaceId 唯一决定，避免对象引用变化导致重复加载。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentScopeKey, loadAttempt]);

  useEffect(() => {
    return window.workbench.onChatStream((event) => {
      setChatSnapshot((previous) => applyStreamEvent(previous, event));
    });
  }, []);

  const applySnapshot = useCallback((next: ChatSnapshot): ChatSnapshot => {
    const active = scopeRef.current;
    if (active !== null && next.mode === active.mode && next.workspaceId === active.workspaceId) {
      setChatSnapshot((previous) => {
        if (previous === null) return next;
        if (previous.mode !== next.mode || previous.workspaceId !== next.workspaceId) return next;
        return mergeSnapshot(previous, next);
      });
    }
    return next;
  }, []);

  const run = useCallback(
    async (operation: (active: ChatScope) => Promise<ChatSnapshot>): Promise<ChatSnapshot> => {
      const active = scopeRef.current;
      if (active === null) {
        throw new Error('请先选择备考工作区');
      }
      const next = await operation(active);
      return applySnapshot(next);
    },
    [applySnapshot]
  );

  const actions = useMemo<ChatActions>(
    () => ({
      createThread: (title) =>
        run((active) =>
          window.workbench.createChatThread({
            ...active,
            ...(title === undefined ? {} : { title })
          })
        ),
      renameThread: (threadId, title) =>
        run((active) => window.workbench.renameChatThread({ ...active, threadId, title })),
      deleteThread: (threadId) =>
        run((active) => window.workbench.deleteChatThread({ ...active, threadId })),
      selectThread: (threadId) =>
        run((active) => window.workbench.selectChatThread({ ...active, threadId })),
      selectModel: (modelConfigId) =>
        run((active) =>
          window.workbench.selectChatModel({
            ...active,
            threadId: activeThreadId(scopeRef.current, chatSnapshot),
            modelConfigId
          })
        ),
      selectPreset: (presetId) =>
        run((active) =>
          window.workbench.selectChatPreset({
            ...active,
            threadId: activeThreadId(scopeRef.current, chatSnapshot),
            presetId
          })
        ),
      sendMessage: (content, references, skillId, attachments) =>
        run((active) =>
          window.workbench.sendChatMessage({
            ...active,
            threadId: activeThreadId(scopeRef.current, chatSnapshot),
            content,
            ...(references && references.length > 0 ? { references } : {}),
            ...(attachments && attachments.length > 0 ? { attachments } : {}),
            ...(skillId !== undefined && skillId !== null && skillId.length > 0
              ? { skillId }
              : {})
          })
        ),
      stopMessage: () =>
        run((active) =>
          window.workbench.stopChatMessage({
            ...active,
            threadId: activeThreadId(scopeRef.current, chatSnapshot)
          })
        ),
      retryMessage: (messageId) =>
        run((active) =>
          window.workbench.retryChatMessage({
            ...active,
            threadId: activeThreadId(scopeRef.current, chatSnapshot),
            messageId
          })
        ),
      reload: async () => {
        setLoadAttempt((attempt) => attempt + 1);
      }
    }),
    [applySnapshot, chatSnapshot, run]
  );

  const activeRuntimeThread = useMemo<ChatThread | null>(() => {
    if (chatSnapshot === null || chatSnapshot.activeThreadId === null) return null;
    return chatSnapshot.threads.find((thread) => thread.id === chatSnapshot.activeThreadId) ?? null;
  }, [chatSnapshot]);
  const runtimeMessages = activeRuntimeThread?.messages ?? EMPTY_MESSAGES;
  const runtimeRunning = runtimeMessages.some((message) => message.status === 'streaming');
  const actionsRef = useRef<ChatActions | null>(null);
  actionsRef.current = actions;

  const handleRuntimeNew = useCallback(async (message: AppendMessage): Promise<void> => {
    const content = appendMessageText(message).trim();
    const pending = getPendingAttachments();
    if (content.length === 0 && pending.length === 0) return;
    setRuntimeError(null);
    setSending(true);
    const references = pendingReferencesRef.current;
    const inputs: ChatAttachmentInput[] = pending.map((item) => ({
      name: item.name,
      mimeType: item.mimeType,
      bytes: item.bytes
    }));
    try {
      await actionsRef.current?.sendMessage(
        content,
        references,
        manualSkillIdRef.current,
        inputs
      );
      if (references.length > 0) {
        setPendingReferences((current) => (current === references ? [] : current));
      }
      if (pending.length > 0) {
        releaseSentAttachments(pending);
      }
      manualSkillIdRef.current = null;
      setManualSkillIdState(null);
    } catch (sendError) {
      const messageText = getUserFacingErrorMessage(sendError, FALLBACK_ACTION_ERROR);
      setRuntimeError(messageText);
      throw new MessageNotSentError(messageText);
    } finally {
      setSending(false);
    }
  }, [releaseSentAttachments, getPendingAttachments]);

  const handleRuntimeCancel = useCallback(async (): Promise<void> => {
    setRuntimeError(null);
    try {
      await actionsRef.current?.stopMessage();
    } catch (stopError) {
      setRuntimeError(getUserFacingErrorMessage(stopError, FALLBACK_ACTION_ERROR));
    }
  }, []);

  const runtimeAdapter = useMemo<ExternalStoreAdapter<ChatMessage>>(
    () => ({
      messages: runtimeMessages,
      convertMessage: convertChatMessage,
      isRunning: runtimeRunning,
      onNew: handleRuntimeNew,
      onCancel: handleRuntimeCancel
    }),
    [runtimeMessages, runtimeRunning, handleRuntimeNew, handleRuntimeCancel]
  );
  const runtime = useExternalStoreRuntime<ChatMessage>(runtimeAdapter);

  const modelConfigs = workspaceSnapshot.modelConfigs;
  const defaultModelConfigId = workspaceSnapshot.defaultModelConfigId;
  const value = useMemo<ChatContextValue>(
    () => ({
      scope,
      snapshot: chatSnapshot,
      loading,
      error,
      actions,
      modelConfigs,
      defaultModelConfigId,
      sending,
      runtimeError,
      clearRuntimeError,
      pendingReferences,
      referenceLabels,
      addReference,
      removeReference,
      pendingAttachments,
      addAttachmentFiles,
      removeAttachment,
      manualSkillId,
      setManualSkillId
    }),
    [
      scope,
      chatSnapshot,
      loading,
      error,
      actions,
      modelConfigs,
      defaultModelConfigId,
      sending,
      runtimeError,
      clearRuntimeError,
      pendingReferences,
      referenceLabels,
      addReference,
      removeReference,
      pendingAttachments,
      addAttachmentFiles,
      removeAttachment,
      manualSkillId,
      setManualSkillId
    ]
  );

  return (
    <ChatContext.Provider value={value}>
      <AssistantRuntimeProvider runtime={runtime}>{children}</AssistantRuntimeProvider>
    </ChatContext.Provider>
  );
}

function activeThreadId(scope: ChatScope | null, snapshot: ChatSnapshot | null): string {
  if (scope === null) throw new Error('请先选择备考工作区');
  if (snapshot === null || snapshot.mode !== scope.mode || snapshot.workspaceId !== scope.workspaceId) {
    throw new Error('对话线程尚未载入');
  }
  if (snapshot.activeThreadId === null) throw new Error('请先新建或选择对话线程');
  return snapshot.activeThreadId;
}

export function useChat(): ChatContextValue {
  const value = useContext(ChatContext);
  if (value === null) {
    throw new Error('useChat 必须在 ChatProvider 内使用');
  }
  return value;
}
