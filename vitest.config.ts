/// <reference types="vitest/config" />
import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import { digestWorkerCachePath } from './tests/helpers/digest-worker-build';

export default defineConfig({
  plugins: [react()],
  define: {
    // 仅测试构建注入缓存 worker 路径；生产主进程构建不定义该常量。
    __TEST_DIGEST_WORKER_PATH__: JSON.stringify(digestWorkerCachePath())
  },
  test: {
    globals: true,
    environment: 'node',
    globalSetup: ['./tests/global-setup.ts'],
    setupFiles: ['./tests/setup.ts'],
    include: ['tests/**/*.test.{ts,tsx}'],
    restoreMocks: true,
    maxWorkers: 4,
    testTimeout: 20_000,
    hookTimeout: 20_000
  }
});
