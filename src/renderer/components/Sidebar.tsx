import { useCallback, useEffect, useState, type ChangeEvent } from 'react';
import {
  MODE_LABELS,
  MODES,
  THEME_LABELS,
  isMode,
  selectedWorkspaceForMode,
  workspacesInMode,
  type Snapshot,
  type Workspace
} from '../../shared/domain';
import type { ChatThread } from '../../shared/chat';
import { summarizeTodoDay } from '../../shared/todo';
import type { WorkbenchActions } from '../actions';
import { useChat } from '../chat/ChatProvider';
import { getUserFacingErrorMessage } from '../error-message';
import { ROUTES, isMoreRoute, navigate } from '../router';
import { useTodos } from '../todo/TodoProvider';
import { useUnsavedGuard } from '../unsaved-guard';
import { BrandMark } from './BrandMark';
import { DeleteWorkspaceDialog } from './DeleteWorkspaceDialog';
import { Icon, type IconName } from './Icon';
import { InlineNameForm } from './InlineNameForm';

interface SidebarProps {
  snapshot: Snapshot;
  route: string;
  actions: WorkbenchActions;
}

interface NavLinkProps {
  path: string;
  label: string;
  icon: IconName;
  currentRoute: string;
  sub?: boolean;
  badge?: string;
}

type EditingState = { kind: 'create' } | { kind: 'rename'; id: string } | null;

function NavLink({
  path,
  label,
  icon,
  currentRoute,
  sub = false,
  badge
}: NavLinkProps): React.JSX.Element {
  const active = currentRoute === path;
  return (
    <a
      href={`#${path}`}
      className={`nav-link${sub ? ' nav-link-sub' : ''}${active ? ' nav-link-active' : ''}`}
      aria-current={active ? 'page' : undefined}
      onClick={(event) => {
        event.preventDefault();
        if (active) return;
        // 路由守卫集中在 useHashRoute：任何 hash 变化都会先询问未保存修改。
        navigate(path);
      }}
    >
      <Icon name={icon} size={17} />
      <span>{label}</span>
      {badge ? (
        <span className="nav-badge" aria-hidden="true">
          {badge}
        </span>
      ) : null}
    </a>
  );
}

