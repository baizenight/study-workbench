import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { LibraryEntry } from '../../shared/library';
import { cloneEntry, normalizeStoredEntries } from './library-manifest';
import {
  LIBRARY_DIGESTED_DIR,
  LIBRARY_SOURCES_DIR,
  LIBRARY_TRASH_DIR,
  lstatIfExists,
  type LibraryFileOperation,
  type SafeStoreFs
} from './safe-fs';

export type SourceRenameOperation = Extract<
  LibraryFileOperation,
  'rename-source' | 'reconcile-source'
>;

export interface RenameSourceFileOptions {
  entryId: string;
  fromPath: string;
  toPath: string;
  caseOnly: boolean;
  operation: SourceRenameOperation;
  tempToken: string | number;
}

/**
 * 重命名资料源文件；大小写-only（Windows 文件系统不区分大小写）统一经唯一的临时名两步改名。
 * renameEntry 与启动对账共用这一实现，临时名规则固定为 `.source-rename-<entryId>-<token>.tmp`。
 */
export async function renameSourceFile(
  safeFs: SafeStoreFs,
  options: RenameSourceFileOptions
): Promise<void> {
  const { entryId, fromPath, toPath, caseOnly, operation, tempToken } = options;
  if (!caseOnly) {
    await safeFs.rename(fromPath, toPath, operation);
    return;
  }
  const tempPath = await safeFs.resolveSafePath(
    LIBRARY_SOURCES_DIR,
    entryId,
    `.source-rename-${entryId}-${tempToken}.tmp`
  );
  await safeFs.rename(fromPath, tempPath, operation);
  try {
    await safeFs.rename(tempPath, toPath, operation);
  } catch (error) {
    await safeFs.rename(tempPath, fromPath, operation).catch(() => undefined);
    throw error;
  }
}

export interface LibraryRecoveryOptions {
  safeFs: SafeStoreFs;
  entries: readonly LibraryEntry[];
  stamp: string;
  emitWarning: (message: string) => void;
  nextTempToken: () => string | number;
}

export interface LibraryRecoveryResult {
  entries: LibraryEntry[];
  stateChanged: boolean;
}

/** 启动恢复：源文件对账 → 孤儿/旧临时文件/历史 `.trash` 清理；单条目失败记录警告并继续。 */
export async function recoverLibraryOnStartup(
  options: LibraryRecoveryOptions
): Promise<LibraryRecoveryResult> {
  await reconcileSources(options);
  return cleanupOrphansAndTemp(options);
}

async function reconcileSources(options: LibraryRecoveryOptions): Promise<void> {
  const { safeFs, entries, emitWarning } = options;
  for (const entry of entries) {
    try {
      const sourceDir = await safeFs.resolveSafePath(LIBRARY_SOURCES_DIR, entry.id);
      const dirStat = await lstatIfExists(sourceDir);
      if (!dirStat) {
        emitWarning(`对账：资料「${entry.title}」的源文件目录不存在。`);
        continue;
      }
      if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) {
        emitWarning(`对账：资料「${entry.title}」的源文件目录无效。`);
        continue;
      }
      const names = await fs.readdir(sourceDir);
      if (names.includes(entry.fileName)) {
        const expectedPath = await safeFs.resolveSafePath(
          LIBRARY_SOURCES_DIR,
          entry.id,
          entry.fileName
        );
        const expectedStat = await lstatIfExists(expectedPath);
        if (!expectedStat || expectedStat.isSymbolicLink() || !expectedStat.isFile()) {
          emitWarning(`对账：资料「${entry.title}」的源文件无效。`);
        }
        continue;
      }
      const candidates: string[] = [];
      for (const name of names) {
        const candidatePath = await safeFs.resolveSafePath(
          LIBRARY_SOURCES_DIR,
          entry.id,
          name
        );
        const stat = await lstatIfExists(candidatePath);
        if (stat && !stat.isSymbolicLink() && stat.isFile()) candidates.push(name);
      }
      if (candidates.length === 1) {
        const fromName = candidates[0]!;
        const fromPath = await safeFs.resolveSafePath(
          LIBRARY_SOURCES_DIR,
          entry.id,
          fromName
        );
        const toPath = await safeFs.resolveSafePath(
          LIBRARY_SOURCES_DIR,
          entry.id,
          entry.fileName
        );
        const caseOnly =
          fromName !== entry.fileName &&
          fromName.toLowerCase() === entry.fileName.toLowerCase();
        await renameSourceFile(safeFs, {
          entryId: entry.id,
          fromPath,
          toPath,
          caseOnly,
          operation: 'reconcile-source',
          tempToken: options.nextTempToken()
        });
      } else if (candidates.length === 0) {
        emitWarning(`对账：资料「${entry.title}」的源文件缺失。`);
      } else {
        emitWarning(
          `对账：资料「${entry.title}」的源文件目录存在多个候选文件，无法自动收敛。`
        );
      }
    } catch (error) {
      emitWarning(`对账资料「${entry.title}」失败：${describeError(error, '未知错误')}`);
    }
  }
}

