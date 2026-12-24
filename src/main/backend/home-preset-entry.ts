import type { ChatSnapshot, ChatThread } from '../../shared/chat';
import {
  DEFAULT_WORKSPACE_NAME,
  selectedWorkspaceForMode,
  workspacesInMode,
  type Snapshot,
  type Workspace
} from '../../shared/domain';
import { DEFAULT_PRESET_ID, type Preset } from '../../shared/presets';
import type { EnterHomePresetQuickStart, EnterHomePresetResult } from '../../shared/contract';
import { requirePresetSelectionId, requireRecord } from './chat-domain';
import { SerialQueue } from './fs-store';

export interface HomePresetEntryStore {
  getSnapshot(): Promise<Snapshot>;
  createWorkspace(input: unknown): Promise<Snapshot>;
  selectWorkspace(input: unknown): Promise<Snapshot>;
  setActiveMode(input: unknown): Promise<Snapshot>;
}

export interface HomePresetEntryPresets {
  getPreset(id: string): Promise<Preset | null> | Preset | null;
}

export interface HomePresetEntryChat {
  getSnapshot(input: unknown): Promise<ChatSnapshot>;
  selectThread(input: unknown): Promise<ChatSnapshot>;
  createThreadWithPreset(input: unknown, presetId: string): Promise<ChatSnapshot>;
}

export interface HomePresetEntryOptions {
  store: HomePresetEntryStore;
  presets: HomePresetEntryPresets;
  chat: HomePresetEntryChat;
}

interface ExamThreadRef {
  workspaceId: string;
  threadId: string;
  presetId: string;
  updatedAt: string;
  updatedAtMs: number;
}

interface ParsedEntryRequest {
  presetId: string | null;
}

function parseEntryRequest(input: unknown): ParsedEntryRequest {
  const record = requireRecord(input);
  if (record.presetId === undefined || record.presetId === null) {
    return { presetId: null };
  }
  return { presetId: requirePresetSelectionId(record.presetId) };
}

function compareThreadRecency(left: ExamThreadRef, right: ExamThreadRef): number {
  if (right.updatedAtMs !== left.updatedAtMs) return right.updatedAtMs - left.updatedAtMs;
  return right.updatedAt.localeCompare(left.updatedAt);
}

function sortedByRecency(threads: readonly ExamThreadRef[]): ExamThreadRef[] {
  return [...threads].sort(compareThreadRecency);
}

async function readExamThreads(
  chat: HomePresetEntryChat,
  workspaces: readonly Workspace[]
): Promise<ExamThreadRef[]> {
  const threads: ExamThreadRef[] = [];
  for (const workspace of workspaces) {
    const snapshot = await chat.getSnapshot({ mode: 'exam', workspaceId: workspace.id });
    for (const thread of snapshot.threads) {
      threads.push(toThreadRef(workspace.id, thread));
    }
  }
  return threads;
}

function toThreadRef(workspaceId: string, thread: ChatThread): ExamThreadRef {
  return {
    workspaceId,
    threadId: thread.id,
    presetId: thread.presetId ?? DEFAULT_PRESET_ID,
    updatedAt: thread.updatedAt,
    updatedAtMs: Date.parse(thread.updatedAt) || 0
  };
}

function uniquePresetCandidates(threads: readonly ExamThreadRef[]): string[] {
  const ids: string[] = [];
  for (const thread of threads) {
    if (!ids.includes(thread.presetId)) ids.push(thread.presetId);
  }
  return ids;
}

function pickMostRecentlyUsedExamWorkspace(
  snapshot: Snapshot,
  examWorkspaces: readonly Workspace[]
): Workspace | undefined {
  const selectedId = snapshot.settings.selectedWorkspaceByMode.exam;
  const selected = selectedId
    ? examWorkspaces.find((workspace) => workspace.id === selectedId)
    : undefined;
  if (selected) return selected;
  return [...examWorkspaces].sort((left, right) => {
    const leftTime = Date.parse(left.updatedAt) || 0;
    const rightTime = Date.parse(right.updatedAt) || 0;
    if (rightTime !== leftTime) return rightTime - leftTime;
    return left.id.localeCompare(right.id);
  })[0];
}

/**
 * 主页预设/快速开始入口的领域服务：
 * 统一负责在备考模式内跨工作区定位最近对话、新建预设对话、切模式/工作区与选择线程。
 * 所有状态变化通过注入端口完成，并用队列串行化，避免连续点击产生竞态。
 */
export class HomePresetEntryService {
  private readonly store: HomePresetEntryStore;
  private readonly presets: HomePresetEntryPresets;
  private readonly chat: HomePresetEntryChat;
  private readonly queue = new SerialQueue();
  private disposed = false;
  private disposePromise: Promise<void> | null = null;

