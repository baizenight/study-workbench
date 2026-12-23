import { promises as fs, type Stats } from 'node:fs';
import path from 'node:path';
import {
  WORKSPACE_DOSSIER_FILE,
  WORKSPACE_FILE_GROUPS,
  workspaceFileKindForPath,
  type WorkspaceFileEntry,
  type WorkspaceFileGroup
} from '../../shared/workspace-files';
import { isTempFileName } from './fs-store';
import {
  LIBRARY_DIGESTED_DIR,
  LIBRARY_INDEX_FILE,
  LIBRARY_SOURCES_DIR
} from './safe-fs';
import { ARTIFACTS_DIR, ERRORS, LIBRARY_DIR } from './workspace-file-paths';

const MAX_SCAN_DEPTH = 8;
const MAX_SCAN_FILES = 500;

const GROUP_ORDER: ReadonlyMap<WorkspaceFileGroup, number> = new Map(
  WORKSPACE_FILE_GROUPS.map((group, index) => [group, index])
);

interface GroupSpec {
  readonly segments: readonly string[];
  readonly group: WorkspaceFileGroup;
}

const DIRECTORY_GROUPS: readonly GroupSpec[] = [
  { segments: [ARTIFACTS_DIR], group: 'artifact' },
  { segments: [LIBRARY_DIR, LIBRARY_SOURCES_DIR], group: 'library-source' },
  { segments: [LIBRARY_DIR, LIBRARY_DIGESTED_DIR], group: 'library-digest' }
];

const SINGLE_FILE_ENTRIES: Readonly<Record<'dossier' | 'index', GroupSpec>> = {
  dossier: { segments: [WORKSPACE_DOSSIER_FILE], group: 'dossier' },
  index: { segments: [LIBRARY_DIR, LIBRARY_INDEX_FILE], group: 'library-index' }
};

function isTransientFsError(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException).code;
  return code === 'ENOENT' || code === 'ENOTDIR';
}

async function safeLstat(target: string): Promise<Stats | undefined> {
  try {
    return await fs.lstat(target);
  } catch (error) {
    if (isTransientFsError(error)) return undefined;
    throw new Error(ERRORS.accessFailed);
  }
}

export async function assertWorkspaceRoot(root: string): Promise<void> {
  const stat = await safeLstat(root);
  if (!stat) throw new Error(ERRORS.rootMissing);
  if (stat.isSymbolicLink()) throw new Error(ERRORS.symlink);
  if (!stat.isDirectory()) throw new Error(ERRORS.rootMissing);
}

async function statRegularFileWithoutSymlink(
  root: string,
  segments: readonly string[]
): Promise<Stats | undefined> {
  let cursor = root;
  for (let index = 0; index < segments.length; index += 1) {
    cursor = path.join(cursor, segments[index]!);
    const stat = await safeLstat(cursor);
    if (!stat || stat.isSymbolicLink()) return undefined;
    if (index < segments.length - 1) {
      if (!stat.isDirectory()) return undefined;
    } else {
      return stat.isFile() ? stat : undefined;
    }
  }
  return undefined;
}

async function resolveDirectoryWithoutSymlink(
  root: string,
  segments: readonly string[]
): Promise<string | undefined> {
  let cursor = root;
  for (const segment of segments) {
    cursor = path.join(cursor, segment);
    const stat = await safeLstat(cursor);
    if (!stat || stat.isSymbolicLink() || !stat.isDirectory()) return undefined;
  }
  return cursor;
}

function toEntry(
  group: WorkspaceFileGroup,
  relativeSegments: readonly string[],
  stat: Stats
): WorkspaceFileEntry {
  const relativePath = relativeSegments.join('/');
  return {
    path: relativePath,
    name: relativeSegments[relativeSegments.length - 1]!,
    group,
    kind: workspaceFileKindForPath(relativePath),
    size: stat.size,
    modifiedAt: stat.mtime.toISOString()
  };
}

async function readSortedDirectoryNames(directoryPath: string): Promise<string[]> {
  try {
    const names = await fs.readdir(directoryPath);
    names.sort();
    return names;
  } catch (error) {
    // 仅扫描期间目录被删除/重命名（ENOENT/ENOTDIR）时跳过；其他 I/O 错误必须上抛。
    if (isTransientFsError(error)) return [];
    throw new Error(ERRORS.accessFailed);
  }
}

async function walkDirectory(
  directoryPath: string,
  relativeSegments: readonly string[],
  group: WorkspaceFileGroup,
  entries: WorkspaceFileEntry[],
  depth: number
): Promise<void> {
  if (entries.length >= MAX_SCAN_FILES) return;
  const names = await readSortedDirectoryNames(directoryPath);
  for (const name of names) {
    if (entries.length >= MAX_SCAN_FILES) return;
    if (name.startsWith('.') || isTempFileName(name)) continue;
    const fullPath = path.join(directoryPath, name);
    const stat = await safeLstat(fullPath);
    if (!stat) continue;
    if (stat.isSymbolicLink()) continue;
    if (stat.isDirectory()) {
      if (depth < MAX_SCAN_DEPTH) {
        await walkDirectory(fullPath, [...relativeSegments, name], group, entries, depth + 1);
      }
      continue;
    }
    if (!stat.isFile()) continue;
    entries.push(toEntry(group, [...relativeSegments, name], stat));
  }
}

async function scanDirectoryGroup(
  root: string,
  spec: GroupSpec,
  entries: WorkspaceFileEntry[]
): Promise<void> {
  if (entries.length >= MAX_SCAN_FILES) return;
  const directory = await resolveDirectoryWithoutSymlink(root, spec.segments);
  if (!directory) return;
  await walkDirectory(directory, spec.segments, spec.group, entries, 1);
}

async function addSingleFileEntry(
  root: string,
  spec: GroupSpec,
  entries: WorkspaceFileEntry[]
): Promise<void> {
  if (entries.length >= MAX_SCAN_FILES) return;
  const stat = await statRegularFileWithoutSymlink(root, spec.segments);
  if (stat) entries.push(toEntry(spec.group, spec.segments, stat));
}

export async function listWorkspaceFiles(root: string): Promise<WorkspaceFileEntry[]> {
  const entries: WorkspaceFileEntry[] = [];
  await addSingleFileEntry(root, SINGLE_FILE_ENTRIES.dossier, entries);
  for (const spec of DIRECTORY_GROUPS) {
    await scanDirectoryGroup(root, spec, entries);
  }
  await addSingleFileEntry(root, SINGLE_FILE_ENTRIES.index, entries);
  entries.sort((left, right) => {
    const groupDiff = (GROUP_ORDER.get(left.group) ?? 0) - (GROUP_ORDER.get(right.group) ?? 0);
    if (groupDiff !== 0) return groupDiff;
    if (left.path < right.path) return -1;
    if (left.path > right.path) return 1;
    return 0;
  });
  return entries;
}

/** 仅依据对外可见字段生成快照指纹，用于抑制补扫/轮询产生的重复事件。 */
export function fingerprintWorkspaceFiles(files: readonly WorkspaceFileEntry[]): string {
  return JSON.stringify(
    files.map((entry) => [entry.path, entry.group, entry.kind, entry.size, entry.modifiedAt])
  );
}
