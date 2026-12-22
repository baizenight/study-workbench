import { deflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { digestPdf } from '../../src/main/backend/digest/pdf-digest';

type ByteInput = string | Uint8Array;

/** 把字符串按 Latin-1 写成单字节数组，便于手工拼装 PDF 夹具。 */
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

/** 组装带合法 xref/trailer 的 PDF 字节。rootId 为 null 时写无 /Root 的 trailer（测试降级路径）。 */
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
  pushText(`xref\n0 ${maxId + 1}\n`);
  pushText('0000000000 65535 f \n');
  for (let id = 1; id <= maxId; id += 1) {
    const offset = offsets.get(id);
    if (offset === undefined) {
      pushText('0000000000 65535 f \n');
    } else {
      pushText(`${String(offset).padStart(10, '0')} 00000 n \n`);
    }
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

  addStream(entries: string, data: ByteInput, options: { compress?: boolean } = {}): number {
    const raw = typeof data === 'string' ? encodeLatin1(data) : data;
    const compress = options.compress ?? true;
    const payload = compress ? deflateSync(raw) : raw;
    const filter = compress ? '/Filter /FlateDecode ' : '';
    const trimmed = entries.trim();
    const entriesPart = trimmed === '' ? '' : `${trimmed} `;
    return this.add(`<< ${entriesPart}${filter}/Length ${payload.byteLength} >>`, payload);
  }

  build(rootId: number | null, trailerExtra = ''): Uint8Array {
    return assemblePdf(this.objects, rootId, trailerExtra);
  }
}

interface SimplePageSpec {
  readonly content: string | readonly string[];
  readonly resources?: string | ((fontId: number) => string);
}

interface SimpleDocOptions {
  readonly configure?: (builder: PdfBuilder, ids: { fontId: number }) => void;
  readonly trailerExtra?: string | ((ids: { fontId: number }) => string);
}

/** 生成含 Catalog/Pages/Page/Helvetica 字体、FlateDecode 内容流的标准多页 PDF。 */
function simpleHelveticaPdf(
  pages: readonly SimplePageSpec[],
  options: SimpleDocOptions = {}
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
    const pageId = builder.add(
      `<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 595 842] /Resources << ${resources} >> /Contents ${contentsRef} >>`
    );
    pageIds.push(pageId);
  }

  builder.set(
    pagesId,
    `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pageIds.length} >>`
  );
  builder.set(catalogId, `<< /Type /Catalog /Pages ${pagesId} 0 R >>`);

  const trailerExtra =
    typeof options.trailerExtra === 'function'
      ? options.trailerExtra({ fontId })
      : options.trailerExtra ?? '';
  return builder.build(catalogId, trailerExtra);
}

const IMAGE_2X2_RGB = new Uint8Array([
  0xff, 0x00, 0x00, 0x00, 0xff, 0x00, 0x00, 0x00, 0xff, 0xff, 0xff, 0x00
]);

