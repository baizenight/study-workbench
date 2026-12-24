import { createHash } from 'node:crypto';
import { promises as fs, type Stats } from 'node:fs';
import path from 'node:path';
import { zipSync } from 'fflate';
import type { DataManagementInfo } from '../../shared/contract';
import { createTempFilePath } from './fs-store';

export const DATA_BACKUP_FORMAT = 'study-workbench-backup';
export const DATA_BACKUP_VERSION = 1;
export const DATA_BACKUP_MANIFEST_FILE = 'manifest.json';
export const DATA_BACKUP_EXTENSION = 'zip';
export const DATA_WORKSPACES_DIR = 'workspaces';

const SYMLINK_REJECTED = '数据目录包含符号链接或重解析点，已拒绝操作';
const INVALID_DATA_ROOT = '数据目录无效';
const INVALID_DESTINATION = '备份目标路径无效';
const DESTINATION_INSIDE_ROOT = '备份文件不能保存到数据目录内';

// 字段名归一化后属于敏感凭据的键，仅从顶层应用模型配置（models.json）中剔除；
// hasApiKey 等布尔标记不在此列。用户工作区/资料库/产物中的 JSON 不做字段清理。
const SECRET_FIELD_NAMES = new Set([
  'apikey',
  'apikeyencrypted',
  'secret',
  'clientsecret',
  'secretkey',
  'privatekey',
  'accesstoken',
  'refreshtoken',
  'sessiontoken',
  'password',
  'passwd',
  'credentials',
  'credential',
  'authorization',
  'authtoken',
  'token',
  'cookie',
  'setcookie',
  'xapikey'
]);

const SENSITIVE_FILE_EXTENSIONS = new Set(['.key', '.pem', '.p12', '.pfx']);
// 应用原子写的临时文件形如 `<file>.<pid>.<timestamp>.<8位hex>.tmp`；只跳过该模式，避免误跳用户 *.tmp 内容。
const APP_ATOMIC_TEMP_NAME = /\.\d+\.\d+\.[0-9a-f]{8}\.tmp$/i;

function isAppAtomicTempName(fileName: string): boolean {
  return APP_ATOMIC_TEMP_NAME.test(fileName);
}

/** 仅顶层应用级配置做密钥字段脱敏（大小写不敏感匹配 Windows 文件系统）；其余文件按原始字节备份。 */
function isSanitizedAppConfigPath(archivePath: string): boolean {
  return archivePath.toLowerCase() === 'models.json';
}

export interface DataBackupFileEntry {
  path: string;
  bytes: number;
  sha256: string;
}

export interface DataBackupManifest {
  format: typeof DATA_BACKUP_FORMAT;
  version: typeof DATA_BACKUP_VERSION;
  createdAt: string;
  files: DataBackupFileEntry[];
}

export interface CreateDataBackupOptions {
  dataRoot: string;
  destinationPath: string;
  now?: Date;
}

export interface ResetDataRootOptions {
  dataRoot: string;
}

export interface DataManagementServiceOptions {
  dataRoot: string;
  now?: () => Date;
}

function normalizeFieldName(name: string): string {
  return name.replace(/[-_\s]/g, '').toLowerCase();
}

function isSecretFieldName(name: string): boolean {
  return SECRET_FIELD_NAMES.has(normalizeFieldName(name));
}

/** 仅顶层应用目录下已知凭据/密钥文件跳过；子目录（资料库、工作区、产物）同名文件属于用户内容必须保留。 */
function isSkippedTopLevelFile(archivePath: string): boolean {
  if (archivePath.includes('/')) return false;
  const lower = archivePath.toLowerCase();
  const extension = path.extname(lower);
  if (SENSITIVE_FILE_EXTENSIONS.has(extension)) return true;
  if (lower === '.env' || lower.startsWith('.env.')) return true;
  const normalized = normalizeFieldName(path.basename(lower, extension));
  return (
    normalized === 'credential' ||
    normalized === 'credentials' ||
    normalized === 'secret' ||
    normalized === 'secrets' ||
    normalized === 'apikey' ||
    normalized === 'apikeys'
  );
}

function sanitizeJsonValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(sanitizeJsonValue);
  }
  if (typeof value === 'object' && value !== null) {
    const result: Record<string, unknown> = {};
    for (const [key, child] of Object.entries(value)) {
      if (isSecretFieldName(key)) continue;
      result[key] = sanitizeJsonValue(child);
    }
    return result;
  }
  return value;
}

