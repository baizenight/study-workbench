import { promises as fs } from 'node:fs';
import path from 'node:path';
import { deflateSync, inflateSync } from 'node:zlib';
import { describe, expect, it, vi } from 'vitest';
import {
  ModelHttpError,
  classifyModelHttpStatus,
  performModelRequest,
  validateModelCallConfig
} from '../../src/main/backend/model-http';
import { normalizeOwnedBytes } from '../../src/main/backend/digest/bytes';
import { DigestCancelledError, DigestResourceLimitError, DigestTimeoutError } from '../../src/main/backend/digest/errors';
import { createLocalDigestProcessors } from '../../src/main/backend/digest/local-processors';
import {
  MODEL_VISION_REQUEST_LIMITS,
  createProviderDigestModelClient,
  type DigestModelClient,
  type VisionDigestRequest
} from '../../src/main/backend/digest/model-client';
import {
  MAX_DIGEST_MARKDOWN_CHARS,
  createModelDigestProcessors,
  withPdfOcrFallback
} from '../../src/main/backend/digest/model-processors';
import {
  PDF_OCR_LIMITS,
  encodePdfImageObject,
  extractPdfOcrImages
} from '../../src/main/backend/digest/pdf/ocr-images';
import { PdfDigestError } from '../../src/main/backend/digest/pdf/errors';
import { validatePdfInput } from '../../src/main/backend/digest/pdf/input';
import { runPdfOcrPagesWorker } from '../../src/main/backend/digest/worker/client';
import type { DigestInput, DigestProcessor } from '../../src/main/backend/digest';

const FIXTURE_DIR = path.resolve(__dirname, '../fixtures/digest');
const PIXEL_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

async function readScanFixture(): Promise<Uint8Array> {
  return new Uint8Array(await fs.readFile(path.join(FIXTURE_DIR, 'scan-no-text.pdf')));
}

function makeInput(bytes: Uint8Array, overrides: Partial<DigestInput> = {}): DigestInput {
  return {
    sourceId: 'src-1',
    title: '扫描讲义',
    fileName: 'scan.pdf',
    extension: '.pdf',
    type: 'pdf',
    sourcePath: 'unused',
    readSource: async () => bytes,
    ...overrides
  };
}

function runOptions(overrides: { signal?: AbortSignal; timeoutMs?: number } = {}) {
  return { signal: overrides.signal ?? new AbortController().signal, timeoutMs: overrides.timeoutMs ?? 10_000 };
}

function decodePng(base64: string): {
  width: number;
  height: number;
  bitDepth: number;
  colorType: number;
  pixels: Uint8Array;
} {
  const bytes = Buffer.from(base64, 'base64');
  expect(Array.from(bytes.subarray(0, 8))).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  let offset = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  const idat: Buffer[] = [];
  let sawIend = false;
  while (offset < bytes.length) {
    const length = bytes.readUInt32BE(offset);
    const type = bytes.subarray(offset + 4, offset + 8).toString('ascii');
    const data = bytes.subarray(offset + 8, offset + 8 + length);
    const expectedCrc = bytes.readUInt32BE(offset + 8 + length);
    const crcInput = bytes.subarray(offset + 4, offset + 8 + length);
    let crc = 0xffffffff;
    for (const byte of crcInput) {
      crc ^= byte;
      for (let bit = 0; bit < 8; bit += 1) {
        crc = (crc & 1) !== 0 ? 0xedb88320 ^ (crc >>> 1) : crc >>> 1;
      }
    }
    expect((crc ^ 0xffffffff) >>> 0).toBe(expectedCrc);
    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8]!;
      colorType = data[9]!;
      expect(data[10]).toBe(0);
      expect(data[11]).toBe(0);
      expect(data[12]).toBe(0);
    } else if (type === 'IDAT') {
      idat.push(Buffer.from(data));
    } else if (type === 'IEND') {
      sawIend = true;
    }
    offset += 12 + length;
  }
  expect(sawIend).toBe(true);
  const inflated = inflateSync(Buffer.concat(idat));
  return { width, height, bitDepth, colorType, pixels: new Uint8Array(inflated) };
}

