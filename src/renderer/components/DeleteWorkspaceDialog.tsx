import { useEffect, useState } from 'react';
import type { Workspace } from '../../shared/domain';
import { getUserFacingErrorMessage } from '../error-message';

interface DeleteWorkspaceDialogProps {
  workspace: Workspace;
  onCancel: () => void;
  onDelete: (workspace: Workspace) => Promise<void>;
}

export function DeleteWorkspaceDialog({
  workspace,
  onCancel,
  onDelete
}: DeleteWorkspaceDialogProps): React.JSX.Element {
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const handleKeyDown = (event: globalThis.KeyboardEvent): void => {
      if (event.key === 'Escape' && !deleting) {
        onCancel();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [deleting, onCancel]);

  const close = (): void => {
    if (!deleting) onCancel();
  };

  const handleConfirm = async (): Promise<void> => {
    if (deleting) return;
    setDeleting(true);
    setError(null);
    try {
      await onDelete(workspace);
    } catch (deleteError) {
      setError(getUserFacingErrorMessage(deleteError));
      setDeleting(false);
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
          确定删除「{workspace.name}」吗？工作区内的对话线程、资料库与产物文件将一并删除，且无法恢复。
        </p>
        {error ? (
          <p className="form-error" role="alert">
            {error}
          </p>
        ) : null}
        <div className="modal-actions">
          <button
            type="button"
            className="button button-ghost"
            onClick={close}
            disabled={deleting}
            autoFocus
          >
            取消
          </button>
          <button
            type="button"
            className="button button-danger"
            onClick={() => void handleConfirm()}
            disabled={deleting}
          >
            删除
          </button>
        </div>
      </div>
    </div>
  );
}
