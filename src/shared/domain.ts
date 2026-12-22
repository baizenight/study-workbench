export type Mode = 'exam' | 'exploration';
export type Theme = 'dark' | 'light';

export const MODES: readonly Mode[] = ['exam', 'exploration'];

export const MODE_LABELS: Record<Mode, string> = {
  exam: '备考',
  exploration: '探索'
};

export const THEMES: readonly Theme[] = ['dark', 'light'];

export const THEME_LABELS: Record<Theme, string> = {
  dark: '深色',
  light: '浅色'
};

export const DEFAULT_WORKSPACE_NAME = '默认工作区';
export const MAX_WORKSPACE_NAME_LENGTH = 60;

export interface Workspace {
  id: string;
  name: string;
  mode: Mode;
  createdAt: string;
  updatedAt: string;
}

export interface Settings {
  theme: Theme;
  activeMode: Mode;
  selectedWorkspaceByMode: Partial<Record<Mode, string>>;
}

export interface Snapshot {
  settings: Settings;
  workspaces: Workspace[];
}

export function createDefaultSettings(): Settings {
  return {
    theme: 'dark',
    activeMode: 'exam',
    selectedWorkspaceByMode: {}
  };
}

export function isMode(value: unknown): value is Mode {
  return (MODES as readonly unknown[]).includes(value);
}

export function isTheme(value: unknown): value is Theme {
  return (THEMES as readonly unknown[]).includes(value);
}

export function workspacesInMode(workspaces: readonly Workspace[], mode: Mode): Workspace[] {
  return workspaces.filter((workspace) => workspace.mode === mode);
}

export function selectedWorkspaceForMode(
  snapshot: Pick<Snapshot, 'settings' | 'workspaces'>,
  mode: Mode
): Workspace | undefined {
  const selectedId = snapshot.settings.selectedWorkspaceByMode[mode];
  const candidates = workspacesInMode(snapshot.workspaces, mode);
  return candidates.find((workspace) => workspace.id === selectedId) ?? candidates[0];
}
