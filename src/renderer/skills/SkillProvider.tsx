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
  Skill,
  SkillDraft,
  SkillExportFile,
  SkillSnapshot
} from '../../shared/skills';
import { getUserFacingErrorMessage } from '../error-message';

export interface SkillActions {
  reload(): Promise<void>;
  createSkill(draft: SkillDraft): Promise<SkillSnapshot>;
  updateSkill(id: string, draft: SkillDraft): Promise<SkillSnapshot>;
  deleteSkill(id: string): Promise<SkillSnapshot>;
  restoreSkill(id: string): Promise<SkillSnapshot>;
  importSkill(content: string): Promise<SkillSnapshot>;
  exportSkill(id: string): Promise<SkillExportFile>;
}

export interface SkillContextValue {
  snapshot: SkillSnapshot | null;
  skills: Skill[];
  loading: boolean;
  error: string | null;
  actions: SkillActions;
}

const SkillContext = createContext<SkillContextValue | null>(null);
const EMPTY_SKILLS: Skill[] = [];

export function SkillProvider({ children }: { children: ReactNode }): React.JSX.Element {
  const [snapshot, setSnapshot] = useState<SkillSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const fetchSnapshot = useCallback(async (): Promise<SkillSnapshot> => {
    return window.workbench.getSkillSnapshot();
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
          setError(getUserFacingErrorMessage(loadError, '无法载入技巧'));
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
      setError(getUserFacingErrorMessage(loadError, '无法载入技巧'));
    } finally {
      setLoading(false);
    }
  }, [fetchSnapshot]);

  const actions = useMemo<SkillActions>(() => {
    const applySnapshot = async (
      operation: () => Promise<SkillSnapshot>
    ): Promise<SkillSnapshot> => {
      const next = await operation();
      setSnapshot(next);
      return next;
    };
    return {
      reload,
      createSkill: (draft) => applySnapshot(() => window.workbench.createSkill(draft)),
      updateSkill: (id, draft) =>
        applySnapshot(() => window.workbench.updateSkill({ ...draft, id })),
      deleteSkill: (id) => applySnapshot(() => window.workbench.deleteSkill({ id })),
      restoreSkill: (id) => applySnapshot(() => window.workbench.restoreSkill({ id })),
      importSkill: (content) => applySnapshot(() => window.workbench.importSkill({ content })),
      exportSkill: (id) => window.workbench.exportSkill({ id })
    };
  }, [reload]);

  const skills = snapshot?.skills ?? EMPTY_SKILLS;
  const value = useMemo<SkillContextValue>(
    () => ({ snapshot, skills, loading, error, actions }),
    [snapshot, skills, loading, error, actions]
  );

  return <SkillContext.Provider value={value}>{children}</SkillContext.Provider>;
}

export function useSkills(): SkillContextValue {
  const value = useContext(SkillContext);
  if (value === null) {
    throw new Error('useSkills 必须在 SkillProvider 内使用');
  }
  return value;
}
