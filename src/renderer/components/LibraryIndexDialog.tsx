import { useEffect } from 'react';
import { useModalFocus } from '../useModalFocus';

interface LibraryIndexDialogProps {
  markdown: string;
  onClose: () => void;
}

export function LibraryIndexDialog({ markdown, onClose }: LibraryIndexDialogProps): React.JSX.Element {
  const dialogRef = useModalFocus<HTMLDivElement>();

  useEffect(() => {
    const handleKeyDown = (event: globalThis.KeyboardEvent): void => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [onClose]);

  return (
    <div
      className="modal-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        ref={dialogRef}
        className="modal modal-wide"
        role="dialog"
        aria-modal="true"
        aria-labelledby="library-index-dialog-title"
        tabIndex={-1}
      >
        <h2 id="library-index-dialog-title" className="modal-title">
          索引文件 INDEX.md
        </h2>
        <p className="modal-description">由学习工作台自动维护，随导入、消化、重命名与删除更新。</p>
        <pre className="modal-index-markdown" aria-label="索引文件内容">
          {markdown}
        </pre>
        <div className="modal-actions">
          <button type="button" className="button button-primary" onClick={onClose} autoFocus>
            关闭
          </button>
        </div>
      </div>
    </div>
  );
}
