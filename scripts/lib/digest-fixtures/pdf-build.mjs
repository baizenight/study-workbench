// PDF 1.4 构造：精确 xref / trailer，内容流 FlateDecode（level 9），固定对象顺序与二进制注释行。
import { deflateSync } from 'node:zlib';
import { assert } from './shared.mjs';

export function escapePdfText(text) {
  assert(/^[\x20-\x7e]*$/.test(text), `PDF 文本必须是可打印 ASCII：${JSON.stringify(text)}`);
  return text.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
}

export function pdfTextOp(font, size, x, y, text) {
  return `BT\n/${font} ${size} Tf\n${x} ${y} Td\n(${escapePdfText(text)}) Tj\nET\n`;
}

export function pdfStreamObject(dictionaryEntries, rawData, { compress = true } = {}) {
  const raw = Buffer.isBuffer(rawData) ? rawData : Buffer.from(rawData, 'latin1');
  const payload = compress ? deflateSync(raw, { level: 9 }) : raw;
  const entries = [
    ...dictionaryEntries.filter(Boolean),
    compress ? '/Filter /FlateDecode' : '',
    `/Length ${payload.length}`
  ]
    .filter(Boolean)
    .join(' ');
  return Buffer.concat([
    Buffer.from(`<< ${entries} >>\nstream\n`, 'ascii'),
    payload,
    Buffer.from('\nendstream', 'ascii')
  ]);
}

export function buildPdf(objectBodies) {
  const header = Buffer.concat([
    Buffer.from('%PDF-1.4\n', 'ascii'),
    Buffer.from([0x25, 0xe2, 0xe3, 0xcf, 0xd3, 0x0a])
  ]);
  const chunks = [header];
  let offset = header.length;
  const offsets = [];
  for (let index = 0; index < objectBodies.length; index += 1) {
    offsets.push(offset);
    const body = Buffer.isBuffer(objectBodies[index])
      ? objectBodies[index]
      : Buffer.from(objectBodies[index], 'latin1');
    const objectBuffer = Buffer.concat([
      Buffer.from(`${index + 1} 0 obj\n`, 'ascii'),
      body,
      Buffer.from('\nendobj\n', 'ascii')
    ]);
    chunks.push(objectBuffer);
    offset += objectBuffer.length;
  }
  const xrefOffset = offset;
  const xrefLines = [`xref\n0 ${objectBodies.length + 1}\n`, '0000000000 65535 f \n'];
  for (const objectOffset of offsets) {
    xrefLines.push(`${String(objectOffset).padStart(10, '0')} 00000 n \n`);
  }
  const trailer = `trailer\n<< /Size ${objectBodies.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  chunks.push(Buffer.from(xrefLines.join('') + trailer, 'ascii'));
  return Buffer.concat(chunks);
}

export function buildSampleTextPdf() {
  const contentPage1 = [
    pdfTextOp('F2', 20, 72, 760, 'Linear Algebra Lecture Notes'),
    pdfTextOp(
      'F1',
      12,
      72,
      720,
      'This is a sample text PDF fixture for ticket 13 local digest verification.'
    ),
    pdfTextOp(
      'F1',
      12,
      72,
      702,
      'It contains three pages: a title and paragraph, a table, and a formula with an image.'
    ),
    pdfTextOp(
      'F1',
      12,
      72,
      684,
      'Keywords: linear algebra, study notes, local digest, fixture.'
    )
  ].join('');

  const tableRows = [
    ['Concept', 'Formula', 'Unit', 'Page'],
    ['Velocity', 'v = ds/dt', 'm/s', '1'],
    ['Acceleration', 'a = dv/dt', 'm/s^2', '1'],
    ['Kinetic Energy', 'Ek = 1/2 m v^2', 'J', '2'],
    ['Mass-Energy', 'E = mc^2', 'J', '3']
  ];
  const columnX = [60, 210, 370, 480];
  const page2Lines = [];
  let rowY = 760;
  for (const row of tableRows) {
    const parts = ['BT', '/F1 11 Tf'];
    for (let column = 0; column < row.length; column += 1) {
      parts.push(`1 0 0 1 ${columnX[column]} ${rowY} Tm`, `(${escapePdfText(row[column])}) Tj`);
    }
    parts.push('ET\n');
    page2Lines.push(parts.join('\n'));
    rowY -= 24;
  }
  const contentPage2 = page2Lines.join('');

  const contentPage3 = [
    pdfTextOp('F1', 14, 72, 780, 'Page 3: formula and image'),
    pdfTextOp('F1', 12, 72, 700, 'E = mc^2'),
    'q\n160 0 0 100 72 560 cm\n/Im1 Do\nQ\n',
    pdfTextOp('F1', 11, 72, 530, 'Figure 1: 2x2 RGB sample image placed on page 3.')
  ].join('');

  const imageData = Buffer.from([
    255, 0, 0, 0, 255, 0,
    0, 0, 255, 255, 255, 0
  ]);

  const fontHelvetica = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>';
  const fontHelveticaBold =
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>';
  const pageResourcesText = '<< /Font << /F1 9 0 R /F2 10 0 R >> >>';
  const pageResourcesWithImage = '<< /Font << /F1 9 0 R /F2 10 0 R >> /XObject << /Im1 11 0 R >> >>';

  return buildPdf([
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R 5 0 R 7 0 R] /Count 3 >>',
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources ${pageResourcesText} /Contents 4 0 R >>`,
    pdfStreamObject([], contentPage1),
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources ${pageResourcesText} /Contents 6 0 R >>`,
    pdfStreamObject([], contentPage2),
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources ${pageResourcesWithImage} /Contents 8 0 R >>`,
    pdfStreamObject([], contentPage3),
    fontHelvetica,
    fontHelveticaBold,
    pdfStreamObject(
      [
        '/Type /XObject',
        '/Subtype /Image',
        '/Width 2',
        '/Height 2',
        '/ColorSpace /DeviceRGB',
        '/BitsPerComponent 8'
      ],
      imageData
    )
  ]);
}

export function buildScanNoTextPdf() {
  const width = 16;
  const height = 16;
  const pixels = Buffer.alloc(width * height * 3);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const index = (y * width + x) * 3;
      const value = 200 + ((x + y) % 2) * 30;
      pixels[index] = value;
      pixels[index + 1] = value;
      pixels[index + 2] = value;
    }
  }
  const content = 'q\n595 0 0 842 0 0 cm\n/Im1 Do\nQ\n';
  return buildPdf([
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 5 0 R >> /XObject << /Im1 4 0 R >> >> /Contents 6 0 R >>',
    pdfStreamObject(
      [
        '/Type /XObject',
        '/Subtype /Image',
        `/Width ${width}`,
        `/Height ${height}`,
        '/ColorSpace /DeviceRGB',
        '/BitsPerComponent 8'
      ],
      pixels
    ),
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
    pdfStreamObject([], content)
  ]);
}