interface DecodedPng {
  width: number;
  height: number;
  pixels: Uint8Array;
}

function extractRows(decoded: DecodedPng, bytesPerPixel: number): Uint8Array {
  const rowLength = decoded.width * bytesPerPixel;
  const output = new Uint8Array(rowLength * decoded.height);
  for (let y = 0; y < decoded.height; y += 1) {
    const sourceOffset = y * (rowLength + 1);
    expect(decoded.pixels[sourceOffset]).toBe(0);
    output.set(decoded.pixels.subarray(sourceOffset + 1, sourceOffset + 1 + rowLength), y * rowLength);
  }
  return output;
}

function fakeResponse(options: {
  status?: number;
  chunks?: Uint8Array[];
  failRead?: boolean;
  onCancel?: () => void;
  onRelease?: () => void;
}): Response {
  const chunks = [...(options.chunks ?? [])];
  let index = 0;
  return {
    status: options.status ?? 200,
    ok: (options.status ?? 200) >= 200 && (options.status ?? 200) < 300,
    body: {
      cancel: async () => {
        options.onCancel?.();
      },
      getReader: () => ({
        read: async () => {
          if (options.failRead) throw new Error('stream read failed');
          if (index >= chunks.length) return { done: true, value: undefined };
          const value = chunks[index++]!;
          return { done: false, value };
        },
        cancel: async () => {
          options.onCancel?.();
        },
        releaseLock: () => {
          options.onRelease?.();
        }
      })
    }
  } as unknown as Response;
}

function buildPdfWithImages(count: number, width = 2, height = 2): Buffer {
  const objects: string[] = [];
  objects.push('<< /Type /Catalog /Pages 2 0 R >>');
  objects.push('<< /Type /Pages /Kids [3 0 R] /Count 1 >>');
  const actualImageIds = Array.from({ length: count }, (_, index) => 5 + index);
  objects[2] = `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Resources << /XObject << ${actualImageIds
    .map((id, index) => `/Im${index + 1} ${id} 0 R`)
    .join(' ')} >> >> /Contents 4 0 R >>`;
  const content = Array.from(
    { length: count },
    (_, index) => `q 20 0 0 20 ${10 + index * 15} 100 cm /Im${index + 1} Do Q\n`
  ).join('');
  // 内容流对象占 id=4，图片对象从 id=5 开始
  const compressedContent = deflateSync(Buffer.from(content, 'latin1')).toString('latin1');
  objects.push(
    `<< /Filter /FlateDecode /Length ${Buffer.byteLength(compressedContent, 'latin1')} >>\nstream\n${compressedContent}\nendstream`
  );
  for (let index = 0; index < count; index += 1) {
    const pixels = Buffer.alloc(width * height * 3, 80 + index * 20);
    const imageStream = deflateSync(pixels).toString('latin1');
    objects.push(
      `<< /Type /XObject /Subtype /Image /Width ${width} /Height ${height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /FlateDecode /Length ${Buffer.byteLength(imageStream, 'latin1')} >>\nstream\n${imageStream}\nendstream`
    );
  }
  const header = Buffer.from('%PDF-1.4\n', 'ascii');
  const chunks: Buffer[] = [header];
  let offset = header.length;
  const offsets: number[] = [];
  objects.forEach((body, index) => {
    offsets.push(offset);
    const part = Buffer.from(`${index + 1} 0 obj\n${body}\nendobj\n`, 'latin1');
    chunks.push(part);
    offset += part.length;
  });
  const xref = [
    `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`,
    ...offsets.map((value) => `${String(value).padStart(10, '0')} 00000 n \n`)
  ].join('');
  const trailer = `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${offset}\n%%EOF\n`;
  chunks.push(Buffer.from(xref + trailer, 'ascii'));
  return Buffer.concat(chunks);
}