async function cleanupOrphansAndTemp(
  options: LibraryRecoveryOptions
): Promise<LibraryRecoveryResult> {
  const { safeFs, emitWarning, stamp } = options;
  let entries = options.entries.map(cloneEntry);
  let dirty = false;

  // 1. done 条目必须有消化产物；缺失或路径异常时把状态收敛为可重试失败。
  const checked: LibraryEntry[] = [];
  for (const entry of entries) {
    if (entry.digest.status !== 'done') {
      checked.push(cloneEntry(entry));
      continue;
    }
    try {
      const digestPath = await safeFs.resolveSafePath(
        LIBRARY_DIGESTED_DIR,
        `${entry.id}.md`
      );
      const stat = await lstatIfExists(digestPath);
      if (!stat || stat.isSymbolicLink() || !stat.isFile()) {
        checked.push({
          ...cloneEntry(entry),
          digest: { status: 'failed', updatedAt: stamp, error: '消化产物缺失，请重新消化' },
          updatedAt: stamp
        });
        dirty = true;
        emitWarning(`资料「${entry.title}」的消化产物不存在，已标记为可重试的失败状态。`);
        continue;
      }
    } catch (error) {
      checked.push({
        ...cloneEntry(entry),
        digest: {
          status: 'failed',
          updatedAt: stamp,
          error: `消化产物不可用：${describeError(error, '路径无效')}`
        },
        updatedAt: stamp
      });
      dirty = true;
      emitWarning(
        `资料「${entry.title}」的消化产物校验失败，已标记为可重试的失败状态：${describeError(
          error,
          '未知错误'
        )}`
      );
      continue;
    }
    checked.push(cloneEntry(entry));
  }
  if (dirty) entries = normalizeStoredEntries(checked);

  // 2. sources 孤儿目录与多余文件。
  const activeById = new Map(entries.map((entry) => [entry.id, entry]));
  try {
    const sourcesDir = await safeFs.resolveSafePath(LIBRARY_SOURCES_DIR);
    const names = await fs.readdir(sourcesDir);
    for (const name of names) {
      try {
        if (!activeById.has(name)) {
          const target = path.join(sourcesDir, name);
          const stat = await lstatIfExists(target);
          if (!stat) continue;
          if (stat.isSymbolicLink()) await safeFs.removeFile(target, 'purge-orphan');
          else if (stat.isDirectory()) await safeFs.removeDir(target, 'purge-orphan');
          else await safeFs.removeFile(target, 'purge-orphan');
          continue;
        }
        const entry = activeById.get(name)!;
        const sourceDir = await safeFs.resolveSafePath(LIBRARY_SOURCES_DIR, name);
        const children = await fs.readdir(sourceDir);
        if (!children.includes(entry.fileName)) continue;
        const expectedPath = await safeFs.resolveSafePath(
          LIBRARY_SOURCES_DIR,
          name,
          entry.fileName
        );
        const expectedStat = await lstatIfExists(expectedPath);
        if (!expectedStat || expectedStat.isSymbolicLink() || !expectedStat.isFile()) continue;
        for (const child of children) {
          if (child === entry.fileName) continue;
          try {
            const childPath = path.join(sourceDir, child);
            const childStat = await lstatIfExists(childPath);
            if (!childStat) continue;
            if (childStat.isSymbolicLink()) {
              await safeFs.removeFile(childPath, 'purge-orphan');
            } else if (childStat.isDirectory()) {
              await safeFs.removeDir(childPath, 'purge-orphan');
            } else {
              await safeFs.removeFile(childPath, 'purge-orphan');
            }
          } catch (error) {
            emitWarning(
              `清理资料「${entry.title}」的孤儿文件 ${child} 失败：${describeError(
                error,
                '清理失败'
              )}`
            );
          }
        }
      } catch (error) {
        emitWarning(`清理源文件孤儿 ${name} 失败：${describeError(error, '清理失败')}`);
      }
    }
  } catch (error) {
    emitWarning(`清理源文件孤儿目录失败：${describeError(error, '清理失败')}`);
  }

  // 3. digested 孤儿文件：只保留 manifest 中 done 条目的产物。
  const doneIds = new Set(
    entries.filter((entry) => entry.digest.status === 'done').map((entry) => entry.id)
  );
  const allowedDigests = new Set([...doneIds].map((id) => `${id}.md`));
  try {
    const digestedDir = await safeFs.resolveSafePath(LIBRARY_DIGESTED_DIR);
    const names = await fs.readdir(digestedDir);
    for (const name of names) {
      try {
        const target = path.join(digestedDir, name);
        const stat = await lstatIfExists(target);
        if (!stat) continue;
        if (allowedDigests.has(name) && !stat.isSymbolicLink() && stat.isFile()) continue;
        if (stat.isSymbolicLink()) await safeFs.removeFile(target, 'purge-orphan');
        else if (stat.isDirectory()) await safeFs.removeDir(target, 'purge-orphan');
        else await safeFs.removeFile(target, 'purge-orphan');
      } catch (error) {
        emitWarning(`清理消化产物孤儿 ${name} 失败：${describeError(error, '清理失败')}`);
      }
    }
  } catch (error) {
    emitWarning(`清理消化产物孤儿目录失败：${describeError(error, '清理失败')}`);
  }

  // 4. 历史 .trash 一次性清理（只迁移清理，不再写入），根目录旧临时文件。
  await cleanupLegacyTrash(safeFs, emitWarning);
  await cleanupRootTempFiles(safeFs, emitWarning);
  return { entries, stateChanged: dirty };
}

