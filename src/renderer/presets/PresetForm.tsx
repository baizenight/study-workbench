import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { ModelConfig } from '../../shared/domain';
import {
  PRESET_TOOL_IDS,
  PRESET_TOOL_LABELS,
  type Preset,
  type PresetDraft,
  type PresetToolId
} from '../../shared/presets';
import { getUserFacingErrorMessage } from '../error-message';
import type { PresetActions } from './PresetProvider';

interface PresetFormProps {
  mode: 'create' | 'edit';
  preset: Preset | null;
  modelConfigs: readonly ModelConfig[];
  actions: PresetActions;
  onCancel: () => void;
  onSaved: (mode: 'create' | 'edit') => void;
}

function splitLines(value: string): string[] {
  return value
    .split(/\r?\n/)
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
}

function parseMaxCharacters(raw: string): { ok: true; value: number | null } | { ok: false } {
  const trimmed = raw.trim();
  if (trimmed.length === 0) return { ok: true, value: null };
  if (!/^\d+$/.test(trimmed)) return { ok: false };
  const value = Number(trimmed);
  if (!Number.isSafeInteger(value) || value <= 0) return { ok: false };
  return { ok: true, value };
}

export function PresetForm({
  mode,
  preset,
  modelConfigs,
  actions,
  onCancel,
  onSaved
}: PresetFormProps): React.JSX.Element {
  const [name, setName] = useState(preset?.name ?? '');
  const [description, setDescription] = useState(preset?.description ?? '');
  const [icon, setIcon] = useState(preset?.icon ?? '');
  const [prompt, setPrompt] = useState(preset?.prompt ?? '');
  const [selectedTools, setSelectedTools] = useState<PresetToolId[]>(
    preset ? [...preset.tools] : []
  );
  const [maxCharacters, setMaxCharacters] = useState(
    preset?.outputConstraints.maxCharacters == null
      ? ''
      : String(preset.outputConstraints.maxCharacters)
  );
  const [contentLimits, setContentLimits] = useState(
    preset?.outputConstraints.contentLimits ?? ''
  );
  const [style, setStyle] = useState(preset?.outputConstraints.style ?? '');
  const [mustInclude, setMustInclude] = useState(
    (preset?.outputConstraints.mustInclude ?? []).join('\n')
  );
  const [mustAvoid, setMustAvoid] = useState(
    (preset?.outputConstraints.mustAvoid ?? []).join('\n')
  );
  const [defaultModelConfigId, setDefaultModelConfigId] = useState(
    preset?.defaultModelConfigId ?? ''
  );
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const isEdit = mode === 'edit';
  const modelOptions = modelConfigs.map((config) => ({ id: config.id, label: config.name }));
  if (
    defaultModelConfigId !== '' &&
    !modelConfigs.some((config) => config.id === defaultModelConfigId)
  ) {
    modelOptions.push({
      id: defaultModelConfigId,
      label: `未知模型（${defaultModelConfigId}）`
    });
  }

  const clearSubmitError = (): void => {
    setSubmitError(null);
  };

  const toggleTool = (tool: PresetToolId, checked: boolean): void => {
    setSelectedTools((current) => {
      const next = new Set(current);
      if (checked) next.add(tool);
      else next.delete(tool);
      return PRESET_TOOL_IDS.filter((toolId) => next.has(toolId));
    });
    clearSubmitError();
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    if (submitting) return;
    setSubmitError(null);

    const parsedMax = parseMaxCharacters(maxCharacters);
    if (!parsedMax.ok) {
      setSubmitError('回答长度上限必须为正整数');
      return;
    }

    const draft: PresetDraft = {
      name,
      description,
      icon,
      prompt,
      tools: PRESET_TOOL_IDS.filter((tool) => selectedTools.includes(tool)),
      outputConstraints: {
        maxCharacters: parsedMax.value,
        contentLimits,
        style,
        mustInclude: splitLines(mustInclude),
        mustAvoid: splitLines(mustAvoid)
      },
      defaultModelConfigId: defaultModelConfigId === '' ? null : defaultModelConfigId
    };

    setSubmitting(true);
    try {
      if (preset) {
        await actions.updatePreset(preset.id, draft);
      } else {
        await actions.createPreset(draft);
      }
      if (!mounted.current) return;
      onSaved(mode);
    } catch (error) {
      if (mounted.current) {
        setSubmitError(getUserFacingErrorMessage(error, '无法保存预设'));
        setSubmitting(false);
      }
    }
  };

  return (
    <form
      className="preset-mgmt-form"
      aria-labelledby="preset-mgmt-form-title"
      noValidate
      onSubmit={(event) => void handleSubmit(event)}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && !submitting) {
          event.stopPropagation();
          onCancel();
        }
      }}
    >
      <div className="preset-mgmt-form-heading">
        <h2 id="preset-mgmt-form-title" className="preset-mgmt-form-title">
          {isEdit ? '编辑预设' : '新建预设'}
        </h2>
        {isEdit && preset ? (
          <p className="preset-mgmt-field-hint">正在编辑「{preset.name}」，保存后立即生效。</p>
        ) : null}
      </div>

      <div className="preset-mgmt-form-grid">
        <div className="preset-mgmt-field">
          <label className="preset-mgmt-field-label" htmlFor="preset-mgmt-name">
            预设名称
          </label>
          <input
            id="preset-mgmt-name"
            className="text-input"
            type="text"
            value={name}
            placeholder="例如：物理专项"
            autoFocus
            disabled={submitting}
            onChange={(event) => {
              setName(event.target.value);
              clearSubmitError();
            }}
          />
        </div>

        <div className="preset-mgmt-field">
          <label className="preset-mgmt-field-label" htmlFor="preset-mgmt-icon">
            预设图标
          </label>
          <input
            id="preset-mgmt-icon"
            className="text-input"
            type="text"
            value={icon}
            placeholder="可选，例如：物（留空取名称首字）"
            disabled={submitting}
            onChange={(event) => {
              setIcon(event.target.value);
              clearSubmitError();
            }}
          />
        </div>

        <div className="preset-mgmt-field preset-mgmt-field-wide">
          <label className="preset-mgmt-field-label" htmlFor="preset-mgmt-description">
            预设描述
          </label>
          <input
            id="preset-mgmt-description"
            className="text-input"
            type="text"
            value={description}
            placeholder="简要说明该预设适合的学习场景"
            disabled={submitting}
            onChange={(event) => {
              setDescription(event.target.value);
              clearSubmitError();
            }}
          />
        </div>

        <div className="preset-mgmt-field preset-mgmt-field-wide">
          <label className="preset-mgmt-field-label" htmlFor="preset-mgmt-prompt">
            学习策略提示词
          </label>
          <textarea
            id="preset-mgmt-prompt"
            className="preset-mgmt-textarea"
            rows={6}
            value={prompt}
            placeholder="支持 Markdown，描述该预设的学习策略与回答要求"
            aria-describedby="preset-mgmt-prompt-hint"
            disabled={submitting}
            onChange={(event) => {
              setPrompt(event.target.value);
              clearSubmitError();
            }}
          />
          <p id="preset-mgmt-prompt-hint" className="preset-mgmt-field-hint">
            必填，支持 Markdown。
          </p>
        </div>

        <fieldset className="preset-mgmt-tools-fieldset preset-mgmt-field-wide">
          <legend className="preset-mgmt-field-label">工具权限</legend>
          <div className="preset-mgmt-tools-options">
            {PRESET_TOOL_IDS.map((tool) => (
              <label key={tool} className="preset-mgmt-checkbox-option">
                <input
                  type="checkbox"
                  checked={selectedTools.includes(tool)}
                  disabled={submitting}
                  onChange={(event) => toggleTool(tool, event.target.checked)}
                />
                {`工具权限：${PRESET_TOOL_LABELS[tool]}`}
              </label>
            ))}
          </div>
          <p className="preset-mgmt-field-hint">
            仅勾选该预设实际需要的工具权限；未勾选的工具不会提供给模型。
          </p>
        </fieldset>

        <div className="preset-mgmt-field">
          <label className="preset-mgmt-field-label" htmlFor="preset-mgmt-max-characters">
            回答长度上限（字符，留空表示不限）
          </label>
          <input
            id="preset-mgmt-max-characters"
            className="text-input"
            type="number"
            min={1}
            step={1}
            inputMode="numeric"
            value={maxCharacters}
            placeholder="留空表示不限"
            disabled={submitting}
            onChange={(event) => {
              setMaxCharacters(event.target.value);
              clearSubmitError();
            }}
          />
        </div>

        <div className="preset-mgmt-field">
          <label className="preset-mgmt-field-label" htmlFor="preset-mgmt-default-model">
            默认模型覆盖
          </label>
          <select
            id="preset-mgmt-default-model"
            className="text-input preset-mgmt-select"
            value={defaultModelConfigId}
            disabled={submitting}
            onChange={(event) => {
              setDefaultModelConfigId(event.target.value);
              clearSubmitError();
            }}
          >
            <option value="">跟随全局/对话选择（留空）</option>
            {modelOptions.map((option) => (
              <option key={option.id} value={option.id}>
                {option.label}
              </option>
            ))}
          </select>
          <p className="preset-mgmt-field-hint">
            留空时跟随全局或对话中的模型选择；选择后该预设优先使用指定模型。
          </p>
        </div>

        <div className="preset-mgmt-field preset-mgmt-field-wide">
          <label className="preset-mgmt-field-label" htmlFor="preset-mgmt-content-limits">
            输出内容限制
          </label>
          <textarea
            id="preset-mgmt-content-limits"
            className="preset-mgmt-textarea"
            rows={3}
            value={contentLimits}
            placeholder="例如：只保留核心考点与例题，不展开长篇背景"
            disabled={submitting}
            onChange={(event) => {
              setContentLimits(event.target.value);
              clearSubmitError();
            }}
          />
        </div>

        <div className="preset-mgmt-field preset-mgmt-field-wide">
          <label className="preset-mgmt-field-label" htmlFor="preset-mgmt-style">
            回答风格
          </label>
          <textarea
            id="preset-mgmt-style"
            className="preset-mgmt-textarea"
            rows={2}
            value={style}
            placeholder="例如：严谨、条理清晰，循序渐进"
            disabled={submitting}
            onChange={(event) => {
              setStyle(event.target.value);
              clearSubmitError();
            }}
          />
        </div>

        <div className="preset-mgmt-field">
          <label className="preset-mgmt-field-label" htmlFor="preset-mgmt-must-include">
            必含项
          </label>
          <textarea
            id="preset-mgmt-must-include"
            className="preset-mgmt-textarea"
            rows={3}
            value={mustInclude}
            placeholder={'每行一项，例如：\n关键公式\n完整例题'}
            aria-describedby="preset-mgmt-must-include-hint"
            disabled={submitting}
            onChange={(event) => {
              setMustInclude(event.target.value);
              clearSubmitError();
            }}
          />
          <p id="preset-mgmt-must-include-hint" className="preset-mgmt-field-hint">
            每行一项，保存时自动去除空行。
          </p>
        </div>

        <div className="preset-mgmt-field">
          <label className="preset-mgmt-field-label" htmlFor="preset-mgmt-must-avoid">
            禁止项
          </label>
          <textarea
            id="preset-mgmt-must-avoid"
            className="preset-mgmt-textarea"
            rows={3}
            value={mustAvoid}
            placeholder={'每行一项，例如：\n跳过推导步骤'}
            aria-describedby="preset-mgmt-must-avoid-hint"
            disabled={submitting}
            onChange={(event) => {
              setMustAvoid(event.target.value);
              clearSubmitError();
            }}
          />
          <p id="preset-mgmt-must-avoid-hint" className="preset-mgmt-field-hint">
            每行一项，保存时自动去除空行。
          </p>
        </div>
      </div>

      {submitError ? (
        <p className="form-error preset-mgmt-alert" role="alert">
          {submitError}
        </p>
      ) : null}

      <div className="preset-mgmt-form-actions">
        <button
          type="submit"
          className="button button-primary"
          disabled={submitting}
          aria-busy={submitting || undefined}
        >
          {isEdit ? '保存预设' : '创建预设'}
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
