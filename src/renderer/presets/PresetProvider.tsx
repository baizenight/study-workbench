import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode
} from 'react';
import type {
  Preset,
  PresetDraft,
  PresetExportFile,
  PresetSnapshot
} from '../../shared/presets';
import { getUserFacingErrorMessage } from '../error-message';

export interface PresetActions {
  reload(): Promise<void>;
  createPreset(draft: PresetDraft): Promise<PresetSnapshot>;
  updatePreset(id: string, draft: PresetDraft): Promise<PresetSnapshot>;
  copyPreset(id: string): Promise<PresetSnapshot>;
  deletePreset(id: string): Promise<PresetSnapshot>;
  restorePreset(id: string): Promise<PresetSnapshot>;
  setPinnedPresets(pinnedPresetIds: string[]): Promise<PresetSnapshot>;
  importPreset(content: string): Promise<PresetSnapshot>;
  exportPreset(id: string): Promise<PresetExportFile>;
}

export interface PresetContextValue {
  snapshot: PresetSnapshot | null;
  presets: Preset[];
  pinnedPresetIds: string[];
  pinnedPresets: Preset[];
  loading: boolean;
  error: string | null;
  actions: PresetActions;
}

const PresetContext = createContext<PresetContextValue | null>(null);
const EMPTY_PRESETS: Preset[] = [];
const EMPTY_PINNED_IDS: string[] = [];

export function PresetProvider({ children }: { children: ReactNode }): React.JSX.Element {
  const [snapshot, setSnapshot] = useState<PresetSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const fetchSnapshot = useCallback(async (): Promise<PresetSnapshot> => {
    return window.workbench.getPresetSnapshot();
  }, []);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    void (async () => {
      try {
        const next = await fetchSnapshot();
        if (!cancelled) setSnapshot(next);
      } catch (loadError) {
        if (!cancelled) {
          setError(getUserFacingErrorMessage(loadError, '无法载入预设'));
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [fetchSnapshot]);

  const reload = useCallback(async (): Promise<void> => {
    setLoading(true);
    setError(null);
    try {
      setSnapshot(await fetchSnapshot());
    } catch (loadError) {
      setError(getUserFacingErrorMessage(loadError, '无法载入预设'));
    } finally {
      setLoading(false);
    }
  }, [fetchSnapshot]);

  const applySnapshot = useCallback(
    async (operation: () => Promise<PresetSnapshot>): Promise<PresetSnapshot> => {
      const next = await operation();
      setSnapshot(next);
      return next;
    },
    []
  );

  const actions = useMemo<PresetActions>(
    () => ({
      reload,
      createPreset: (draft) => applySnapshot(() => window.workbench.createPreset(draft)),
      updatePreset: (id, draft) =>
        applySnapshot(() => window.workbench.updatePreset({ ...draft, id })),
      copyPreset: (id) => applySnapshot(() => window.workbench.copyPreset({ id })),
      deletePreset: (id) => applySnapshot(() => window.workbench.deletePreset({ id })),
      restorePreset: (id) => applySnapshot(() => window.workbench.restorePreset({ id })),
      setPinnedPresets: (pinnedPresetIds) =>
        applySnapshot(() => window.workbench.setPinnedPresets({ pinnedPresetIds })),
      importPreset: (content) => applySnapshot(() => window.workbench.importPreset({ content })),
      exportPreset: (id) => window.workbench.exportPreset({ id })
    }),
    [applySnapshot, reload]
  );

  const presets = snapshot?.presets ?? EMPTY_PRESETS;
  const pinnedPresetIds = snapshot?.pinnedPresetIds ?? EMPTY_PINNED_IDS;
  const pinnedPresets = useMemo(() => {
    const byId = new Map(presets.map((preset) => [preset.id, preset]));
    return pinnedPresetIds
      .map((id) => byId.get(id))
      .filter((preset): preset is Preset => preset !== undefined);
  }, [presets, pinnedPresetIds]);

  const value = useMemo<PresetContextValue>(
    () => ({
      snapshot,
      presets,
      pinnedPresetIds,
      pinnedPresets,
      loading,
      error,
      actions
    }),
    [snapshot, presets, pinnedPresetIds, pinnedPresets, loading, error, actions]
  );

  return <PresetContext.Provider value={value}>{children}</PresetContext.Provider>;
}

export function usePresets(): PresetContextValue {
  const value = useContext(PresetContext);
  if (value === null) {
    throw new Error('usePresets 必须在 PresetProvider 内使用');
  }
  return value;
}
