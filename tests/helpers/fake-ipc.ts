import type { RemovableIpcMain } from '../../src/main/backend/runtime-ipc-registry';

type Handler = (event: unknown, ...args: unknown[]) => unknown;
type RendererListener = (payload: unknown) => void;

export interface FakeIpcMain {
  ipcMain: RemovableIpcMain;
  invoke(channel: string, payload?: unknown, event?: unknown): Promise<unknown>;
  /** 模拟主进程 → 渲染进程的单向事件发送（固定事件通道）。 */
  emit(channel: string, payload?: unknown): void;
  /** 模拟 preload 在固定事件通道上的订阅，返回取消订阅函数。 */
  subscribe(channel: string, listener: RendererListener): () => void;
  listenerCount(channel: string): number;
  channels: string[];
  clear(): void;
}

/**
 * 模拟 Electron 的 ipcMain.handle / ipcRenderer.invoke 往返与主进程→渲染进程事件，
 * 供后端契约测试与渲染层 harness 共用。
 */
export function createFakeIpcMain(): FakeIpcMain {
  const handlers = new Map<string, Handler>();
  const rendererListeners = new Map<string, Set<RendererListener>>();
  const channels: string[] = [];

  return {
    channels,
    ipcMain: {
      handle(channel, listener) {
        channels.push(channel);
        handlers.set(channel, listener);
      },
      removeHandler(channel) {
        handlers.delete(channel);
        const index = channels.lastIndexOf(channel);
        if (index >= 0) channels.splice(index, 1);
      }
    },
    invoke: async (channel, payload, event = {}) => {
      const handler = handlers.get(channel);
      if (!handler) throw new Error(`未注册的通道：${channel}`);
      return handler(event, payload);
    },
    emit: (channel, payload) => {
      const listeners = rendererListeners.get(channel);
      if (!listeners) return;
      for (const listener of [...listeners]) {
        listener(payload);
      }
    },
    subscribe: (channel, listener) => {
      let listeners = rendererListeners.get(channel);
      if (!listeners) {
        listeners = new Set();
        rendererListeners.set(channel, listeners);
      }
      listeners.add(listener);
      return () => {
        const current = rendererListeners.get(channel);
        if (!current) return;
        current.delete(listener);
        if (current.size === 0) {
          rendererListeners.delete(channel);
        }
      };
    },
    listenerCount: (channel) => rendererListeners.get(channel)?.size ?? 0,
    clear: () => {
      handlers.clear();
      channels.length = 0;
    }
  };
}
