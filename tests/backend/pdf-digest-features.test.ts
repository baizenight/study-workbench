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

  set(id: number, body: string): number {
    this.objects.push({ id, body });
    return id;
  }

  add(body: string, stream?: Uint8Array): number {
    const id = this.reserve();
    this.objects.push({ id, body, stream });
    return id;
  }

  addStream(entries: string, data: string): number {
    const payload = deflateSync(encodeLatin1(data));
    const trimmed = entries.trim();
    const entriesPart = trimmed === '' ? '' : `${trimmed} `;
    return this.add(
      `<< ${entriesPart}/Filter /FlateDecode /Length ${payload.byteLength} >>`,
      payload
    );
  }

  build(rootId: number): Uint8Array {
    return assemblePdf(this.objects, rootId);
  }
}

function singlePagePdf(
  content: string,
  fontBody = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>'
): Uint8Array {
  const builder = new PdfBuilder();
  const catalogId = builder.reserve();
  const pagesId = builder.reserve();
  const fontId = builder.add(fontBody);
  const contentId = builder.addStream('', content);
  const pageId = builder.add(
    `<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 ${fontId} 0 R >> >> /Contents ${contentId} 0 R >>`
  );
  builder.set(pagesId, `<< /Type /Pages /Kids [${pageId} 0 R] /Count 1 >>`);
  builder.set(catalogId, `<< /Type /Catalog /Pages ${pagesId} 0 R >>`);
  return builder.build(catalogId);
}

