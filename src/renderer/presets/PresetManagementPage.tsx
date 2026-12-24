import {
  useEffect,
  useRef,
  useState,
  type ChangeEvent,
  type KeyboardEvent
} from 'react';
import type { ModelConfig } from '../../shared/domain';
import type { Preset } from '../../shared/presets';
import { MAX_PRESET_IMPORT_LENGTH } from '../../shared/presets';
import { PageShell } from '../components/PageShell';
import { getUserFacingErrorMessage } from '../error-message';
import { PresetCard } from './PresetCard';
import { PresetForm } from './PresetForm';
import { usePresets } from './PresetProvider';
import { readPresetFileText, triggerPresetDownload } from './preset-file';
import { SkillManagementPanel } from '../skills/SkillManagementPanel';
import '../styles/presets.css';

type TabId = 'presets' | 'skills';

const TABS: ReadonlyArray<{ id: TabId; label: string }> = [
  { id: 'presets', label: '预设' },
  { id: 'skills', label: '技巧' }
];

type FormState = { mode: 'create' } | { mode: 'edit'; presetId: string };

function formatDefaultModelLabel(
  defaultModelConfigId: string | null,
  modelConfigs: readonly ModelConfig[]
): string {
  if (defaultModelConfigId === null) return '跟随全局/对话选择';
  const config = modelConfigs.find((item) => item.id === defaultModelConfigId);
  return config ? config.name : `未知模型（${defaultModelConfigId}）`;
}

