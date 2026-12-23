import { useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import type {
  CreateModelConfigRequest,
  TestModelConnectionRequest,
  UpdateModelConfigRequest
} from '../../../../shared/contract';
import {
  MODEL_CAPABILITIES,
  type ConnectionTestResult,
  type ModelCapability,
  type ModelConfig
} from '../../../../shared/domain';
import {
  MAX_API_KEY_LENGTH,
  MAX_BASE_URL_LENGTH,
  MAX_MODEL_CONFIG_NAME_LENGTH,
  MAX_MODEL_NAME_LENGTH,
  PROVIDER_TEMPLATES,
  findProviderTemplate,
  type ProviderTemplateId
} from '../../../../shared/providers';
import type { WorkbenchActions } from '../../../actions';
import { getUserFacingErrorMessage } from '../../../error-message';
import { useIsMounted } from './useIsMounted';

interface ModelConfigFormBaseProps {
  actions: WorkbenchActions;
  onCancel: () => void;
  onSaved: (kind: 'created' | 'updated') => void;
}

export type ModelConfigFormProps =
  | (ModelConfigFormBaseProps & { mode: 'create'; editingConfig?: null })
  | (ModelConfigFormBaseProps & { mode: 'edit'; editingConfig: ModelConfig });

type TestFeedback =
  | { kind: 'ok'; message: string }
  | { kind: 'error'; message: string };

export function ModelConfigForm(props: ModelConfigFormProps): React.JSX.Element {
  const { mode, actions, onCancel, onSaved } = props;
  const editingConfig = props.editingConfig ?? null;
  const isEdit = mode === 'edit';

  const initialTemplateId: ProviderTemplateId = editingConfig?.providerTemplateId ?? 'openai';
  const initialTemplate = findProviderTemplate(initialTemplateId);

  const [name, setName] = useState(editingConfig?.name ?? '');
  const [providerTemplateId, setProviderTemplateId] = useState<ProviderTemplateId>(initialTemplateId);
  const [baseUrl, setBaseUrl] = useState(editingConfig?.baseUrl ?? initialTemplate?.defaultBaseUrl ?? '');
  const [model, setModel] = useState(editingConfig?.model ?? initialTemplate?.suggestedModels[0] ?? '');
  const [apiKey, setApiKey] = useState('');
  const [capabilities, setCapabilities] = useState<readonly ModelCapability[]>(
    editingConfig?.capabilities ?? []
  );
  const [clearSavedKey, setClearSavedKey] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [testPending, setTestPending] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [testFeedback, setTestFeedback] = useState<TestFeedback | null>(null);
  const mounted = useIsMounted();
  const testRunRef = useRef(0);
  const previousFocusRef = useRef<HTMLElement | null>(null);

  useLayoutEffect(() => {
    previousFocusRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    return () => {
      const previousFocus = previousFocusRef.current;
      if (previousFocus && previousFocus.isConnected) {
        previousFocus.focus();
      }
    };
  }, []);

  const invalidateTest = (): void => {
    testRunRef.current += 1;
    setTestPending(false);
    setTestFeedback(null);
  };

  const template = findProviderTemplate(providerTemplateId);
  const suggestedModels = template?.suggestedModels ?? [];
  const hasSavedKey = editingConfig?.hasApiKey === true;
  const requiresApiKey = template?.requiresApiKey ?? false;
  const trimmedKey = apiKey.trim();
  const comparableBaseUrl = baseUrl.trim().replace(/\/+$/, '');
  const endpointChanged =
    editingConfig !== null &&
    (providerTemplateId !== editingConfig.providerTemplateId ||
      comparableBaseUrl !== editingConfig.baseUrl);
  const savedKeyInvalidatedByEndpoint = hasSavedKey && endpointChanged && !clearSavedKey;
  const requiresKeyReentry = savedKeyInvalidatedByEndpoint && requiresApiKey && trimmedKey.length === 0;

  const apiKeyPlaceholder = hasSavedKey
    ? requiresKeyReentry
      ? '请重新填写 API Key'
      : '已保存，留空保持不变'
    : requiresApiKey
      ? '请输入 API Key'
      : '可选（本地服务可留空）';
  let apiKeyHint: string;
  if (clearSavedKey) {
    apiKeyHint = '保存后将清除已保存的 API Key（不会回显）。';
  } else if (requiresKeyReentry) {
    apiKeyHint = '修改服务商或 Base URL 后需重新填写 API Key；旧 Key 不会发送到新端点。';
  } else if (savedKeyInvalidatedByEndpoint) {
    apiKeyHint = '修改服务商或 Base URL 后，保存将移除已保存的 API Key；如需继续使用请重新填写。';
  } else if (hasSavedKey) {
    apiKeyHint = '已保存 API Key（不回显）。留空将保留原 Key，填写则替换。';
  } else if (requiresApiKey) {
    apiKeyHint = '该服务商需要 API Key，保存后由系统凭据管理器保管，不会回显。';
  } else {
    apiKeyHint = '可不填 API Key；如填写，同样由系统凭据管理器保管，不会回显。';
  }
  const baseUrlHint =
    '远程服务必须使用 https；http 仅支持 localhost、127.0.0.1、::1 或局域网私有地址（如本机/局域网 Ollama），请勿在公网 http 端点填写 API Key。';
  const baseUrlIsHttp = baseUrl.trim().toLowerCase().startsWith('http://');
  const modelPlaceholder = suggestedModels[0] ?? '例如：gpt-4o-mini';

  const handleTemplateChange = (value: string): void => {
    const nextTemplate = findProviderTemplate(value);
    if (!nextTemplate) return;
    const previousTemplate = findProviderTemplate(providerTemplateId);
    const previousSuggested = previousTemplate?.suggestedModels[0];
    setProviderTemplateId(nextTemplate.id);
    setBaseUrl(nextTemplate.defaultBaseUrl);
    setModel((current) => {
      if (current.trim().length === 0 || (previousSuggested !== undefined && current === previousSuggested)) {
        return nextTemplate.suggestedModels[0] ?? '';
      }
      return current;
    });
    invalidateTest();
    setSubmitError(null);
  };

  const toggleCapability = (capability: ModelCapability, checked: boolean): void => {
    setCapabilities((current) => {
      const next = new Set(current);
      if (checked) next.add(capability);
      else next.delete(capability);
      return MODEL_CAPABILITIES.filter((item) => next.has(item));
    });
  };

  const handleTestConnection = async (): Promise<void> => {
    if (submitting || testPending) return;
    const runId = ++testRunRef.current;
    setTestFeedback(null);
    setSubmitError(null);
    setTestPending(true);
    try {
      const request: TestModelConnectionRequest = {
        providerTemplateId,
        baseUrl,
        model,
        ...(trimmedKey.length > 0 ? { apiKey: trimmedKey } : {}),
        ...(editingConfig && !clearSavedKey ? { configId: editingConfig.id } : {})
      };
      const result: ConnectionTestResult = await actions.testModelConnection(request);
      if (mounted.current && runId === testRunRef.current) {
        setTestFeedback(
          result.ok
            ? { kind: 'ok', message: result.message }
            : { kind: 'error', message: result.message }
        );
      }
    } catch (error) {
      if (mounted.current && runId === testRunRef.current) {
        setTestFeedback({ kind: 'error', message: getUserFacingErrorMessage(error) });
      }
    } finally {
      if (mounted.current && runId === testRunRef.current) {
        setTestPending(false);
      }
    }
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    if (submitting || testPending) return;
    if (requiresKeyReentry) {
      setTestFeedback(null);
      setSubmitError('修改服务商或 Base URL 后，请重新填写 API Key');
      return;
    }
    testRunRef.current += 1;
    setTestPending(false);
    setSubmitError(null);
    setTestFeedback(null);
    setSubmitting(true);
    try {
      if (editingConfig) {
        const input: UpdateModelConfigRequest = {
          id: editingConfig.id,
          name,
          providerTemplateId,
          baseUrl,
          model,
          capabilities: [...capabilities],
          ...(trimmedKey.length > 0 ? { apiKey: trimmedKey } : {}),
          ...(clearSavedKey ? { clearApiKey: true } : {})
        };
        await actions.updateModelConfig(input);
      } else {
        const input: CreateModelConfigRequest = {
          name,
          providerTemplateId,
          baseUrl,
          model,
          capabilities: [...capabilities],
          ...(trimmedKey.length > 0 ? { apiKey: trimmedKey } : {})
        };
        await actions.createModelConfig(input);
      }
      if (!mounted.current) return;
      setApiKey('');
      onSaved(editingConfig ? 'updated' : 'created');
    } catch (error) {
      if (mounted.current) {
        setSubmitError(getUserFacingErrorMessage(error));
        setSubmitting(false);
      }
    }
  };

  return (
    <form
      className="model-config-form"
      onSubmit={(event) => void handleSubmit(event)}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && !submitting) {
          event.stopPropagation();
          onCancel();
        }
      }}
      noValidate
      aria-labelledby="model-config-form-title"
    >
      <h3 id="model-config-form-title" className="model-config-form-title">
        {isEdit ? '编辑模型配置' : '添加模型配置'}
      </h3>

      {/* HTML maxlength 按 UTF-16 码元计数，而后端对名称/模型名校验按码点计数：
          放宽为 2 倍上限以支持 emoji 等辅助平面字符，超限仍由后端返回可读错误。 */}
      <div className="model-config-form-grid">
        <div className="model-field">
          <label className="model-field-label" htmlFor="model-config-name">
            配置名称
          </label>
          <input
            id="model-config-name"
            className="text-input"
            type="text"
            value={name}
            maxLength={MAX_MODEL_CONFIG_NAME_LENGTH * 2}
            placeholder="例如：DeepSeek 主力"
            autoFocus
            onChange={(event) => {
              setName(event.target.value);
              invalidateTest();
              setSubmitError(null);
            }}
          />
        </div>

        <div className="model-field">
          <label className="model-field-label" htmlFor="model-config-template">
            服务商模板
          </label>
          <select
            id="model-config-template"
            className="text-input model-select"
            value={providerTemplateId}
            onChange={(event) => handleTemplateChange(event.target.value)}
          >
            {PROVIDER_TEMPLATES.map((item) => (
              <option key={item.id} value={item.id}>
                {item.label}
              </option>
            ))}
          </select>
          {template ? <p className="model-field-hint">{template.description}</p> : null}
        </div>

        <div className="model-field model-field-wide">
          <label className="model-field-label" htmlFor="model-config-base-url">
            Base URL
          </label>
          <input
            id="model-config-base-url"
            className="text-input"
            type="text"
            value={baseUrl}
            maxLength={MAX_BASE_URL_LENGTH}
            placeholder="https://api.example.com/v1"
            spellCheck={false}
            aria-describedby="model-config-base-url-hint"
            onChange={(event) => {
              setBaseUrl(event.target.value);
              invalidateTest();
              setSubmitError(null);
            }}
          />
          <p
            id="model-config-base-url-hint"
            className={
              baseUrlIsHttp
                ? 'model-field-hint model-field-hint-warning'
                : 'model-field-hint'
            }
          >
            {baseUrlHint}
          </p>
        </div>

        <div className="model-field">
          <label className="model-field-label" htmlFor="model-config-model">
            模型名
          </label>
          <input
            id="model-config-model"
            className="text-input"
            type="text"
            value={model}
            maxLength={MAX_MODEL_NAME_LENGTH * 2}
            placeholder={modelPlaceholder}
            list="model-suggestions"
            spellCheck={false}
            onChange={(event) => {
              setModel(event.target.value);
              invalidateTest();
              setSubmitError(null);
            }}
          />
          <datalist id="model-suggestions">
            {suggestedModels.map((suggestion) => (
              <option key={suggestion} value={suggestion} />
            ))}
          </datalist>
          {suggestedModels.length > 0 ? (
            <p className="model-field-hint">建议模型：{suggestedModels.join('、')}</p>
          ) : null}
        </div>

        <div className="model-field">
          <label className="model-field-label" htmlFor="model-config-api-key">
            API Key
          </label>
          <input
            id="model-config-api-key"
            className="text-input"
            type="password"
            autoComplete="off"
            value={apiKey}
            maxLength={MAX_API_KEY_LENGTH}
            placeholder={apiKeyPlaceholder}
            disabled={clearSavedKey}
            aria-describedby="model-config-api-key-hint"
            onChange={(event) => {
              setApiKey(event.target.value);
              invalidateTest();
              setSubmitError(null);
            }}
          />
          <p id="model-config-api-key-hint" className="model-field-hint">
            {apiKeyHint}
          </p>
          {isEdit && hasSavedKey ? (
            <label className="model-clear-key-toggle">
              <input
                type="checkbox"
                checked={clearSavedKey}
                disabled={submitting}
                onChange={(event) => {
                  const checked = event.target.checked;
                  setClearSavedKey(checked);
                  if (checked) setApiKey('');
                  invalidateTest();
                  setSubmitError(null);
                }}
              />
              清除已保存的 API Key
            </label>
          ) : null}
        </div>

        <fieldset className="model-field model-field-wide model-capabilities-fieldset">
          <legend className="model-field-label">模型能力（用于资料库消化）</legend>
          <div className="model-capabilities-options">
            {MODEL_CAPABILITIES.map((capability) => (
              <label key={capability} className="model-clear-key-toggle model-capability-option">
                <input
                  type="checkbox"
                  checked={capabilities.includes(capability)}
                  disabled={submitting}
                  onChange={(event) => {
                    toggleCapability(capability, event.target.checked);
                    invalidateTest();
                    setSubmitError(null);
                  }}
                />
                {capability === 'vision'
                  ? '视觉理解（图片识别 / 扫描件 OCR）'
                  : '音频转写（音频 / 视频）'}
              </label>
            ))}
          </div>
          <p className="model-field-hint">
            仅勾选模型实际支持的能力；未勾选视觉或音频转写时，对应资料会显示清晰的失败原因，不会发送给模型。
          </p>
        </fieldset>
      </div>

      {testFeedback ? (
        <p
          role={testFeedback.kind === 'ok' ? 'status' : 'alert'}
          className={`model-test-result ${
            testFeedback.kind === 'ok' ? 'model-test-result-ok' : 'model-test-result-error'
          }`}
        >
          {testFeedback.message}
        </p>
      ) : null}

      {submitError ? (
        <p className="form-error model-form-error" role="alert">
          {submitError}
        </p>
      ) : null}

      <div className="model-config-form-actions">
        <button
          type="button"
          className="button button-ghost"
          onClick={() => void handleTestConnection()}
          disabled={submitting || testPending}
          aria-busy={testPending || undefined}
        >
          测试连接
        </button>
        <button
          type="submit"
          className="button button-primary"
          disabled={submitting || testPending}
          aria-busy={submitting || undefined}
        >
          保存配置
        </button>
        <button type="button" className="button button-ghost" onClick={onCancel} disabled={submitting}>
          取消
        </button>
      </div>
    </form>
  );
}