export function Sidebar({ snapshot, route, actions }: SidebarProps): React.JSX.Element {
  const guard = useUnsavedGuard();
  const { todos, today, loading: todosLoading, error: todosError } = useTodos();
  const {
    snapshot: chatSnapshot,
    loading: chatLoading,
    error: chatError,
    actions: chatActions
  } = useChat();
  const pendingTodoCount =
    todosLoading || todosError !== null ? 0 : summarizeTodoDay(todos, today).pending;
  const activeMode = snapshot.settings.activeMode;
  const modeWorkspaces = workspacesInMode(snapshot.workspaces, activeMode);
  const selectedWorkspace = selectedWorkspaceForMode(snapshot, activeMode);
  const selectedId = selectedWorkspace?.id;
  const chatState =
    activeMode === 'exam' &&
    selectedId !== undefined &&
    chatSnapshot !== null &&
    chatSnapshot.mode === activeMode &&
    chatSnapshot.workspaceId === selectedId
      ? chatSnapshot
      : null;
  const threads = chatState?.threads ?? [];
  const activeThreadId = chatState?.activeThreadId ?? null;

  const [moreOpen, setMoreOpen] = useState<boolean>(true);
  const [expandedId, setExpandedId] = useState<string | null>(selectedId ?? null);
  const [trackedSelectedId, setTrackedSelectedId] = useState<string | undefined>(selectedId);
  const [sidebarError, setSidebarError] = useState<string | null>(null);
  const [editing, setEditing] = useState<EditingState>(null);
  const [editingThreadId, setEditingThreadId] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<Workspace | null>(null);

  // 选中的工作区变化时在当次渲染内即时展开其线程列表，避免等待 passive effect 造成短暂折叠。
  if (trackedSelectedId !== selectedId) {
    setTrackedSelectedId(selectedId);
    setExpandedId(selectedId ?? null);
  }

  useEffect(() => {
    if (isMoreRoute(route)) {
      setMoreOpen(true);
    }
  }, [route]);

  useEffect(() => {
    setEditingThreadId(null);
  }, [selectedId, activeMode]);

  const closeEditing = useCallback((): void => {
    setEditing(null);
  }, []);

  const closeDelete = useCallback((): void => {
    setDeleteTarget(null);
  }, []);

  const beginCreate = (): void => {
    setEditing(null);
    setSidebarError(null);
    setEditing({ kind: 'create' });
  };

  const beginRename = (workspace: Workspace): void => {
    setEditing(null);
    setSidebarError(null);
    setEditing({ kind: 'rename', id: workspace.id });
  };

  const handleCreate = async (name: string): Promise<void> => {
    if (guard && guard.isActive() && !(await guard.confirmLeave())) return;
    await actions.createWorkspace({ mode: activeMode, name });
    setEditing(null);
    navigate(ROUTES.workspace);
  };

  const handleRename = async (workspace: Workspace, name: string): Promise<void> => {
    await actions.renameWorkspace({ mode: workspace.mode, id: workspace.id, name });
    setEditing(null);
  };

  const handleModeChange = async (event: ChangeEvent<HTMLSelectElement>): Promise<void> => {
    const nextMode = event.target.value;
    if (!isMode(nextMode) || nextMode === activeMode) return;
    if (guard && guard.isActive()) {
      const allowed = await guard.confirmLeave();
      if (!allowed) {
        event.target.value = activeMode;
        return;
      }
    }
    closeEditing();
    setSidebarError(null);
    try {
      await actions.setActiveMode({ mode: nextMode });
    } catch (error) {
      setSidebarError(getUserFacingErrorMessage(error));
    }
  };

  const handleOpenWorkspace = async (workspace: Workspace): Promise<void> => {
    setSidebarError(null);
    if (selectedId !== workspace.id && guard && guard.isActive()) {
      const allowed = await guard.confirmLeave();
      if (!allowed) return;
    }
    try {
      if (selectedId !== workspace.id) {
        await actions.selectWorkspace({ mode: activeMode, id: workspace.id });
      }
      setExpandedId(workspace.id);
      navigate(ROUTES.workspace);
    } catch (error) {
      setSidebarError(getUserFacingErrorMessage(error));
    }
  };

  const handleToggleThreads = async (workspace: Workspace): Promise<void> => {
    setSidebarError(null);
    if (selectedId !== workspace.id) {
      if (guard && guard.isActive()) {
        const allowed = await guard.confirmLeave();
        if (!allowed) return;
      }
      try {
        await actions.selectWorkspace({ mode: activeMode, id: workspace.id });
        setExpandedId(workspace.id);
      } catch (error) {
        setSidebarError(getUserFacingErrorMessage(error));
      }
      return;
    }
    setExpandedId((current) => (current === workspace.id ? null : workspace.id));
  };

  const openDelete = (workspace: Workspace): void => {
    setEditing(null);
    setSidebarError(null);
    setDeleteTarget(workspace);
  };

  const handleDelete = async (workspace: Workspace): Promise<void> => {
    const isCurrentWorkspace = workspace.mode === activeMode && workspace.id === selectedId;
    if (isCurrentWorkspace && guard && guard.isActive()) {
      const allowed = await guard.confirmLeave();
      if (!allowed) return;
    }
    await actions.deleteWorkspace({ mode: workspace.mode, id: workspace.id });
    setDeleteTarget(null);
  };

  const handleCreateThread = async (): Promise<void> => {
    setSidebarError(null);
    if (activeMode !== 'exam') {
      navigate(ROUTES.workspace);
      return;
    }
    try {
      await chatActions.createThread();
      setEditingThreadId(null);
      navigate(ROUTES.workspace);
    } catch (error) {
      setSidebarError(getUserFacingErrorMessage(error));
    }
  };

  const handleSelectThread = async (thread: ChatThread): Promise<void> => {
    setSidebarError(null);
    setEditingThreadId(null);
    try {
      if (activeThreadId !== thread.id) {
        await chatActions.selectThread(thread.id);
      }
      navigate(ROUTES.workspace);
    } catch (error) {
      setSidebarError(getUserFacingErrorMessage(error));
    }
  };

  const beginRenameThread = (threadId: string): void => {
    setSidebarError(null);
    setEditingThreadId(threadId);
  };

  const handleRenameThread = async (threadId: string, title: string): Promise<void> => {
    await chatActions.renameThread(threadId, title);
    setEditingThreadId(null);
  };

  const handleDeleteThread = async (thread: ChatThread): Promise<void> => {
    setSidebarError(null);
    try {
      await chatActions.deleteThread(thread.id);
      setEditingThreadId((current) => (current === thread.id ? null : current));
    } catch (error) {
      setSidebarError(getUserFacingErrorMessage(error));
    }
  };

  const handleToggleTheme = async (): Promise<void> => {
    setSidebarError(null);
    const nextTheme = snapshot.settings.theme === 'dark' ? 'light' : 'dark';
    try {
      await actions.setTheme({ theme: nextTheme });
    } catch (error) {
      setSidebarError(getUserFacingErrorMessage(error));
    }
  };

  const theme = snapshot.settings.theme;
  const targetTheme = theme === 'dark' ? 'light' : 'dark';
  const themeToggleLabel = `切换到${THEME_LABELS[targetTheme]}主题`;

  return (
    <aside className="sidebar" aria-label="侧边栏">
      <nav className="sidebar-nav" aria-label="主导航">
        <div className="sidebar-scroll">
          <div className="sidebar-brand">
            <BrandMark size="md" className="sidebar-brand-mark" />
            <div className="sidebar-brand-text">
              <span className="sidebar-brand-name">学习工作台</span>
              <span className="sidebar-brand-version">v1.0 · 本地优先</span>
            </div>
          </div>

          <div className="nav-section">
            <NavLink path={ROUTES.home} label="主页" icon="home" currentRoute={route} />
          </div>

          <div className="nav-section">
            <p className="nav-group-label">快速工具</p>
            <NavLink
              path={ROUTES.todo}
              label="待办"
              icon="todo"
              currentRoute={route}
              badge={pendingTodoCount > 0 ? String(pendingTodoCount) : undefined}
            />
            <NavLink path={ROUTES.timer} label="计时" icon="timer" currentRoute={route} />
            <button
              type="button"
              className={`nav-link nav-link-button${moreOpen ? ' nav-link-open' : ''}`}
              aria-expanded={moreOpen}
              onClick={() => setMoreOpen((open) => !open)}
            >
              <Icon name="more" size={17} />
              <span>更多</span>
              <Icon name="chevron-down" size={14} className={`nav-chevron${moreOpen ? ' nav-chevron-open' : ''}`} />
            </button>
            {moreOpen ? (
              <div className="nav-sublist">
                <NavLink path={ROUTES.stats} label="学习统计" icon="bar-chart" currentRoute={route} sub />
                <NavLink path={ROUTES.inspiration} label="每日灵感" icon="sparkles" currentRoute={route} sub />
                <NavLink
                  path={ROUTES.management}
                  label="预设与技巧管理"
                  icon="sliders"
                  currentRoute={route}
                  sub
                />
              </div>
            ) : null}
          </div>

          <div className="workspace-section">
            <div className="workspace-header">
              <h2 className="section-title">工作区</h2>
              <div className="workspace-header-actions">
                <span className="mode-switch">
                  <select
                    className="mode-select"
                    aria-label="切换模式"
                    value={activeMode}
                    onChange={(event) => {
                      void handleModeChange(event);
                    }}
                  >
                    {MODES.map((mode) => (
                      <option key={mode} value={mode}>
                        {MODE_LABELS[mode]}
                      </option>
                    ))}
                  </select>
                  <Icon name="chevron-down" size={13} className="mode-chevron" />
                </span>
                <button
                  type="button"
                  className="icon-button"
                  aria-label="新建工作区"
                  title="新建工作区"
                  onClick={beginCreate}
                >
                  <Icon name="plus" size={16} />
                </button>
              </div>
            </div>

            {editing?.kind === 'create' ? (
              <InlineNameForm
                inputLabel="新建工作区名称"
                placeholder="工作区名称"
                submitLabel="创建"
                onSubmit={handleCreate}
                onCancel={closeEditing}
              />
            ) : null}

            {modeWorkspaces.length === 0 ? (
              <p className="workspace-empty">暂无工作区</p>
            ) : (
              <ul className="workspace-list">
                {modeWorkspaces.map((workspace) => {
                  if (editing?.kind === 'rename' && editing.id === workspace.id) {
                    return (
                      <li key={workspace.id} className="workspace-item">
                        <InlineNameForm
                          row
                          inputLabel="重命名工作区"
                          initialValue={workspace.name}
                          submitLabel="保存"
                          selectOnFocus
                          onSubmit={(name) => handleRename(workspace, name)}
                          onCancel={closeEditing}
                        />
                      </li>
                    );
                  }

                  const isSelected = selectedId === workspace.id;
                  const expanded = expandedId === workspace.id;

                  return (
                    <li key={workspace.id} className="workspace-item">
                      <div className={`workspace-row${isSelected ? ' workspace-row-selected' : ''}`}>
                        <button
                          type="button"
                          className="icon-button workspace-toggle"
                          aria-expanded={expanded}
                          aria-label={`${expanded ? '收起' : '展开'}对话线程 ${workspace.name}`}
                          onClick={() => void handleToggleThreads(workspace)}
                        >
                          <Icon name={expanded ? 'chevron-down' : 'chevron-right'} size={14} />
                        </button>
                        <button
                          type="button"
                          className="workspace-name-button"
                          title={workspace.name}
                          onClick={() => void handleOpenWorkspace(workspace)}
                        >
                          <Icon name="folder" size={15} />
                          <span className="workspace-name">{workspace.name}</span>
                        </button>
                        <div className="workspace-item-actions">
                          <button
                            type="button"
                            className="icon-button"
                            aria-label={`重命名工作区 ${workspace.name}`}
                            title="重命名"
                            onClick={() => beginRename(workspace)}
                          >
                            <Icon name="pencil" size={14} />
                          </button>
                          <button
                            type="button"
                            className="icon-button icon-button-danger"
                            aria-label={`删除工作区 ${workspace.name}`}
                            title="删除"
                            onClick={() => openDelete(workspace)}
                          >
                            <Icon name="trash" size={14} />
                          </button>
                        </div>
                      </div>
                      {expanded && isSelected ? (
                        <div
                          className="thread-list"
                          aria-busy={activeMode === 'exam' && chatLoading ? 'true' : undefined}
                        >
                          <div className="thread-list-header">
                            <span className="thread-list-title">对话线程</span>
                            <button
                              type="button"
                              className="thread-new-button"
                              onClick={() => void handleCreateThread()}
                            >
                              <Icon name="message-plus" size={14} />
                              <span>新建对话</span>
                            </button>
                          </div>
                          {activeMode !== 'exam' ? (
                            <p className="thread-empty">暂无对话线程</p>
                          ) : (
                            <>
                              {chatError ? (
                                <p className="form-error" role="alert">
                                  {chatError}
                                </p>
                              ) : null}
                              {threads.length === 0 ? (
                                <p className="thread-empty">暂无对话线程</p>
                              ) : (
                                <ul className="thread-items" aria-label="对话线程列表">
                                  {threads.map((thread) => {
                                    if (editingThreadId === thread.id) {
                                      return (
                                        <li key={thread.id} className="thread-item thread-item-editing">
                                          <div className="thread-item-form">
                                            <InlineNameForm
                                              row
                                              inputLabel="重命名对话线程"
                                              initialValue={thread.title}
                                              submitLabel="保存"
                                              selectOnFocus
                                              onSubmit={(title) => handleRenameThread(thread.id, title)}
                                              onCancel={() => setEditingThreadId(null)}
                                            />
                                          </div>
                                        </li>
                                      );
                                    }

                                    const active = activeThreadId === thread.id;
                                    return (
                                      <li key={thread.id} className="thread-item">
                                        <div className="thread-item-row">
                                          <button
                                            type="button"
                                            className={`thread-item-button${active ? ' thread-item-active' : ''}`}
                                            aria-current={active ? 'true' : undefined}
                                            title={thread.title}
                                            onClick={() => void handleSelectThread(thread)}
                                          >
                                            <Icon name="message-plus" size={14} />
                                            <span className="thread-item-title">{thread.title}</span>
                                          </button>
                                          <div className="thread-item-actions">
                                            <button
                                              type="button"
                                              className="icon-button thread-item-action"
                                              aria-label={`重命名对话线程 ${thread.title}`}
                                              title="重命名线程"
                                              onClick={() => beginRenameThread(thread.id)}
                                            >
                                              <Icon name="pencil" size={14} />
                                            </button>
                                            <button
                                              type="button"
                                              className="icon-button icon-button-danger thread-item-action"
                                              aria-label={`删除对话线程 ${thread.title}`}
                                              title="删除线程"
                                              onClick={() => void handleDeleteThread(thread)}
                                            >
                                              <Icon name="trash" size={14} />
                                            </button>
                                          </div>
                                        </div>
                                      </li>
                                    );
                                  })}
                                </ul>
                              )}
                            </>
                          )}
                        </div>
                      ) : null}
                    </li>
                  );
                })}
              </ul>
            )}
            {sidebarError ? (
              <p className="form-error" role="alert">
                {sidebarError}
              </p>
            ) : null}
          </div>
        </div>

        <div className="sidebar-footer">
          <NavLink path={ROUTES.library} label="资料库" icon="library" currentRoute={route} />
          <div className="sidebar-footer-row">
            <NavLink path={ROUTES.profile} label="个人" icon="user" currentRoute={route} />
            <button
              type="button"
              className="icon-button theme-toggle"
              aria-label={themeToggleLabel}
              title={themeToggleLabel}
              onClick={() => void handleToggleTheme()}
            >
              <Icon name={theme === 'dark' ? 'sun' : 'moon'} size={17} />
            </button>
          </div>
        </div>
      </nav>

      {deleteTarget ? (
        <DeleteWorkspaceDialog workspace={deleteTarget} onCancel={closeDelete} onDelete={handleDelete} />
      ) : null}
    </aside>
  );
}
