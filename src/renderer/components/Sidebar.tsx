import { useEffect, useState, type ChangeEvent, type FormEvent } from 'react';
import {
  MODE_LABELS,
  MODES,
  isMode,
  selectedWorkspaceForMode,
  workspacesInMode,
  type Snapshot,
  type Workspace
} from '../../shared/domain';
import type { WorkbenchActions } from '../actions';
import { getUserFacingErrorMessage } from '../error-message';
import { ROUTES, isMoreRoute, navigate } from '../router';
import { Icon, type IconName } from './Icon';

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
}

function NavLink({ path, label, icon, currentRoute, sub = false }: NavLinkProps): React.JSX.Element {
  const active = currentRoute === path;
  return (
    <a
      href={`#${path}`}
      className={`nav-link${sub ? ' nav-link-sub' : ''}${active ? ' nav-link-active' : ''}`}
      aria-current={active ? 'page' : undefined}
      onClick={(event) => {
        event.preventDefault();
        navigate(path);
      }}
    >
      <Icon name={icon} size={17} />
      <span>{label}</span>
    </a>
  );
}

export function Sidebar({ snapshot, route, actions }: SidebarProps): React.JSX.Element {
  const activeMode = snapshot.settings.activeMode;
  const modeWorkspaces = workspacesInMode(snapshot.workspaces, activeMode);
  const selectedWorkspace = selectedWorkspaceForMode(snapshot, activeMode);
  const selectedId = selectedWorkspace?.id;

  const [moreOpen, setMoreOpen] = useState<boolean>(() => isMoreRoute(route));
  const [expandedId, setExpandedId] = useState<string | null>(selectedId ?? null);
  const [sidebarError, setSidebarError] = useState<string | null>(null);

  const [creating, setCreating] = useState(false);
  const [createDraft, setCreateDraft] = useState('');
  const [createError, setCreateError] = useState<string | null>(null);

  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const [renameError, setRenameError] = useState<string | null>(null);

  const [deleteTarget, setDeleteTarget] = useState<Workspace | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);

  useEffect(() => {
    if (isMoreRoute(route)) {
      setMoreOpen(true);
    }
  }, [route]);

  useEffect(() => {
    setExpandedId(selectedId ?? null);
  }, [selectedId]);

  useEffect(() => {
    if (!deleteTarget) return;
    const handleKeyDown = (event: globalThis.KeyboardEvent): void => {
      if (event.key === 'Escape' && !deleting) {
        setDeleteTarget(null);
        setDeleteError(null);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [deleteTarget, deleting]);

  const closeForms = (): void => {
    setCreating(false);
    setCreateDraft('');
    setCreateError(null);
    setRenamingId(null);
    setRenameDraft('');
    setRenameError(null);
  };

  const beginCreate = (): void => {
    closeForms();
    setSidebarError(null);
    setCreating(true);
  };

  const cancelCreate = (): void => {
    setCreating(false);
    setCreateDraft('');
    setCreateError(null);
  };

  const handleCreateSubmit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    setCreateError(null);
    try {
      await actions.createWorkspace({ mode: activeMode, name: createDraft });
      setCreating(false);
      setCreateDraft('');
      navigate(ROUTES.workspace);
    } catch (error) {
      setCreateError(getUserFacingErrorMessage(error));
    }
  };

  const beginRename = (workspace: Workspace): void => {
    closeForms();
    setSidebarError(null);
    setRenamingId(workspace.id);
    setRenameDraft(workspace.name);
  };

  const cancelRename = (): void => {
    setRenamingId(null);
    setRenameDraft('');
    setRenameError(null);
  };

  const handleRenameSubmit = async (event: FormEvent<HTMLFormElement>, workspace: Workspace): Promise<void> => {
    event.preventDefault();
    setRenameError(null);
    try {
      await actions.renameWorkspace({ id: workspace.id, name: renameDraft });
      setRenamingId(null);
      setRenameDraft('');
    } catch (error) {
      setRenameError(getUserFacingErrorMessage(error));
    }
  };

  const handleModeChange = async (event: ChangeEvent<HTMLSelectElement>): Promise<void> => {
    const nextMode = event.target.value;
    if (!isMode(nextMode) || nextMode === activeMode) return;
    closeForms();
    setSidebarError(null);
    try {
      await actions.setActiveMode({ mode: nextMode });
    } catch (error) {
      setSidebarError(getUserFacingErrorMessage(error));
    }
  };

  const handleOpenWorkspace = async (workspace: Workspace): Promise<void> => {
    setSidebarError(null);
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
    closeForms();
    setSidebarError(null);
    setDeleteError(null);
    setDeleteTarget(workspace);
  };

  const closeDelete = (): void => {
    if (deleting) return;
    setDeleteTarget(null);
    setDeleteError(null);
  };

  const handleConfirmDelete = async (): Promise<void> => {
    if (!deleteTarget) return;
    setDeleting(true);
    setDeleteError(null);
    try {
      await actions.deleteWorkspace({ id: deleteTarget.id });
      setDeleteTarget(null);
    } catch (error) {
      setDeleteError(getUserFacingErrorMessage(error));
    } finally {
      setDeleting(false);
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
  const themeToggleLabel = theme === 'dark' ? '切换到浅色主题' : '切换到深色主题';

  return (
    <aside className="sidebar" aria-label="侧边栏">
      <nav className="sidebar-nav" aria-label="主导航">
        <div className="sidebar-scroll">
          <div className="nav-section">
            <NavLink path={ROUTES.home} label="主页" icon="home" currentRoute={route} />
          </div>

          <div className="nav-section">
            <p className="nav-group-label">快速工具</p>
            <NavLink path={ROUTES.todo} label="待办" icon="todo" currentRoute={route} />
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
                <NavLink path={ROUTES.stats} label="学习统计" icon="chevron-right" currentRoute={route} sub />
                <NavLink path={ROUTES.inspiration} label="每日灵感" icon="chevron-right" currentRoute={route} sub />
                <NavLink
                  path={ROUTES.management}
                  label="预设与技巧管理"
                  icon="chevron-right"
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

            {creating ? (
              <form className="inline-form" onSubmit={(event) => void handleCreateSubmit(event)}>
                <input
                  className="text-input"
                  aria-label="新建工作区名称"
                  placeholder="工作区名称"
                  value={createDraft}
                  autoFocus
                  onChange={(event) => setCreateDraft(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === 'Escape') cancelCreate();
                  }}
                />
                <div className="inline-form-actions">
                  <button type="submit" className="button button-primary button-small">
                    创建
                  </button>
                  <button type="button" className="button button-ghost button-small" onClick={cancelCreate}>
                    取消
                  </button>
                </div>
                {createError ? (
                  <p className="form-error" role="alert">
                    {createError}
                  </p>
                ) : null}
              </form>
            ) : null}

            {modeWorkspaces.length === 0 ? (
              <p className="workspace-empty">暂无工作区</p>
            ) : (
              <ul className="workspace-list">
                {modeWorkspaces.map((workspace) => {
                  if (renamingId === workspace.id) {
                    return (
                      <li key={workspace.id} className="workspace-item">
                        <form
                          className="inline-form inline-form-row"
                          onSubmit={(event) => void handleRenameSubmit(event, workspace)}
                        >
                          <input
                            className="text-input"
                            aria-label="重命名工作区"
                            value={renameDraft}
                            autoFocus
                            onFocus={(event) => event.target.select()}
                            onChange={(event) => setRenameDraft(event.target.value)}
                            onKeyDown={(event) => {
                              if (event.key === 'Escape') cancelRename();
                            }}
                          />
                          <div className="inline-form-actions">
                            <button type="submit" className="button button-primary button-small">
                              保存
                            </button>
                            <button type="button" className="button button-ghost button-small" onClick={cancelRename}>
                              取消
                            </button>
                          </div>
                          {renameError ? (
                            <p className="form-error" role="alert">
                              {renameError}
                            </p>
                          ) : null}
                        </form>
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
                        <div className="thread-list">
                          <div className="thread-list-header">
                            <span className="thread-list-title">对话线程</span>
                            <button
                              type="button"
                              className="thread-new-button"
                              onClick={() => navigate(ROUTES.workspace)}
                            >
                              <Icon name="message-plus" size={14} />
                              <span>新建对话</span>
                            </button>
                          </div>
                          <p className="thread-empty">暂无对话线程</p>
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
        <div
          className="modal-backdrop"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) closeDelete();
          }}
        >
          <div
            className="modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="delete-dialog-title"
            aria-describedby="delete-dialog-description"
          >
            <h2 id="delete-dialog-title" className="modal-title">
              删除工作区
            </h2>
            <p id="delete-dialog-description" className="modal-description">
              确定删除「{deleteTarget.name}」吗？工作区内的对话线程、资料库与产物文件将一并删除，且无法恢复。
            </p>
            {deleteError ? (
              <p className="form-error" role="alert">
                {deleteError}
              </p>
            ) : null}
            <div className="modal-actions">
              <button
                type="button"
                className="button button-ghost"
                onClick={closeDelete}
                disabled={deleting}
                autoFocus
              >
                取消
              </button>
              <button
                type="button"
                className="button button-danger"
                onClick={() => void handleConfirmDelete()}
                disabled={deleting}
              >
                删除
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </aside>
  );
}
