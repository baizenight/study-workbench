import { promises as fs } from 'node:fs';
import type {
  DigestInput,
  DigestProcessor,
  DigestProcessorRegistry,
  DigestRunOptions
} from '../digest';
import { describeError } from '../library-manifest';
import { buildDigestMetadata } from './metadata';
import { digestPdf } from './pdf-digest';
import { digestPptx } from './pptx-digest';
import { digestTextDocument } from './text-digest';

const CANCEL_MESSAGE = '消化已取消';

function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted) {
    throw new Error(CANCEL_MESSAGE);
  }
}

function normalizeSignalError(error: unknown, signal: AbortSignal | undefined): unknown {
  if (signal?.aborted) return new Error(CANCEL_MESSAGE);
  if (error instanceof Error && error.name === 'AbortError') return new Error(CANCEL_MESSAGE);
  return error;
}

async function readSource(input: DigestInput, signal: AbortSignal | undefined): Promise<Uint8Array> {
  throwIfAborted(signal);
  try {
    const bytes = await fs.readFile(input.sourcePath, signal ? { signal } : undefined);
    throwIfAborted(signal);
    return new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  } catch (error) {
    throw normalizeSignalError(error, signal);
  }
}

function buildProcessor(
  run: (input: DigestInput, bytes: Uint8Array, signal: AbortSignal | undefined) => string
): DigestProcessor {
  return {
    async digest(input, options?: DigestRunOptions) {
      const signal = options?.signal;
      try {
        const bytes = await readSource(input, signal);
        throwIfAborted(signal);
        const markdown = run(input, bytes, signal);
        throwIfAborted(signal);
        const metadata = buildDigestMetadata(markdown, input.title);
        return {
          markdown,
          summary: metadata.summary,
          keywords: metadata.keywords
        };
      } catch (error) {
        const normalized = normalizeSignalError(error, signal);
        if (normalized instanceof Error && normalized.message.includes(CANCEL_MESSAGE)) {
          throw normalized;
        }
        const message = describeError(normalized, '本地消化失败');
        throw new Error(message === '本地消化失败' ? `${input.fileName}：本地消化失败` : message);
      }
    }
  };
}

/**
 * 本地解析消化器注册表（ticket 13）：TXT/MD、PDF 文字层、PPTX。
 * 仅读取资料库已校验的源文件路径，不写任何文件；产物落盘/清单/索引更新仍由 FileLibrary 通过 SafeStoreFs 完成。
 * 图片/音频/视频暂未接入本地解析，保持未注册（失败可重试，后续 ticket 14 接入）。
 */
export function createLocalDigestProcessors(): DigestProcessorRegistry {
  const textProcessor = buildProcessor((input, bytes, signal) =>
    digestTextDocument(bytes, {
      title: input.title,
      type: input.type === 'md' ? 'md' : 'txt',
      signal
    })
  );
  return {
    txt: textProcessor,
    md: textProcessor,
    pdf: buildProcessor((input, bytes, signal) =>
      digestPdf(bytes, { title: input.title, signal })
    ),
    pptx: buildProcessor((input, bytes, signal) =>
      digestPptx(bytes, { title: input.title, signal })
    )
  };
}
