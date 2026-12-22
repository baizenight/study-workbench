import type { LibrarySkippedFile } from '../shared/library';
import {
  LIBRARY_DROP_SKIP_REASONS,
  LIBRARY_MAX_DROPPED_DEPTH,
  LIBRARY_MAX_DROPPED_ENTRIES,
  LIBRARY_MAX_FOLDER_FILES
} from '../shared/library-limits';

export interface DroppedFilesResult {
  files: File[];
  skipped: LibrarySkippedFile[];
}

interface DropCollectionState {
  files: File[];
  skipped: LibrarySkippedFile[];
  visited: number;
  stopped: boolean;
}

const UNNAMED_ENTRY = '未命名条目';

function entryName(entry: FileSystemEntry): string {
  return entry.name && entry.name.trim() ? entry.name : UNNAMED_ENTRY;
}

function reachFileLimit(name: string, state: DropCollectionState): boolean {
  if (state.files.length < LIBRARY_MAX_FOLDER_FILES) return false;
  state.skipped.push({ name, reason: LIBRARY_DROP_SKIP_REASONS.folderFileLimit });
  state.stopped = true;
  return true;
}

async function visitEntry(
  entry: FileSystemEntry,
  depth: number,
  state: DropCollectionState
): Promise<void> {
  if (state.stopped) return;
  if (state.visited >= LIBRARY_MAX_DROPPED_ENTRIES) {
    state.skipped.push({
      name: entryName(entry),
      reason: LIBRARY_DROP_SKIP_REASONS.droppedEntryLimit
    });
    state.stopped = true;
    return;
  }
  state.visited += 1;

  if (entry.isFile) {
    const name = entryName(entry);
    if (reachFileLimit(name, state)) return;
    const fileEntry = entry as FileSystemFileEntry;
    try {
      const file = await new Promise<File>((resolve, reject) => {
        fileEntry.file(
          (resolved) => resolve(resolved),
          (error) => reject(error)
        );
      });
      state.files.push(file);
    } catch {
      state.skipped.push({ name, reason: LIBRARY_DROP_SKIP_REASONS.unreadableEntry });
    }
    return;
  }

  if (entry.isDirectory) {
    const name = entryName(entry);
    if (depth >= LIBRARY_MAX_DROPPED_DEPTH) {
      state.skipped.push({ name, reason: LIBRARY_DROP_SKIP_REASONS.folderTooDeep });
      return;
    }
    const directory = entry as FileSystemDirectoryEntry;
    try {
      const reader = directory.createReader();
      for (;;) {
        if (state.stopped) return;
        const batch = await new Promise<FileSystemEntry[]>((resolve, reject) => {
          reader.readEntries(
            (entries) => resolve(entries),
            (error) => reject(error)
          );
        });
        if (batch.length === 0) break;
        for (const child of batch) {
          if (state.stopped) return;
          await visitEntry(child, depth + 1, state);
        }
      }
    } catch {
      state.skipped.push({ name, reason: LIBRARY_DROP_SKIP_REASONS.unreadableEntry });
    }
  }
}

/**
 * 从拖拽事件中收集文件：支持普通文件、文件夹（递归）与一次拖入多个项目。
 * 所有条目在第一次 await 前同步快照，避免 DataTransfer 在事件结束后失效。
 * 文件夹遍历受文件数、访问条目数与嵌套深度上限约束，单个条目读取失败不会中断整批导入。
 */
export async function collectDroppedFiles(dataTransfer: DataTransfer): Promise<DroppedFilesResult> {
  const fallbackFiles = Array.from(dataTransfer.files ?? []);
  const items = Array.from(dataTransfer.items ?? []);
  const entries: FileSystemEntry[] = [];
  const state: DropCollectionState = { files: [], skipped: [], visited: 0, stopped: false };
  let sawFileItem = false;

  for (const item of items) {
    if (state.stopped) break;
    if (item.kind !== 'file') continue;
    sawFileItem = true;
    let entry: FileSystemEntry | null = null;
    try {
      entry = typeof item.webkitGetAsEntry === 'function' ? item.webkitGetAsEntry() : null;
    } catch {
      entry = null;
    }
    if (entry) {
      entries.push(entry);
      continue;
    }
    try {
      const file = item.getAsFile();
      if (!file) continue;
      if (state.files.length >= LIBRARY_MAX_FOLDER_FILES) {
        state.skipped.push({ name: file.name, reason: LIBRARY_DROP_SKIP_REASONS.folderFileLimit });
        state.stopped = true;
        continue;
      }
      state.files.push(file);
    } catch {
      state.skipped.push({ name: UNNAMED_ENTRY, reason: LIBRARY_DROP_SKIP_REASONS.unreadableEntry });
    }
  }

  for (const entry of entries) {
    if (state.stopped) break;
    await visitEntry(entry, 0, state);
  }

  // 仅当 items 不可用或没有任何文件条目时才回退 files；
  // 遍历过文件条目后即使结果为空也保留 skipped，避免重复导入或丢失跳过原因。
  const files = sawFileItem ? state.files : fallbackFiles;
  return { files, skipped: state.skipped };
}
