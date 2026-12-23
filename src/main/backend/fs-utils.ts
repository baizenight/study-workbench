/**
 * 兼容入口：共享 fs-store 内核已迁移到 `fs-store.ts`，此文件仅保留旧导入路径。
 */
export {
  TEMP_FILE_SUFFIX,
  SerialQueue,
  cleanupTempFiles,
  createTempFilePath,
  isRecord,
  isTempFileName,
  readBytesFileIfExists,
  readJsonFile,
  readJsonIfPossible,
  readTextFileIfExists,
  sanitizeBackupStamp,
  sanitizeFilenameStamp,
  writeJsonAtomic,
  writeTextAtomic,
  writeTextIfMissing,
  writeUniqueBackup
} from './fs-store';
export type {
  AtomicWriteHooks,
  CleanupTempFilesOptions,
  JsonFileReadResult,
  UniqueBackupOptions
} from './fs-store';