describe('PDF 解析特性：字体、内容流、图片、表格与公式', () => {
  it('解析 ToUnicode CMap（bfchar/bfrange）与 Type0 双字节字体，中文行不误判为公式', async () => {
    const builder = new PdfBuilder();
    const catalogId = builder.reserve();
    const pagesId = builder.reserve();
    const cmapId = builder.addStream(
      '',
      [
        '/CIDInit /ProcSet findresource begin',
        '12 dict begin',
        'begincmap',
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
        'end',
        'end'
      ].join('\n')
    );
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

    const markdown = await digestPdf(builder.build(catalogId), { title: '中文讲义' });
    expect(markdown).toContain('## 张量');
    expect(markdown).toContain('文字 ABC');
    expect(markdown).toContain('答案 = 1');
    expect(markdown).toContain('件上');
    expect(markdown).not.toContain('$$');
  });

  it('支持简单字体 WinAnsi 回退与 ToUnicode 覆盖', async () => {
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

    const markdown = await digestPdf(builder.build(catalogId), { title: '字体测试' });
    expect(markdown).toContain('café');
    expect(markdown).toContain('XY');
    expect(markdown).not.toContain('AB');
  });

  it('支持内容流数组、转义/TJ/TL/TD/T* 与引号操作符', async () => {
    const builder = new PdfBuilder();
    const catalogId = builder.reserve();
    const pagesId = builder.reserve();
    const fontId = builder.add(
      '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>'
    );
    const contentA = [
      '% comment with ) and ( and Tj should be ignored',
      'BT /F1 12 Tf 1 0 0 1 72 720 Tm (A \\(nested (paren) string\\) with \\101 octal and \\\\ backslash) Tj ET',
      'BT /F1 12 Tf 1 0 0 1 72 690 Tm <576F726C64> Tj ET',
      'BT /F1 12 Tf 1 0 0 1 72 660 Tm [(Kin) -20 (ematics)] TJ ET',
      'BT /F1 12 Tf 1 0 0 1 72 630 Tm [(Hello) -500 (World)] TJ ET',
      "BT /F1 12 Tf 14 TL 1 0 0 1 72 600 Tm (Next line) ' ET"
    ].join('\n');
    const contentB = [
      'BT /F1 12 Tf 1 0 0 1 72 560 Tm 0 0 (Quoted line) " ET',
      'BT /F1 12 Tf 1 0 0 1 72 520 Tm 0 -20 TD (After TD) Tj T* (After Tstar) Tj ET'
    ].join('\n');
    const contentIds = [builder.addStream('', contentA), builder.addStream('', contentB)];
    const pageId = builder.add(
      `<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 ${fontId} 0 R >> >> /Contents [${contentIds.map((id) => `${id} 0 R`).join(' ')}] >>`
    );
    builder.set(pagesId, `<< /Type /Pages /Kids [${pageId} 0 R] /Count 1 >>`);
    builder.set(catalogId, `<< /Type /Catalog /Pages ${pagesId} 0 R >>`);

    const markdown = await digestPdf(builder.build(catalogId), { title: '词法测试' });
    expect(markdown).toContain('A (nested (paren) string) with A octal and \\ backslash');
    expect(markdown).toContain('World');
    expect(markdown).toContain('Kinematics');
    expect(markdown).toContain('Hello World');
    expect(markdown).toContain('Next line');
    expect(markdown).toContain('Quoted line');
    expect(markdown).toContain('After TD');
    expect(markdown).toContain('After Tstar');
  });

  it('识别 inline image 并按 y 顺序输出图片位置', async () => {
    const inlineData = Array.from({ length: 36 }, (_, index) =>
      String.fromCharCode((index % 20) + 1)
    ).join('');
    const content = [
      'BT /F1 12 Tf 1 0 0 1 72 720 Tm (Before inline image) Tj ET',
      `q 10 0 0 10 72 500 cm BI /W 4 /H 3 /CS /RGB /BPC 8 ID ${inlineData} EI Q`,
      'BT /F1 12 Tf 1 0 0 1 72 400 Tm (After inline image) Tj ET'
    ].join('\n');

    const markdown = await digestPdf(singlePagePdf(content), { title: '内联图片' });
    expect(markdown).toContain('> 图片位置：第 1 页 · 第 1 张（4×3）');
    const before = markdown.indexOf('Before inline image');
    const image = markdown.indexOf('> 图片位置：第 1 页 · 第 1 张（4×3）');
    const after = markdown.indexOf('After inline image');
    expect(before).toBeLessThan(image);
    expect(image).toBeLessThan(after);
  });

  it('表格识别：单行多列不转表格，多行多列转 GFM 并转义竖线', async () => {
    const content = [
      'BT /F1 12 Tf 1 0 0 1 72 720 Tm (Left) Tj 1 0 0 1 300 720 Tm (Right) Tj ET',
      'BT /F1 12 Tf 1 0 0 1 72 695 Tm (Only one cell line) Tj ET',
      'BT /F1 12 Tf 1 0 0 1 72 660 Tm (A|B) Tj 1 0 0 1 300 660 Tm (C) Tj ET',
      'BT /F1 12 Tf 1 0 0 1 72 644 Tm (1) Tj 1 0 0 1 300 644 Tm (2) Tj ET'
    ].join('\n');
    const markdown = await digestPdf(singlePagePdf(content), { title: '表格测试' });
    expect(markdown).toContain('Left Right');
    expect(markdown).not.toContain('| Left | Right |');
    expect(markdown).toContain(['| A\\|B | C |', '| --- | --- |', '| 1 | 2 |'].join('\n'));
  });

  it('公式识别：独立短行转块级公式，已有 $ 定界符规范化，长句不误判', async () => {
    const longSentence =
      'This is a long sentence with an equals sign = that should stay ordinary text because it is far too long to be a standalone formula line in a document.';
    const content = [
      'BT /F1 12 Tf 1 0 0 1 72 720 Tm ($a + b = c$) Tj ET',
      'BT /F1 12 Tf 1 0 0 1 72 690 Tm (E = m c^2) Tj ET',
      `BT /F1 6 Tf 1 0 0 1 72 650 Tm (${longSentence}) Tj ET`,
      'BT /F1 12 Tf 1 0 0 1 72 600 Tm (Just a plain body line.) Tj ET'
    ].join('\n');
    const markdown = await digestPdf(singlePagePdf(content), { title: '公式测试' });
    expect(markdown).toContain('$$\na + b = c\n$$');
    expect(markdown).toContain('$$\nE = m c^2\n$$');
    expect(markdown).toContain(longSentence);
    expect(markdown).not.toContain(`$$\n${longSentence}\n$$`);
    expect(markdown).toContain('Just a plain body line.');
  });
});
