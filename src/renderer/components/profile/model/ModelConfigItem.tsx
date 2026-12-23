import { useEffect, useRef, useState } from 'react';
import {
  MODEL_CAPABILITIES,
  MODEL_CAPABILITY_LABELS,
  type ModelConfig
} from '../../../../shared/domain';
import { findProviderTemplate } from '../../../../shared/providers';
import type { WorkbenchActions } from '../../../actions';
import { getUserFacingErrorMessage } from '../../../error-message';
import { useIsMounted } from './useIsMounted';

interface ModelConfigItemProps {
  config: ModelConfig;
  isDefault: boolean;
  actions: WorkbenchActions;
  onEdit: (config: ModelConfig) => void;
  onDelete: (config: ModelConfig) => void;
  onActionStart?: () => void;
}

interface TestOutcome {
  ok: boolean;
  message: string;
}

export function ModelConfigItem({
  config,
  isDefault,
  actions,
  onEdit,
  onDelete,
  onActionStart
}: ModelConfigItemProps): React.JSX.Element {
  const [defaultPending, setDefaultPending] = useState(false);
  const [testPending, setTestPending] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [testOutcome, setTestOutcome] = useState<TestOutcome | null>(null);
  const mounted = useIsMounted();
  const lastConfigStamp = useRef(`${config.id}:${config.updatedAt}`);
  const testRunRef = useRef(0);

  useEffect(() => {
    const stamp = `${config.id}:${config.updatedAt}`;
    if (lastConfigStamp.current !== stamp) {
      lastConfigStamp.current = stamp;
      testRunRef.current += 1;
      setTestPending(false);
      setTestOutcome(null);
      setActionError(null);
    }
  }, [config.id, config.updatedAt]);

  const providerLabel = findProviderTemplate(config.providerTemplateId)?.label ?? config.providerTemplateId;
  const enabledCapabilities = MODEL_CAPABILITIES.filter((capability) =>
    (config.capabilities ?? []).includes(capability)
  );
  const capabilitySummary =
    enabledCapabilities.length === 0
      ? '未启用视觉 / 音频能力'
      : enabledCapabilities.map((capability) => MODEL_CAPABILITY_LABELS[capability]).join('、');

  const handleSetDefault = async (): Promise<void> => {
    if (defaultPending || testPending) return;
    onActionStart?.();
    testRunRef.current += 1;
    setActionError(null);
    setTestOutcome(null);
    setDefaultPending(true);
    try {
      await actions.setDefaultModel({ id: config.id });
    } catch (error) {
      if (mounted.current) {
        setActionError(getUserFacingErrorMessage(error));
      }
    } finally {
      if (mounted.current) {
        setDefaultPending(false);
      }
    }
  };

  const handleTestConnection = async (): Promise<void> => {
    if (testPending || defaultPending) return;
    onActionStart?.();
    const runId = ++testRunRef.current;
    setActionError(null);
    setTestOutcome(null);
    setTestPending(true);
    try {
      const result = await actions.testModelConnection({
        configId: config.id,
        providerTemplateId: config.providerTemplateId,
        baseUrl: config.baseUrl,
        model: config.model
      });
      if (mounted.current && runId === testRunRef.current) {
        setTestOutcome({ ok: result.ok, message: result.message });
      }
    } catch (error) {
      if (mounted.current && runId === testRunRef.current) {
        setTestOutcome({ ok: false, message: getUserFacingErrorMessage(error) });
      }
    } finally {
      if (mounted.current && runId === testRunRef.current) {
        setTestPending(false);
      }
    }
  };

  return (
    <li className="model-config-list-item" aria-label={config.name}>
      <article className="model-config-item" aria-label={config.name}>
        <header className="model-config-item-header">
          <h3 className="model-config-name">{config.name}</h3>
          {isDefault ? <span className="badge model-default-badge">默认模型</span> : null}
        </header>

        <dl className="model-config-meta">
          <div className="model-config-meta-row">
            <dt className="model-config-meta-label">服务商</dt>
            <dd className="model-config-meta-value">{providerLabel}</dd>
          </div>
          <div className="model-config-meta-row">
            <dt className="model-config-meta-label">模型</dt>
            <dd className="model-config-meta-value">{config.model}</dd>
          </div>
          <div className="model-config-meta-row model-config-meta-row-wide">
            <dt className="model-config-meta-label">Base URL</dt>
            <dd className="model-config-meta-value model-config-url">{config.baseUrl}</dd>
          </div>
          <div className="model-config-meta-row model-config-meta-row-wide">
            <dt className="model-config-meta-label">消化能力</dt>
            <dd className="model-config-meta-value">{capabilitySummary}</dd>
          </div>
          <div className="model-config-meta-row model-config-meta-row-wide">
            <dt className="model-config-meta-label">凭据状态</dt>
            <dd className="model-config-meta-value">
              <span
                className={
                  config.hasApiKey ? 'model-key-status model-key-status-saved' : 'model-key-status'
                }
              >
                {config.hasApiKey ? 'API Key 已保存（不回显）' : '未设置 API Key'}
              </span>
            </dd>
          </div>
        </dl>

        <div className="model-config-actions">
          {!isDefault ? (
            <button
              type="button"
              className="button button-primary button-small"
              onClick={() => void handleSetDefault()}
              disabled={defaultPending || testPending}
              aria-busy={defaultPending || undefined}
            >
              设为默认
            </button>
          ) : null}
          <button
            type="button"
            className="button button-ghost button-small"
            onClick={() => void handleTestConnection()}
            disabled={testPending || defaultPending}
            aria-busy={testPending || undefined}
          >
            测试连接
          </button>
          <button type="button" className="button button-ghost button-small" onClick={() => onEdit(config)}>
            编辑
          </button>
          <button type="button" className="button button-danger button-small" onClick={() => onDelete(config)}>
            删除
          </button>
        </div>

        {actionError ? (
          <p className="form-error model-item-error" role="alert">
            {actionError}
          </p>
        ) : null}

        {testOutcome ? (
          <p
            role={testOutcome.ok ? 'status' : 'alert'}
            className={`model-test-result ${
              testOutcome.ok ? 'model-test-result-ok' : 'model-test-result-error'
            }`}
          >
            {testOutcome.message}
          </p>
        ) : null}
      </article>
    </li>
  );
}
