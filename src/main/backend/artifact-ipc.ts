import {
  isArtifactKind,
  type ArtifactContent,
  type ArtifactSnapshot,
  type ExportArtifactResult,
  type SaveArtifactResult
} from '../../shared/artifacts';
import type { ChatScope } from '../../shared/chat';
import { IPC_CHANNELS } from '../../shared/contract';
import { isMode } from '../../shared/domain';
import type { IpcMainLike } from './ipc';
import type { SaveArtifactInput } from './artifact-service';

export type { IpcMainLike } from './ipc';

export interface HostShell {
  openPath(path: string): Promise<string>;
}

export interface ExportDialog {
  chooseExportPath(defaultFileName: string): Promise<string | null>;
}

export interface RegisterArtifactIpcOptions {
  /** 只接受来自可信主帧的调用；渲染进程内的子帧无权访问产物通道。 */
  isTrustedSender: (event: unknown) => boolean;
  /** 用系统默认应用打开后端解析出的产物绝对路径。 */
  shell: HostShell;
  /** 主进程保存对话框：只接收安全文件名，返回用户选定的绝对目标路径或 null。 */
  exportDialog: ExportDialog;
}

export interface ArtifactIpcService {
  list(scope: ChatScope): Promise<ArtifactSnapshot>;
  save(scope: ChatScope, input: SaveArtifactInput): Promise<SaveArtifactResult>;
  read(scope: ChatScope, fileName: string): Promise<ArtifactContent>;
  resolveExistingPath(scope: ChatScope, fileName: string): Promise<string>;
  exportTo(scope: ChatScope, fileName: string, destinationPath: string): Promise<void>;
}

function requireRecord(payload: unknown): Record<string, unknown> {
  if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
    throw new Error('参数无效');
  }
  return payload as Record<string, unknown>;
}

function parseScopePayload(payload: unknown): ChatScope {
  const record = requireRecord(payload);
  if (!isMode(record.mode)) throw new Error('工作区模式无效');
  if (typeof record.workspaceId !== 'string' || record.workspaceId.trim().length === 0) {
    throw new Error('参数无效');
  }
  return { mode: record.mode, workspaceId: record.workspaceId };
}

function parseFilePayload(payload: unknown): { scope: ChatScope; fileName: string } {
  const record = requireRecord(payload);
  const scope = parseScopePayload(record);
  if (typeof record.fileName !== 'string' || record.fileName.trim().length === 0) {
    throw new Error('参数无效');
  }
  return { scope, fileName: record.fileName };
}

function parseSavePayload(payload: unknown): { scope: ChatScope; input: SaveArtifactInput } {
  const record = requireRecord(payload);
  const scope = parseScopePayload(record);
  if (typeof record.title !== 'string') throw new Error('参数无效');
  if (!isArtifactKind(record.kind)) throw new Error('产物类型无效');
  if (typeof record.content !== 'string') throw new Error('参数无效');
  return {
    scope,
    input: { title: record.title, kind: record.kind, content: record.content }
  };
}

/**
 * 把产物服务暴露为固定 IPC 通道；渲染进程只提交工作区作用域、安全文件名、标题与内容，
 * 绝不提交路径。所有通道先做可信来源校验，再校验 payload 并委托给后端服务。
 */
export function registerArtifactIpc(
  ipcMain: IpcMainLike,
  service: ArtifactIpcService,
  options: RegisterArtifactIpcOptions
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

  handle(IPC_CHANNELS.listArtifacts, (_event, payload) => {
    const scope = parseScopePayload(payload);
    return service.list(scope);
  });

  handle(IPC_CHANNELS.saveArtifact, (_event, payload) => {
    const { scope, input } = parseSavePayload(payload);
    return service.save(scope, input);
  });

  handle(IPC_CHANNELS.readArtifact, (_event, payload) => {
    const { scope, fileName } = parseFilePayload(payload);
    return service.read(scope, fileName);
  });

  handle(IPC_CHANNELS.openArtifact, async (_event, payload) => {
    const { scope, fileName } = parseFilePayload(payload);
    const resolvedPath = await service.resolveExistingPath(scope, fileName);
    const failure = await options.shell.openPath(resolvedPath);
    if (failure) throw new Error(`无法打开产物文件：${failure}`);
    return undefined;
  });

  handle(IPC_CHANNELS.exportArtifact, async (_event, payload): Promise<ExportArtifactResult> => {
    const { scope, fileName } = parseFilePayload(payload);
    await service.resolveExistingPath(scope, fileName);
    const destinationPath = await options.exportDialog.chooseExportPath(fileName);
    if (destinationPath === null) return { exported: false };
    await service.exportTo(scope, fileName, destinationPath);
    return { exported: true };
  });
}
