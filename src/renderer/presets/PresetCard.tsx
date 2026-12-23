import { PRESET_TOOL_LABELS, type Preset } from '../../shared/presets';

interface PresetCardProps {
  preset: Preset;
  pinned: boolean;
  pinnedCount: number;
  defaultModelLabel: string;
  onTogglePin: (preset: Preset) => void;
  onEdit: (preset: Preset) => void;
  onCopy: (preset: Preset) => void;
  onDelete: (preset: Preset) => void;
  onRestore: (preset: Preset) => void;
  onExport: (preset: Preset) => void;
}

function formatListLabel(items: readonly string[]): string {
  return items.length > 0 ? items.join('；') : '无';
}

export function PresetCard({
  preset,
  pinned,
  pinnedCount,
  defaultModelLabel,
  onTogglePin,
  onEdit,
  onCopy,
  onDelete,
  onRestore,
  onExport
}: PresetCardProps): React.JSX.Element {
  const constraints = preset.outputConstraints;
  const trimmedIcon = preset.icon.trim();
  const fallbackIcon = Array.from(preset.name.trim())[0] ?? '预';
  const iconText = trimmedIcon.length > 0 ? preset.icon : fallbackIcon;
  const pinDisabled = !pinned && pinnedCount >= 3;
  const maxCharactersLabel =
    constraints.maxCharacters === null ? '不限' : `${constraints.maxCharacters} 字符`;

  return (
    <li className="preset-mgmt-card-item">
      <article className="preset-mgmt-card" aria-label={preset.name}>
        <header className="preset-mgmt-card-header">
          <div className="preset-mgmt-card-heading">
            <span className="preset-mgmt-icon" aria-hidden="true">
              {iconText}
            </span>
            <div className="preset-mgmt-card-title-group">
              <h3 className="preset-mgmt-card-title">{preset.name}</h3>
              <span className="badge preset-mgmt-badge">
                {preset.builtin ? '内置' : '自定义'}
              </span>
            </div>
          </div>
          <label
            className={
              pinDisabled
                ? 'preset-mgmt-pin-toggle preset-mgmt-pin-toggle-disabled'
                : 'preset-mgmt-pin-toggle'
            }
          >
            <input
              type="checkbox"
              checked={pinned}
              disabled={pinDisabled}
              title={pinDisabled ? '最多置顶 3 个预设' : undefined}
              aria-label={`置顶 ${preset.name}`}
              onChange={() => onTogglePin(preset)}
            />
            <span aria-hidden="true">{pinned ? '已置顶' : '置顶'}</span>
          </label>
        </header>

        <p className="preset-mgmt-description">{preset.description || '暂无描述'}</p>

        <div className="preset-mgmt-tools">
          <span className="preset-mgmt-tools-label">工具权限</span>
          {preset.tools.length > 0 ? (
            <ul className="preset-mgmt-tool-list">
              {preset.tools.map((tool) => (
                <li key={tool} className="preset-mgmt-tool-chip">
                  {PRESET_TOOL_LABELS[tool]}
                </li>
              ))}
            </ul>
          ) : (
            <span className="preset-mgmt-tools-empty">未启用工具</span>
          )}
        </div>

        <dl className="preset-mgmt-meta">
          <div className="preset-mgmt-meta-row">
            <dt className="preset-mgmt-meta-label">回答长度上限</dt>
            <dd className="preset-mgmt-meta-value">{maxCharactersLabel}</dd>
          </div>
          <div className="preset-mgmt-meta-row">
            <dt className="preset-mgmt-meta-label">默认模型覆盖</dt>
            <dd className="preset-mgmt-meta-value">{defaultModelLabel}</dd>
          </div>
          <div className="preset-mgmt-meta-row preset-mgmt-meta-row-wide">
            <dt className="preset-mgmt-meta-label">输出内容限制</dt>
            <dd className="preset-mgmt-meta-value">{constraints.contentLimits || '未设置'}</dd>
          </div>
          <div className="preset-mgmt-meta-row preset-mgmt-meta-row-wide">
            <dt className="preset-mgmt-meta-label">回答风格</dt>
            <dd className="preset-mgmt-meta-value">{constraints.style || '未设置'}</dd>
          </div>
          <div className="preset-mgmt-meta-row preset-mgmt-meta-row-wide">
            <dt className="preset-mgmt-meta-label">必含项</dt>
            <dd className="preset-mgmt-meta-value">
              {formatListLabel(constraints.mustInclude)}
            </dd>
          </div>
          <div className="preset-mgmt-meta-row preset-mgmt-meta-row-wide">
            <dt className="preset-mgmt-meta-label">禁止项</dt>
            <dd className="preset-mgmt-meta-value">{formatListLabel(constraints.mustAvoid)}</dd>
          </div>
        </dl>

        <div className="preset-mgmt-actions">
          <button
            type="button"
            className="button button-ghost button-small"
            aria-label={`编辑 ${preset.name}`}
            onClick={() => onEdit(preset)}
          >
            编辑
          </button>
          <button
            type="button"
            className="button button-ghost button-small"
            aria-label={`复制 ${preset.name}`}
            onClick={() => onCopy(preset)}
          >
            复制
          </button>
          {preset.builtin ? (
            <button
              type="button"
              className="button button-ghost button-small"
              aria-label={`恢复默认 ${preset.name}`}
              onClick={() => onRestore(preset)}
            >
              恢复默认
            </button>
          ) : (
            <button
              type="button"
              className="button button-danger button-small"
              aria-label={`删除 ${preset.name}`}
              onClick={() => onDelete(preset)}
            >
              删除
            </button>
          )}
          <button
            type="button"
            className="button button-ghost button-small"
            aria-label={`导出 ${preset.name}`}
            onClick={() => onExport(preset)}
          >
            导出
          </button>
        </div>
      </article>
    </li>
  );
}
