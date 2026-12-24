import { IPC_CHANNELS, type ExportDataBackupResult } from '../../shared/contract';
import type { Snapshot } from '../../shared/domain';
import type { IpcMainLike } from './ipc';

export interface DataManagementIpcService {
  getInfo(): { dataRoot: string; workspaceRoot: string };
  resolveFolder(target: 'data' | 'workspaces'): string;
  defaultBackupFileName(): string;
  exportBackup(destinationPath: string): Promise<string>;
}

export interface DataManagementHostShell {
  openPath(path: string): Promise<string>;
}

export interface BackupSaveDialog {
  /** 主进程保存对话框：只接收后端生成的安全文件名，返回绝对路径或 null。 */
  chooseBackupPath(defaultFileName: string): Promise<string | null>;
}

export interface RegisterDataManagementIpcOptions {
  /** 只接受来自可信主帧的调用。 */
  isTrustedSender: (event: unknown) => boolean;
  /** 打开后端计算的固定数据根/工作区目录，不接受渲染进程路径。 */
  shell: DataManagementHostShell;
  backupDialog: BackupSaveDialog;
  /** 重置应用数据并重开全部后端存储，返回重开后的初始快照。 */
  onReset: () => Promise<Snapshot>;
  onSnapshot?: (snapshot: Snapshot) => void;
}

function requireRecord(payload: unknown): Record<string, unknown> {
  if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
    throw new Error('参数无效');
  }
  return payload as Record<string, unknown>;
}

function requireNoPayload(payload: unknown): void {
  if (payload !== undefined) throw new Error('参数无效');
}

function parseTarget(payload: unknown): 'data' | 'workspaces' {
  const record = requireRecord(payload);
  const keys = Object.keys(record);
  if (keys.length !== 1 || keys[0] !== 'target') {
    throw new Error('参数无效');
  }
  if (record.target !== 'data' && record.target !== 'workspaces') {
    throw new Error('数据目录类型无效');
  }
  return record.target;
}

/**
 * 数据管理固定 IPC 通道：所有请求先校验可信来源与输入；
 * 渲染层只能选择固定目录或触发主进程保存对话框，绝不提交任意路径。
 */
export function registerDataManagementIpc(
  ipcMain: IpcMainLike,
  service: DataManagementIpcService,
  options: RegisterDataManagementIpcOptions
): void {
  const handle = (
    channel: string,
    listener: (event: unknown, payload: unknown) => unknown
  ): void => {
    ipcMain.handle(channel, async (event, ...args) => {
      if (!options.isTrustedSender(event)) {
        throw new Error('拒绝来自不受信任来源的请求');
      }
      return listener(event, args[0]);
    });
  };

  handle(IPC_CHANNELS.getDataManagementInfo, (_event, payload) => {
    requireNoPayload(payload);
    return service.getInfo();
  });

  handle(IPC_CHANNELS.openDataFolder, async (_event, payload) => {
    const target = parseTarget(payload);
    const folderPath = service.resolveFolder(target);
    const failure = await options.shell.openPath(folderPath);
    if (failure) throw new Error(`无法打开文件夹：${failure}`);
    return undefined;
  });

  handle(IPC_CHANNELS.exportDataBackup, async (_event, payload): Promise<ExportDataBackupResult> => {
    requireNoPayload(payload);
    const destinationPath = await options.backupDialog.chooseBackupPath(
      service.defaultBackupFileName()
    );
    if (destinationPath === null) return { exported: false };
    const exportedPath = await service.exportBackup(destinationPath);
    return { exported: true, filePath: exportedPath };
  });

  handle(IPC_CHANNELS.resetData, async (_event, payload): Promise<Snapshot> => {
    requireNoPayload(payload);
    const snapshot = await options.onReset();
    options.onSnapshot?.(snapshot);
    return snapshot;
  });
}
