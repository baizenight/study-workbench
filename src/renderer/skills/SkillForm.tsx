import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import {
  MAX_SKILL_DESCRIPTION_LENGTH,
  MAX_SKILL_INSTRUCTION_LENGTH,
  MAX_SKILL_NAME_LENGTH,
  SKILL_TRIGGERS,
  SKILL_TRIGGER_LABELS,
  type Skill,
  type SkillDraft,
  type SkillTrigger
} from '../../shared/skills';
import { getUserFacingErrorMessage } from '../error-message';
import type { SkillActions } from './SkillProvider';

export interface SkillFormProps {
  mode: 'create' | 'edit';
  skill: Skill | null;
  actions: Pick<SkillActions, 'createSkill' | 'updateSkill'>;
  onCancel(): void;
  onSaved(mode: 'create' | 'edit', name: string): void;
}

export function SkillForm({
  mode,
  skill,
  actions,
  onCancel,
  onSaved
}: SkillFormProps): React.JSX.Element {
  const [name, setName] = useState(skill?.name ?? '');
  const [description, setDescription] = useState(skill?.description ?? '');
  const [instruction, setInstruction] = useState(skill?.instruction ?? '');
  const [trigger, setTrigger] = useState<SkillTrigger>(skill?.trigger ?? 'auto');
  const [enabled, setEnabled] = useState(skill?.enabled ?? true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const handleSubmit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    if (submitting) return;
    setError(null);
    const trimmedName = name.trim();
    const trimmedDescription = description.trim();
    const trimmedInstruction = instruction.trim();
    if (trimmedName.length === 0) {
      setError('技巧名称不能为空');
      return;
    }
    if (trimmedDescription.length === 0) {
      setError('技巧描述不能为空');
      return;
    }
    if (trimmedInstruction.length === 0) {
      setError('技巧指令不能为空');
      return;
    }
    const draft: SkillDraft = {
      name: trimmedName,
      description: trimmedDescription,
      instruction: trimmedInstruction,
      trigger,
      enabled
    };
    setSubmitting(true);
    try {
      if (mode === 'edit' && skill) {
        await actions.updateSkill(skill.id, draft);
      } else {
        await actions.createSkill(draft);
      }
      if (mountedRef.current) {
        onSaved(mode, trimmedName);
      }
    } catch (submitError) {
      if (mountedRef.current) {
        setError(getUserFacingErrorMessage(submitError, '保存技巧失败'));
      }
    } finally {
      if (mountedRef.current) setSubmitting(false);
    }
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLFormElement>): void => {
    if (event.key === 'Escape' && !submitting) {
      event.preventDefault();
      onCancel();
    }
  };

  return (
    <form
      className="preset-mgmt-form skill-mgmt-form"
      aria-label={mode === 'edit' ? `编辑技巧 ${skill?.name ?? ''}` : '新建技巧'}
      onSubmit={(event) => {
        void handleSubmit(event);
      }}
      onKeyDown={handleKeyDown}
    >
      <div className="preset-mgmt-form-heading">
        <h3 className="preset-mgmt-form-title">
          {mode === 'edit' ? `编辑技巧「${skill?.name ?? ''}」` : '新建技巧'}
        </h3>
      </div>
      <div className="preset-mgmt-form-grid">
        <div className="preset-mgmt-field preset-mgmt-field-wide">
          <label className="preset-mgmt-field-label" htmlFor="skill-mgmt-name">
            名称
          </label>
          <input
            id="skill-mgmt-name"
            className="text-input"
            type="text"
            value={name}
            maxLength={MAX_SKILL_NAME_LENGTH}
            onChange={(event) => setName(event.target.value)}
            disabled={submitting}
          />
        </div>
        <div className="preset-mgmt-field preset-mgmt-field-wide">
          <label className="preset-mgmt-field-label" htmlFor="skill-mgmt-description">
            描述（自动触发时对模型可见）
          </label>
          <textarea
            id="skill-mgmt-description"
            className="preset-mgmt-textarea"
            rows={3}
            value={description}
            maxLength={MAX_SKILL_DESCRIPTION_LENGTH}
            onChange={(event) => setDescription(event.target.value)}
            disabled={submitting}
          />
          <p className="preset-mgmt-field-hint">
            自动触发技巧的描述会作为工具说明提供给模型，用于判断何时调用该技巧。
          </p>
        </div>
        <div className="preset-mgmt-field preset-mgmt-field-wide">
          <label className="preset-mgmt-field-label" htmlFor="skill-mgmt-instruction">
            指令内容（提示词）
          </label>
          <textarea
            id="skill-mgmt-instruction"
            className="preset-mgmt-textarea"
            rows={8}
            value={instruction}
            maxLength={MAX_SKILL_INSTRUCTION_LENGTH}
            onChange={(event) => setInstruction(event.target.value)}
            disabled={submitting}
          />
          <p className="preset-mgmt-field-hint">
            仅提示词型技巧：系统只把指令交给模型，绝不执行脚本或任意代码。
          </p>
        </div>
        <div className="preset-mgmt-field">
          <label className="preset-mgmt-field-label" htmlFor="skill-mgmt-trigger">
            触发方式
          </label>
          <select
            id="skill-mgmt-trigger"
            className="preset-mgmt-select"
            value={trigger}
            onChange={(event) => setTrigger(event.target.value as SkillTrigger)}
            disabled={submitting}
          >
            {SKILL_TRIGGERS.map((option) => (
              <option key={option} value={option}>
                {SKILL_TRIGGER_LABELS[option]}
              </option>
            ))}
          </select>
          <p className="preset-mgmt-field-hint">
            模型自动触发会进入模型工具列表，也可在输入框技巧入口手动调用；用户手动触发仅在输入框技巧入口提供。
          </p>
        </div>
        <div className="preset-mgmt-field">
          <span className="preset-mgmt-field-label">启用状态</span>
          <label className="preset-mgmt-checkbox-option" htmlFor="skill-mgmt-enabled">
            <input
              id="skill-mgmt-enabled"
              type="checkbox"
              checked={enabled}
              onChange={(event) => setEnabled(event.target.checked)}
              disabled={submitting}
            />
            <span>启用该技巧（停用后不进入运行时请求）</span>
          </label>
        </div>
      </div>
      {error !== null ? (
        <p className="form-error preset-mgmt-alert" role="alert">
          {error}
        </p>
      ) : null}
      <div className="preset-mgmt-form-actions">
        <button type="submit" className="button button-primary" disabled={submitting}>
          {mode === 'edit' ? '保存技巧' : '创建技巧'}
        </button>
        <button
          type="button"
          className="button button-ghost"
          onClick={onCancel}
          disabled={submitting}
        >
          取消
        </button>
      </div>
    </form>
  );
}
