import { useCallback, useState, type ChangeEvent, type FormEvent } from 'react';
import type { Subject } from '../../../shared/timer';
import { getUserFacingErrorMessage } from '../../error-message';
import type { TimerControllerValue } from '../../timer/types';
import { InlineNameForm } from '../InlineNameForm';
import { DeleteSubjectDialog } from './DeleteSubjectDialog';

interface SubjectPanelProps {
  controller: TimerControllerValue;
}

export function SubjectPanel({ controller }: SubjectPanelProps): React.JSX.Element {
  const { subjects, selectedSubjectId } = controller;
  const locked = controller.status !== 'idle';
  const activeSubjectId = controller.activeSession?.subjectId ?? null;

  const [newName, setNewName] = useState('');
  const [addError, setAddError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<Subject | null>(null);

  const closeDelete = useCallback((): void => {
    setDeleteTarget(null);
  }, []);

  const handleDelete = useCallback(
    async (subjectId: string): Promise<void> => {
      await controller.deleteSubject(subjectId);
      setDeleteTarget(null);
      setEditingId((current) => (current === subjectId ? null : current));
    },
    [controller]
  );

  const handleSelectChange = (event: ChangeEvent<HTMLSelectElement>): void => {
    const value = event.target.value;
    void controller.selectSubject(value === '' ? null : value).catch(() => undefined);
  };

  const handleAdd = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    if (adding) return;
    setAdding(true);
    setAddError(null);
    try {
      await controller.addSubject(newName);
      setNewName('');
    } catch (addFailure) {
      setAddError(getUserFacingErrorMessage(addFailure, '新增科目失败，请重试'));
    } finally {
      setAdding(false);
    }
  };

  const handleRename = async (subjectId: string, name: string): Promise<void> => {
    await controller.renameSubject(subjectId, name);
    setEditingId((current) => (current === subjectId ? null : current));
  };

  return (
    <section className="timer-card timer-subject-card" aria-labelledby="timer-subject-heading">
      <div className="timer-card-head">
        <h2 id="timer-subject-heading" className="timer-card-title">
          科目
        </h2>
        <span className="timer-card-note">全局共享 · 仅用于计时与统计</span>
      </div>

      <div className="timer-subject-field">
        <label className="timer-field-label" htmlFor="timer-subject-select">
          学习科目
        </label>
        <select
          id="timer-subject-select"
          className="timer-select"
          value={selectedSubjectId ?? ''}
          disabled={locked}
          onChange={handleSelectChange}
        >
          <option value="">请选择科目</option>
          {subjects.map((subject) => (
            <option key={subject.id} value={subject.id}>
              {subject.name}
            </option>
          ))}
        </select>
        {locked ? <p className="timer-subject-locked">计时进行中或暂停中不可更换科目</p> : null}
      </div>

      {subjects.length === 0 ? (
        <p className="timer-empty-guidance">还没有科目，请先新增一个科目再开始计时</p>
      ) : (
        <ul className="timer-subject-list" aria-label="科目列表">
          {subjects.map((subject) => {
            const renameLocked = activeSubjectId === subject.id;
            const isEditing = editingId === subject.id && !renameLocked;
            const isSelected = selectedSubjectId === subject.id;
            if (isEditing) {
              return (
                <li key={subject.id} className="timer-subject-item timer-subject-item-editing">
                  <InlineNameForm
                    row
                    inputLabel="重命名科目"
                    initialValue={subject.name}
                    submitLabel="保存"
                    selectOnFocus
                    onSubmit={(name) => handleRename(subject.id, name)}
                    onCancel={() => setEditingId(null)}
                  />
                </li>
              );
            }
            return (
              <li
                key={subject.id}
                className={`timer-subject-item${isSelected ? ' timer-subject-item-selected' : ''}`}
              >
                <span className="timer-subject-name">{subject.name}</span>
                {isSelected ? <span className="timer-subject-tag">当前</span> : null}
                <div className="timer-subject-actions">
                  <button
                    type="button"
                    className="button button-ghost button-small timer-subject-action"
                    aria-label={`重命名科目 ${subject.name}`}
                    disabled={renameLocked}
                    title={renameLocked ? '计时进行中或暂停中不可重命名当前科目' : undefined}
                    onClick={() => {
                      if (renameLocked) return;
                      setAddError(null);
                      setEditingId(subject.id);
                    }}
                  >
                    重命名
                  </button>
                  <button
                    type="button"
                    className="button button-ghost button-small timer-subject-action timer-danger-text"
                    aria-label={`删除科目 ${subject.name}`}
                    onClick={() => setDeleteTarget(subject)}
                  >
                    删除
                  </button>
                </div>
              </li>
            );
          })}
        </ul>
      )}

      <form className="timer-add-form" noValidate onSubmit={(event) => void handleAdd(event)}>
        <label className="timer-field-label" htmlFor="timer-new-subject">
          新科目名称
        </label>
        <div className="timer-input-row">
          <input
            id="timer-new-subject"
            className="text-input"
            placeholder="例如：高等数学"
            value={newName}
            disabled={adding}
            onChange={(event) => setNewName(event.target.value)}
          />
          <button type="submit" className="button button-primary timer-add-button" disabled={adding}>
            新增科目
          </button>
        </div>
        {addError ? (
          <p className="form-error" role="alert">
            {addError}
          </p>
        ) : null}
      </form>

      {deleteTarget ? (
        <DeleteSubjectDialog subject={deleteTarget} onCancel={closeDelete} onDelete={handleDelete} />
      ) : null}
    </section>
  );
}