async function cleanupLegacyTrash(
  safeFs: SafeStoreFs,
  emitWarning: (message: string) => void
): Promise<void> {
  const legacyTrash = path.join(safeFs.rootDir, LIBRARY_TRASH_DIR);
  try {
    const stat = await lstatIfExists(legacyTrash);
    if (!stat) return;
    if (stat.isSymbolicLink() || !stat.isDirectory()) {
      await safeFs.removeFile(legacyTrash, 'cleanup-trash');
      return;
    }
    const safePath = await safeFs.resolveSafePath(LIBRARY_TRASH_DIR);
    await safeFs.removeDir(safePath, 'cleanup-trash');
  } catch (error) {
    emitWarning(`清理历史 .trash 失败：${describeError(error, '清理失败')}`);
  }
}

async function cleanupRootTempFiles(
  safeFs: SafeStoreFs,
  emitWarning: (message: string) => void
): Promise<void> {
  try {
    const names = await fs.readdir(safeFs.rootDir);
    for (const name of names) {
      if (!name.endsWith('.tmp')) continue;
      try {
        const target = path.join(safeFs.rootDir, name);
        const stat = await lstatIfExists(target);
        if (!stat) continue;
        if (stat.isSymbolicLink() || stat.isFile()) {
          await safeFs.removeFile(target, 'remove-temp');
        }
      } catch (error) {
        emitWarning(`清理临时文件 ${name} 失败：${describeError(error, '清理失败')}`);
      }
    }
  } catch (error) {
    emitWarning(`清理临时文件失败：${describeError(error, '未知错误')}`);
  }
}

function describeError(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message.trim()) return error.message;
  if (typeof error === 'string' && error.trim()) return error;
  return fallback;
}