export function PresetManagementPage(): React.JSX.Element {
  const { presets, pinnedPresetIds, loading, error, actions } = usePresets();
  const [activeTab, setActiveTab] = useState<TabId>('presets');
  const [formState, setFormState] = useState<FormState | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [modelConfigs, setModelConfigs] = useState<ModelConfig[]>([]);
  const mounted = useRef(true);
  const tabRefs = useRef<Record<TabId, HTMLButtonElement | null>>({
    presets: null,
    skills: null
  });

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const snapshot = await window.workbench.getSnapshot();
        if (!cancelled) {
          setModelConfigs(snapshot.modelConfigs);
        }
      } catch {
        // 模型列表仅用于展示默认模型名称与表单选项，读取失败时保留空列表并回退显示 ID。
        if (!cancelled) {
          setModelConfigs([]);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const runAction = async (
    operation: () => Promise<unknown>,
    successNotice?: string
  ): Promise<void> => {
    setActionError(null);
    setNotice(null);
    try {
      await operation();
      if (mounted.current && successNotice !== undefined) {
        setNotice(successNotice);
      }
    } catch (actionFailure) {
      if (mounted.current) {
        setActionError(getUserFacingErrorMessage(actionFailure, '操作失败，请重试'));
      }
    }
  };

  const openCreateForm = (): void => {
    setFormState({ mode: 'create' });
    setActionError(null);
    setNotice(null);
  };

  const openEditForm = (preset: Preset): void => {
    setFormState({ mode: 'edit', presetId: preset.id });
    setActionError(null);
    setNotice(null);
  };

  const closeForm = (): void => {
    setFormState(null);
  };

  const handleSaved = (mode: 'create' | 'edit'): void => {
    setFormState(null);
    setActionError(null);
    setNotice(mode === 'create' ? '预设已创建' : '预设已更新');
  };

  const handleTogglePin = async (preset: Preset): Promise<void> => {
    const pinned = pinnedPresetIds.includes(preset.id);
    setActionError(null);
    setNotice(null);
    if (pinned) {
      if (pinnedPresetIds.length <= 1) {
        setActionError('请至少置顶 1 个预设');
        return;
      }
      const nextIds = pinnedPresetIds.filter((id) => id !== preset.id);
      await runAction(() => actions.setPinnedPresets(nextIds));
    } else {
      if (pinnedPresetIds.length >= 3) {
        setActionError('最多置顶 3 个预设');
        return;
      }
      const nextIds = [...pinnedPresetIds, preset.id];
      await runAction(() => actions.setPinnedPresets(nextIds));
    }
  };

  const handleCopy = async (preset: Preset): Promise<void> => {
    await runAction(() => actions.copyPreset(preset.id), `已复制预设「${preset.name}」`);
  };

  const handleDelete = async (preset: Preset): Promise<void> => {
    await runAction(async () => {
      await actions.deletePreset(preset.id);
      setFormState((current) =>
        current?.mode === 'edit' && current.presetId === preset.id ? null : current
      );
    }, `已删除预设「${preset.name}」`);
  };

  const handleRestore = async (preset: Preset): Promise<void> => {
    await runAction(async () => {
      await actions.restorePreset(preset.id);
      setFormState((current) =>
        current?.mode === 'edit' && current.presetId === preset.id ? null : current
      );
    }, `已恢复默认预设「${preset.name}」`);
  };

  const handleExport = async (preset: Preset): Promise<void> => {
    setActionError(null);
    setNotice(null);
    try {
      const file = await actions.exportPreset(preset.id);
      triggerPresetDownload(file);
      if (mounted.current) {
        setNotice(`已导出预设「${preset.name}」`);
      }
    } catch (exportFailure) {
      if (mounted.current) {
        setActionError(getUserFacingErrorMessage(exportFailure, '无法导出预设'));
      }
    }
  };

  const handleImportChange = async (event: ChangeEvent<HTMLInputElement>): Promise<void> => {
    const input = event.currentTarget;
    const file = input.files?.[0];
    if (!file) return;
    setActionError(null);
    setNotice(null);
    if (file.size > MAX_PRESET_IMPORT_LENGTH) {
      if (mounted.current) {
        setActionError('预设文件过大');
      }
      input.value = '';
      return;
    }
    try {
      const content = await readPresetFileText(file);
      await actions.importPreset(content);
      if (mounted.current) {
        setNotice('预设已导入');
      }
    } catch (importFailure) {
      if (mounted.current) {
        setActionError(getUserFacingErrorMessage(importFailure, '无法导入预设'));
      }
    } finally {
      input.value = '';
    }
  };

  const handleTabKeyDown = (event: KeyboardEvent<HTMLButtonElement>, current: TabId): void => {
    let next: TabId | null = null;
    if (event.key === 'ArrowRight' || event.key === 'ArrowDown') {
      next = current === 'presets' ? 'skills' : 'presets';
    } else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') {
      next = current === 'presets' ? 'skills' : 'presets';
    } else if (event.key === 'Home') {
      next = 'presets';
    } else if (event.key === 'End') {
      next = 'skills';
    }
    if (next === null) return;
    event.preventDefault();
    setActiveTab(next);
    tabRefs.current[next]?.focus();
  };

  const editingPreset =
    formState?.mode === 'edit'
      ? presets.find((preset) => preset.id === formState.presetId) ?? null
      : null;
  const pinnedIdSet = new Set(pinnedPresetIds);

  return (
    <PageShell title="预设与技巧管理">
      <div className="preset-mgmt-tabs" role="tablist" aria-label="预设与技巧">
        {TABS.map((tab) => {
          const selected = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              ref={(node) => {
                tabRefs.current[tab.id] = node;
              }}
              id={`preset-mgmt-tab-${tab.id}`}
              type="button"
              role="tab"
              aria-selected={selected}
              aria-controls={`preset-mgmt-panel-${tab.id}`}
              tabIndex={selected ? 0 : -1}
              className="preset-mgmt-tab"
              onClick={() => setActiveTab(tab.id)}
              onKeyDown={(event) => handleTabKeyDown(event, tab.id)}
            >
              {tab.label}
            </button>
          );
        })}
      </div>

      {activeTab === 'presets' ? (
        <div
          id="preset-mgmt-panel-presets"
          className="preset-mgmt-panel"
          role="tabpanel"
          aria-labelledby="preset-mgmt-tab-presets"
        >
          {loading ? (
            <p className="preset-mgmt-loading" role="status">
              正在载入预设…
            </p>
          ) : error ? (
            <div className="preset-mgmt-load-error" role="alert">
              <p className="form-error preset-mgmt-alert">{error}</p>
              <button
                type="button"
                className="button button-ghost button-small"
                onClick={() => {
                  setActionError(null);
                  setNotice(null);
                  void actions.reload();
                }}
              >
                重试
              </button>
            </div>
          ) : (
            <>
              <section className="preset-mgmt-toolbar" aria-label="预设操作">
                <div className="preset-mgmt-toolbar-info">
                  <p className="preset-mgmt-pin-summary">已置顶 {pinnedPresetIds.length}/3</p>
                  <p className="preset-mgmt-hint">
                    勾选 1–3 个预设用于主页快速选择；内置预设可编辑或恢复默认，自定义预设可复制、导出或删除。
                  </p>
                </div>
                <div className="preset-mgmt-toolbar-actions">
                  <button type="button" className="button button-primary" onClick={openCreateForm}>
                    新建预设
                  </button>
                  <label className="preset-mgmt-import">
                    <span className="preset-mgmt-import-label" aria-hidden="true">
                      导入预设
                    </span>
                    <input
                      type="file"
                      accept=".json,application/json"
                      aria-label="导入预设文件"
                      className="preset-mgmt-file-input"
                      onChange={(event) => void handleImportChange(event)}
                    />
                  </label>
                </div>
              </section>

              {actionError ? (
                <p className="form-error preset-mgmt-alert" role="alert">
                  {actionError}
                </p>
              ) : null}

              {notice ? (
                <p className="preset-mgmt-status" role="status">
                  {notice}
                </p>
              ) : null}

              {formState?.mode === 'create' ? (
                <section className="preset-mgmt-form-panel">
                  <PresetForm
                    key="create"
                    mode="create"
                    preset={null}
                    modelConfigs={modelConfigs}
                    actions={actions}
                    onCancel={closeForm}
                    onSaved={handleSaved}
                  />
                </section>
              ) : formState?.mode === 'edit' && editingPreset ? (
                <section className="preset-mgmt-form-panel">
                  <PresetForm
                    key={`edit-${editingPreset.id}`}
                    mode="edit"
                    preset={editingPreset}
                    modelConfigs={modelConfigs}
                    actions={actions}
                    onCancel={closeForm}
                    onSaved={handleSaved}
                  />
                </section>
              ) : null}

              {presets.length === 0 ? (
                <p className="preset-mgmt-empty">暂无可用预设，请稍后重试或新建预设。</p>
              ) : (
                <ul className="preset-mgmt-grid">
                  {presets.map((preset) => (
                    <PresetCard
                      key={preset.id}
                      preset={preset}
                      pinned={pinnedIdSet.has(preset.id)}
                      pinnedCount={pinnedPresetIds.length}
                      defaultModelLabel={formatDefaultModelLabel(
                        preset.defaultModelConfigId,
                        modelConfigs
                      )}
                      onTogglePin={(item) => void handleTogglePin(item)}
                      onEdit={openEditForm}
                      onCopy={(item) => void handleCopy(item)}
                      onDelete={(item) => void handleDelete(item)}
                      onRestore={(item) => void handleRestore(item)}
                      onExport={(item) => void handleExport(item)}
                    />
                  ))}
                </ul>
              )}
            </>
          )}
        </div>
      ) : (
        <div
          id="preset-mgmt-panel-skills"
          className="preset-mgmt-panel"
          role="tabpanel"
          aria-labelledby="preset-mgmt-tab-skills"
        >
          <SkillManagementPanel />
        </div>
      )}
    </PageShell>
  );
}
