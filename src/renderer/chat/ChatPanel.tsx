import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ChangeEvent,
  type ClipboardEvent,
  type DragEvent
} from 'react';
import type { ChatAttachment } from '../../shared/attachments';
import {
  ComposerPrimitive,
  MessagePrimitive,
  ThreadPrimitive,
  useAuiState,
  type EmptyMessagePartProps,
  type MessageStatus,
  type TextMessagePartProps
} from '@assistant-ui/react';
import {
  chatErrorMessage,
  type ChatErrorCode,
  type ChatMessageStatus,
  type ChatReference
} from '../../shared/chat';
import { DEFAULT_PRESET_ID } from '../../shared/presets';
import { getUserFacingErrorMessage } from '../error-message';
import { ArtifactPanel } from '../artifacts/ArtifactPanel';
import { Icon } from '../components/Icon';
import { InlineNameForm } from '../components/InlineNameForm';
import { MarkdownErrorBoundary, SafeMarkdown } from '../markdown';
import type { DrawingKind } from '../../shared/drawings';
import { usePresets } from '../presets/PresetProvider';
import { useSkills } from '../skills/SkillProvider';
import { useChat } from './ChatProvider';
import { LibraryReferenceSelector, PendingReferenceChips } from './LibraryReferenceSelector';
import {
  AttachmentAddButton,
  MessageAttachmentAndReferenceChips,
  PendingAttachmentChips,
  collectDroppedAttachmentFiles,
  collectPastedFiles
} from './ComposerAttachments';

const FALLBACK_ACTION_ERROR = '操作失败，请重试';
const FALLBACK_MESSAGE_ERROR = '生成回答时出现未知错误，请重试';

const DRAWING_ARTIFACT_TITLES: Readonly<Record<DrawingKind, string>> = {
  mermaid: 'Mermaid 图',
  svg: 'SVG 图',
  function: '函数图像',
  geometry: '几何图形'
};

interface ChatMessageCustomMetadata {
  chatStatus?: ChatMessageStatus;
  errorCode?: ChatErrorCode;
  errorMessage?: string;
  attachments?: ChatAttachment[];
  references?: ChatReference[];
}

interface ChatMessageActions {
  retryingMessageId: string | null;
  onRetry(messageId: string): void;
}

const ChatMessageActionsContext = createContext<ChatMessageActions | null>(null);

function useChatMessageActions(): ChatMessageActions {
  const value = useContext(ChatMessageActionsContext);
  if (value === null) {
    throw new Error('对话消息组件必须在 ChatPanel 内使用');
  }
  return value;
}

function messageErrorText(metadata: ChatMessageCustomMetadata): string {
  if (metadata.errorMessage !== undefined && metadata.errorMessage.trim().length > 0) {
    return metadata.errorMessage;
  }
  if (metadata.errorCode !== undefined) {
    return chatErrorMessage(metadata.errorCode);
  }
  return FALLBACK_MESSAGE_ERROR;
}

function resolveChatStatus(
  metadata: ChatMessageCustomMetadata,
  status: MessageStatus | undefined
): ChatMessageStatus {
  if (metadata.chatStatus !== undefined) {
    return metadata.chatStatus;
  }
  if (status?.type === 'running') {
    return 'streaming';
  }
  if (status?.type === 'incomplete') {
    return status.reason === 'error' ? 'error' : 'stopped';
  }
  return 'complete';
}

function ChatMessageMarkdownPart({ text }: TextMessagePartProps): React.JSX.Element {
  const { scope } = useChat();
  const handleSaveDrawing = useCallback(
    async (kind: DrawingKind, source: string): Promise<void> => {
      if (scope === null) throw new Error('请先选择工作区');
      await window.workbench.saveArtifact({
        mode: scope.mode,
        workspaceId: scope.workspaceId,
        title: DRAWING_ARTIFACT_TITLES[kind],
        kind,
        content: source
      });
    },
    [scope]
  );
  return (
    <div className="chat-message-content chat-markdown">
      <MarkdownErrorBoundary>
        <SafeMarkdown markdown={text} drawings onSaveDrawing={handleSaveDrawing} />
      </MarkdownErrorBoundary>
    </div>
  );
}

function ChatMessageEmptyPart(_props: EmptyMessagePartProps): null {
  return null;
}

const CHAT_MESSAGE_PART_COMPONENTS = {
  Text: ChatMessageMarkdownPart,
  Empty: ChatMessageEmptyPart
};

