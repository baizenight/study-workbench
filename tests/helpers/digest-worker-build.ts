import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const STUDY_WORKBENCH_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  '..'
);

export const DIGEST_WORKER_CACHE_RELATIVE_PATH = path.join(
  'node_modules',
  '.cache',
  'study-workbench',
  'digest-worker.mjs'
);
export const DIGEST_WORKER_DIST_RELATIVE_PATH = path.join(
  'dist-electron',
  'main',
  'digest-worker.mjs'
);

export function digestWorkerCachePath(root = STUDY_WORKBENCH_ROOT): string {
  return path.resolve(root, DIGEST_WORKER_CACHE_RELATIVE_PATH);
}
