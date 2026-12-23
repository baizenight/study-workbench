import { useEffect, useId, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import type { Mode } from '../../shared/domain';
import {
  MARKDOWN_EDITOR_ARTIFACTS_DIR,
  MARKDOWN_EDITOR_PATH_HINT,
  type MarkdownEditorFile
} from '../../shared/markdown-editor';
import { getUserFacingErrorMessage } from '../error-message';

interface CreateMarkdownDialogProps {
  mode: Mode;
  workspaceId: string;
  onCancel: () => void;
  onCreated: (doc: MarkdownEditorFile) => void;
}

const DEFAULT_PATH = `${MARKDOWN_EDITOR_ARTIFACTS_DIR}/新笔记.md`;

function titleFromPath(value: string): string {
  const trimmed = value.trim();
  const fileName = trimmed.split('/').pop() ?? trimmed;
  const stem = fileName.replace(/\.(md|markdown)$/i, '').trim();
  return stem.length > 0 ? stem : '新笔记';
}

export function CreateMarkdownDialog({
  mode,
  workspaceId,
  onCancel,
  onCreated
}: CreateMarkdownDialogProps): React.JSX.Element {
  const [pathValue, setPathValue] = useState(DEFAULT_PATH);
  const [error, setError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const titleId = useId();
  const hintId = useId();

  useEffect(() => {
    inputRef.current?.focus();
    inputRef.current?.select();
  }, []);

  const handleSubmit = async (event?: FormEvent<HTMLFormElement>): Promise<void> => {
    event?.preventDefault();
    if (creating) return;
    const trimmed = pathValue.trim();
    if (trimmed.length === 0) {
      setError('请输入 Markdown 文件路径');
      return;
    }
    const workbench = window.workbench;
    if (!workbench || typeof workbench.createMarkdownFile !== 'function') {
      setError('当前环境无法创建 Markdown 文件。');
      return;
    }
    setCreating(true);
    setError(null);
    try {
      const created = await workbench.createMarkdownFile({
        mode,
        workspaceId,
        path: trimmed,
        content: `# ${titleFromPath(trimmed)}\n\n`
      });
      onCreated(created);
    } catch (createError) {
      setError(getUserFacingErrorMessage(createError, '无法创建 Markdown 文件'));
      setCreating(false);
    }
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLFormElement>): void => {
    if (event.key !== 'Escape' || creating) return;
    if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
    onCancel();
  };

  return (
    <div
      className="modal-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !creating) onCancel();
      }}
    >
      <form
        className="modal markdown-create-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={hintId}
        onSubmit={(event) => void handleSubmit(event)}
        onKeyDown={handleKeyDown}
      >
        <h2 id={titleId} className="modal-title">
          新建 Markdown 文件
        </h2>
        <p id={hintId} className="modal-description">
          {MARKDOWN_EDITOR_PATH_HINT}
        </p>
        <label className="markdown-create-field">
          <span className="markdown-create-label">文件路径</span>
          <input
            ref={inputRef}
            className="text-input"
            aria-label="Markdown 文件路径"
            placeholder={DEFAULT_PATH}
            value={pathValue}
            onChange={(event) => setPathValue(event.target.value)}
            disabled={creating}
            spellCheck={false}
          />
        </label>
        {error ? (
          <p className="form-error" role="alert">
            {error}
          </p>
        ) : null}
        <div className="modal-actions">
          <button type="button" className="button button-ghost" onClick={onCancel} disabled={creating}>
            取消
          </button>
          <button type="submit" className="button button-primary" disabled={creating}>
            {creating ? '正在创建…' : '创建并编辑'}
          </button>
        </div>
      </form>
    </div>
  );
}
