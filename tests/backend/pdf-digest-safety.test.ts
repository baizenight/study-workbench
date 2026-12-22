import { deflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import {
  DigestCancelledError,
  DigestResourceLimitError,
  DigestTimeoutError
} from '../../src/main/backend/digest/errors';
import { digestPdf } from '../../src/main/backend/digest/pdf-digest';
import { PDF_LIMITS, PdfBudget } from '../../src/main/backend/digest/pdf/limits';
import { renderPdfMarkdown } from '../../src/main/backend/digest/pdf/render';

function encodeLatin1(text: string): Uint8Array {
  const out = new Uint8Array(text.length);
  for (let index = 0; index < text.length; index += 1) {
    out[index] = text.charCodeAt(index) & 0xff;
  }
  return out;
}

interface PdfObjectSpec {
  readonly id: number;
  readonly body: string;
  readonly stream?: Uint8Array;
}

function assemblePdf(objects: readonly PdfObjectSpec[], rootId: number): Uint8Array {
  const chunks: Uint8Array[] = [];
  let length = 0;
  const push = (chunk: Uint8Array): void => {
    chunks.push(chunk);
    length += chunk.byteLength;
  };
  const pushText = (text: string): void => push(encodeLatin1(text));
  pushText('%PDF-1.4\n');
  const offsets = new Map<number, number>();
  for (const object of [...objects].sort((left, right) => left.id - right.id)) {
    offsets.set(object.id, length);
    pushText(`${object.id} 0 obj\n${object.body}\n`);
    if (object.stream) {
      pushText('stream\n');
      push(object.stream);
      pushText('\nendstream\n');
    }
    pushText('endobj\n');
  }
  const maxId = objects.reduce((max, object) => Math.max(max, object.id), 0);
  const xrefOffset = length;
  pushText(`xref\n0 ${maxId + 1}\n0000000000 65535 f \n`);
  for (let id = 1; id <= maxId; id += 1) {
    const offset = offsets.get(id);
    pushText(
      offset === undefined
        ? '0000000000 65535 f \n'
        : `${String(offset).padStart(10, '0')} 00000 n \n`
    );
  }
  pushText(`trailer\n<< /Size ${maxId + 1} /Root ${rootId} 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`);
  const out = new Uint8Array(length);
  let cursor = 0;
  for (const chunk of chunks) {
    out.set(chunk, cursor);
    cursor += chunk.byteLength;
  }
  return out;
}

class PdfBuilder {
  private readonly objects: PdfObjectSpec[] = [];
  private nextId = 1;

  reserve(): number {
    return this.nextId++;
  }

  set(id: number, body: string, stream?: Uint8Array): number {
    this.objects.push({ id, body, stream });
    return id;
  }

  add(body: string, stream?: Uint8Array): number {
    return this.set(this.reserve(), body, stream);
  }

  addStream(entries: string, data: string | Uint8Array, compress = true): number {
    const raw = typeof data === 'string' ? encodeLatin1(data) : data;
    const payload = compress ? deflateSync(raw) : raw;
    const filter = compress ? '/Filter /FlateDecode ' : '';
    const trimmed = entries.trim();
    const entriesPart = trimmed === '' ? '' : `${trimmed} `;
    return this.add(
      `<< ${entriesPart}${filter}/Length ${payload.byteLength} >>`,
      payload
    );
  }

  build(rootId: number): Uint8Array {
    return assemblePdf(this.objects, rootId);
  }
}

function pagesSkeleton(): {
  builder: PdfBuilder;
  catalogId: number;
  pagesId: number;
  fontId: number;
} {
  const builder = new PdfBuilder();
  const catalogId = builder.reserve();
  const pagesId = builder.reserve();
  const fontId = builder.add(
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>'
  );
  return { builder, catalogId, pagesId, fontId };
}

function finishPages(
  builder: PdfBuilder,
  catalogId: number,
  pagesId: number,
  pageIds: readonly number[]
): Uint8Array {
  const kids = pageIds.map((id) => `${id} 0 R`).join(' ');
  builder.set(
    pagesId,
    `<< /Type /Pages /Kids [${kids}] /Count ${pageIds.length} >>`
  );
  builder.set(catalogId, `<< /Type /Catalog /Pages ${pagesId} 0 R >>`);
  return builder.build(catalogId);
}

function singlePageContentPdf(content: string): Uint8Array {
  const { builder, catalogId, pagesId, fontId } = pagesSkeleton();
  const contentId = builder.addStream('', content);
  const pageId = builder.add(
    `<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 ${fontId} 0 R >> >> /Contents ${contentId} 0 R >>`
  );
  return finishPages(builder, catalogId, pagesId, [pageId]);
}

function singlePageRawStreamPdf(body: string, payload: Uint8Array): Uint8Array {
  const { builder, catalogId, pagesId, fontId } = pagesSkeleton();
  const contentId = builder.add(body, payload);
  const pageId = builder.add(
    `<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 ${fontId} 0 R >> >> /Contents ${contentId} 0 R >>`
  );
  return finishPages(builder, catalogId, pagesId, [pageId]);
}

function multiPageTextPdf(pageCount: number): Uint8Array {
  const { builder, catalogId, pagesId, fontId } = pagesSkeleton();
  const pageIds: number[] = [];
  for (let pageNumber = 1; pageNumber <= pageCount; pageNumber += 1) {
    const contentId = builder.addStream(
      '',
      `BT /F1 12 Tf 1 0 0 1 72 760 Tm (Page ${pageNumber}) Tj ET`
    );
    pageIds.push(
      builder.add(
        `<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 ${fontId} 0 R >> >> /Contents ${contentId} 0 R >>`
      )
    );
  }
  return finishPages(builder, catalogId, pagesId, pageIds);
}

describe('PDF 本地解析安全上限与取消', () => {
  it('拒绝 FlateDecode 压缩炸弹（解压膨胀超过安全上限）', async () => {
    const raw = new Uint8Array(PDF_LIMITS.maxInflatedStreamBytes + 1024 * 1024);
    const compressed = deflateSync(raw);
    const pdf = singlePageRawStreamPdf(
      `<< /Filter /FlateDecode /Length ${compressed.byteLength} >>`,
      compressed
    );
    await expect(digestPdf(pdf, { title: '炸弹' })).rejects.toBeInstanceOf(
      DigestResourceLimitError
    );
  });

  it('拒绝声明超大长度的流（巨大流样 PDF）', async () => {
    const pdf = singlePageRawStreamPdf(
      `<< /Filter /FlateDecode /Length ${PDF_LIMITS.maxDeclaredStreamBytes + 1} >>`,
      new Uint8Array([0x78, 0x9c, 0x03, 0x00, 0x00, 0x00, 0x00, 0x01])
    );
    await expect(digestPdf(pdf, { title: '大流' })).rejects.toBeInstanceOf(
      DigestResourceLimitError
    );
  });

  it('拒绝深层嵌套数组/对象而不崩溃', async () => {
    const buildNestedPdf = (nested: string): Uint8Array => {
      const builder = new PdfBuilder();
      const catalogId = builder.reserve();
      const pagesId = builder.reserve();
      const nestedId = builder.add(nested);
      const pageId = builder.add(
        `<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 595 842] /Contents [${nestedId} 0 R] >>`
      );
      return finishPages(builder, catalogId, pagesId, [pageId]);
    };
    const depth = 50_000;
    const deepArray = buildNestedPdf(`${'['.repeat(depth)}${']'.repeat(depth)}`);
    await expect(digestPdf(deepArray, { title: '深数组' })).rejects.toBeInstanceOf(
      DigestResourceLimitError
    );
    const dictDepth = 20_000;
    const deepDict = buildNestedPdf(
      `${'<< /A '.repeat(dictDepth)}null${' >>'.repeat(dictDepth)}`
    );
    await expect(digestPdf(deepDict, { title: '深对象' })).rejects.toBeInstanceOf(
      DigestResourceLimitError
    );
  });

  it('拒绝超过总页数上限的 PDF', async () => {
    const { builder, catalogId, pagesId, fontId } = pagesSkeleton();
    const contentId = builder.addStream('', 'BT /F1 12 Tf 1 0 0 1 72 700 Tm (x) Tj ET');
    const pageId = builder.add(
      `<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 ${fontId} 0 R >> >> /Contents ${contentId} 0 R >>`
    );
    const kids = Array.from(
      { length: PDF_LIMITS.maxPages + 1 },
      () => `${pageId} 0 R`
    ).join(' ');
    builder.set(pagesId, `<< /Type /Pages /Kids [${kids}] /Count ${PDF_LIMITS.maxPages + 1} >>`);
    builder.set(catalogId, `<< /Type /Catalog /Pages ${pagesId} 0 R >>`);
    await expect(digestPdf(builder.build(catalogId), { title: '页数' })).rejects.toBeInstanceOf(
      DigestResourceLimitError
    );
  });

  it('拒绝单页文字量或文字项数量超过上限', async () => {
    const narrowLine = 'i'.repeat(150);
    const charLines: string[] = [];
    for (let index = 0; index < 3600; index += 1) {
      charLines.push(`BT /F1 12 Tf 1 0 0 1 72 500 Tm (${narrowLine}) Tj ET`);
    }
    await expect(
      digestPdf(singlePageContentPdf(charLines.join('\n')), { title: '大字量' })
    ).rejects.toBeInstanceOf(DigestResourceLimitError);

    const manyItems: string[] = [];
    for (let index = 0; index < PDF_LIMITS.maxTextItemsPerPage + 1; index += 1) {
      manyItems.push('BT /F1 12 Tf 1 0 0 1 72 500 Tm (i) Tj ET');
    }
    await expect(
      digestPdf(singlePageContentPdf(manyItems.join('\n')), { title: '多项' })
    ).rejects.toBeInstanceOf(DigestResourceLimitError);
  });

  it('输出 Markdown 大小超过上限时拒绝（渲染器资源上限）', () => {
    const budget = new PdfBudget(undefined);
    const hugeText = 'A'.repeat(PDF_LIMITS.maxOutputChars + 16);
    expect(() =>
      renderPdfMarkdown(
        '标题',
        [
          {
            lines: [{ y: 700, fontSize: 12, cells: [hugeText], text: hugeText, order: 0 }],
            images: []
          }
        ],
        budget
      )
    ).toThrow(DigestResourceLimitError);
  });

  it('取消：解析前与解析中的真实 AbortController 均抛出对应错误类型', async () => {
    const pdf = singlePageContentPdf('BT /F1 12 Tf 1 0 0 1 72 700 Tm (Page one) Tj ET');

    const preAborted = new AbortController();
    preAborted.abort();
    await expect(
      digestPdf(pdf, { title: '取消', signal: preAborted.signal })
    ).rejects.toBeInstanceOf(DigestCancelledError);

    const defaultReason = new AbortController();
    defaultReason.abort();
    await expect(
      digestPdf(pdf, { title: '取消', signal: defaultReason.signal })
    ).rejects.toBeInstanceOf(DigestCancelledError);

    const duringCancelPdf = multiPageTextPdf(120);
    const cancelController = new AbortController();
    const cancelTimer = setTimeout(() => {
      cancelController.abort(new DigestCancelledError());
    }, 0);
    try {
      await expect(
        digestPdf(duringCancelPdf, { title: '取消', signal: cancelController.signal })
      ).rejects.toBeInstanceOf(DigestCancelledError);
    } finally {
      clearTimeout(cancelTimer);
    }
  });

  it('超时：真实 AbortController 定时器触发 DigestTimeoutError', async () => {
    const pdf = multiPageTextPdf(120);
    const timeoutController = new AbortController();
    const timeoutTimer = setTimeout(() => {
      timeoutController.abort(new DigestTimeoutError(25));
    }, 0);
    try {
      await expect(
        digestPdf(pdf, { title: '超时', signal: timeoutController.signal })
      ).rejects.toBeInstanceOf(DigestTimeoutError);
    } finally {
      clearTimeout(timeoutTimer);
    }
  });
});
