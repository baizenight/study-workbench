import {
  BUILTIN_PRESET_ID_SET,
  DEFAULT_PINNED_PRESET_IDS,
  cloneOutputConstraints,
  clonePreset,
  createDefaultBuiltinPresets,
  isPresetToolId,
  isSafePresetId,
  normalizePinnedPresetIds,
  normalizePresetDraft,
  type Preset,
  type PresetOutputConstraints,
  type PresetToolId
} from '../../shared/presets';
import { isRecord } from './fs-store';

export interface PresetState {
  presets: Preset[];
  pinnedPresetIds: string[];
}

function parseTools(value: unknown): PresetToolId[] | null {
  if (!Array.isArray(value)) return null;
  const tools: PresetToolId[] = [];
  for (const item of value) {
    if (!isPresetToolId(item)) return null;
    if (!tools.includes(item)) tools.push(item);
  }
  return tools;
}

function parseOutputConstraints(value: unknown): PresetOutputConstraints | null {
  if (!isRecord(value)) return null;
  if (
    value.maxCharacters !== null &&
    (typeof value.maxCharacters !== 'number' ||
      !Number.isInteger(value.maxCharacters) ||
      value.maxCharacters <= 0)
  ) {
    return null;
  }
  if (
    typeof value.contentLimits !== 'string' ||
    typeof value.style !== 'string' ||
    !Array.isArray(value.mustInclude) ||
    !Array.isArray(value.mustAvoid)
  ) {
    return null;
  }
  const mustInclude = value.mustInclude.filter((item): item is string => typeof item === 'string');
  const mustAvoid = value.mustAvoid.filter((item): item is string => typeof item === 'string');
  if (mustInclude.length !== value.mustInclude.length || mustAvoid.length !== value.mustAvoid.length) {
    return null;
  }
  return {
    maxCharacters: value.maxCharacters,
    contentLimits: value.contentLimits,
    style: value.style,
    mustInclude,
    mustAvoid
  };
}

export function parsePreset(value: unknown): Preset | null {
  if (!isRecord(value)) return null;
  if (!isSafePresetId(value.id)) return null;
  if (typeof value.builtin !== 'boolean') return null;
  if (typeof value.createdAt !== 'string' || typeof value.updatedAt !== 'string') return null;
  const tools = parseTools(value.tools);
  const outputConstraints = parseOutputConstraints(value.outputConstraints);
  if (tools === null || outputConstraints === null) return null;
  try {
    const draft = normalizePresetDraft({
      name: value.name,
      description: value.description,
      icon: value.icon,
      prompt: value.prompt,
      tools,
      outputConstraints,
      defaultModelConfigId: value.defaultModelConfigId
    });
    return {
      id: value.id,
      ...draft,
      builtin: BUILTIN_PRESET_ID_SET.has(value.id),
      createdAt: value.createdAt,
      updatedAt: value.updatedAt
    };
  } catch {
    return null;
  }
}

export function parsePresetState(value: unknown): PresetState | null {
  if (!isRecord(value) || value.version !== 1) return null;
  if (!Array.isArray(value.presets) || !Array.isArray(value.pinnedPresetIds)) return null;
  const presets: Preset[] = [];
  const seen = new Set<string>();
  for (const item of value.presets) {
    const parsed = parsePreset(item);
    if (!parsed || seen.has(parsed.id)) return null;
    seen.add(parsed.id);
    presets.push(parsed);
  }
  const pinned = value.pinnedPresetIds;
  if (!pinned.every((item): item is string => typeof item === 'string')) return null;
  return { presets, pinnedPresetIds: [...pinned] };
}

export function requirePresetIdInput(input: unknown): string {
  if (!isRecord(input) || !isSafePresetId(input.id)) {
    throw new Error('预设不存在');
  }
  return input.id;
}

export function parsePinnedPresetsInput(input: unknown): string[] {
  if (!isRecord(input)) throw new Error('置顶预设数量必须为 1–3 个');
  return normalizePinnedPresetIds(input.pinnedPresetIds);
}

export function parseImportPresetInput(input: unknown): { content: string } {
  if (!isRecord(input)) throw new Error('预设文件内容无效');
  return { content: input.content as string };
}

export function buildRestoredBuiltin(
  existing: Preset,
  defaultPreset: Preset,
  timestamp: string
): Preset {
  return {
    id: existing.id,
    name: defaultPreset.name,
    description: defaultPreset.description,
    icon: defaultPreset.icon,
    prompt: defaultPreset.prompt,
    tools: [...defaultPreset.tools],
    outputConstraints: cloneOutputConstraints(defaultPreset.outputConstraints),
    defaultModelConfigId: defaultPreset.defaultModelConfigId,
    builtin: true,
    createdAt: existing.createdAt,
    updatedAt: timestamp
  };
}

export function normalizeLoadedPresetState(
  state: PresetState,
  timestamp: string
): { state: PresetState; changed: boolean } {
  const defaultPresets = createDefaultBuiltinPresets(timestamp);
  let changed = false;
  const presets = state.presets.map((preset) => {
    const normalized = clonePreset(preset);
    const expectedBuiltin = BUILTIN_PRESET_ID_SET.has(normalized.id);
    if (normalized.builtin !== expectedBuiltin) {
      normalized.builtin = expectedBuiltin;
      changed = true;
    }
    return normalized;
  });
  const existingIds = new Set(presets.map((preset) => preset.id));
  for (const defaultPreset of defaultPresets) {
    if (!existingIds.has(defaultPreset.id)) {
      presets.unshift(clonePreset(defaultPreset));
      existingIds.add(defaultPreset.id);
      changed = true;
    }
  }
  // 保持内置预设顺序在前，自定义预设按原顺序在后。
  const builtinOrder = new Map(defaultPresets.map((preset, index) => [preset.id, index]));
  const ordered = [
    ...presets
      .filter((preset) => preset.builtin)
      .sort((a, b) => (builtinOrder.get(a.id) ?? 0) - (builtinOrder.get(b.id) ?? 0)),
    ...presets.filter((preset) => !preset.builtin)
  ];
  if (ordered.some((preset, index) => preset.id !== presets[index]?.id)) {
    changed = true;
  }

  const existingPresetIds = new Set(ordered.map((preset) => preset.id));
  let pinned = state.pinnedPresetIds.filter((id) => existingPresetIds.has(id));
  if (
    pinned.length !== state.pinnedPresetIds.length ||
    pinned.length < 1 ||
    pinned.length > 3 ||
    new Set(pinned).size !== pinned.length
  ) {
    pinned = [...DEFAULT_PINNED_PRESET_IDS];
    changed = true;
  }
  return { state: { presets: ordered, pinnedPresetIds: pinned }, changed };
}

