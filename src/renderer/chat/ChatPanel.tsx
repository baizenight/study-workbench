import { useEffect, useRef, useState, type ChangeEvent, type FormEvent, type KeyboardEvent } from 'react';
import { chatErrorMessage, type ChatMessage } from '../../shared/chat';
import { getUserFacingErrorMessage } from '../error-message';
import { Icon } from '../components/Icon';
import { InlineNameForm } from '../components/InlineNameForm';
import { MarkdownErrorBoundary, SafeMarkdown } from '../markdown';
import { useChat } from './ChatProvider';

const FALLBACK_ACTION_ERROR = '操作失败，请重试';
const FALLBACK_MESSAGE_ERROR = '生成回答时出现未知错误，请重试';

function messageErrorText(message: ChatMessage): string {
  if (message.errorMessage !== undefined && message.errorMessage.trim().length > 0) {
    return message.errorMessage;
  }
  if (message.errorCode !== undefined) {
    return chatErrorMessage(message.errorCode);
  }
  return FALLBACK_MESSAGE_ERROR;
}

interface ChatMessageItemProps {
  message: ChatMessage;
  isLatest: boolean;
  retrying: boolean;
  onRetry: (messageId: string) => void;
}

function ChatMessageItem({
  message,
  isLatest,
  retrying,
  onRetry
}: ChatMessageItemProps): React.JSX.Element {
  const isUser = message.role === 'user';
  const canRetry =
    isLatest && !isUser && (message.status === 'stopped' || message.status === 'error');

  return (
    <article
      className={`chat-message chat-message-${message.role}`}
      aria-label={isUser ? '用户消息' : '助手消息'}
    >
      <span className="chat-message-role" aria-hidden="true">
        {isUser ? '你' : '助手'}
      </span>
      {message.content.length > 0 ? (
        <div className="chat-message-content chat-markdown">
          <MarkdownErrorBoundary>
            <SafeMarkdown markdown={message.content} />
          </MarkdownErrorBoundary>
        </div>
      ) : null}
      {message.status === 'streaming' ? (
        <span role="status" className="chat-message-status">
          正在生成…
        </span>
      ) : null}
      {message.status === 'stopped' ? (
        <span className="chat-message-status chat-message-stopped">已停止生成</span>
      ) : null}
      {message.status === 'error' ? (
        <p className="chat-message-error" role="alert">
          {messageErrorText(message)}
        </p>
      ) : null}
      {canRetry ? (
        <button
          type="button"
          className="button button-ghost button-small chat-retry-button"
          onClick={() => onRetry(message.id)}
          disabled={retrying}
        >
          重试
        </button>
      ) : null}
    </article>
  );
}