describe('PDF 文字层本地解析器', () => {
  it('解析多页 PDF：标题层级、段落、表格、公式、图片位置与页码', () => {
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
            IMAGE_2X2_RGB,
            { compress: true }
          );
        }
      }
    );

    const markdown = digestPdf(pdf, { title: '测试讲义' });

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

  it('解析 ToUnicode CMap（bfchar/bfrange）与 Type0 双字节字体，中文行不误判为公式', () => {
    const builder = new PdfBuilder();
    const catalogId = builder.reserve();
    const pagesId = builder.reserve();

    const cmap = [
      '/CIDInit /ProcSet findresource begin',
      '12 dict begin',
      'begincmap',
      '/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def',
      '/CMapName /Test-UCS def',
      '/CMapType 2 def',
      '1 begincodespacerange',
      '<0000> <FFFF>',
      'endcodespacerange',
      '9 beginbfchar',
      '<0001> <5F20>',
      '<0002> <91CF>',
      '<0003> <7B54>',
      '<0004> <6848>',
      '<0005> <6587>',
      '<0006> <5B57>',
      '<0007> <0020>',
      '<0008> <003D>',
      '<0009> <0031>',
      'endbfchar',
      '2 beginbfrange',
      '<0010> <0012> <0041>',
      '<0020> <0021> [<4EF6> <4E0A>]',
      'endbfrange',
      'endcmap',
      'CMapName currentdict /CMap defineresource pop',
      'end',
      'end'
    ].join('\n');
    const cmapId = builder.addStream('', cmap);

    const cidFontId = builder.add(
      '<< /Type /Font /Subtype /CIDFontType2 /BaseFont /TestCID /CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> /DW 1000 >>'
    );
    const type0FontId = builder.add(
      `<< /Type /Font /Subtype /Type0 /BaseFont /TestCID /Encoding /Identity-H /DescendantFonts [${cidFontId} 0 R] /ToUnicode ${cmapId} 0 R >>`
    );

    const content = [
      'BT /F1 20 Tf 1 0 0 1 72 740 Tm <00010002> Tj ET',
      'BT /F1 12 Tf 1 0 0 1 72 700 Tm <000500060007001000110012> Tj ET',
      'BT /F1 12 Tf 1 0 0 1 72 686 Tm <000300040007000800070009> Tj ET',
      'BT /F1 12 Tf 1 0 0 1 72 650 Tm <00200021> Tj ET'
    ].join('\n');
    const contentId = builder.addStream('', content);
    const pageId = builder.add(
      `<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 ${type0FontId} 0 R >> >> /Contents ${contentId} 0 R >>`
    );
    builder.set(pagesId, `<< /Type /Pages /Kids [${pageId} 0 R] /Count 1 >>`);
    builder.set(catalogId, `<< /Type /Catalog /Pages ${pagesId} 0 R >>`);

    const markdown = digestPdf(builder.build(catalogId), { title: '中文讲义' });

    expect(markdown).toContain('## 张量');
    expect(markdown).toContain('文字 ABC');
    expect(markdown).toContain('答案 = 1');
    expect(markdown).toContain('件上');
    // 含中文的 “答案 = 1” 是正文，不应被包装成块级公式。
    expect(markdown).not.toContain('$$\n答案 = 1\n$$');
    expect(markdown).not.toContain('$$');
  });

  it('支持简单字体 WinAnsi 回退与 ToUnicode 覆盖', () => {
    const builder = new PdfBuilder();
    const catalogId = builder.reserve();
    const pagesId = builder.reserve();

    const cmapId = builder.addStream(
      '',
      [
        '1 begincodespacerange',
        '<00> <FF>',
        'endcodespacerange',
        '2 beginbfchar',
        '<41> <0058>',
        '<42> <0059>',
        'endbfchar'
      ].join('\n')
    );
    const toUnicodeFontId = builder.add(
      `<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /ToUnicode ${cmapId} 0 R >>`
    );
    const winAnsiFontId = builder.add(
      '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>'
    );

    const content = [
      'BT /F1 12 Tf 1 0 0 1 72 720 Tm (caf\\351) Tj ET',
      'BT /F2 12 Tf 1 0 0 1 72 690 Tm <4142> Tj ET',
      'BT /F2 12 Tf 1 0 0 1 72 660 Tm (AB) Tj ET'
    ].join('\n');
    const contentId = builder.addStream('', content);
    const pageId = builder.add(
      `<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 ${winAnsiFontId} 0 R /F2 ${toUnicodeFontId} 0 R >> >> /Contents ${contentId} 0 R >>`
    );
    builder.set(pagesId, `<< /Type /Pages /Kids [${pageId} 0 R] /Count 1 >>`);
    builder.set(catalogId, `<< /Type /Catalog /Pages ${pagesId} 0 R >>`);

    const markdown = digestPdf(builder.build(catalogId), { title: '字体测试' });

    expect(markdown).toContain('café');
    expect(markdown).toContain('XY');
    expect(markdown).not.toContain('AB');
  });

  it('解析 /Type /ObjStm 对象流中的页面与字体对象', () => {
    const builder = new PdfBuilder();
    // 预留对象号 1-4：Catalog/Pages/Page/Font 放在对象流中，对象 5 是外部内容流，对象 6 是对象流本身。
    for (let id = 1; id <= 4; id += 1) builder.reserve();
    const contentId = builder.reserve();

    const embedded = [
      { id: 1, body: '<< /Type /Catalog /Pages 2 0 R >>' },
      { id: 2, body: '<< /Type /Pages /Kids [3 0 R] /Count 1 >>' },
      {
        id: 3,
        body: '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>'
      },
      { id: 4, body: '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>' }
    ];

    let offset = 0;
    const pairs: string[] = [];
    const bodies: string[] = [];
    for (const item of embedded) {
      pairs.push(`${item.id} ${offset}`);
      const bodyText = `${item.body} `;
      bodies.push(bodyText);
      offset += encodeLatin1(bodyText).byteLength;
    }
    const header = `${pairs.join(' ')} `;
    const first = encodeLatin1(header).byteLength;
    const objStmData = `${header}${bodies.join('')}`;

    builder.addStream(`/Type /ObjStm /N ${embedded.length} /First ${first}`, objStmData);
    const contentPayload = deflateSync(
      encodeLatin1('BT /F1 12 Tf 1 0 0 1 72 700 Tm (From object stream) Tj ET')
    );
    builder.set(
      contentId,
      `<< /Filter /FlateDecode /Length ${contentPayload.byteLength} >>`,
      contentPayload
    );
    const pdf = builder.build(1);

    const markdown = digestPdf(pdf, { title: '对象流测试' });
    expect(markdown).toContain('From object stream');
    expect(markdown).toContain('> 第 1 页');
  });

  it('支持 /Contents 为内容流数组并拼接文本', () => {
    const pdf = simpleHelveticaPdf([
      {
        content: [
          'BT /F1 12 Tf 1 0 0 1 72 700 Tm (First part) Tj 0 -18 Td (Second part) Tj',
          '0 -18 Td (Third part) Tj ET'
        ]
      }
    ]);

    const markdown = digestPdf(pdf, { title: '流数组' });
    expect(markdown).toContain('First part Second part Third part');
  });

  it('无 Catalog 时按 /Type /Page 对象顺序降级提取页面', () => {
    const objects: PdfObjectSpec[] = [
      {
        id: 5,
        body: '<< /Type /Page /MediaBox [0 0 595 842] /Resources << /Font << /F1 11 0 R >> >> /Contents 13 0 R >>'
      },
      {
        id: 10,
        body: '<< /Type /Page /MediaBox [0 0 595 842] /Resources << /Font << /F1 11 0 R >> >> /Contents 12 0 R >>'
      },
      { id: 11, body: '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>' }
    ];
    const pushStream = (id: number, content: string): void => {
      const payload = deflateSync(encodeLatin1(content));
      objects.push({
        id,
        body: `<< /Filter /FlateDecode /Length ${payload.byteLength} >>`,
        stream: payload
      });
    };
    pushStream(12, 'BT /F1 12 Tf 1 0 0 1 72 700 Tm (Later numbered page) Tj ET');
    pushStream(13, 'BT /F1 12 Tf 1 0 0 1 72 700 Tm (Earlier numbered page) Tj ET');

    const pdf = assemblePdf(objects, null);
    const markdown = digestPdf(pdf, { title: '无目录' });

    const earlier = markdown.indexOf('Earlier numbered page');
    const later = markdown.indexOf('Later numbered page');
    expect(earlier).toBeGreaterThan(-1);
    expect(later).toBeGreaterThan(-1);
    expect(markdown.indexOf('> 第 1 页')).toBeLessThan(earlier);
    expect(earlier).toBeLessThan(markdown.indexOf('> 第 2 页'));
    expect(markdown.indexOf('> 第 2 页')).toBeLessThan(later);
  });

  it('内容流词法：注释、字面字符串转义/嵌套括号/八进制、十六进制字符串、TJ/\'/\" 与定位操作符', () => {
    const content = [
      '% comment with ) and ( and Tj should be ignored',
      'BT /F1 12 Tf 1 0 0 1 72 720 Tm (A \\(nested (paren) string\\) with \\101 octal and \\\\ backslash) Tj ET',
      'BT /F1 12 Tf 1 0 0 1 72 690 Tm <576F726C64> Tj ET',
      'BT /F1 12 Tf 1 0 0 1 72 660 Tm [(Kin) -20 (ematics)] TJ ET',
      'BT /F1 12 Tf 1 0 0 1 72 630 Tm [(Hello) -500 (World)] TJ ET',
      'BT /F1 12 Tf 14 TL 1 0 0 1 72 600 Tm (Next line) \' ET',
      'BT /F1 12 Tf 1 0 0 1 72 560 Tm 1 2 (Quoted line) " ET',
      'BT /F1 12 Tf 1 0 0 1 72 520 Tm 0 -20 TD (After TD) Tj T* (After Tstar) Tj ET'
    ].join('\n');

    const markdown = digestPdf(simpleHelveticaPdf([{ content }]), { title: '词法测试' });

    expect(markdown).toContain(
      'A (nested (paren) string) with A octal and \\ backslash'
    );
    expect(markdown).toContain('World');
    expect(markdown).toContain('Kinematics');
    expect(markdown).toContain('Hello World');
    expect(markdown).toContain('Next line');
    expect(markdown).toContain('Quoted line');
    expect(markdown).toContain('After TD');
    expect(markdown).toContain('After Tstar');
  });

  it('识别 inline image（BI...ID...EI）并按 y 顺序输出图片位置', () => {
    const inlineData = Array.from({ length: 36 }, (_, index) =>
      String.fromCharCode((index % 20) + 1)
    ).join('');
    const content = [
      'BT /F1 12 Tf 1 0 0 1 72 720 Tm (Before inline image) Tj ET',
      `q 10 0 0 10 72 500 cm BI /W 4 /H 3 /CS /RGB /BPC 8 ID ${inlineData} EI Q`,
      'BT /F1 12 Tf 1 0 0 1 72 400 Tm (After inline image) Tj ET'
    ].join('\n');

    const markdown = digestPdf(simpleHelveticaPdf([{ content }]), { title: '内联图片' });

    expect(markdown).toContain('> 图片位置：第 1 页 · 第 1 张（4×3）');
    const before = markdown.indexOf('Before inline image');
    const image = markdown.indexOf('> 图片位置：第 1 页 · 第 1 张（4×3）');
    const after = markdown.indexOf('After inline image');
    expect(before).toBeLessThan(image);
    expect(image).toBeLessThan(after);
  });

  it('表格识别：单行多列不转表格，多行多列转 GFM 并转义竖线', () => {
    const content = [
      'BT /F1 12 Tf 1 0 0 1 72 720 Tm (Left) Tj 1 0 0 1 300 720 Tm (Right) Tj ET',
      'BT /F1 12 Tf 1 0 0 1 72 695 Tm (Only one cell line) Tj ET',
      'BT /F1 12 Tf 1 0 0 1 72 660 Tm (A|B) Tj 1 0 0 1 300 660 Tm (C) Tj ET',
      'BT /F1 12 Tf 1 0 0 1 72 644 Tm (1) Tj 1 0 0 1 300 644 Tm (2) Tj ET'
    ].join('\n');

    const markdown = digestPdf(simpleHelveticaPdf([{ content }]), { title: '表格测试' });

    expect(markdown).toContain('Left Right');
    expect(markdown).not.toContain('| Left | Right |');
    expect(markdown).toContain(
      ['| A\\|B | C |', '| --- | --- |', '| 1 | 2 |'].join('\n')
    );
  });

  it('公式识别：独立短行转块级公式，已有 $ 定界符规范化，长句与中文不误判', () => {
    const content = [
      'BT /F1 12 Tf 1 0 0 1 72 720 Tm ($a + b = c$) Tj ET',
      'BT /F1 12 Tf 1 0 0 1 72 690 Tm (E = m c^2) Tj ET',
      'BT /F1 12 Tf 1 0 0 1 72 650 Tm (This is a long sentence with an equals sign = that should stay ordinary text because it is far too long to be a standalone formula line in a document.) Tj ET',
      'BT /F1 12 Tf 1 0 0 1 72 600 Tm (Just a plain body line.) Tj ET'
    ].join('\n');

    const markdown = digestPdf(simpleHelveticaPdf([{ content }]), { title: '公式测试' });

    expect(markdown).toContain('$$\na + b = c\n$$');
    expect(markdown).toContain('$$\nE = m c^2\n$$');
    expect(markdown).toContain(
      'This is a long sentence with an equals sign = that should stay ordinary text because it is far too long to be a standalone formula line in a document.'
    );
    expect(markdown).not.toContain(
      '$$This is a long sentence with an equals sign = that should stay ordinary text because it is far too long to be a standalone formula line in a document.$$'
    );
    expect(markdown).toContain('Just a plain body line.');
  });

  it('错误：非 PDF 文件', () => {
    expect(() => digestPdf(new TextEncoder().encode('plain text, not pdf'), { title: 'x' })).toThrow(
      '不是有效的 PDF 文件'
    );
    expect(() => digestPdf(new Uint8Array(0), { title: 'x' })).toThrow('不是有效的 PDF 文件');
  });

  it('错误：加密 PDF', () => {
    let encryptId = 0;
    const pdf = simpleHelveticaPdf(
      [{ content: 'BT /F1 12 Tf 1 0 0 1 72 700 Tm (Secret) Tj ET' }],
      {
        configure: (builder) => {
          encryptId = builder.add(
            '<< /Filter /Standard /V 1 /R 2 /O (owner) /U (user) /P -44 >>'
          );
        },
        trailerExtra: () => `/Encrypt ${encryptId} 0 R `
      }
    );

    expect(() => digestPdf(pdf, { title: '加密' })).toThrow(
      'PDF 已加密，无法提取文字层'
    );
  });

  it('错误：扫描件缺少文字层（仅有图片）', () => {
    let imageId = 0;
    const pdf = simpleHelveticaPdf(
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

    expect(() => digestPdf(pdf, { title: '扫描件' })).toThrow(
      'PDF 缺少可提取的文字层（扫描件暂不支持 OCR）'
    );
  });

  it('取消：已取消的 signal 立即抛出，页间也检查取消', () => {
    const pdf = simpleHelveticaPdf([
      { content: 'BT /F1 12 Tf 1 0 0 1 72 700 Tm (Page one) Tj ET' },
      { content: 'BT /F1 12 Tf 1 0 0 1 72 700 Tm (Page two) Tj ET' }
    ]);

    const controller = new AbortController();
    controller.abort();
    expect(() => digestPdf(pdf, { title: '取消', signal: controller.signal })).toThrow(
      /消化已取消/
    );

    let reads = 0;
    const lazySignal = {
      get aborted(): boolean {
        reads += 1;
        return reads > 1;
      }
    } as unknown as AbortSignal;
    expect(() => digestPdf(pdf, { title: '取消', signal: lazySignal })).toThrow(/消化已取消/);
    expect(reads).toBeGreaterThan(1);
  });

  it('畸形输入：抛出可读错误而不挂死/崩溃', () => {
    // 只有文件头，缺少 Catalog/Pages/Page。
    expect(() => digestPdf(encodeLatin1('%PDF-1.4\n'), { title: '残缺' })).toThrow(Error);

    // 对象树不完整。
    expect(() =>
      digestPdf(encodeLatin1('%PDF-1.4\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R\nendobj\n'), {
        title: '残缺'
      })
    ).toThrow(Error);

    // 页树自引用环。
    const cyclic = new PdfBuilder();
    const catalogId = cyclic.reserve();
    const pagesId = cyclic.reserve();
    cyclic.set(pagesId, `<< /Type /Pages /Kids [${pagesId} 0 R] /Count 1 >>`);
    cyclic.set(catalogId, `<< /Type /Catalog /Pages ${pagesId} 0 R >>`);
    try {
      digestPdf(cyclic.build(catalogId), { title: '环' });
      throw new Error('应当抛出错误');
    } catch (error) {
      expect(error).toBeInstanceOf(Error);
      expect((error as Error).message.length).toBeGreaterThan(0);
      expect((error as Error).message).not.toContain('应当抛出错误');
    }

    // 内容流 FlateDecode 数据损坏。
    const badStream = new PdfBuilder();
    const bCatalog = badStream.reserve();
    const bPages = badStream.reserve();
    const badContentId = badStream.add(
      '<< /Filter /FlateDecode /Length 5 >>',
      new Uint8Array([0xff, 0xff, 0xff, 0xff, 0xff])
    );
    const bPage = badStream.add(
      `<< /Type /Page /Parent ${bPages} 0 R /MediaBox [0 0 595 842] /Contents ${badContentId} 0 R >>`
    );
    badStream.set(bPages, `<< /Type /Pages /Kids [${bPage} 0 R] /Count 1 >>`);
    badStream.set(bCatalog, `<< /Type /Catalog /Pages ${bPages} 0 R >>`);
    try {
      digestPdf(badStream.build(bCatalog), { title: '坏流' });
      throw new Error('应当抛出错误');
    } catch (error) {
      expect(error).toBeInstanceOf(Error);
      expect((error as Error).message.length).toBeGreaterThan(0);
      expect((error as Error).message).not.toContain('应当抛出错误');
    }
  });
});