function ChatMessageItem(): React.JSX.Element {
  const role = useAuiState((s) => s.message.role);
  const messageId = useAuiState((s) => s.message.id);
  const isLast = useAuiState((s) => s.message.isLast);
  const status = useAuiState((s) => s.message.status);
  const customMetadata = useAuiState(
    (s) => s.message.metadata.custom as ChatMessageCustomMetadata
  );
  const { retryingMessageId, onRetry } = useChatMessageActions();

  const isUser = role === 'user';
  const chatStatus = resolveChatStatus(customMetadata, status);
  const canRetry = isLast && !isUser && (chatStatus === 'stopped' || chatStatus === 'error');

  return (
    <MessagePrimitive.Root
      render={
        <article
          className={`chat-message chat-message-${isUser ? 'user' : 'assistant'}`}
          aria-label={isUser ? '用户消息' : '助手消息'}
        />
      }
    >
      <span className="chat-message-role" aria-hidden="true">
        {isUser ? '你' : '助手'}
      </span>
      <MessagePrimitive.Parts components={CHAT_MESSAGE_PART_COMPONENTS} />
      {isUser ? (
        <MessageAttachmentAndReferenceChips
          attachments={customMetadata.attachments}
          references={customMetadata.references}
        />
      ) : null}
      {chatStatus === 'streaming' ? (
        <span role="status" className="chat-message-status">
          正在生成…
        </span>
      ) : null}
      {chatStatus === 'stopped' ? (
        <span className="chat-message-status chat-message-stopped">已停止生成</span>
      ) : null}
      {chatStatus === 'error' ? (
        <p className="chat-message-error" role="alert">
          {messageErrorText(customMetadata)}
        </p>
      ) : null}
      {canRetry ? (
        <button
          type="button"
          className="button button-ghost button-small chat-retry-button"
          onClick={() => onRetry(messageId)}
          disabled={retryingMessageId === messageId}
        >
          重试
        </button>
      ) : null}
    </MessagePrimitive.Root>
  );
}

const CHAT_MESSAGE_COMPONENTS = {
  Message: ChatMessageItem
};

