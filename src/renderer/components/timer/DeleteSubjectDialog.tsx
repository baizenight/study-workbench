import { useEffect, useState } from 'react';
import { DELETED_SUBJECT_SUFFIX, type Subject } from '../../../shared/timer';
import { getUserFacingErrorMessage } from '../../error-message';

interface DeleteSubjectDialogProps {
  subject: Subject;
  onCancel: () => void;
  onDelete: (subjectId: string) => Promise<void>;
}

export function DeleteSubjectDialog({
  subject,
  onCancel,
  onDelete
}: DeleteSubjectDialogProps): React.JSX.Element {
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
      await onDelete(subject.id);
    } catch (deleteError) {
      setError(getUserFacingErrorMessage(deleteError, '删除科目失败，请重试'));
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
        className="modal timer-delete-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="delete-subject-dialog-title"
        aria-describedby="delete-subject-dialog-description"
      >
        <h2 id="delete-subject-dialog-title" className="modal-title">
          删除科目
        </h2>
        <p id="delete-subject-dialog-description" className="modal-description">
          {`确定删除科目「${subject.name}」吗？删除科目不会删除历史计时记录：该科目会从科目列表移除，历史记录与学习统计仍会保留并计入它，名称显示为「${subject.name}${DELETED_SUBJECT_SUFFIX}」。若该科目正在计时中，删除将被拒绝。`}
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
            删除科目
          </button>
        </div>
      </div>
    </div>
  );
}
