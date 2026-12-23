import '@testing-library/jest-dom/vitest';
import { configure } from '@testing-library/react/pure.js';

// jsdom 不提供 ResizeObserver，而 assistant-ui ThreadPrimitive.Viewport 的尺寸跟踪会直接构造它。
if (typeof globalThis.ResizeObserver === 'undefined') {
  class ResizeObserverStub {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  }
  globalThis.ResizeObserver = ResizeObserverStub as unknown as typeof ResizeObserver;
}

// 共享 CI/本地机器并行跑全套测试时给异步 DOM 查询更稳定的等待窗口（不放宽断言）。
configure({ asyncUtilTimeout: 5_000 });