describe('P1-1 类型化错误码与 OCR 回退', () => {
  it('本地 PDF 处理器经 worker 保留 PdfDigestError 类型与 PDF_NO_TEXT_LAYER 错误码', async () => {
    const scan = await readScanFixture();
    const pdf = createLocalDigestProcessors().pdf!;
    await expect(pdf.digest(makeInput(scan), runOptions())).rejects.toMatchObject({
      name: 'PdfDigestError',
      code: 'PDF_NO_TEXT_LAYER'
    });
  });

  it('非扫描/加密/取消/超时错误不触发 OCR 回退，即使文案含扫描件和 OCR', async () => {
    const ocrDigest = vi.fn(async () => ({ markdown: '# OCR\n', summary: 's', keywords: ['k'] }));
    const ocr: DigestProcessor = { digest: ocrDigest };
    const cases: unknown[] = [
      new PdfDigestError('PDF 已加密，无法提取文字层', 'PDF_ENCRYPTED'),
      new DigestCancelledError(),
      new DigestTimeoutError(100),
      new Error('普通错误：扫描件 OCR 文案不应驱动回退')
    ];
    for (const failure of cases) {
      const local: DigestProcessor = {
        digest: async () => {
          throw failure;
        }
      };
      await expect(withPdfOcrFallback(local, ocr).digest(makeInput(new Uint8Array([1])), runOptions())).rejects.toBe(failure);
    }
    expect(ocrDigest).not.toHaveBeenCalled();

    const scannedLocal: DigestProcessor = {
      digest: async () => {
        throw new PdfDigestError('任意展示文案', 'PDF_NO_TEXT_LAYER');
      }
    };
    await expect(withPdfOcrFallback(scannedLocal, ocr).digest(makeInput(new Uint8Array([1])), runOptions())).resolves.toMatchObject({ markdown: '# OCR\n' });
    expect(ocrDigest).toHaveBeenCalledTimes(1);
  });

  it('OCR worker 在途取消与超时会中止并返回控制错误', async () => {
    const scan = await readScanFixture();
    const controller = new AbortController();
    let enteredPage!: () => void;
    const pageReady = new Promise<void>((resolve) => {
      enteredPage = resolve;
    });
    const running = runPdfOcrPagesWorker({
      title: '扫描讲义',
      fileName: 'scan-no-text.pdf',
      bytes: scan,
      signal: controller.signal,
      timeoutMs: 10_000,
      onPage: async () => {
        enteredPage();
        await new Promise<void>(() => undefined);
      }
    });
    await pageReady;
    controller.abort(new DigestCancelledError());
    await expect(running).rejects.toBeInstanceOf(DigestCancelledError);

    await expect(
      runPdfOcrPagesWorker({
        title: '扫描讲义',
        fileName: 'scan-no-text.pdf',
        bytes: await readScanFixture(),
        timeoutMs: 1,
        onPage: async () => undefined
      })
    ).rejects.toBeInstanceOf(DigestTimeoutError);
  });
});

