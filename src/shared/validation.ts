import { MAX_NICKNAME_LENGTH } from './domain';
import { MAX_MODEL_CONFIG_NAME_LENGTH, MAX_MODEL_NAME_LENGTH } from './providers';

export const CONTROL_CHARS_PATTERN = /[\u0000-\u001f\u007f]/;

/** 按 Unicode 码点计数，避免 emoji 等辅助平面字符被 UTF-16 重复计数。 */
export function countCodePoints(value: string): number {
  return [...value].length;
}

export function normalizeNickname(value: unknown): string {
  if (typeof value !== 'string') {
    throw new Error('昵称必须是文本');
  }
  const nickname = value.trim();
  if (countCodePoints(nickname) > MAX_NICKNAME_LENGTH) {
    throw new Error(`昵称不能超过 ${MAX_NICKNAME_LENGTH} 个字符`);
  }
  if (CONTROL_CHARS_PATTERN.test(nickname)) {
    throw new Error('昵称不能包含控制字符');
  }
  return nickname;
}

export function normalizeModelConfigName(value: unknown): string {
  if (typeof value !== 'string') {
    throw new Error('模型配置名称必须是文本');
  }
  const name = value.trim();
  if (name.length === 0) {
    throw new Error('模型配置名称不能为空');
  }
  if (countCodePoints(name) > MAX_MODEL_CONFIG_NAME_LENGTH) {
    throw new Error(`模型配置名称不能超过 ${MAX_MODEL_CONFIG_NAME_LENGTH} 个字符`);
  }
  if (CONTROL_CHARS_PATTERN.test(name)) {
    throw new Error('模型配置名称不能包含控制字符');
  }
  return name;
}

export function normalizeModelName(value: unknown): string {
  if (typeof value !== 'string') {
    throw new Error('模型名称必须是文本');
  }
  const model = value.trim();
  if (model.length === 0) {
    throw new Error('模型名称不能为空');
  }
  if (countCodePoints(model) > MAX_MODEL_NAME_LENGTH) {
    throw new Error(`模型名称不能超过 ${MAX_MODEL_NAME_LENGTH} 个字符`);
  }
  if (CONTROL_CHARS_PATTERN.test(model)) {
    throw new Error('模型名称不能包含控制字符');
  }
  return model;
}
