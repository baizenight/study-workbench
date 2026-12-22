import { promises as fs } from 'node:fs';
import path from 'node:path';
import { deflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { digestPdf } from '../../src/main/backend/digest/pdf-digest';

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

function assemblePdf(
  objects: readonly PdfObjectSpec[],
  rootId: number | null,
  trailerExtra = ''
): Uint8Array {
  const chunks: Uint8Array[] = [];
  let length = 0;
  const push = (chunk: Uint8Array): void => {
    chunks.push(chunk);
    length += chunk.byteLength;
  };
  const pushText = (text: string): void => push(encodeLatin1(text));

  pushText('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n');
  const sorted = [...objects].sort((left, right) => left.id - right.id);
  const offsets = new Map<number, number>();
  for (const object of sorted) {
    offsets.set(object.id, length);
    pushText(`${object.id} 0 obj\n${object.body}\n`);
    if (object.stream) {
      pushText('stream\n');
      push(object.stream);
      pushText('\nendstream\n');
    }
    pushText('endobj\n');
  }

  const maxId = sorted.reduce((max, object) => Math.max(max, object.id), 0);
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
  const rootPart = rootId === null ? '' : `/Root ${rootId} 0 R `;
  pushText(
    `trailer\n<< /Size ${maxId + 1} ${rootPart}${trailerExtra} >>\nstartxref\n${xrefOffset}\n%%EOF\n`
  );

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
    const id = this.nextId;
    this.nextId += 1;
    return id;
  }

  set(id: number, body: string, stream?: Uint8Array): number {
    this.objects.push({ id, body, stream });
    return id;
  }

  add(body: string, stream?: Uint8Array): number {
    return this.set(this.reserve(), body, stream);
  }

  addStream(entries: string, data: string | Uint8Array): number {
    const raw = typeof data === 'string' ? encodeLatin1(data) : data;
    const payload = deflateSync(raw);
    const trimmed = entries.trim();
    const entriesPart = trimmed === '' ? '' : `${trimmed} `;
    return this.add(
      `<< ${entriesPart}/Filter /FlateDecode /Length ${payload.byteLength} >>`,
      payload
    );
  }

  build(rootId: number, trailerExtra = ''): Uint8Array {
    return assemblePdf(this.objects, rootId, trailerExtra);
  }
}

interface SimplePageSpec {
  readonly content: string | readonly string[];
  readonly resources?: string | ((fontId: number) => string);
}

function simpleHelveticaPdf(
  pages: readonly SimplePageSpec[],
  options: {
    readonly configure?: (builder: PdfBuilder, ids: { fontId: number }) => void;
    readonly trailerExtra?: (ids: { fontId: number }) => string;
  } = {}
): Uint8Array {
  const builder = new PdfBuilder();
  const catalogId = builder.reserve();
  const pagesId = builder.reserve();
  const fontId = builder.add(
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>'
  );
  options.configure?.(builder, { fontId });
  const pageIds: number[] = [];
  for (const page of pages) {
    const contents = typeof page.content === 'string' ? [page.content] : page.content;
    const contentIds = contents.map((text) => builder.addStream('', text));
    const contentsRef =
      contentIds.length === 1
        ? `${contentIds[0]!} 0 R`
        : `[${contentIds.map((id) => `${id} 0 R`).join(' ')}]`;
    const resources =
      typeof page.resources === 'function'
        ? page.resources(fontId)
        : page.resources ?? `/Font << /F1 ${fontId} 0 R >>`;
    pageIds.push(
      builder.add(
        `<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 595 842] /Resources << ${resources} >> /Contents ${contentsRef} >>`
      )
    );
  }
  builder.set(
    pagesId,
    `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pageIds.length} >>`
  );
  builder.set(catalogId, `<< /Type /Catalog /Pages ${pagesId} 0 R >>`);
  return builder.build(catalogId, options.trailerExtra?.({ fontId }) ?? '');
}

const IMAGE_2X2_RGB = new Uint8Array([255, 0, 0, 0, 255, 0, 0, 0, 255, 255, 255, 0]);
const FIXTURE_DIR = path.resolve(__dirname, '../fixtures/digest');

async function readFixture(name: string): Promise<Uint8Array> {
  return new Uint8Array(await fs.readFile(path.join(FIXTURE_DIR, name)));
}

