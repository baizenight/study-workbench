import type { ProviderTemplateId } from './providers';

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

export const MAX_NICKNAME_LENGTH = 24;
export const MAX_AVATAR_BYTES = 1024 * 1024;

export interface LocalProfile {
  nickname: string;
  hasAvatar: boolean;
}

export const MODEL_CAPABILITIES = ['vision', 'audio'] as const;
export type ModelCapability = (typeof MODEL_CAPABILITIES)[number];

export const MODEL_CAPABILITY_LABELS: Record<ModelCapability, string> = {
  vision: '视觉理解',
  audio: '音频转写'
};

export interface ModelConfig {
  id: string;
  name: string;
  providerTemplateId: ProviderTemplateId;
  baseUrl: string;
  model: string;
  hasApiKey: boolean;
  /** 模型能力声明（ticket 14）：仅勾选的能力允许用于资料消化；旧数据缺省视为 []。 */
  capabilities?: ModelCapability[];
  createdAt: string;
  updatedAt: string;
}

export type ConnectionTestFailureCode =
  | 'invalid-api-key'
  | 'forbidden'
  | 'not-found'
  | 'rate-limited'
  | 'server-error'
  | 'timeout'
  | 'network'
  | 'invalid-config'
  | 'unknown';

export interface ConnectionTestResult {
  ok: boolean;
  message: string;
  latencyMs?: number;
  code?: ConnectionTestFailureCode;
}

export interface Snapshot {
  settings: Settings;
  workspaces: Workspace[];
  profile: LocalProfile;
  modelConfigs: ModelConfig[];
  defaultModelConfigId: string | null;
}

export function createDefaultSettings(): Settings {
  return {
    theme: 'dark',
    activeMode: 'exam',
    selectedWorkspaceByMode: {}
  };
}

export function createDefaultProfile(): LocalProfile {
  return {
    nickname: '',
    hasAvatar: false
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
