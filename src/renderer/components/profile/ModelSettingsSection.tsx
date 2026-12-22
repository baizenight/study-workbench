import { useState } from 'react';
import type { ModelConfig, Snapshot } from '../../../shared/domain';
import type { WorkbenchActions } from '../../actions';
import '../../styles/model-settings.css';
import { ConfirmDeleteDialog } from './model/ConfirmDeleteDialog';
import { ModelConfigForm } from './model/ModelConfigForm';
import { ModelConfigItem } from './model/ModelConfigItem';

interface ModelSettingsSectionProps {
  snapshot: Snapshot;
  actions: WorkbenchActions;
}

type FormState = { mode: 'create' } | { mode: 'edit'; configId: string };

export function ModelSettingsSection({ snapshot, actions }: ModelSettingsSectionProps): React.JSX.Element {
  const [formState, setFormState] = useState<FormState | null>(null);
  const [pendingDelete, setPendingDelete] = useState<ModelConfig | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  const editingConfig =
    formState?.mode === 'edit'
      ? snapshot.modelConfigs.find((config) => config.id === formState.configId) ?? null
      : null;

  const openCreateForm = (): void => {
    setPendingDelete(null);
    setFormState({ mode: 'create' });
    setStatusMessage(null);
  };

  const openEditForm = (config: ModelConfig): void => {
    setPendingDelete(null);
    setFormState({ mode: 'edit', configId: config.id });
    setStatusMessage(null);
  };

  const closeForm = (): void => {
    setFormState(null);
  };

  const openDeleteDialog = (config: ModelConfig): void => {
    setFormState(null);
    setPendingDelete(config);
    setStatusMessage(null);
  };

  const closeDeleteDialog = (): void => {
    setPendingDelete(null);
  };

  const handleSaved = (kind: 'created' | 'updated'): void => {
    setFormState(null);
    setStatusMessage(kind === 'created' ? '模型配置已保存' : '模型配置已更新');
  };

  const handleDeleteConfirm = async (config: ModelConfig): Promise<void> => {
    await actions.deleteModelConfig({ id: config.id });
    setPendingDelete(null);
    setStatusMessage('模型配置已删除');
  };

  const clearStatus = (): void => {
    setStatusMessage(null);
  };

  return (
    <section className="model-settings" aria-labelledby="model-settings-heading">
      <header className="model-settings-header">
        <div className="model-settings-heading-group">
          <h2 id="model-settings-heading" className="model-settings-title">
            模型设置
          </h2>
          <p className="model-settings-subtitle">
            配置多个模型服务（BYOK），API Key 将保存在系统凭据管理器中，不会以明文写入配置文件，也不会在界面回显。
          </p>
        </div>
        <button type="button" className="button button-primary" onClick={openCreateForm}>
          添加模型配置
        </button>
      </header>

      {statusMessage ? (
        <p className="model-section-status" role="status">
          {statusMessage}
        </p>
      ) : null}

      {formState?.mode === 'create' ? (
        <section className="model-config-form-panel" aria-labelledby="model-config-form-title">
          <ModelConfigForm
            key="create"
            mode="create"
            actions={actions}
            onCancel={closeForm}
            onSaved={handleSaved}
          />
        </section>
      ) : formState?.mode === 'edit' && editingConfig ? (
        <section className="model-config-form-panel" aria-labelledby="model-config-form-title">
          <ModelConfigForm
            key={`edit-${editingConfig.id}`}
            mode="edit"
            editingConfig={editingConfig}
            actions={actions}
            onCancel={closeForm}
            onSaved={handleSaved}
          />
        </section>
      ) : null}

      {snapshot.modelConfigs.length === 0 ? (
        <p className="model-empty-state" role={statusMessage ? undefined : 'status'}>
          尚未配置模型。添加模型配置后即可在后续对话中使用；未配置模型时应用的其它功能仍可正常使用，你可以随时在这里添加模型配置。
        </p>
      ) : (
        <ul className="model-config-list">
          {snapshot.modelConfigs.map((config) => (
            <ModelConfigItem
              key={config.id}
              config={config}
              isDefault={config.id === snapshot.defaultModelConfigId}
              actions={actions}
              onEdit={openEditForm}
              onDelete={openDeleteDialog}
              onActionStart={clearStatus}
            />
          ))}
        </ul>
      )}

      {pendingDelete ? (
        <ConfirmDeleteDialog
          config={pendingDelete}
          onCancel={closeDeleteDialog}
          onConfirm={handleDeleteConfirm}
        />
      ) : null}
    </section>
  );
}
