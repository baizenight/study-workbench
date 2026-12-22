import '@testing-library/jest-dom/vitest';
import { configure } from '@testing-library/react/pure.js';

// 共享 CI/本地机器并行跑全套测试时给异步 DOM 查询更稳定的等待窗口（不放宽断言）。
configure({ asyncUtilTimeout: 5_000 });
