import type { IpcMainLike } from '../../src/main/backend/ipc';

type Handler = (event: unknown, ...args: unknown[]) => unknown;

export interface FakeIpcMain {
  ipcMain: IpcMainLike;
  invoke(channel: string, payload?: unknown, event?: unknown): Promise<unknown>;
  channels: string[];
  clear(): void;
}

/**
 * 模拟 Electron 的 ipcMain.handle / ipcRenderer.invoke 往返，供后端契约测试与渲染层 harness 共用。
 */
export function createFakeIpcMain(): FakeIpcMain {
  const handlers = new Map<string, Handler>();
  const channels: string[] = [];

  return {
    channels,
    ipcMain: {
      handle(channel, listener) {
        channels.push(channel);
        handlers.set(channel, listener);
      }
    },
    invoke: async (channel, payload, event = {}) => {
      const handler = handlers.get(channel);
      if (!handler) throw new Error(`未注册的通道：${channel}`);
      return handler(event, payload);
    },
    clear: () => {
      handlers.clear();
      channels.length = 0;
    }
  };
}
