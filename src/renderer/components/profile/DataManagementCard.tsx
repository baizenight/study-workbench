import { useEffect, useState } from 'react';
import type { DataFolderTarget, DataManagementInfo } from '../../../shared/contract';
import type { WorkbenchActions } from '../../actions';
import { getUserFacingErrorMessage } from '../../error-message';
import { useModalFocus } from '../../useModalFocus';
import { useIsMounted } from './model/useIsMounted';

interface DataManagementCardProps {
  actions: WorkbenchActions;
  /** 重置成功并重新载入后展示的一次性状态提示。 */
  resetNotice?: string | null;
}

type Feedback = { kind: 'status' | 'alert'; message: string };
type PendingAction = 'data-folder' | 'workspaces-folder' | 'export' | null;

interface ResetDataDialogProps {
  onCancel: () => void;
  onConfirm: () => Promise<void>;
}

function ResetDataDialog({ onCancel, onConfirm }: ResetDataDialogProps): React.JSX.Element {
  const [resetting, setResetting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const mounted = useIsMounted();
  const dialogRef = useModalFocus<HTMLDivElement>();

  useEffect(() => {
    const handleKeyDown = (event: globalThis.KeyboardEvent): void => {
      if (event.key === 'Escape' && !resetting) {
        event.preventDefault();
        onCancel();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [onCancel, resetting]);

  const close = (): void => {
    if (!resetting) onCancel();
  };

  const handleConfirm = async (): Promise<void> => {
    if (resetting) return;
    setResetting(true);
    setError(null);
    try {
      await onConfirm();
    } catch (confirmError) {
      if (mounted.current) {
        setError(getUserFacingErrorMessage(confirmError, '重置数据失败'));
        setResetting(false);
      }
    }
  };

  return (
    <div
      className="modal-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) close();
      }}
    >
      <div
        ref={dialogRef}
        className="modal data-management-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="reset-data-dialog-title"
        aria-describedby="reset-data-dialog-description"
        aria-busy={resetting || undefined}
        tabIndex={-1}
      >
        <h3 id="reset-data-dialog-title" className="modal-title">
          重置所有数据
        </h3>
        <p id="reset-data-dialog-description" className="modal-description">
          确认后将清空本机数据目录与工作区中的全部应用数据（工作区、预设、技巧、设置、待办、计时、灵感、白噪音与个人资料），并恢复到初始状态。保存在系统凭据管理器中的 API Key 不会被删除。此操作不可撤销。
        </p>
        {error ? (
          <p className="form-error data-management-dialog-error" role="alert">
            {error}
          </p>
        ) : null}
        <div className="modal-actions">
          <button
            type="button"
            className="button button-ghost"
            onClick={close}
            disabled={resetting}
            autoFocus
          >
            取消
          </button>
          <button
            type="button"
            className="button button-danger"
            onClick={() => void handleConfirm()}
            disabled={resetting}
            aria-busy={resetting || undefined}
          >
            {resetting ? '正在重置…' : '确认重置'}
          </button>
        </div>
      </div>
    </div>
  );
}

export function DataManagementCard({
  actions,
  resetNotice = null
}: DataManagementCardProps): React.JSX.Element {
  const [info, setInfo] = useState<DataManagementInfo | null>(null);
  const [infoError, setInfoError] = useState<string | null>(null);
  const [infoAttempt, setInfoAttempt] = useState(0);
  const [feedback, setFeedback] = useState<Feedback | null>(() =>
    resetNotice ? { kind: 'status', message: resetNotice } : null
  );
  const [pendingAction, setPendingAction] = useState<PendingAction>(null);
  const [resetDialogOpen, setResetDialogOpen] = useState(false);
  const mounted = useIsMounted();

  useEffect(() => {
    let cancelled = false;
    setInfoError(null);
    actions
      .getDataManagementInfo()
      .then((next) => {
        if (!cancelled) setInfo(next);
      })
      .catch((error: unknown) => {
        if (!cancelled) {
          setInfoError(getUserFacingErrorMessage(error, '无法读取存储位置'));
        }
      });
    return () => {
      cancelled = true;
    };
  }, [actions, infoAttempt]);

  useEffect(() => {
    if (resetNotice) {
      setFeedback({ kind: 'status', message: resetNotice });
    }
  }, [resetNotice]);

  const busy = pendingAction !== null;

  const handleOpenFolder = async (target: DataFolderTarget): Promise<void> => {
    if (busy) return;
    setFeedback(null);
    setPendingAction(target === 'data' ? 'data-folder' : 'workspaces-folder');
    try {
      await actions.openDataFolder({ target });
      if (mounted.current) {
        setFeedback({
          kind: 'status',
          message: target === 'data' ? '已打开数据文件夹' : '已打开工作区文件夹'
        });
      }
    } catch (error) {
      if (mounted.current) {
        setFeedback({ kind: 'alert', message: getUserFacingErrorMessage(error, '无法打开文件夹') });
      }
    } finally {
      if (mounted.current) setPendingAction(null);
    }
  };

  const handleExportBackup = async (): Promise<void> => {
    if (busy) return;
    setFeedback(null);
    setPendingAction('export');
    try {
      const result = await actions.exportDataBackup();
      if (mounted.current) {
        if (result.exported) {
          setFeedback({
            kind: 'status',
            message: result.filePath ? `备份已导出：${result.filePath}` : '备份已导出'
          });
        } else {
          setFeedback({ kind: 'status', message: '已取消导出备份' });
        }
      }
    } catch (error) {
      if (mounted.current) {
        setFeedback({ kind: 'alert', message: getUserFacingErrorMessage(error, '导出备份失败') });
      }
    } finally {
      if (mounted.current) setPendingAction(null);
    }
  };

  const handleConfirmReset = async (): Promise<void> => {
    await actions.resetData();
  };

  return (
    <section className="profile-card" aria-labelledby="profile-data-management-title">
      <header className="profile-card-header">
        <h2 id="profile-data-management-title" className="profile-card-title">
          数据管理
        </h2>
      </header>
      <p className="profile-hint">
        备份会导出工作区、预设、技巧、设置、待办、计时、灵感、白噪音与个人资料/模型配置等应用数据；归档内不包含明文 API Key、凭据文件或密钥字段。重置只清空本机数据目录与工作区，不删除系统凭据管理器中的条目。
      </p>

      <div className="data-management-fields">
        <div className="profile-field">
          <span className="profile-field-label">数据目录</span>
          {info ? (
            <code className="data-management-path">{info.dataRoot}</code>
          ) : infoError ? (
            <span className="profile-hint">暂无法读取</span>
          ) : (
            <span className="profile-hint">正在读取存储位置…</span>
          )}
        </div>
        <div className="profile-field">
          <span className="profile-field-label">工作区存储位置</span>
          {info ? (
            <code className="data-management-path">{info.workspaceRoot}</code>
          ) : infoError ? (
            <span className="profile-hint">暂无法读取</span>
          ) : (
            <span className="profile-hint">正在读取存储位置…</span>
          )}
        </div>
      </div>

      {infoError ? (
        <p className="form-error profile-feedback profile-feedback-alert" role="alert">
          {infoError}
          <button
            type="button"
            className="button button-ghost data-management-retry"
            onClick={() => setInfoAttempt((attempt) => attempt + 1)}
          >
            重试
          </button>
        </p>
      ) : null}

      <div className="data-management-actions">
        <button
          type="button"
          className="button button-ghost"
          onClick={() => void handleOpenFolder('data')}
          disabled={busy || !info}
          aria-busy={pendingAction === 'data-folder' || undefined}
        >
          打开数据文件夹
        </button>
        <button
          type="button"
          className="button button-ghost"
          onClick={() => void handleOpenFolder('workspaces')}
          disabled={busy || !info}
          aria-busy={pendingAction === 'workspaces-folder' || undefined}
        >
          打开工作区文件夹
        </button>
        <button
          type="button"
          className="button button-primary"
          onClick={() => void handleExportBackup()}
          disabled={busy}
          aria-busy={pendingAction === 'export' || undefined}
        >
          {pendingAction === 'export' ? '正在导出备份…' : '导出备份'}
        </button>
      </div>

      {pendingAction === 'export' ? (
        <p className="profile-feedback profile-feedback-status" role="status">
          正在生成备份归档，请稍候…
        </p>
      ) : null}
      {feedback?.kind === 'status' ? (
        <p className="profile-feedback profile-feedback-status" role="status">
          {feedback.message}
        </p>
      ) : null}
      {feedback?.kind === 'alert' ? (
        <p className="form-error profile-feedback profile-feedback-alert" role="alert">
          {feedback.message}
        </p>
      ) : null}

      <div className="profile-subsection data-management-danger">
        <div>
          <h3 className="data-management-subtitle">重置数据</h3>
          <p className="profile-hint">
            清空应用数据并恢复到初始状态。系统凭据管理器中的 API Key 不会被删除，重置后需要重新配置模型并填写 Key。
          </p>
        </div>
        <div className="data-management-actions">
          <button
            type="button"
            className="button button-danger"
            onClick={() => setResetDialogOpen(true)}
            disabled={busy}
          >
            重置所有数据
          </button>
        </div>
      </div>

      {resetDialogOpen ? (
        <ResetDataDialog
          onCancel={() => setResetDialogOpen(false)}
          onConfirm={handleConfirmReset}
        />
      ) : null}
    </section>
  );
}