describe('PDF 文字层本地解析器（pdfjs-dist）', () => {
  it('解析多页 PDF：标题层级、段落、表格、公式、图片位置与页码', async () => {
    let imageId = 0;
    const pdf = simpleHelveticaPdf(
      [
        {
          content: [
            'BT /F1 24 Tf 1 0 0 1 72 760 Tm (Mechanics) Tj ET',
            'BT /F1 18 Tf 1 0 0 1 72 720 Tm (Kinematics) Tj ET',
            'BT /F1 14 Tf 1 0 0 1 72 690 Tm (Example) Tj ET',
            'BT /F1 12 Tf 1 0 0 1 72 650 Tm (An object moves with constant velocity.) Tj ET',
            'BT /F1 12 Tf 1 0 0 1 72 636 Tm (Its displacement grows linearly with time.) Tj ET',
            'BT /F1 12 Tf 1 0 0 1 72 606 Tm (Temperature 25\\260C is comfortable.) Tj ET',
            'BT /F1 12 Tf 1 0 0 1 72 566 Tm (v = d / t) Tj ET',
            'BT /F1 12 Tf 1 0 0 1 72 526 Tm (Name) Tj 1 0 0 1 220 526 Tm (Value) Tj 1 0 0 1 360 526 Tm (Unit) Tj ET',
            'BT /F1 12 Tf 1 0 0 1 72 510 Tm (Speed) Tj 1 0 0 1 220 510 Tm (5) Tj 1 0 0 1 360 510 Tm (m/s) Tj ET',
            'BT /F1 12 Tf 1 0 0 1 72 494 Tm (Time) Tj 1 0 0 1 220 494 Tm (2) Tj 1 0 0 1 360 494 Tm (s) Tj ET',
            'q 100 0 0 60 72 380 cm /Im1 Do Q',
            'BT /F1 12 Tf 1 0 0 1 72 300 Tm (After the figure.) Tj ET'
          ].join('\n'),
          resources: (fontId) =>
            `/Font << /F1 ${fontId} 0 R >> /XObject << /Im1 ${imageId} 0 R >>`
        },
        {
          content: [
            'BT /F1 12 Tf 1 0 0 1 72 740 Tm (Second page content with details.) Tj ET',
            'q 50 0 0 40 72 600 cm /Im1 Do Q'
          ].join('\n'),
          resources: (fontId) =>
            `/Font << /F1 ${fontId} 0 R >> /XObject << /Im1 ${imageId} 0 R >>`
        }
      ],
      {
        configure: (builder) => {
          imageId = builder.addStream(
            '/Type /XObject /Subtype /Image /Width 2 /Height 2 /ColorSpace /DeviceRGB /BitsPerComponent 8',
            IMAGE_2X2_RGB
          );
        }
      }
    );

    const markdown = await digestPdf(pdf, { title: '测试讲义' });

    expect(markdown.startsWith('# 测试讲义\n\n')).toBe(true);
    expect(markdown).toContain('\n\n> 第 1 页\n\n');
    expect(markdown).toContain('\n\n> 第 2 页\n\n');
    expect(markdown).toContain('## Mechanics');
    expect(markdown).toContain('### Kinematics');
    expect(markdown).toContain('#### Example');
    expect(markdown).toContain(
      'An object moves with constant velocity. Its displacement grows linearly with time.'
    );
    expect(markdown).toContain('Temperature 25°C is comfortable.');
    expect(markdown).toContain('$$\nv = d / t\n$$');
    expect(markdown).toContain(
      [
        '| Name | Value | Unit |',
        '| --- | --- | --- |',
        '| Speed | 5 | m/s |',
        '| Time | 2 | s |'
      ].join('\n')
    );
    expect(markdown).toContain('> 图片位置：第 1 页 · 第 1 张（2×2）');
    expect(markdown).toContain('> 图片位置：第 2 页 · 第 1 张（2×2）');
    expect(markdown).toContain('After the figure.');
    expect(markdown).toContain('Second page content with details.');

    const indexOf = (needle: string): number => markdown.indexOf(needle);
    expect(indexOf('## Mechanics')).toBeLessThan(indexOf('### Kinematics'));
    expect(indexOf('### Kinematics')).toBeLessThan(indexOf('#### Example'));
    expect(indexOf('#### Example')).toBeLessThan(indexOf('An object moves with constant velocity.'));
    expect(indexOf('An object moves with constant velocity.')).toBeLessThan(indexOf('$$\nv = d / t\n$$'));
    expect(indexOf('$$\nv = d / t\n$$')).toBeLessThan(indexOf('| Name | Value | Unit |'));
    expect(indexOf('| Time | 2 | s |')).toBeLessThan(
      indexOf('> 图片位置：第 1 页 · 第 1 张（2×2）')
    );
    expect(indexOf('> 图片位置：第 1 页 · 第 1 张（2×2）')).toBeLessThan(
      indexOf('After the figure.')
    );
    expect(indexOf('After the figure.')).toBeLessThan(indexOf('> 第 2 页'));
    expect(indexOf('Second page content with details.')).toBeLessThan(
      indexOf('> 图片位置：第 2 页 · 第 1 张（2×2）')
    );
    expect(markdown).not.toContain('$$Mechanics$$');
  });

  it('真实夹具 sample-text.pdf 与 scan-no-text.pdf 输出预期结构与扫描件错误', async () => {
    const sample = await readFixture('sample-text.pdf');
    const markdown = await digestPdf(sample, { title: '线性代数讲义' });
    expect(markdown.startsWith('# 线性代数讲义\n\n')).toBe(true);
    expect(markdown).toContain('> 第 1 页');
    expect(markdown).toContain('> 第 2 页');
    expect(markdown).toContain('> 第 3 页');
    expect(markdown).toMatch(/^## /m);
    expect(markdown).toContain('| ');
    expect(markdown).toMatch(/\$\$[\s\S]*\$\$/);
    expect(markdown).toContain('图片位置：第 3 页');
    expect(markdown).toContain('线性代数讲义');

    const scan = await readFixture('scan-no-text.pdf');
    await expect(digestPdf(scan, { title: '扫描讲义' })).rejects.toThrow(
      'PDF 缺少可提取的文字层（扫描件暂不支持 OCR）'
    );
  });

  it('错误：非 PDF 文件、加密 PDF、仅图片扫描件均给出可读错误', async () => {
    await expect(
      digestPdf(new TextEncoder().encode('plain text, not pdf'), { title: 'x' })
    ).rejects.toThrow('不是有效的 PDF 文件');
    await expect(digestPdf(new Uint8Array(0), { title: 'x' })).rejects.toThrow(
      '不是有效的 PDF 文件'
    );

    let encryptId = 0;
    const encrypted = simpleHelveticaPdf(
      [{ content: 'BT /F1 12 Tf 1 0 0 1 72 700 Tm (Secret) Tj ET' }],
      {
        configure: (builder) => {
          encryptId = builder.add('<< /Filter /Standard /V 1 /R 2 /O (owner) /U (user) /P -44 >>');
        },
        trailerExtra: () => `/Encrypt ${encryptId} 0 R `
      }
    );
    await expect(digestPdf(encrypted, { title: '加密' })).rejects.toThrow(
      'PDF 已加密，无法提取文字层'
    );

    let imageId = 0;
    const imageOnly = simpleHelveticaPdf(
      [
        {
          content: 'q 100 0 0 60 72 380 cm /Im1 Do Q',
          resources: (fontId) => `/Font << /F1 ${fontId} 0 R >> /XObject << /Im1 ${imageId} 0 R >>`
        }
      ],
      {
        configure: (builder) => {
          imageId = builder.addStream(
            '/Type /XObject /Subtype /Image /Width 2 /Height 2 /ColorSpace /DeviceRGB /BitsPerComponent 8',
            IMAGE_2X2_RGB
          );
        }
      }
    );
    await expect(digestPdf(imageOnly, { title: '扫描件' })).rejects.toThrow(
      'PDF 缺少可提取的文字层（扫描件暂不支持 OCR）'
    );
  });

  it('畸形输入：抛出可读错误而不挂死/崩溃', async () => {
    await expect(digestPdf(encodeLatin1('%PDF-1.4\n'), { title: '残缺' })).rejects.toBeInstanceOf(
      Error
    );
    await expect(
      digestPdf(encodeLatin1('%PDF-1.4\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R\nendobj\n'), {
        title: '残缺'
      })
    ).rejects.toBeInstanceOf(Error);

    const cyclic = new PdfBuilder();
    const catalogId = cyclic.reserve();
    const pagesId = cyclic.reserve();
    cyclic.set(pagesId, `<< /Type /Pages /Kids [${pagesId} 0 R] /Count 1 >>`);
    cyclic.set(catalogId, `<< /Type /Catalog /Pages ${pagesId} 0 R >>`);
    await expect(digestPdf(cyclic.build(catalogId), { title: '环' })).rejects.toBeInstanceOf(Error);

    const badStream = new PdfBuilder();
    const badCatalog = badStream.reserve();
    const badPages = badStream.reserve();
    const badContentId = badStream.add(
      '<< /Filter /FlateDecode /Length 5 >>',
      new Uint8Array([0xff, 0xff, 0xff, 0xff, 0xff])
    );
    const badPage = badStream.add(
      `<< /Type /Page /Parent ${badPages} 0 R /MediaBox [0 0 595 842] /Contents ${badContentId} 0 R >>`
    );
    badStream.set(badPages, `<< /Type /Pages /Kids [${badPage} 0 R] /Count 1 >>`);
    badStream.set(badCatalog, `<< /Type /Catalog /Pages ${badPages} 0 R >>`);
    await expect(digestPdf(badStream.build(badCatalog), { title: '坏流' })).rejects.toBeInstanceOf(
      Error
    );
  });
});