describe('P1-2 OCR 与模型请求预算、流式处理与 Markdown 上限', () => {
  it('PNG 编码按图像种类生成可解码 PNG（签名/IHDR/CRC/zlib 像素）', () => {
    const rgb = encodePdfImageObject({
      width: 2,
      height: 1,
      kind: 2,
      data: new Uint8Array([255, 0, 0, 0, 255, 0])
    });
    expect(rgb).not.toBeNull();
    const decodedRgb = decodePng(rgb!.base64);
    expect([decodedRgb.width, decodedRgb.height, decodedRgb.bitDepth, decodedRgb.colorType]).toEqual([2, 1, 8, 2]);
    expect(Array.from(extractRows(decodedRgb, 3))).toEqual([255, 0, 0, 0, 255, 0]);

    const rgba = encodePdfImageObject({
      width: 1,
      height: 1,
      kind: 3,
      data: new Uint8Array([10, 20, 30, 40])
    });
    const decodedRgba = decodePng(rgba!.base64);
    expect([decodedRgba.width, decodedRgba.height, decodedRgba.colorType]).toEqual([1, 1, 6]);
    expect(Array.from(extractRows(decodedRgba, 4))).toEqual([10, 20, 30, 40]);

    const gray = encodePdfImageObject({
      width: 8,
      height: 1,
      kind: 1,
      data: new Uint8Array([0b10100000])
    });
    const decodedGray = decodePng(gray!.base64);
    expect([decodedGray.width, decodedGray.height, decodedGray.colorType]).toEqual([8, 1, 2]);
    const rows = Array.from(extractRows(decodedGray, 3));
    expect(rows.slice(0, 3)).toEqual([255, 255, 255]);
    expect(rows.slice(3, 6)).toEqual([0, 0, 0]);
    expect(rows.slice(6, 9)).toEqual([255, 255, 255]);
  });

  it('页面图片流式提取逐页回调并校验页数/图片数/像素/单图/总字节上限与非法 PDF', async () => {
    const result = await extractPdfOcrImages(await readScanFixture(), {
      onPage: (page) => {
        expect(page.pageNumber).toBe(1);
        expect(page.images).toHaveLength(1);
        const decoded = decodePng(page.images[0]!.base64);
        expect([decoded.width, decoded.height, decoded.colorType]).toEqual([16, 16, 2]);
      }
    });
    expect(result).toEqual({ pageCount: 1 });

    const expectLimit = async (limits: Partial<typeof PDF_OCR_LIMITS>, message: RegExp) => {
      await expect(
        extractPdfOcrImages(await readScanFixture(), { onPage: () => undefined, limits })
      ).rejects.toMatchObject({ name: 'DigestResourceLimitError', message: expect.stringMatching(message) });
    };
    await expectLimit({ maxPages: 0 }, /页数.*上限/);
    await expectLimit({ maxImagesPerPage: 0 }, /图片数量.*上限/);
    await expectLimit({ maxImagePixels: 1 }, /像素过大/);
    await expectLimit({ maxImageBytes: 10 }, /单页图像过大/);
    await expectLimit({ maxTotalImageBytes: 10 }, /总大小.*上限/);

    await expect(
      extractPdfOcrImages(new Uint8Array([1, 2, 3]), { onPage: () => undefined })
    ).rejects.toMatchObject({ name: 'PdfDigestError', code: 'PDF_INVALID' });
  });

  it('多图页面按单次请求图片数拆分调用视觉模型，输出保留页码与图片定位', async () => {
    const pdfBytes = new Uint8Array(buildPdfWithImages(5));
    const calls: VisionDigestRequest[] = [];
    const client: DigestModelClient = {
      async vision(request) {
        calls.push(request);
        return `批次识别 ${calls.length}`;
      },
      async transcribe() {
        return [];
      }
    };
    const processors = createModelDigestProcessors({
      resolveModel: async (capability) => ({
        capability,
        config: {
          providerTemplateId: 'openai',
          baseUrl: 'https://api.openai.com/v1',
          model: 'gpt-4o-mini',
          apiKey: 'key'
        }
      }),
      modelClient: client
    });
    const result = await processors.pdf.digest(
      makeInput(pdfBytes, { fileName: 'multi.pdf' }),
      runOptions()
    );
    expect(calls.length).toBe(2);
    expect(calls[0]!.images.length).toBeLessThanOrEqual(MODEL_VISION_REQUEST_LIMITS.maxImages);
    expect(calls[1]!.images.length).toBe(1);
    expect(result.markdown).toContain('> 第 1 页');
    expect(result.markdown.match(/> 图片位置：第 1 页/g)).toHaveLength(5);
    expect(result.markdown).toContain('批次识别 1');
    expect(result.markdown).toContain('批次识别 2');
  });

  it('模型视觉客户端拒绝超数量/超 16MB 图片请求，并限制 Markdown 总长度', async () => {
    const fetchImpl = (async () => new Response('{}', { status: 200 })) as typeof fetch;
    const client = createProviderDigestModelClient({ fetchImpl });
    const baseConfig = {
      providerTemplateId: 'openai' as const,
      baseUrl: 'https://api.openai.com/v1',
      model: 'gpt-4o-mini',
      apiKey: 'key'
    };
    const tooMany = Array.from({ length: MODEL_VISION_REQUEST_LIMITS.maxImages + 1 }, () => ({
      mimeType: 'image/png',
      base64: 'AAAA',
      label: 'img'
    }));
    await expect(
      client.vision({ config: baseConfig, prompt: 'x', images: tooMany })
    ).rejects.toThrow(/最多包含 4 张图片/);

    const bigBase64 = Buffer.alloc(MODEL_VISION_REQUEST_LIMITS.maxImageBytes + 1).toString('base64');
    await expect(
      client.vision({
        config: baseConfig,
        prompt: 'x',
        images: [{ mimeType: 'image/png', base64: bigBase64, label: 'big' }]
      })
    ).rejects.toThrow(/总大小超过 16 MB/);

    const processors = createModelDigestProcessors({
      resolveModel: async (capability) => ({ capability, config: baseConfig }),
      modelClient: { ...client, vision: async () => 'x'.repeat(MAX_DIGEST_MARKDOWN_CHARS + 1) }
    });
    await expect(
      processors.image.digest(
        makeInput(new Uint8Array(Buffer.from(PIXEL_PNG_BASE64, 'base64')), {
          title: '图',
          fileName: 'a.png',
          extension: '.png',
          type: 'image'
        }),
        runOptions()
      )
    ).rejects.toThrow(/长度上限/);
  });
});

