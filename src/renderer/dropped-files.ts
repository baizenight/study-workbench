async function collectEntryFiles(entry: FileSystemEntry): Promise<File[]> {
  if (entry.isFile) {
    const fileEntry = entry as FileSystemFileEntry;
    const file = await new Promise<File>((resolve, reject) => {
      fileEntry.file(
        (resolved) => resolve(resolved),
        (error) => reject(error)
      );
    });
    return [file];
  }
  if (entry.isDirectory) {
    const directory = entry as FileSystemDirectoryEntry;
    const reader = directory.createReader();
    const children: FileSystemEntry[] = [];
    for (;;) {
      const batch = await new Promise<FileSystemEntry[]>((resolve, reject) => {
        reader.readEntries(
          (entries) => resolve(entries),
          (error) => reject(error)
        );
      });
      if (batch.length === 0) break;
      children.push(...batch);
    }
    const files: File[] = [];
    for (const child of children) {
      files.push(...(await collectEntryFiles(child)));
    }
    return files;
  }
  return [];
}

/**
 * 从拖拽事件中收集文件：支持普通文件、文件夹（递归）与一次拖入多个项目。
 * 所有条目在第一次 await 前同步快照，避免 DataTransfer 在事件结束后失效。
 */
export async function collectDroppedFiles(dataTransfer: DataTransfer): Promise<File[]> {
  const fallbackFiles = Array.from(dataTransfer.files ?? []);
  const items = Array.from(dataTransfer.items ?? []);
  const entries: FileSystemEntry[] = [];
  const directFiles: File[] = [];

  for (const item of items) {
    if (item.kind !== 'file') continue;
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
      if (file) directFiles.push(file);
    } catch {
      // Ignore unreadable item; other items may still be importable.
    }
  }

  const collected: File[] = [...directFiles];
  for (const entry of entries) {
    try {
      collected.push(...(await collectEntryFiles(entry)));
    } catch {
      // Skip unreadable entry instead of aborting the whole drop.
    }
  }

  return collected.length > 0 ? collected : fallbackFiles;
}