function resolveDataRoot(input: string): string {
  if (typeof input !== 'string' || input.trim().length === 0) {
    throw new Error(INVALID_DATA_ROOT);
  }
  const root = path.resolve(input);
  if (root === path.parse(root).root) {
    throw new Error(INVALID_DATA_ROOT);
  }
  return root;
}

function isInsideRoot(root: string, target: string): boolean {
  const relative = path.relative(root, target);
  if (relative === '') return true;
  if (relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    return false;
  }
  return true;
}

async function lstatIfExists(target: string): Promise<Stats | undefined> {
  try {
    return await fs.lstat(target);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}

interface WalkedFile {
  archivePath: string;
  filePath: string;
}

async function collectBackupFiles(
  root: string,
  currentDir: string,
  relativePrefix: string,
  files: WalkedFile[]
): Promise<void> {
  const entries = await fs.readdir(currentDir, { withFileTypes: true });
  entries.sort((left, right) => left.name.localeCompare(right.name));
  for (const entry of entries) {
    if (isAppAtomicTempName(entry.name)) continue;
    const fullPath = path.join(currentDir, entry.name);
    const stat = await fs.lstat(fullPath);
    if (stat.isSymbolicLink()) {
      throw new Error(SYMLINK_REJECTED);
    }
    const archivePath = relativePrefix ? `${relativePrefix}/${entry.name}` : entry.name;
    if (stat.isDirectory()) {
      await collectBackupFiles(root, fullPath, archivePath, files);
      continue;
    }
    if (!stat.isFile()) continue;
    if (isSkippedTopLevelFile(archivePath)) continue;
    files.push({ archivePath, filePath: fullPath });
  }
}

async function readBackupFileBytes(file: WalkedFile): Promise<Uint8Array> {
  const raw = await fs.readFile(file.filePath);
  if (isSanitizedAppConfigPath(file.archivePath)) {
    const text = raw.toString('utf8');
    try {
      const parsed = JSON.parse(text) as unknown;
      const sanitized = sanitizeJsonValue(parsed);
      return new Uint8Array(Buffer.from(`${JSON.stringify(sanitized, null, 2)}\n`, 'utf8'));
    } catch {
      // 无法解析的顶层模型配置无法保证不含密钥字段：fail-closed 中止备份，不原样带出。
      throw new Error('模型配置无法解析，已中止备份以避免泄露密钥');
    }
  }
  return new Uint8Array(raw);
}

export function defaultBackupFileName(now: Date = new Date()): string {
  const stamp = now.toISOString().replace(/\.\d{3}Z$/, 'Z').replace(/[-:]/g, '');
  return `study-workbench-backup-${stamp}.${DATA_BACKUP_EXTENSION}`;
}

/**
 * 把数据根下的应用数据打包成 zip 备份：
 * - 清单 manifest.json 记录每个成员的路径、字节数与 SHA-256；
 * - 跳过临时文件与顶层已知凭据/密钥文件；仅对顶层应用配置 models.json 递归剔除密钥字段；
 * - 用户工作区/资料库/产物文件按原始字节完整保留，不改写 JSON 格式或删除用户字段；
 * - 先写同目录临时文件再原子替换，失败/取消不留下半成品。
 */
export async function createDataBackup(options: CreateDataBackupOptions): Promise<string> {
  const dataRoot = resolveDataRoot(options.dataRoot);
  const rawDestination = options.destinationPath;
  if (typeof rawDestination !== 'string' || rawDestination.trim().length === 0) {
    throw new Error(INVALID_DESTINATION);
  }
  const destinationPath = path.resolve(rawDestination);
  if (!path.isAbsolute(rawDestination)) {
    throw new Error(INVALID_DESTINATION);
  }
  if (isInsideRoot(dataRoot, destinationPath)) {
    throw new Error(DESTINATION_INSIDE_ROOT);
  }
  if (path.basename(destinationPath).length === 0) {
    throw new Error(INVALID_DESTINATION);
  }

  const rootStat = await lstatIfExists(dataRoot);
  if (rootStat && (rootStat.isSymbolicLink() || !rootStat.isDirectory())) {
    throw new Error(INVALID_DATA_ROOT);
  }
  const existingDestination = await lstatIfExists(destinationPath);
  if (
    existingDestination &&
    (existingDestination.isSymbolicLink() || existingDestination.isDirectory())
  ) {
    throw new Error(INVALID_DESTINATION);
  }

  const walkedFiles: WalkedFile[] = [];
  if (rootStat) {
    await collectBackupFiles(dataRoot, dataRoot, '', walkedFiles);
  }
  walkedFiles.sort((left, right) =>
    left.archivePath < right.archivePath ? -1 : left.archivePath > right.archivePath ? 1 : 0
  );

  const entries: Record<string, Uint8Array> = {};
  const manifestFiles: DataBackupFileEntry[] = [];
  for (const file of walkedFiles) {
    const bytes = await readBackupFileBytes(file);
    entries[file.archivePath] = bytes;
    manifestFiles.push({
      path: file.archivePath,
      bytes: bytes.byteLength,
      sha256: createHash('sha256').update(bytes).digest('hex')
    });
  }
  const manifest: DataBackupManifest = {
    format: DATA_BACKUP_FORMAT,
    version: DATA_BACKUP_VERSION,
    createdAt: (options.now ?? new Date()).toISOString(),
    files: manifestFiles
  };
  entries[DATA_BACKUP_MANIFEST_FILE] = new Uint8Array(
    Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`, 'utf8')
  );
  const archiveBytes = zipSync(entries);

  const tempPath = createTempFilePath(destinationPath);
  try {
    await fs.writeFile(tempPath, archiveBytes, { flag: 'wx' });
    try {
      await fs.rename(tempPath, destinationPath);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== 'EEXIST' && code !== 'EPERM' && code !== 'ENOTEMPTY') throw error;
      const stat = await lstatIfExists(destinationPath);
      if (!stat || stat.isDirectory() || stat.isSymbolicLink()) throw error;
      await fs.unlink(destinationPath);
      await fs.rename(tempPath, destinationPath);
    }
  } catch (error) {
    await fs.rm(tempPath, { force: true }).catch(() => undefined);
    const code = (error as NodeJS.ErrnoException).code;
    throw new Error(
      code ? `无法写入备份文件（${code}）` : error instanceof Error ? error.message : '无法写入备份文件'
    );
  }
  return destinationPath;
}

async function assertNoSymlinkTree(directory: string): Promise<void> {
  const entries = await fs.readdir(directory, { withFileTypes: true });
  for (const entry of entries) {
    const fullPath = path.join(directory, entry.name);
    const stat = await fs.lstat(fullPath);
    if (stat.isSymbolicLink()) {
      throw new Error(SYMLINK_REJECTED);
    }
    if (stat.isDirectory()) {
      await assertNoSymlinkTree(fullPath);
    }
  }
}

/**
 * 清空数据根内的全部应用数据（保留数据根目录本身）。
 * 删除前先递归确认不存在符号链接/重解析点；绝不触碰数据根之外的文件与系统凭据管理器。
 */
export async function resetDataRoot(options: ResetDataRootOptions): Promise<void> {
  const dataRoot = resolveDataRoot(options.dataRoot);
  const rootStat = await lstatIfExists(dataRoot);
  if (!rootStat) return;
  if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) {
    throw new Error(INVALID_DATA_ROOT);
  }
  await assertNoSymlinkTree(dataRoot);
  const entries = await fs.readdir(dataRoot);
  for (const entry of entries) {
    await fs.rm(path.join(dataRoot, entry), {
      recursive: true,
      force: true,
      maxRetries: 3,
      retryDelay: 50
    });
  }
}

/** 数据管理服务：只暴露固定数据根/工作区目录与受控备份、重置能力。 */
export class DataManagementService {
  readonly dataRoot: string;
  readonly workspaceRoot: string;
  private readonly now: () => Date;

  constructor(options: DataManagementServiceOptions) {
    this.dataRoot = resolveDataRoot(options.dataRoot);
    this.workspaceRoot = path.join(this.dataRoot, DATA_WORKSPACES_DIR);
    this.now = options.now ?? (() => new Date());
  }

  getInfo(): DataManagementInfo {
    return { dataRoot: this.dataRoot, workspaceRoot: this.workspaceRoot };
  }

  resolveFolder(target: unknown): string {
    if (target === 'data') return this.dataRoot;
    if (target === 'workspaces') return this.workspaceRoot;
    throw new Error('数据目录类型无效');
  }

  defaultBackupFileName(): string {
    return defaultBackupFileName(this.now());
  }

  exportBackup(destinationPath: string): Promise<string> {
    return createDataBackup({
      dataRoot: this.dataRoot,
      destinationPath,
      now: this.now()
    });
  }

  reset(): Promise<void> {
    return resetDataRoot({ dataRoot: this.dataRoot });
  }
}
