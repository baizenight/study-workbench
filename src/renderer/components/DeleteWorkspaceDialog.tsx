import { useEffect, useRef, useState } from 'react';
import type { Workspace } from '../../shared/domain';
import { getUserFacingErrorMessage } from '../error-message';

interface DeleteWorkspaceDialogProps {
  workspace: Workspace;
  onCancel: () => void;
  onDelete: (workspace: Workspace) => Promise<void>;
}

const FOCUSABLE_SELECTOR = "button, input, textarea, select, [tabindex]:not([tabindex='-1'])";

function getFocusableElements(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
    (element) =>
      !element.hasAttribute('disabled') && !element.hidden && element.getAttribute('aria-hidden') !== 'true'
  );
}

function canRestoreFocus(element: HTMLElement | null): element is HTMLElement {
  return (
    element !== null &&
    element.isConnected &&
    typeof element.focus === 'function' &&
    !element.hasAttribute('disabled') &&
    !element.hidden &&
    element.getAttribute('aria-hidden') !== 'true'
  );
}

export function DeleteWorkspaceDialog({
  workspace,
  onCancel,
  onDelete
}: DeleteWorkspaceDialogProps): React.JSX.Element {
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const mountedRef = useRef(false);
  const previouslyFocusedRef = useRef<HTMLElement | null>(
    typeof document !== 'undefined' && document.activeElement instanceof HTMLElement
      ? document.activeElement
      : null
  );

  useEffect(() => {
    mountedRef.current = true;
    const previouslyFocused = previouslyFocusedRef.current;
    return () => {
      mountedRef.current = false;
      // 延后到微任务再恢复焦点，避免 React StrictMode 的模拟卸载把焦点抢回触发按钮。
      queueMicrotask(() => {
        if (mountedRef.current) return;
        if (canRestoreFocus(previouslyFocused)) {
          previouslyFocused.focus();
        }
      });
    };
  }, []);

  useEffect(() => {
    const handleKeyDown = (event: globalThis.KeyboardEvent): void => {
      if (event.key === 'Escape') {
        if (!deleting) onCancel();
        return;
      }
      if (event.key !== 'Tab') return;

      const dialog = dialogRef.current;
      if (!dialog) return;

      const focusable = getFocusableElements(dialog);
      if (focusable.length === 0) {
        event.preventDefault();
        dialog.focus();
        return;
      }

      const activeElement = document.activeElement;
      const currentIndex = activeElement instanceof HTMLElement ? focusable.indexOf(activeElement) : -1;

      if (event.shiftKey) {
        if (currentIndex <= 0) {
          event.preventDefault();
          focusable[focusable.length - 1]?.focus();
        }
        return;
      }

      if (currentIndex === -1 || currentIndex === focusable.length - 1) {
        event.preventDefault();
        focusable[0]?.focus();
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
        ref={dialogRef}
        className="modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="delete-dialog-title"
        aria-describedby="delete-dialog-description"
        tabIndex={-1}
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
