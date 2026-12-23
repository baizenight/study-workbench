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
import type {
  ChatMessage,
  ChatScope,
  ChatSnapshot,
  ChatStreamEvent,
  ChatThread
} from '../../shared/chat';
import { selectedWorkspaceForMode, type Snapshot } from '../../shared/domain';
import { getUserFacingErrorMessage } from '../error-message';

export interface ChatActions {
  createThread(title?: string): Promise<ChatSnapshot>;
  renameThread(threadId: string, title: string): Promise<ChatSnapshot>;
  deleteThread(threadId: string): Promise<ChatSnapshot>;
  selectThread(threadId: string): Promise<ChatSnapshot>;
  sendMessage(content: string): Promise<ChatSnapshot>;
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
}

const ChatContext = createContext<ChatContextValue | null>(null);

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
  const [loadAttempt, setLoadAttempt] = useState(0);
  const scopeRef = useRef<ChatScope | null>(scope);
  scopeRef.current = scope;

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
      sendMessage: (content) =>
        run((active) =>
          window.workbench.sendChatMessage({
            ...active,
            threadId: activeThreadId(scopeRef.current, chatSnapshot),
            content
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

  const value = useMemo<ChatContextValue>(
    () => ({ scope, snapshot: chatSnapshot, loading, error, actions }),
    [scope, chatSnapshot, loading, error, actions]
  );

  return <ChatContext.Provider value={value}>{children}</ChatContext.Provider>;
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