  constructor(options: HomePresetEntryOptions) {
    this.store = options.store;
    this.presets = options.presets;
    this.chat = options.chat;
  }

  dispose(): Promise<void> {
    this.disposed = true;
    this.disposePromise ??= this.queue.drain();
    return this.disposePromise;
  }

  async enterPreset(input: unknown): Promise<EnterHomePresetResult> {
    if (this.disposed) {
      throw new Error('主页预设入口服务已关闭');
    }
    return this.queue.enqueue(() => this.enterPresetInternal(input));
  }

  private async enterPresetInternal(input: unknown): Promise<EnterHomePresetResult> {
    const request = parseEntryRequest(input);
    let resolvedPresetId: string;
    let quickStart: EnterHomePresetQuickStart | null = null;
    if (request.presetId !== null) {
      const preset = await this.presets.getPreset(request.presetId);
      if (!preset) throw new Error('预设不存在');
      resolvedPresetId = request.presetId;
    } else {
      resolvedPresetId = '';
    }

    let snapshot = await this.store.getSnapshot();
    const examWorkspaces = workspacesInMode(snapshot.workspaces, 'exam');
    const examThreads = await readExamThreads(this.chat, examWorkspaces);
    const recentThreads = sortedByRecency(examThreads);

    if (request.presetId === null) {
      const skippedPresetIds: string[] = [];
      let found: string | null = null;
      for (const candidate of uniquePresetCandidates(recentThreads)) {
        const preset = await this.presets.getPreset(candidate);
        if (preset) {
          found = candidate;
          break;
        }
        skippedPresetIds.push(candidate);
      }
      if (found !== null) {
        resolvedPresetId = found;
        quickStart = { kind: 'recent', skippedPresetIds };
      } else {
        const fallback = await this.presets.getPreset(DEFAULT_PRESET_ID);
        if (!fallback) throw new Error('预设不存在');
        resolvedPresetId = DEFAULT_PRESET_ID;
        quickStart = { kind: 'default', skippedPresetIds };
      }
    }

    const matchingThread = recentThreads.find((thread) => thread.presetId === resolvedPresetId);
    if (matchingThread) {
      snapshot = await this.ensureExamTarget(matchingThread.workspaceId, snapshot);
      const chat = await this.chat.selectThread({
        mode: 'exam',
        workspaceId: matchingThread.workspaceId,
        threadId: matchingThread.threadId
      });
      return {
        snapshot: await this.store.getSnapshot(),
        chat,
        presetId: resolvedPresetId,
        workspaceId: matchingThread.workspaceId,
        threadId: matchingThread.threadId,
        createdWorkspace: false,
        createdThread: false,
        quickStart
      };
    }

    let createdWorkspace = false;
    let targetWorkspace = pickMostRecentlyUsedExamWorkspace(snapshot, examWorkspaces);
    if (!targetWorkspace) {
      const created = await this.store.createWorkspace({
        mode: 'exam',
        name: DEFAULT_WORKSPACE_NAME
      });
      targetWorkspace = workspacesInMode(created.workspaces, 'exam').find(
        (workspace) => !examWorkspaces.some((existing) => existing.id === workspace.id)
      );
      if (!targetWorkspace) {
        targetWorkspace =
          selectedWorkspaceForMode(created, 'exam') ?? workspacesInMode(created.workspaces, 'exam')[0];
      }
      if (!targetWorkspace) throw new Error('默认工作区创建失败');
      createdWorkspace = true;
      snapshot = created;
    }

    snapshot = await this.ensureExamTarget(targetWorkspace.id, snapshot);
    const chat = await this.chat.createThreadWithPreset(
      { mode: 'exam', workspaceId: targetWorkspace.id },
      resolvedPresetId
    );
    const threadId = chat.activeThreadId ?? chat.threads.at(-1)?.id ?? null;
    if (!threadId) throw new Error('新建对话失败');
    return {
      snapshot: await this.store.getSnapshot(),
      chat,
      presetId: resolvedPresetId,
      workspaceId: targetWorkspace.id,
      threadId,
      createdWorkspace,
      createdThread: true,
      quickStart
    };
  }

  private async ensureExamTarget(workspaceId: string, current: Snapshot): Promise<Snapshot> {
    let snapshot = current;
    if (snapshot.settings.activeMode !== 'exam') {
      snapshot = await this.store.setActiveMode({ mode: 'exam' });
    }
    if (snapshot.settings.selectedWorkspaceByMode.exam !== workspaceId) {
      snapshot = await this.store.selectWorkspace({ mode: 'exam', id: workspaceId });
    }
    return snapshot;
  }
}
