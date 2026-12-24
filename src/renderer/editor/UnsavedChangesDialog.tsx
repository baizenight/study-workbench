import { useEffect, useId, useRef } from 'react';

interface UnsavedChangesDialogProps {
  fileName: string;
  busy: boolean;
  error: string | null;
  /** 关闭应用时的说明文案略有差异。 */
  reason?: 'leave' | 'close-app' | 'switch';
  onSave: () => void;
  onDiscard: () => void;
  onCancel: () => void;
}

/**
 * 未保存修改确认对话框：保存并继续 / 放弃修改 / 取消。
 * 保存失败时保持对话框打开并展示可读错误，绝不静默丢失内容。
 */
export function UnsavedChangesDialog({
  fileName,
  busy,
  error,
  reason = 'leave',
  onSave,
  onDiscard,
  onCancel
}: UnsavedChangesDialogProps): React.JSX.Element {
  const titleId = useId();
  const descriptionId = useId();
  const cancelRef = useRef<HTMLButtonElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const previousFocusRef = useRef<HTMLElement | null>(
    typeof document !== 'undefined' && document.activeElement instanceof HTMLElement
      ? document.activeElement
      : null
  );

  useEffect(() => {
    cancelRef.current?.focus();
    const previous = previousFocusRef.current;
    return () => {
      if (previous && previous.isConnected && typeof previous.focus === 'function') {
        previous.focus();
      }
    };
  }, []);

  useEffect(() => {
    const handleKeyDown = (event: globalThis.KeyboardEvent): void => {
      if (event.key === 'Escape') {
        if (!busy) {
          event.preventDefault();
          onCancel();
        }
        return;
      }
      if (event.key !== 'Tab') return;
      const dialog = dialogRef.current;
      if (!dialog) return;
      const focusable = [...dialog.querySelectorAll<HTMLElement>('button:not([disabled])')];
      if (focusable.length === 0) return;
      const active = document.activeElement;
      const index = active instanceof HTMLElement ? focusable.indexOf(active) : -1;
      if (event.shiftKey && index <= 0) {
        event.preventDefault();
        focusable[focusable.length - 1]?.focus();
      } else if (!event.shiftKey && (index === -1 || index === focusable.length - 1)) {
        event.preventDefault();
        focusable[0]?.focus();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [busy, onCancel]);

  const description =
    reason === 'close-app'
      ? `「${fileName}」有尚未保存的修改。关闭应用前要保存吗？`
      : `「${fileName}」有尚未保存的修改。离开当前编辑会丢失这些内容，要先保存吗？`;

  return (
    <div
      className="modal-backdrop markdown-unsaved-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !busy) onCancel();
      }}
    >
      <div
        ref={dialogRef}
        className="modal markdown-unsaved-dialog"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={descriptionId}
        tabIndex={-1}
      >
        <h2 id={titleId} className="modal-title">
          有未保存的修改
        </h2>
        <p id={descriptionId} className="modal-description">
          {description}
        </p>
        {error ? (
          <p className="form-error" role="alert">
            {error}
          </p>
        ) : null}
        <div className="modal-actions markdown-unsaved-actions">
          <button
            ref={cancelRef}
            type="button"
            className="button button-ghost"
            onClick={onCancel}
            disabled={busy}
          >
            取消
          </button>
          <button
            type="button"
            className="button button-danger"
            onClick={onDiscard}
            disabled={busy}
          >
            放弃修改
          </button>
          <button
            type="button"
            className="button button-primary"
            onClick={onSave}
            disabled={busy}
          >
            {busy ? '正在保存…' : '保存并继续'}
          </button>
        </div>
      </div>
    </div>
  );
}