export function ChatPanel(): React.JSX.Element {
  const {
    scope,
    snapshot,
    loading,
    error,
    actions,
    modelConfigs,
    sending,
    runtimeError,
    clearRuntimeError,
    addAttachmentFiles,
    manualSkillId,
    setManualSkillId
  } = useChat();
  const [artifactPanelOpen, setArtifactPanelOpen] = useState(false);
  const [attachmentError, setAttachmentError] = useState<string | null>(null);
  const [dragActive, setDragActive] = useState(false);
  const { presets } = usePresets();
  const { skills } = useSkills();
  const manualSkills = useMemo(
    () => skills.filter((skill) => skill.enabled),
    [skills]
  );
  const [stopping, setStopping] = useState(false);
  const [savingModel, setSavingModel] = useState(false);
  const [savingPreset, setSavingPreset] = useState(false);
  const [retryingMessageId, setRetryingMessageId] = useState<string | null>(null);
  const [renamingThreadId, setRenamingThreadId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const activeThread = snapshot?.threads.find((thread) => thread.id === snapshot.activeThreadId) ?? null;
  const activeThreadId = activeThread?.id ?? null;
  const messages = activeThread?.messages ?? [];
  const isStreaming = messages.some((message) => message.status === 'streaming');
  const textareaDisabled = sending || isStreaming;
  const attachmentsDisabled = textareaDisabled || activeThread === null;
  const hasModelConfigs = modelConfigs.length > 0;
  const selectedModelValue =
    activeThread?.modelConfigId !== undefined &&
    modelConfigs.some((config) => config.id === activeThread.modelConfigId)
      ? activeThread.modelConfigId
      : '';
  const requestedPresetId = activeThread?.presetId ?? DEFAULT_PRESET_ID;
  const selectedPresetValue = presets.some((preset) => preset.id === requestedPresetId)
    ? requestedPresetId
    : presets.some((preset) => preset.id === DEFAULT_PRESET_ID)
      ? DEFAULT_PRESET_ID
      : (presets[0]?.id ?? DEFAULT_PRESET_ID);
  const displayedActionError = attachmentError ?? actionError ?? runtimeError;

  useEffect(() => {
    setRenamingThreadId(null);
    setActionError(null);
    setAttachmentError(null);
    setDragActive(false);
    setManualSkillId(null);
    clearRuntimeError();
  }, [activeThreadId, clearRuntimeError, setManualSkillId]);

  const handleAttachmentFiles = useCallback(
    async (files: File[]): Promise<void> => {
      if (attachmentsDisabled) return;
      if (files.length === 0) return;
      setAttachmentError(null);
      const errors = await addAttachmentFiles(files);
      if (errors.length > 0) {
        setAttachmentError(errors.join('；'));
      }
    },
    [addAttachmentFiles, attachmentsDisabled]
  );

  const handleComposerPaste = useCallback(
    (event: ClipboardEvent<HTMLTextAreaElement>): void => {
      if (attachmentsDisabled) return;
      const files = collectPastedFiles(event.clipboardData);
      if (files.length === 0) return;
      event.preventDefault();
      void handleAttachmentFiles(files);
    },
    [attachmentsDisabled, handleAttachmentFiles]
  );

  const handleComposerDrop = useCallback(
    (event: DragEvent<HTMLFormElement>): void => {
      if (attachmentsDisabled) return;
      const files = collectDroppedAttachmentFiles(event.dataTransfer);
      setDragActive(false);
      if (files.length === 0) return;
      event.preventDefault();
      event.stopPropagation();
      void handleAttachmentFiles(files);
    },
    [attachmentsDisabled, handleAttachmentFiles]
  );

  useEffect(() => {
    if (!isStreaming || runtimeError !== null) {
      setStopping(false);
    }
  }, [isStreaming, runtimeError]);

  const clearActionErrors = (): void => {
    setActionError(null);
    clearRuntimeError();
  };

  const handleRetry = useCallback(
    async (messageId: string): Promise<void> => {
      if (retryingMessageId !== null) return;
      setActionError(null);
      clearRuntimeError();
      setRetryingMessageId(messageId);
      try {
        await actions.retryMessage(messageId);
      } catch (retryError) {
        setActionError(getUserFacingErrorMessage(retryError, FALLBACK_ACTION_ERROR));
      } finally {
        setRetryingMessageId(null);
      }
    },
    [actions, clearRuntimeError, retryingMessageId]
  );

  const messageActions = useMemo<ChatMessageActions>(
    () => ({
      retryingMessageId,
      onRetry: (messageId) => {
        void handleRetry(messageId);
      }
    }),
    [handleRetry, retryingMessageId]
  );

  const handleDeleteThread = async (threadId: string): Promise<void> => {
    clearActionErrors();
    try {
      await actions.deleteThread(threadId);
      setRenamingThreadId((current) => (current === threadId ? null : current));
    } catch (deleteError) {
      setActionError(getUserFacingErrorMessage(deleteError, FALLBACK_ACTION_ERROR));
    }
  };

  const handlePresetChange = async (event: ChangeEvent<HTMLSelectElement>): Promise<void> => {
    if (savingPreset) return;
    const nextPresetId = event.target.value;
    if (nextPresetId === (activeThread?.presetId ?? DEFAULT_PRESET_ID)) return;
    clearActionErrors();
    setSavingPreset(true);
    try {
      await actions.selectPreset(nextPresetId);
    } catch (presetError) {
      setActionError(getUserFacingErrorMessage(presetError, FALLBACK_ACTION_ERROR));
    } finally {
      setSavingPreset(false);
    }
  };

  const handleModelChange = async (event: ChangeEvent<HTMLSelectElement>): Promise<void> => {
    if (savingModel) return;
    const value = event.target.value;
    const nextModelConfigId = value === '' ? null : value;
    if (nextModelConfigId === (activeThread?.modelConfigId ?? null)) return;
    clearActionErrors();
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

  const modelSelectDisabled =
    !hasModelConfigs || activeThread === null || textareaDisabled || savingModel;
  const presetSelectDisabled =
    activeThread === null || textareaDisabled || savingPreset || presets.length === 0;
  const skillSelectDisabled =
    activeThread === null || textareaDisabled || manualSkills.length === 0;

  return (
    <ChatMessageActionsContext.Provider value={messageActions}>
      <ThreadPrimitive.Root className="chat-panel">
        {activeThread !== null ? (
          <header className="chat-thread-header">
            <div className="chat-thread-header-row">
              <h2 className="chat-thread-title">{activeThread.title}</h2>
              <div className="chat-thread-actions">
                <button
                  type="button"
                  className="button button-ghost button-small chat-artifacts-button"
                  aria-label="查看产物文件"
                  title="查看产物文件"
                  onClick={() => setArtifactPanelOpen(true)}
                >
                  产物文件
                </button>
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
                    clearActionErrors();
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
          <ThreadPrimitive.Viewport
            className="chat-messages"
            role="log"
            aria-label="对话消息"
            aria-live="polite"
          >
            <ThreadPrimitive.Messages components={CHAT_MESSAGE_COMPONENTS} />
            <ThreadPrimitive.Empty>
              <p className="chat-messages-empty">
                还没有消息，在下方输入你的学习问题开始对话。
              </p>
            </ThreadPrimitive.Empty>
          </ThreadPrimitive.Viewport>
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

        <ComposerPrimitive.Root
          className={`chat-composer${dragActive ? ' is-dragging' : ''}`}
          aria-label="发送消息"
          onDragOver={(event) => {
            if (attachmentsDisabled) return;
            event.preventDefault();
            setDragActive(true);
          }}
          onDragLeave={(event) => {
            if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
            setDragActive(false);
          }}
          onDrop={handleComposerDrop}
        >
          <div className="chat-composer-toolbar" role="group" aria-label="输入工具">
            <div className="chat-composer-tools">
              <AttachmentAddButton
                disabled={attachmentsDisabled}
                onFiles={(files) => {
                  void handleAttachmentFiles(files);
                }}
              />
              <select
                className="chat-model-select"
                aria-label="预设选择"
                title="选择预设"
                value={selectedPresetValue}
                onChange={(event) => {
                  void handlePresetChange(event);
                }}
                disabled={presetSelectDisabled}
              >
                {presets.length > 0 ? (
                  presets.map((preset) => (
                    <option key={preset.id} value={preset.id}>
                      {preset.name}
                    </option>
                  ))
                ) : (
                  <option value={DEFAULT_PRESET_ID}>暂无可用预设</option>
                )}
              </select>
              <select
                className="chat-model-select"
                aria-label="技巧选择"
                title="选择本次调用的技巧"
                value={manualSkillId ?? ''}
                onChange={(event) => {
                  const value = event.target.value;
                  setManualSkillId(value === '' ? null : value);
                }}
                disabled={skillSelectDisabled}
              >
                <option value="">
                  {manualSkills.length > 0 ? '不使用技巧' : '暂无可用技巧'}
                </option>
                {manualSkills.map((skill) => (
                  <option key={skill.id} value={skill.id}>
                    {skill.name}
                  </option>
                ))}
              </select>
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
              <LibraryReferenceSelector disabled={attachmentsDisabled} />
            </div>
            {hasModelConfigs ? (
              <span className="chat-composer-placeholder-hint">
                可拖入图片、TXT、MD、PDF、PPTX 或粘贴截图。点击“引用资料”选择资料、段落或学习档案。
              </span>
            ) : (
              <p className="chat-model-guidance" role="note">
                尚未配置模型，请先在「个人 → 模型设置」中配置模型。
              </p>
            )}
          </div>
          <PendingReferenceChips />
          <PendingAttachmentChips />
          <div className="chat-composer-row">
            <ComposerPrimitive.Input
              className="chat-input"
              aria-label="输入消息"
              placeholder={
                hasModelConfigs
                  ? '输入你的学习问题，或直接粘贴截图 / 拖拽文件…'
                  : '输入你的学习问题…'
              }
              rows={2}
              minRows={2}
              submitMode="enter"
              cancelOnEscape={false}
              disabled={textareaDisabled}
              onPaste={handleComposerPaste}
            />
            <div className="chat-composer-actions">
              {isStreaming ? (
                <ComposerPrimitive.Cancel
                  className="button button-ghost chat-stop-button"
                  disabled={stopping}
                  onClick={() => setStopping(true)}
                >
                  停止生成
                </ComposerPrimitive.Cancel>
              ) : null}
              <ComposerPrimitive.Send className="button button-primary chat-send-button">
                发送
              </ComposerPrimitive.Send>
            </div>
          </div>
          {displayedActionError !== null ? (
            <p className="form-error chat-action-error" role="alert">
              {displayedActionError}
            </p>
          ) : null}
        </ComposerPrimitive.Root>
      </ThreadPrimitive.Root>
      {scope !== null ? (
        <ArtifactPanel
          scope={scope}
          open={artifactPanelOpen}
          onClose={() => setArtifactPanelOpen(false)}
        />
      ) : null}
    </ChatMessageActionsContext.Provider>
  );
}
