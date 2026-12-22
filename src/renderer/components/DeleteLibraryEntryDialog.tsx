import { useEffect, useState } from 'react';
import type { LibraryEntry } from '../../shared/library';
import { getUserFacingErrorMessage } from '../error-message';
import { useModalFocus } from '../useModalFocus';

interface DeleteLibraryEntryDialogProps {
  entry: LibraryEntry;
  onCancel: () => void;
  onDelete: (entry: LibraryEntry) => Promise<void>;
}

export function DeleteLibraryEntryDialog({
  entry,
  onCancel,
  onDelete
}: DeleteLibraryEntryDialogProps): React.JSX.Element {
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const dialogRef = useModalFocus<HTMLDivElement>();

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
      await onDelete(entry);
    } catch (deleteError) {
      setError(getUserFacingErrorMessage(deleteError, '删除资料失败'));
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
        ref={dialogRef}
        className="modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="delete-library-dialog-title"
        aria-describedby="delete-library-dialog-description"
        tabIndex={-1}
      >
        <h2 id="delete-library-dialog-title" className="modal-title">
          删除资料
        </h2>
        <p id="delete-library-dialog-description" className="modal-description">
          确定删除「{entry.title}」吗？源文件、对应的消化产物与索引条目会一并清理，且无法恢复。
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
            {deleting ? '正在删除…' : '删除'}
          </button>
        </div>
      </div>
    </div>
  );
}
