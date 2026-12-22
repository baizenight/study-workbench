import { useState, type FormEvent, type KeyboardEvent } from 'react';
import { getUserFacingErrorMessage } from '../error-message';

interface InlineNameFormProps {
  inputLabel: string;
  initialValue?: string;
  placeholder?: string;
  submitLabel: string;
  row?: boolean;
  selectOnFocus?: boolean;
  onSubmit: (value: string) => Promise<void>;
  onCancel: () => void;
}

export function InlineNameForm({
  inputLabel,
  initialValue = '',
  placeholder,
  submitLabel,
  row = false,
  selectOnFocus = false,
  onSubmit,
  onCancel
}: InlineNameFormProps): React.JSX.Element {
  const [draft, setDraft] = useState(initialValue);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    setError(null);
    try {
      await onSubmit(draft);
    } catch (submitError) {
      setError(getUserFacingErrorMessage(submitError));
    }
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLFormElement>): void => {
    if (event.key !== 'Escape') return;
    if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
    onCancel();
  };

  return (
    <form
      className={`inline-form${row ? ' inline-form-row' : ''}`}
      onSubmit={(event) => void handleSubmit(event)}
      onKeyDown={handleKeyDown}
    >
      <input
        className="text-input"
        aria-label={inputLabel}
        placeholder={placeholder}
        value={draft}
        autoFocus
        onFocus={selectOnFocus ? (event) => event.target.select() : undefined}
        onChange={(event) => setDraft(event.target.value)}
      />
      <div className="inline-form-actions">
        <button type="submit" className="button button-primary button-small">
          {submitLabel}
        </button>
        <button type="button" className="button button-ghost button-small" onClick={onCancel}>
          取消
        </button>
      </div>
      {error ? (
        <p className="form-error" role="alert">
          {error}
        </p>
      ) : null}
    </form>
  );
}
