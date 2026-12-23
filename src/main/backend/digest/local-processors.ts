import type {
  DigestInput,
  DigestProcessor,
  DigestProcessorRegistry,
  DigestRunOptions
} from '../digest';
import {
  readDigestSourceBytes,
  readDigestTimeoutMs,
  toDigestFailure
} from './processor-utils';
import { throwIfAborted } from './errors';
import { buildDigestMetadata } from './metadata';
import { runDigestWorker } from './worker/client';
import type { DigestWorkerKind, WorkerResourceLimits } from './worker/protocol';

export interface LocalDigestProcessorsOptions {
  /** 测试可注入自定义 worker 入口；生产留空使用构建产物。 */
  readonly workerPath?: string;
  /** 覆盖单次解析 worker 的资源上限（测试可注入极小上限验证失败可读）。 */
  readonly resourceLimits?: WorkerResourceLimits;
}

function buildProcessor(kind: DigestWorkerKind, options: LocalDigestProcessorsOptions): DigestProcessor {
  return {
    async digest(input: DigestInput, runOptions?: DigestRunOptions) {
      const signal = runOptions?.signal;
      const timeoutMs = readDigestTimeoutMs(runOptions);
      try {
        const bytes = await readDigestSourceBytes(input, signal);
        const markdown = await runDigestWorker({
          kind,
          title: input.title,
          fileName: input.fileName,
          bytes,
          signal,
          timeoutMs,
          workerPath: options.workerPath,
          resourceLimits: options.resourceLimits
        });
        throwIfAborted(signal);
        const metadata = buildDigestMetadata(markdown, input.title);
        return {
          markdown,
          summary: metadata.summary,
          keywords: metadata.keywords
        };
      } catch (error) {
        throw toDigestFailure(error, signal, input.fileName, '本地消化失败');
      }
    }
  };
}

/**
 * 本地解析消化器注册表（ticket 13）：TXT/MD、PDF 文字层、PPTX。
 * 解析在独立 worker_threads 中执行（不阻塞主进程事件循环，可被超时/取消/删除/dispose 立即终止），
 * worker 不访问文件系统；源文件字节由 FileLibrary 通过 SafeStoreFs.readFileBytes 安全读取后传入。
 * 图片/音频/视频不在本地解析注册表中；ticket 14 由模型处理器在 WorkbenchStore 中补齐。
 */
export function createLocalDigestProcessors(
  options: LocalDigestProcessorsOptions = {}
): DigestProcessorRegistry {
  const textProcessor = buildProcessor('txt', options);
  const markdownProcessor = buildProcessor('md', options);
  return {
    txt: textProcessor,
    md: markdownProcessor,
    pdf: buildProcessor('pdf', options),
    pptx: buildProcessor('pptx', options)
  };
}
