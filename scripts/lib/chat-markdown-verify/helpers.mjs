// chat-markdown-verify 通用纯辅助：哈希、路径、网络判定与监控器初始状态。
import { createHash } from 'node:crypto';
import path from 'node:path';

export function createMonitor() {
  return {
    requests: [],
    externalRequests: [],
    exceptions: [],
    consoleErrors: [],
    logErrors: [],
    dialogs: []
  };
}

export function sha256Hex(input) {
  return createHash('sha256').update(input).digest('hex');
}

export function uniqueSorted(values) {
  return Array.from(new Set(values)).sort();
}

export function isExternalUrl(url) {
  return /^(https?|wss?):/i.test(String(url ?? ''));
}

export function normalizeDevicePixelRatio(value) {
  const numeric = Number(value);
  if (!Number.isFinite(numeric) || numeric <= 0) return 1;
  return Math.round(numeric * 100) / 100;
}

export function toRepoRelativePosixPath(root, targetPath) {
  return path.relative(root, targetPath).split(path.sep).join('/');
}
