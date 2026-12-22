import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { ModelConfig } from '../../../../shared/domain';
import { getUserFacingErrorMessage } from '../../../error-message';
import { useIsMounted } from './useIsMounted';

interface ConfirmDeleteDialogProps {
  config: ModelConfig;
  onCancel: () => void;
  onConfirm: (config: ModelConfig) => Promise<void>;
}

export function ConfirmDeleteDialog({
  config,
  onCancel,
  onConfirm
}: ConfirmDeleteDialogProps): React.JSX.Element {
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const mounted = useIsMounted();
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const cancelButtonRef = useRef<HTMLButtonElement | null>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);

  useLayoutEffect(() => {
    previousFocusRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    cancelButtonRef.current?.focus();
    return () => {
      const previousFocus = previousFocusRef.current;
      if (previousFocus && previousFocus.isConnected) {
        previousFocus.focus();
      }
    };
  }, []);

  useEffect(() => {
    const handleKeyDown = (event: globalThis.KeyboardEvent): void => {
      if (event.key === 'Escape' && !deleting) {
        onCancel();
        return;
      }
      if (event.key !== 'Tab') return;
      const dialog = dialogRef.current;
      if (!dialog) return;
      const focusable = Array.from(
        dialog.querySelectorAll<HTMLElement>('button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])')
      ).filter((element) => !element.hasAttribute('disabled') && element.getAttribute('aria-hidden') !== 'true');
      if (focusable.length === 0) {
        event.preventDefault();
        return;
      }
      const first = focusable[0]!;
      const last = focusable[focusable.length - 1]!;
      const active = document.activeElement;
      if (event.shiftKey) {
        if (active === first || !dialog.contains(active)) {
          event.preventDefault();
          last.focus();
        }
      } else if (active === last || !dialog.contains(active)) {
        event.preventDefault();
        first.focus();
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
      await onConfirm(config);
    } catch (deleteError) {
      if (mounted.current) {
        setError(getUserFacingErrorMessage(deleteError));
        setDeleting(false);
      }
    }
  };

  return (
    <div
      className="model-dialog-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) close();
      }}
    >
      <div
        ref={dialogRef}
        className="model-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="delete-model-dialog-title"
        aria-describedby="delete-model-dialog-description"
      >
        <h3 id="delete-model-dialog-title" className="model-dialog-title">
          删除模型配置
        </h3>
        <p id="delete-model-dialog-description" className="model-dialog-description">
          {config.hasApiKey
            ? `确定删除模型配置「${config.name}」吗？该配置已保存的 API Key 也将一并从系统凭据管理器中移除，且此操作不可撤销。`
            : `确定删除模型配置「${config.name}」吗？此操作不可撤销。`}
        </p>
        {error ? (
          <p className="form-error model-dialog-error" role="alert">
            {error}
          </p>
        ) : null}
        <div className="model-dialog-actions">
          <button
            ref={cancelButtonRef}
            type="button"
            className="button button-ghost"
            onClick={close}
            disabled={deleting}
          >
            取消
          </button>
          <button
            type="button"
            className="button button-danger"
            onClick={() => void handleConfirm()}
            disabled={deleting}
            aria-busy={deleting || undefined}
          >
            确认删除
          </button>
        </div>
      </div>
    </div>
  );
}
