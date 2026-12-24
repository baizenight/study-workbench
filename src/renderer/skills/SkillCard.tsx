import {
  SKILL_TRIGGER_LABELS,
  SKILL_TRIGGER_SHORT_LABELS,
  type Skill
} from '../../shared/skills';

export interface SkillCardProps {
  skill: Skill;
  onToggleEnabled(skill: Skill, enabled: boolean): void;
  onEdit(skill: Skill): void;
  onDelete(skill: Skill): void;
  onRestore(skill: Skill): void;
  onExport(skill: Skill): void;
}

function instructionPreview(instruction: string): string {
  const compact = instruction.replace(/\s+/g, ' ').trim();
  const chars = Array.from(compact);
  return chars.length > 90 ? `${chars.slice(0, 90).join('')}…` : compact;
}

export function SkillCard({
  skill,
  onToggleEnabled,
  onEdit,
  onDelete,
  onRestore,
  onExport
}: SkillCardProps): React.JSX.Element {
  const icon = Array.from(skill.name.trim())[0] ?? '技';
  return (
    <li className="preset-mgmt-card-item">
      <article
        className={`preset-mgmt-card skill-mgmt-card${skill.enabled ? '' : ' skill-mgmt-card-disabled'}`}
        aria-label={skill.name}
      >
        <header className="preset-mgmt-card-header">
          <div className="preset-mgmt-card-heading">
            <span className="preset-mgmt-icon" aria-hidden="true">
              {icon}
            </span>
            <div>
              <h3 className="preset-mgmt-card-title">{skill.name}</h3>
              <div className="skill-mgmt-badges">
                <span className="badge preset-mgmt-badge">{skill.builtin ? '内置' : '自定义'}</span>
                <span className="badge preset-mgmt-badge skill-mgmt-trigger-badge">
                  {SKILL_TRIGGER_SHORT_LABELS[skill.trigger]}
                </span>
                <span className="badge preset-mgmt-badge skill-mgmt-state-badge">
                  {skill.enabled ? '已启用' : '已停用'}
                </span>
              </div>
            </div>
          </div>
          <label className="preset-mgmt-pin-toggle skill-mgmt-enable-toggle">
            <input
              type="checkbox"
              checked={skill.enabled}
              aria-label={`启用 ${skill.name}`}
              onChange={(event) => onToggleEnabled(skill, event.target.checked)}
            />
            <span>{skill.enabled ? '已启用' : '已停用'}</span>
          </label>
        </header>
        <p className="preset-mgmt-description">{skill.description}</p>
        <dl className="preset-mgmt-meta">
          <div className="preset-mgmt-meta-row">
            <dt className="preset-mgmt-meta-label">触发方式</dt>
            <dd className="preset-mgmt-meta-value">{SKILL_TRIGGER_LABELS[skill.trigger]}</dd>
          </div>
          <div className="preset-mgmt-meta-row preset-mgmt-meta-row-wide">
            <dt className="preset-mgmt-meta-label">指令内容</dt>
            <dd className="preset-mgmt-meta-value skill-mgmt-instruction-preview">
              {instructionPreview(skill.instruction)}
            </dd>
          </div>
        </dl>
        <footer className="preset-mgmt-actions">
          <button
            type="button"
            className="button button-ghost button-small"
            aria-label={`编辑 ${skill.name}`}
            onClick={() => onEdit(skill)}
          >
            编辑
          </button>
          {skill.builtin ? (
            <button
              type="button"
              className="button button-ghost button-small"
              aria-label={`恢复默认 ${skill.name}`}
              onClick={() => onRestore(skill)}
            >
              恢复默认
            </button>
          ) : (
            <button
              type="button"
              className="button button-ghost button-small"
              aria-label={`删除 ${skill.name}`}
              onClick={() => onDelete(skill)}
            >
              删除
            </button>
          )}
          <button
            type="button"
            className="button button-ghost button-small"
            aria-label={`导出 ${skill.name}`}
            onClick={() => onExport(skill)}
          >
            导出
          </button>
        </footer>
      </article>
    </li>
  );
}
