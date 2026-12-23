import type { LibraryFileType } from '../../shared/library';

export interface DigestSourceReadOptions {
  readonly signal?: AbortSignal;
}

/**
 * 消化器输入。sourcePath 是后端校验后的绝对路径，位于当前工作区资料库内。
 * 消化器只允许读取源文件，不得修改它；实际读取必须经 readSource（FileLibrary 通过 SafeStoreFs 提供）
 * 进入资料库安全边界，不允许自行拼接路径或访问任意外部路径。
 */
export interface DigestInput {
  readonly sourceId: string;
  readonly title: string;
  readonly fileName: string;
  readonly extension: string;
  readonly type: LibraryFileType;
  readonly sourcePath: string;
  /** 通过 SafeStoreFs 安全边界读取源文件原始字节（校验路径/符号链接/大小上限并支持取消）。 */
  readonly readSource?: (options?: DigestSourceReadOptions) => Promise<Uint8Array>;
}

export interface DigestResult {
  /** 完整的 Markdown 消化产物，必须非空。 */
  readonly markdown: string;
  /** 简短说明，写入资料条目与 INDEX.md。 */
  readonly summary?: string;
  /** 关键词，写入资料条目与 INDEX.md。 */
  readonly keywords?: readonly string[];
}

/** 单次消化运行的取消信号与超时配置；处理器应监听 signal，在取消/超时时尽快收手。 */
export interface DigestRunOptions {
  readonly signal: AbortSignal;
  readonly timeoutMs: number;
}

export interface DigestProcessor {
  digest(input: DigestInput, options?: DigestRunOptions): Promise<DigestResult>;
}

/** 消化调度配置：同时运行的处理器上限与单次超时（毫秒）。 */
export interface DigestPipelineOptions {
  readonly maxConcurrent?: number;
  readonly timeoutMs?: number;
}

export const DEFAULT_DIGEST_MAX_CONCURRENT = 2;
export const DEFAULT_DIGEST_TIMEOUT_MS = 120_000;
export const MAX_DIGEST_MAX_CONCURRENT = 32;
export const MIN_DIGEST_TIMEOUT_MS = 1;
export const MAX_DIGEST_TIMEOUT_MS = 30 * 60_000;

/**
 * 按源文件类型注册消化器。未注册的类型会进入「失败」状态并保留可读原因，可重新消化。
 * 本地解析器（ticket 13）与模型消化（ticket 14）都通过该接口接入。
 */
export type DigestProcessorRegistry = Partial<Record<LibraryFileType, DigestProcessor>>;