export function ChatPanel(): React.JSX.Element {
  const { snapshot, loading, error, actions, modelConfigs } = useChat();
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [savingModel, setSavingModel] = useState(false);
  const [retryingMessageId, setRetryingMessageId] = useState<string | null>(null);
  const [renamingThreadId, setRenamingThreadId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const messagesRef = useRef<HTMLDivElement | null>(null);

  const activeThread = snapshot?.threads.find((thread) => thread.id === snapshot.activeThreadId) ?? null;
  const activeThreadId = activeThread?.id ?? null;
  const messages = activeThread?.messages ?? [];
  const isStreaming = messages.some((message) => message.status === 'streaming');
  const hasModelConfigs = modelConfigs.length > 0;
  const selectedModelValue =
    activeThread?.modelConfigId !== undefined &&
    modelConfigs.some((config) => config.id === activeThread.modelConfigId)
      ? activeThread.modelConfigId
      : '';

  useEffect(() => {
    setRenamingThreadId(null);
    setActionError(null);
  }, [activeThreadId]);

  useEffect(() => {
    const container = messagesRef.current;
    if (container !== null) {
      container.scrollTop = container.scrollHeight;
    }
  }, [messages]);

  const handleSend = async (): Promise<void> => {
    const content = draft.trim();
    if (content.length === 0 || sending || isStreaming) return;
    setActionError(null);
    setSending(true);
    try {
      await actions.sendMessage(content);
      setDraft('');
    } catch (sendError) {
      setActionError(getUserFacingErrorMessage(sendError, FALLBACK_ACTION_ERROR));
    } finally {
      setSending(false);
    }
  };

  const handleSubmit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    void handleSend();
  };

  const handleInputKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>): void => {
    if (event.key !== 'Enter' || event.shiftKey) return;
    if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
    event.preventDefault();
    void handleSend();
  };

  const handleStop = async (): Promise<void> => {
    setActionError(null);
    setStopping(true);
    try {
      await actions.stopMessage();
    } catch (stopError) {
      setActionError(getUserFacingErrorMessage(stopError, FALLBACK_ACTION_ERROR));
    } finally {
      setStopping(false);
    }
  };

  const handleRetry = async (messageId: string): Promise<void> => {
    if (retryingMessageId !== null) return;
    setActionError(null);
    setRetryingMessageId(messageId);
    try {
      await actions.retryMessage(messageId);
    } catch (retryError) {
      setActionError(getUserFacingErrorMessage(retryError, FALLBACK_ACTION_ERROR));
    } finally {
      setRetryingMessageId(null);
    }
  };

  const handleDeleteThread = async (threadId: string): Promise<void> => {
    setActionError(null);
    try {
      await actions.deleteThread(threadId);
      setRenamingThreadId((current) => (current === threadId ? null : current));
    } catch (deleteError) {
      setActionError(getUserFacingErrorMessage(deleteError, FALLBACK_ACTION_ERROR));
    }
  };

  const handleModelChange = async (event: ChangeEvent<HTMLSelectElement>): Promise<void> => {
    if (savingModel) return;
    const value = event.target.value;
    const nextModelConfigId = value === '' ? null : value;
    if (nextModelConfigId === (activeThread?.modelConfigId ?? null)) return;
    setActionError(null);
    setSavingModel(true);
    try {
      await actions.selectModel(nextModelConfigId);
    } catch (modelError) {
      setActionError(getUserFacingErrorMessage(modelError, FALLBACK_ACTION_ERROR));
    } finally {
      setSavingModel(false);
    }
  };

  if (loading) {
    return (
      <div className="chat-panel chat-panel-state">
        <p className="chat-state-text" role="status">
          正在载入对话…
        </p>
      </div>
    );
  }

  if (error !== null) {
    return (
      <div className="chat-panel chat-panel-state">
        <p className="chat-state-error" role="alert">
          {getUserFacingErrorMessage(error, '无法载入对话线程')}
        </p>
        <button
          type="button"
          className="button button-ghost"
          onClick={() => {
            void actions.reload();
          }}
        >
          重新载入
        </button>
      </div>
    );
  }

  const textareaDisabled = sending || isStreaming;
  const sendDisabled = textareaDisabled || draft.trim().length === 0;
  const modelSelectDisabled =
    !hasModelConfigs || activeThread === null || textareaDisabled || savingModel;

  return (
    <div className="chat-panel">
      {activeThread !== null ? (
        <header className="chat-thread-header">
          <div className="chat-thread-header-row">
            <h2 className="chat-thread-title">{activeThread.title}</h2>
            <div className="chat-thread-actions">
              <button
                type="button"
                className="icon-button"
                aria-label={`重命名对话线程 ${activeThread.title}`}
                title="重命名线程"
                onClick={() =>
                  setRenamingThreadId((current) =>
                    current === activeThread.id ? null : activeThread.id
                  )
                }
              >
                <Icon name="pencil" size={15} />
              </button>
              <button
                type="button"
                className="icon-button icon-button-danger"
                aria-label={`删除对话线程 ${activeThread.title}`}
                title="删除线程"
                onClick={() => {
                  void handleDeleteThread(activeThread.id);
                }}
              >
                <Icon name="trash" size={15} />
              </button>
            </div>
          </div>
          {renamingThreadId === activeThread.id ? (
            <div className="chat-rename-form">
              <InlineNameForm
                row
                selectOnFocus
                inputLabel="重命名对话线程"
                submitLabel="保存"
                initialValue={activeThread.title}
                onSubmit={async (title) => {
                  await actions.renameThread(activeThread.id, title);
                  setRenamingThreadId(null);
                  setActionError(null);
                }}
                onCancel={() => setRenamingThreadId(null)}
              />
            </div>
          ) : null}
        </header>
      ) : null}

      {activeThread !== null ? (
        <div
          ref={messagesRef}
          className="chat-messages"
          role="log"
          aria-label="对话消息"
          aria-live="polite"
        >
          {messages.length === 0 ? (
            <p className="chat-messages-empty">还没有消息，在下方输入你的学习问题开始对话。</p>
          ) : null}
          {messages.map((message) => (
            <ChatMessageItem
              key={message.id}
              message={message}
              isLatest={message.id === messages.at(-1)?.id}
              retrying={retryingMessageId === message.id}
              onRetry={(messageId) => {
                void handleRetry(messageId);
              }}
            />
          ))}
        </div>
      ) : (
        <div className="chat-empty">
          <span className="chat-empty-icon" aria-hidden="true">
            <Icon name="message-plus" size={24} />
          </span>
          <h2 className="chat-empty-title">开始新的备考对话</h2>
          <p className="chat-empty-description">
            点击左侧「新建对话」创建对话线程，或选择已有线程继续。
          </p>
        </div>
      )}

      <form
        className="chat-composer"
        aria-label="发送消息"
        onSubmit={handleSubmit}
      >
        <div className="chat-composer-toolbar" role="group" aria-label="输入工具">
          <div className="chat-composer-tools">
            <button
              type="button"
              className="chat-tool-button chat-attach-button"
              aria-label="添加附件（即将上线）"
              title="添加附件（即将上线）"
              disabled
            >
              <Icon name="plus" size={15} />
            </button>
            <button
              type="button"
              className="chat-tool-button"
              aria-label="预设选择（即将上线）"
              title="预设选择（即将上线）"
              disabled
            >
              <span className="chat-tool-label">预设（占位）</span>
              <Icon name="chevron-down" size={12} />
            </button>
            <select
              className="chat-model-select"
              aria-label="模型选择"
              title="选择模型"
              value={selectedModelValue}
              onChange={(event) => {
                void handleModelChange(event);
              }}
              disabled={modelSelectDisabled}
            >
              {hasModelConfigs ? (
                <>
                  <option value="">默认模型</option>
                  {modelConfigs.map((config) => (
                    <option key={config.id} value={config.id}>
                      {config.name}
                    </option>
                  ))}
                </>
              ) : (
                <option value="">未配置模型</option>
              )}
            </select>
          </div>
          {hasModelConfigs ? (
            <span className="chat-composer-placeholder-hint">附件与预设将在后续版本接入。</span>
          ) : (
            <p className="chat-model-guidance" role="note">
              尚未配置模型，请先在「个人 → 模型设置」中配置模型。
            </p>
          )}
        </div>
        <div className="chat-composer-row">
          <textarea
            className="chat-input"
            aria-label="输入消息"
            placeholder="输入你的学习问题…"
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={handleInputKeyDown}
            rows={2}
            disabled={textareaDisabled}
          />
          <div className="chat-composer-actions">
            {isStreaming ? (
              <button
                type="button"
                className="button button-ghost chat-stop-button"
                onClick={() => {
                  void handleStop();
                }}
                disabled={stopping}
              >
                停止生成
              </button>
            ) : null}
            <button
              type="submit"
              className="button button-primary chat-send-button"
              disabled={sendDisabled}
            >
              发送
            </button>
          </div>
        </div>
        {actionError !== null ? (
          <p className="form-error chat-action-error" role="alert">
            {actionError}
          </p>
        ) : null}
      </form>
    </div>
  );
}
