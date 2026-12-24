import { useEffect, useRef, useState, type ChangeEvent } from 'react';
import {
  MAX_SKILL_IMPORT_LENGTH,
  skillDraftOf,
  type Skill
} from '../../shared/skills';
import { getUserFacingErrorMessage } from '../error-message';
import { readPresetFileText, triggerPresetDownload } from '../presets/preset-file';
import { SkillCard } from './SkillCard';
import { SkillForm } from './SkillForm';
import { useSkills } from './SkillProvider';

type FormState = { mode: 'create' } | { mode: 'edit'; skillId: string };

export function SkillManagementPanel(): React.JSX.Element {
  const { skills, loading, error, actions } = useSkills();
  const [formState, setFormState] = useState<FormState | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const runAction = async (operation: () => Promise<void>, successNotice: string): Promise<void> => {
    setActionError(null);
    setNotice(null);
    try {
      await operation();
      if (mountedRef.current) setNotice(successNotice);
    } catch (actionFailure) {
      if (mountedRef.current) {
        setActionError(getUserFacingErrorMessage(actionFailure, '操作失败，请重试'));
      }
    }
  };

  const handleToggleEnabled = (skill: Skill, enabled: boolean): void => {
    void runAction(
      async () => {
        await actions.updateSkill(skill.id, { ...skillDraftOf(skill), enabled });
      },
      enabled ? `已启用技巧「${skill.name}」` : `已停用技巧「${skill.name}」`
    );
  };

  const handleDelete = (skill: Skill): void => {
    void runAction(async () => {
      await actions.deleteSkill(skill.id);
      if (formState?.mode === 'edit' && formState.skillId === skill.id) setFormState(null);
    }, `已删除技巧「${skill.name}」`);
  };

  const handleRestore = (skill: Skill): void => {
    void runAction(async () => {
      await actions.restoreSkill(skill.id);
      if (formState?.mode === 'edit' && formState.skillId === skill.id) setFormState(null);
    }, `已恢复默认技巧「${skill.name}」`);
  };

  const handleExport = (skill: Skill): void => {
    void runAction(async () => {
      const file = await actions.exportSkill(skill.id);
      triggerPresetDownload(file);
    }, `已导出技巧「${skill.name}」`);
  };

  const handleImport = async (event: ChangeEvent<HTMLInputElement>): Promise<void> => {
    const input = event.target;
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    setActionError(null);
    setNotice(null);
    if (file.size > MAX_SKILL_IMPORT_LENGTH) {
      setActionError('技巧文件过大');
      return;
    }
    try {
      const content = await readPresetFileText(file);
      await actions.importSkill(content);
      if (mountedRef.current) setNotice(`已导入技巧文件「${file.name}」`);
    } catch (importError) {
      if (mountedRef.current) {
        setActionError(getUserFacingErrorMessage(importError, '导入技巧失败'));
      }
    }
  };

  if (loading) {
    return (
      <p className="preset-mgmt-loading" role="status">
        正在载入技巧…
      </p>
    );
  }

  if (error !== null) {
    return (
      <div className="preset-mgmt-load-error" role="alert">
        <p>{getUserFacingErrorMessage(error, '无法载入技巧')}</p>
        <button
          type="button"
          className="button button-ghost"
          onClick={() => {
            void actions.reload();
          }}
        >
          重新载入
        </button>
      </div>
    );
  }

  const editingSkill =
    formState?.mode === 'edit'
      ? (skills.find((skill) => skill.id === formState.skillId) ?? null)
      : null;
  const enabledCount = skills.filter((skill) => skill.enabled).length;

  return (
    <div className="skill-mgmt-panel">
      <section className="preset-mgmt-toolbar" aria-label="技巧操作">
        <div className="preset-mgmt-toolbar-info">
          <p className="preset-mgmt-pin-summary">
            共 {skills.length} 个技巧 · 已启用 {enabledCount} 个
          </p>
          <p className="preset-mgmt-hint">
            自动触发技巧作为工具供模型按描述判断调用，也可在输入框技巧入口手动调用；手动触发技巧仅在输入框技巧入口提供。技巧仅提供提示词，不执行脚本或任意代码。
          </p>
        </div>
        <div className="preset-mgmt-toolbar-actions">
          <button
            type="button"
            className="button button-primary"
            onClick={() => {
              setActionError(null);
              setNotice(null);
              setFormState({ mode: 'create' });
            }}
          >
            新建技巧
          </button>
          <label className="preset-mgmt-import">
            <span className="preset-mgmt-import-label" aria-hidden="true">
              导入技巧
            </span>
            <input
              type="file"
              accept=".json,application/json"
              aria-label="导入技巧文件"
              className="preset-mgmt-file-input"
              onChange={(event) => {
                void handleImport(event);
              }}
            />
          </label>
        </div>
      </section>

      {actionError !== null ? (
        <p className="form-error preset-mgmt-alert" role="alert">
          {actionError}
        </p>
      ) : null}
      {notice !== null ? (
        <p className="preset-mgmt-status" role="status">
          {notice}
        </p>
      ) : null}

      {formState !== null ? (
        <section className="preset-mgmt-form-panel">
          <SkillForm
            key={formState.mode === 'edit' ? `edit-${formState.skillId}` : 'create'}
            mode={formState.mode}
            skill={formState.mode === 'edit' ? editingSkill : null}
            actions={actions}
            onCancel={() => setFormState(null)}
            onSaved={(mode, name) => {
              setFormState(null);
              setActionError(null);
              setNotice(mode === 'create' ? `已创建技巧「${name}」` : `已更新技巧「${name}」`);
            }}
          />
        </section>
      ) : null}

      {skills.length === 0 ? (
        <p className="preset-mgmt-empty">还没有技巧，点击「新建技巧」创建第一个技巧。</p>
      ) : (
        <ul className="preset-mgmt-grid skill-mgmt-grid">
          {skills.map((skill) => (
            <SkillCard
              key={skill.id}
              skill={skill}
              onToggleEnabled={handleToggleEnabled}
              onEdit={(next) => {
                setActionError(null);
                setNotice(null);
                setFormState({ mode: 'edit', skillId: next.id });
              }}
              onDelete={handleDelete}
              onRestore={handleRestore}
              onExport={handleExport}
            />
          ))}
        </ul>
      )}
    </div>
  );
}