describe('P1-3 共享 HTTP / PDF 输入 / 字节模块', () => {
  it('共享模型配置校验与状态分类', () => {
    expect(validateModelCallConfig(null)).toEqual({ ok: false, message: '请求配置无效' });
    expect(validateModelCallConfig({ providerTemplateId: 'nope' })).toMatchObject({ ok: false });
    expect(
      validateModelCallConfig({
        providerTemplateId: 'openai',
        baseUrl: 'https://api.openai.com/v1',
        model: 'gpt-4o-mini',
        apiKey: '  '
      })
    ).toEqual({ ok: false, message: '请先填写 API Key' });
    const valid = validateModelCallConfig({
      providerTemplateId: 'openai',
      baseUrl: 'https://api.openai.com/v1',
      model: 'gpt-4o-mini',
      apiKey: ' key '
    });
    expect(valid.ok).toBe(true);
    if (valid.ok) expect(valid.config.apiKey).toBe('key');

    expect(classifyModelHttpStatus(302)).toBe('redirect');
    expect(classifyModelHttpStatus(401)).toBe('invalid-api-key');
    expect(classifyModelHttpStatus(413)).toBe('payload-too-large');
    expect(classifyModelHttpStatus(503)).toBe('server-error');
  });

  it('共享请求在超限/读取失败时 cancel reader 并释放锁，区分超时与外部取消', async () => {
    const onCancel = vi.fn();
    const onRelease = vi.fn();
    await expect(
      performModelRequest({
        fetchImpl: (async () => fakeResponse({ chunks: [new Uint8Array(10)], onCancel, onRelease })) as typeof fetch,
        url: 'https://example.invalid/v1',
        init: { method: 'POST' },
        timeoutMs: 1000,
        maxResponseBytes: 5
      })
    ).rejects.toMatchObject({ kind: 'response-too-large' });
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(onRelease).toHaveBeenCalledTimes(1);

    const readFailCancel = vi.fn();
    const readFailRelease = vi.fn();
    await expect(
      performModelRequest({
        fetchImpl: (async () =>
          fakeResponse({ failRead: true, onCancel: readFailCancel, onRelease: readFailRelease })) as typeof fetch,
        url: 'https://example.invalid/v1',
        init: { method: 'POST' },
        timeoutMs: 1000,
        maxResponseBytes: 100
      })
    ).rejects.toMatchObject({ kind: 'unexpected-response' });
    expect(readFailCancel).toHaveBeenCalledTimes(1);
    expect(readFailRelease).toHaveBeenCalledTimes(1);

    const hangingFetch = ((_url: string | URL | Request, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
        });
      })) as typeof fetch;
    await expect(
      performModelRequest({
        fetchImpl: hangingFetch,
        url: 'https://example.invalid/v1',
        init: { method: 'POST' },
        timeoutMs: 20,
        maxResponseBytes: 100
      })
    ).rejects.toMatchObject({ kind: 'timeout' });

    const inFlightController = new AbortController();
    const inFlight = performModelRequest({
      fetchImpl: hangingFetch,
      url: 'https://example.invalid/v1',
      init: { method: 'POST' },
      signal: inFlightController.signal,
      timeoutMs: 1000,
      maxResponseBytes: 100
    });
    setTimeout(() => inFlightController.abort(), 10);
    await expect(inFlight).rejects.toMatchObject({ kind: 'cancelled' });

    const controller = new AbortController();
    controller.abort();
    await expect(
      performModelRequest({
        fetchImpl: hangingFetch,
        url: 'https://example.invalid/v1',
        init: { method: 'POST' },
        signal: controller.signal,
        timeoutMs: 1000,
        maxResponseBytes: 100
      })
    ).rejects.toMatchObject({ kind: 'cancelled' });

    const nonSuccessCancel = vi.fn();
    const response = await performModelRequest({
      fetchImpl: (async () =>
        fakeResponse({ status: 302, onCancel: nonSuccessCancel })) as typeof fetch,
      url: 'https://example.invalid/v1',
      init: { method: 'POST' },
      timeoutMs: 1000,
      maxResponseBytes: 100
    });
    expect(response).toEqual({ status: 302, text: '' });
    expect(nonSuccessCancel).toHaveBeenCalledTimes(1);
  });

  it('统一 PDF 头校验与自有字节规范化，模型客户端无 segments 时使用 text+duration 兜底', async () => {
    expect(() => validatePdfInput(new Uint8Array([1, 2, 3]))).toThrowError(PdfDigestError);
    expect(() => validatePdfInput(Buffer.from('%PDF-1.7\n...'))).not.toThrow();
    expect(() => validatePdfInput(new Uint8Array())).toThrowError(PdfDigestError);

    const shared = Buffer.from('%PDF-1.4 rest');
    const normalized = normalizeOwnedBytes(shared);
    expect(normalized.buffer).not.toBe(shared.buffer);
    expect(Buffer.from(normalized).toString('utf8')).toBe('%PDF-1.4 rest');
    const owned = new Uint8Array(4);
    expect(normalizeOwnedBytes(owned)).toBe(owned);

    const client = createProviderDigestModelClient({
      fetchImpl: (async () =>
        new Response(JSON.stringify({ text: '只有文本', duration: 4.5 }), { status: 200 })) as typeof fetch,
      timeoutMs: 1000
    });
    const segments = await client.transcribe({
      config: {
        providerTemplateId: 'openai',
        baseUrl: 'https://api.openai.com/v1',
        model: 'whisper-1',
        apiKey: 'key'
      },
      audio: { bytes: new Uint8Array([1, 2]), fileName: 'a.mp3', mimeType: 'audio/mpeg' }
    });
    expect(segments).toEqual([{ startMs: 0, endMs: 4500, text: '只有文本' }]);
  });

  it('模型客户端读取失败时取消 reader 并输出安全中文错误', async () => {
    const cancel = vi.fn();
    const release = vi.fn();
    const client = createProviderDigestModelClient({
      fetchImpl: (async () => fakeResponse({ failRead: true, onCancel: cancel, onRelease: release })) as typeof fetch,
      timeoutMs: 1000
    });
    await expect(
      client.vision({
        config: {
          providerTemplateId: 'openai',
          baseUrl: 'https://api.openai.com/v1',
          model: 'gpt-4o-mini',
          apiKey: 'secret-key'
        },
        prompt: 'x',
        images: [{ mimeType: 'image/png', base64: 'AAAA', label: 'a' }]
      })
    ).rejects.toThrow('模型服务返回了非预期响应');
    expect(cancel).toHaveBeenCalled();
    expect(release).toHaveBeenCalled();
  });
});
