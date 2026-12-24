import type { IpcMainLike } from './ipc';

export const RESETTING_IPC_ERROR = '正在重置数据，请稍候';

export interface RemovableIpcMain extends IpcMainLike {
  removeHandler(channel: string): void;
}

/**
 * 运行期 IPC 注册表（数据管理通道除外）：
 * - 记录所有由运行期后端注册的 invoke 通道，供数据重置时整体摘除与重注册；
 * - 隔离期间的任何调用（含旧 handler 与新注册但尚未解除隔离的 handler）一律拒绝，
 *   确保重置清盘/重开窗口内旧渲染层无法写入后端。
 */
export class RuntimeIpcRegistry {
  private readonly target: RemovableIpcMain;
  private readonly channels = new Set<string>();
  private isolated = false;
  readonly ipcMain: IpcMainLike;

  constructor(target: RemovableIpcMain) {
    this.target = target;
    this.ipcMain = {
      handle: (channel, listener) => {
        this.channels.add(channel);
        this.target.handle(channel, (event, ...args) => {
          if (this.isolated) {
            throw new Error(RESETTING_IPC_ERROR);
          }
          return listener(event, ...args);
        });
      }
    };
  }

  registeredChannels(): string[] {
    return [...this.channels];
  }

  isIsolated(): boolean {
    return this.isolated;
  }

  beginIsolation(): void {
    this.isolated = true;
  }

  endIsolation(): void {
    this.isolated = false;
  }

  removeAll(): void {
    for (const channel of this.channels) {
      this.target.removeHandler(channel);
    }
    this.channels.clear();
  }
}
