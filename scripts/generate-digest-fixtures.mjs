#!/usr/bin/env node
// Ticket 13 本地消化测试夹具生成器（Node 22+，零依赖，确定性输出）。
//
// 用法：
//   node scripts/generate-digest-fixtures.mjs            生成并自检 tests/fixtures/digest/
//   node scripts/generate-digest-fixtures.mjs --check    仅校验现有夹具与确定性输出一致且结构合法
//   node scripts/generate-digest-fixtures.mjs --out-dir <dir>  生成到指定目录
//
// 所有文件都不含随机数、当前时间或环境相关内容：PDF 使用固定对象顺序与 FlateDecode(level 9)，
// PPTX 使用固定 ZIP 条目顺序、固定 DOS 时间（1980-01-01 00:00:00）与 FlateRaw(level 9)。

import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateRawSync, deflateSync, inflateRawSync, inflateSync } from 'node:zlib';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(SCRIPT_DIR, '..');
const DEFAULT_OUT_DIR = path.join(ROOT, 'tests', 'fixtures', 'digest');

const FIXED_ZIP_DOS_TIME = 0x0000; // 00:00:00
const FIXED_ZIP_DOS_DATE = 0x0021; // 1980-01-01

// ---------------------------------------------------------------------------
// 通用校验工具
// ---------------------------------------------------------------------------

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? (0xedb88320 ^ (c >>> 1)) >>> 0 : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buffer) {
  let crc = 0xffffffff;
  for (let i = 0; i < buffer.length; i += 1) {
    crc = CRC32_TABLE[(crc ^ buffer[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

function sha256(buffer) {
  return createHash('sha256').update(buffer).digest('hex');
}

// ---------------------------------------------------------------------------
// PDF 构造（PDF 1.4，精确 xref / trailer，FlateDecode 内容流）
// ---------------------------------------------------------------------------

function escapePdfText(text) {
  assert(/^[\x20-\x7e]*$/.test(text), `PDF 文本必须是可打印 ASCII：${JSON.stringify(text)}`);
  return text.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
}

function pdfTextOp(font, size, x, y, text) {
  return `BT\n/${font} ${size} Tf\n${x} ${y} Td\n(${escapePdfText(text)}) Tj\nET\n`;
}

function pdfStreamObject(dictionaryEntries, rawData, { compress = true } = {}) {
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

function buildPdf(objectBodies) {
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

function buildSampleTextPdf() {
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

function buildScanNoTextPdf() {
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

// ---------------------------------------------------------------------------
// ZIP / PPTX 构造
// ---------------------------------------------------------------------------

function buildZip(entries) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;
  for (const entry of entries) {
    const nameBuffer = Buffer.from(entry.name, 'utf8');
    const raw = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(entry.data, 'utf8');
    const compressed = deflateRawSync(raw, { level: 9 });
    const checksum = crc32(raw);
    const flags = 0x0800; // UTF-8 文件名

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(flags, 6);
    localHeader.writeUInt16LE(8, 8); // deflate
    localHeader.writeUInt16LE(FIXED_ZIP_DOS_TIME, 10);
    localHeader.writeUInt16LE(FIXED_ZIP_DOS_DATE, 12);
    localHeader.writeUInt32LE(checksum, 14);
    localHeader.writeUInt32LE(compressed.length, 18);
    localHeader.writeUInt32LE(raw.length, 22);
    localHeader.writeUInt16LE(nameBuffer.length, 26);
    localHeader.writeUInt16LE(0, 28);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(flags, 8);
    central.writeUInt16LE(8, 10);
    central.writeUInt16LE(FIXED_ZIP_DOS_TIME, 12);
    central.writeUInt16LE(FIXED_ZIP_DOS_DATE, 14);
    central.writeUInt32LE(checksum, 16);
    central.writeUInt32LE(compressed.length, 20);
    central.writeUInt32LE(raw.length, 24);
    central.writeUInt16LE(nameBuffer.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(0, 38);
    central.writeUInt32LE(offset, 42);

    localParts.push(localHeader, nameBuffer, compressed);
    centralParts.push(central, nameBuffer);
    offset += localHeader.length + nameBuffer.length + compressed.length;
  }

  const centralDirectory = Buffer.concat(centralParts);
  const endOfCentral = Buffer.alloc(22);
  endOfCentral.writeUInt32LE(0x06054b50, 0);
  endOfCentral.writeUInt16LE(0, 4);
  endOfCentral.writeUInt16LE(0, 6);
  endOfCentral.writeUInt16LE(entries.length, 8);
  endOfCentral.writeUInt16LE(entries.length, 10);
  endOfCentral.writeUInt32LE(centralDirectory.length, 12);
  endOfCentral.writeUInt32LE(offset, 16);
  endOfCentral.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralDirectory, endOfCentral]);
}

function pngChunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const typeBuffer = Buffer.from(type, 'ascii');
  const checksum = Buffer.alloc(4);
  checksum.writeUInt32BE(crc32(Buffer.concat([typeBuffer, data])), 0);
  return Buffer.concat([length, typeBuffer, data, checksum]);
}

function buildPng1x1(red, green, blue) {
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(1, 0);
  ihdr.writeUInt32BE(1, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // color type: truecolor RGB
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  const raw = Buffer.from([0, red, green, blue]);
  const idat = deflateSync(raw, { level: 9 });
  return Buffer.concat([
    signature,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', idat),
    pngChunk('IEND', Buffer.alloc(0))
  ]);
}

const XML_DECL = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';

function buildPptx() {
  const nsA = 'http://schemas.openxmlformats.org/drawingml/2006/main';
  const nsP = 'http://schemas.openxmlformats.org/presentationml/2006/main';
  const nsR = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  const nsM = 'http://schemas.openxmlformats.org/officeDocument/2006/math';
  const relNs = 'http://schemas.openxmlformats.org/package/2006/relationships';
  const relType = (suffix) => `http://schemas.openxmlformats.org/officeDocument/2006/relationships/${suffix}`;

  const contentTypes = `${XML_DECL}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Default Extension="png" ContentType="image/png"/>
  <Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/>
  <Override PartName="/ppt/slideMasters/slideMaster1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideMaster+xml"/>
  <Override PartName="/ppt/slideLayouts/slideLayout1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideLayout+xml"/>
  <Override PartName="/ppt/theme/theme1.xml" ContentType="application/vnd.openxmlformats-officedocument.theme+xml"/>
  <Override PartName="/ppt/slides/slide1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>
  <Override PartName="/ppt/slides/slide2.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>
  <Override PartName="/ppt/slides/slide3.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>
</Types>
`;

  const rootRels = `${XML_DECL}<Relationships xmlns="${relNs}">
  <Relationship Id="rId1" Type="${relType('officeDocument')}" Target="ppt/presentation.xml"/>
</Relationships>
`;

  const presentation = `${XML_DECL}<p:presentation xmlns:a="${nsA}" xmlns:r="${nsR}" xmlns:p="${nsP}">
  <p:sldMasterIdLst>
    <p:sldMasterId id="2147483648" r:id="rId1"/>
  </p:sldMasterIdLst>
  <p:sldIdLst>
    <p:sldId id="256" r:id="rId2"/>
    <p:sldId id="257" r:id="rId3"/>
    <p:sldId id="258" r:id="rId4"/>
  </p:sldIdLst>
  <p:sldSz cx="12192000" cy="6858000" type="screen16x9"/>
  <p:notesSz cx="6858000" cy="9144000"/>
</p:presentation>
`;

  const presentationRels = `${XML_DECL}<Relationships xmlns="${relNs}">
  <Relationship Id="rId1" Type="${relType('slideMaster')}" Target="slideMasters/slideMaster1.xml"/>
  <Relationship Id="rId2" Type="${relType('slide')}" Target="slides/slide1.xml"/>
  <Relationship Id="rId3" Type="${relType('slide')}" Target="slides/slide2.xml"/>
  <Relationship Id="rId4" Type="${relType('slide')}" Target="slides/slide3.xml"/>
</Relationships>
`;

  const groupShapeProps = (id) => `      <p:nvGrpSpPr>
        <p:cNvPr id="${id}" name=""/>
        <p:cNvGrpSpPr/>
        <p:nvPr/>
      </p:nvGrpSpPr>
      <p:grpSpPr>
        <a:xfrm>
          <a:off x="0" y="0"/>
          <a:ext cx="0" cy="0"/>
          <a:chOff x="0" y="0"/>
          <a:chExt cx="0" cy="0"/>
        </a:xfrm>
      </p:grpSpPr>`;

  const makeRun = (text, size = 1800) =>
    `<a:r><a:rPr lang="zh-CN" sz="${size}"/><a:t>${text}</a:t></a:r>`;

  const slide1 = `${XML_DECL}<p:sld xmlns:a="${nsA}" xmlns:r="${nsR}" xmlns:p="${nsP}">
  <p:cSld>
    <p:spTree>
${groupShapeProps(1)}
      <p:sp>
        <p:nvSpPr>
          <p:cNvPr id="2" name="Title 1"/>
          <p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr>
          <p:nvPr><p:ph type="title"/></p:nvPr>
        </p:nvSpPr>
        <p:spPr>
          <a:xfrm><a:off x="838200" y="365125"/><a:ext cx="10515600" cy="1325563"/></a:xfrm>
          <a:prstGeom prst="rect"><a:avLst/></a:prstGeom>
        </p:spPr>
        <p:txBody>
          <a:bodyPr/>
          <a:lstStyle/>
          <a:p>${makeRun('学习笔记示例：本地消化夹具', 3200)}</a:p>
        </p:txBody>
      </p:sp>
      <p:sp>
        <p:nvSpPr>
          <p:cNvPr id="3" name="Content Placeholder 2"/>
          <p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr>
          <p:nvPr><p:ph idx="1"/></p:nvPr>
        </p:nvSpPr>
        <p:spPr>
          <a:xfrm><a:off x="838200" y="1825625"/><a:ext cx="10515600" cy="4351338"/></a:xfrm>
          <a:prstGeom prst="rect"><a:avLst/></a:prstGeom>
        </p:spPr>
        <p:txBody>
          <a:bodyPr/>
          <a:lstStyle/>
          <a:p><a:pPr lvl="0"/>${makeRun('第一级要点：标题与正文')}</a:p>
          <a:p><a:pPr lvl="1"/>${makeRun('第二级要点：保留列表缩进')}</a:p>
          <a:p><a:pPr lvl="2"/>${makeRun('第三级要点：保留层次结构')}</a:p>
          <a:p><a:pPr lvl="0"/>${makeRun('第一级要点：表格、公式与图片')}</a:p>
        </p:txBody>
      </p:sp>
    </p:spTree>
  </p:cSld>
  <p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr>
</p:sld>
`;

  const tableCell = (text) =>
    `<a:tc><a:txBody><a:bodyPr/><a:lstStyle/><a:p>${makeRun(text, 1600)}</a:p></a:txBody><a:tcPr/></a:tc>`;
  const tableRow = (cells) => `<a:tr h="370840">${cells.map(tableCell).join('')}</a:tr>`;

  const slide2 = `${XML_DECL}<p:sld xmlns:a="${nsA}" xmlns:r="${nsR}" xmlns:p="${nsP}">
  <p:cSld>
    <p:spTree>
${groupShapeProps(1)}
      <p:sp>
        <p:nvSpPr>
          <p:cNvPr id="2" name="Title 2"/>
          <p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr>
          <p:nvPr><p:ph type="title"/></p:nvPr>
        </p:nvSpPr>
        <p:spPr>
          <a:xfrm><a:off x="838200" y="365125"/><a:ext cx="10515600" cy="1325563"/></a:xfrm>
          <a:prstGeom prst="rect"><a:avLst/></a:prstGeom>
        </p:spPr>
        <p:txBody>
          <a:bodyPr/>
          <a:lstStyle/>
          <a:p>${makeRun('常用公式对照表', 2800)}</a:p>
        </p:txBody>
      </p:sp>
      <p:graphicFrame>
        <p:nvGraphicFramePr>
          <p:cNvPr id="3" name="Table 3"/>
          <p:cNvGraphicFramePr><a:graphicFrameLocks noGrp="1"/></p:cNvGraphicFramePr>
          <p:nvPr/>
        </p:nvGraphicFramePr>
        <p:xfrm><a:off x="838200" y="1825625"/><a:ext cx="9601200" cy="1483360"/></p:xfrm>
        <a:graphic>
          <a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table">
            <a:tbl>
              <a:tblPr firstRow="1" bandRow="1"/>
              <a:tblGrid>
                <a:gridCol w="3200400"/>
                <a:gridCol w="3200400"/>
                <a:gridCol w="3200400"/>
              </a:tblGrid>
${tableRow(['名称', '公式', '说明'])}
${tableRow(['导数', "f'(x)", '瞬时变化率'])}
${tableRow(['定积分', '∫ f(x) dx', '曲线下的面积'])}
${tableRow(['质能方程', 'E = mc^2', '质量与能量等价'])}
            </a:tbl>
          </a:graphicData>
        </a:graphic>
      </p:graphicFrame>
    </p:spTree>
  </p:cSld>
  <p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr>
</p:sld>
`;

  const slide3 = `${XML_DECL}<p:sld xmlns:a="${nsA}" xmlns:r="${nsR}" xmlns:p="${nsP}" xmlns:m="${nsM}">
  <p:cSld>
    <p:spTree>
${groupShapeProps(1)}
      <p:sp>
        <p:nvSpPr>
          <p:cNvPr id="2" name="Title 3"/>
          <p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr>
          <p:nvPr><p:ph type="title"/></p:nvPr>
        </p:nvSpPr>
        <p:spPr>
          <a:xfrm><a:off x="838200" y="365125"/><a:ext cx="10515600" cy="1325563"/></a:xfrm>
          <a:prstGeom prst="rect"><a:avLst/></a:prstGeom>
        </p:spPr>
        <p:txBody>
          <a:bodyPr/>
          <a:lstStyle/>
          <a:p>${makeRun('第 3 页：公式与图片', 2800)}</a:p>
        </p:txBody>
      </p:sp>
      <p:sp>
        <p:nvSpPr>
          <p:cNvPr id="3" name="Formula 4"/>
          <p:cNvSpPr txBox="1"/>
          <p:nvPr/>
        </p:nvSpPr>
        <p:spPr>
          <a:xfrm><a:off x="838200" y="1825625"/><a:ext cx="10515600" cy="1143000"/></a:xfrm>
          <a:prstGeom prst="rect"><a:avLst/></a:prstGeom>
          <a:noFill/>
        </p:spPr>
        <p:txBody>
          <a:bodyPr/>
          <a:lstStyle/>
          <a:p>
            <a14:m xmlns:a14="http://schemas.microsoft.com/office/drawing/2010/main">
              <m:oMathPara>
                <m:oMathParaPr><m:jc m:val="centerGroup"/></m:oMathParaPr>
                <m:oMath>
                  <m:r><m:t>E</m:t></m:r>
                  <m:r><m:t> = </m:t></m:r>
                  <m:r><m:t>m</m:t></m:r>
                  <m:sSup>
                    <m:e><m:r><m:t>c</m:t></m:r></m:e>
                    <m:sup><m:r><m:t>2</m:t></m:r></m:sup>
                  </m:sSup>
                </m:oMath>
              </m:oMathPara>
            </a14:m>
          </a:p>
          <a:p>${makeRun('质能方程（Office Math 公式）', 1400)}</a:p>
        </p:txBody>
      </p:sp>
      <p:pic>
        <p:nvPicPr>
          <p:cNvPr id="4" name="Picture 5" descr="1x1 PNG 示例图片"/>
          <p:cNvPicPr><a:picLocks noChangeAspect="1"/></p:cNvPicPr>
          <p:nvPr/>
        </p:nvPicPr>
        <p:blipFill>
          <a:blip r:embed="rId2"/>
          <a:stretch><a:fillRect/></a:stretch>
        </p:blipFill>
        <p:spPr>
          <a:xfrm><a:off x="838200" y="3429000"/><a:ext cx="952500" cy="952500"/></a:xfrm>
          <a:prstGeom prst="rect"><a:avLst/></a:prstGeom>
        </p:spPr>
      </p:pic>
    </p:spTree>
  </p:cSld>
  <p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr>
</p:sld>
`;

  const slideRels = (extra = '') => `${XML_DECL}<Relationships xmlns="${relNs}">
  <Relationship Id="rId1" Type="${relType('slideLayout')}" Target="../slideLayouts/slideLayout1.xml"/>
${extra}</Relationships>
`;
  const slide1Rels = slideRels();
  const slide2Rels = slideRels();
  const slide3Rels = slideRels(
    `  <Relationship Id="rId2" Type="${relType('image')}" Target="../media/image1.png"/>\n`
  );

  const slideLayout1 = `${XML_DECL}<p:sldLayout xmlns:a="${nsA}" xmlns:r="${nsR}" xmlns:p="${nsP}" type="blank" preserve="1">
  <p:cSld name="Blank">
    <p:spTree>
${groupShapeProps(1)}
    </p:spTree>
  </p:cSld>
  <p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr>
</p:sldLayout>
`;

  const slideLayoutRels = `${XML_DECL}<Relationships xmlns="${relNs}">
  <Relationship Id="rId1" Type="${relType('slideMaster')}" Target="../slideMasters/slideMaster1.xml"/>
</Relationships>
`;

  const slideMaster1 = `${XML_DECL}<p:sldMaster xmlns:a="${nsA}" xmlns:r="${nsR}" xmlns:p="${nsP}">
  <p:cSld>
    <p:bg>
      <p:bgPr>
        <a:solidFill><a:schemeClr val="bg1"/></a:solidFill>
        <a:effectLst/>
      </p:bgPr>
    </p:bg>
    <p:spTree>
${groupShapeProps(1)}
    </p:spTree>
  </p:cSld>
  <p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/>
  <p:sldLayoutIdLst>
    <p:sldLayoutId id="2147483649" r:id="rId1"/>
  </p:sldLayoutIdLst>
  <p:txStyles>
    <p:titleStyle/>
    <p:bodyStyle/>
    <p:otherStyle/>
  </p:txStyles>
</p:sldMaster>
`;

  const slideMasterRels = `${XML_DECL}<Relationships xmlns="${relNs}">
  <Relationship Id="rId1" Type="${relType('slideLayout')}" Target="../slideLayouts/slideLayout1.xml"/>
  <Relationship Id="rId2" Type="${relType('theme')}" Target="../theme/theme1.xml"/>
</Relationships>
`;

  const color = (name, value) =>
    `        <a:${name}><a:srgbClr val="${value}"/></a:${name}>`;
  const theme1 = `${XML_DECL}<a:theme xmlns:a="${nsA}" name="Study Workbench Fixture">
  <a:themeElements>
    <a:clrScheme name="Study Workbench">
${color('dk1', '000000')}
${color('lt1', 'FFFFFF')}
${color('dk2', '1F2937')}
${color('lt2', 'F3F4F6')}
${color('accent1', '4F46E5')}
${color('accent2', '0EA5E9')}
${color('accent3', '10B981')}
${color('accent4', 'F59E0B')}
${color('accent5', 'EF4444')}
${color('accent6', '8B5CF6')}
${color('hlink', '2563EB')}
${color('folHlink', '7C3AED')}
    </a:clrScheme>
    <a:fontScheme name="Study Workbench">
      <a:majorFont>
        <a:latin typeface="Calibri"/>
        <a:ea typeface=""/>
        <a:cs typeface=""/>
      </a:majorFont>
      <a:minorFont>
        <a:latin typeface="Calibri"/>
        <a:ea typeface=""/>
        <a:cs typeface=""/>
      </a:minorFont>
    </a:fontScheme>
    <a:fmtScheme name="Study Workbench">
      <a:fillStyleLst>
        <a:solidFill><a:schemeClr val="phClr"/></a:solidFill>
        <a:solidFill><a:schemeClr val="phClr"/></a:solidFill>
        <a:solidFill><a:schemeClr val="phClr"/></a:solidFill>
      </a:fillStyleLst>
      <a:lnStyleLst>
        <a:ln w="6350"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln>
        <a:ln w="12700"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln>
        <a:ln w="19050"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln>
      </a:lnStyleLst>
      <a:effectStyleLst>
        <a:effectStyle><a:effectLst/></a:effectStyle>
        <a:effectStyle><a:effectLst/></a:effectStyle>
        <a:effectStyle><a:effectLst/></a:effectStyle>
      </a:effectStyleLst>
      <a:bgFillStyleLst>
        <a:solidFill><a:schemeClr val="phClr"/></a:solidFill>
        <a:solidFill><a:schemeClr val="phClr"/></a:solidFill>
        <a:solidFill><a:schemeClr val="phClr"/></a:solidFill>
      </a:bgFillStyleLst>
    </a:fmtScheme>
  </a:themeElements>
  <a:objectDefaults/>
  <a:extraClrSchemeLst/>
</a:theme>
`;

  const image1 = buildPng1x1(79, 70, 229);

  return buildZip([
    { name: '[Content_Types].xml', data: contentTypes },
    { name: '_rels/.rels', data: rootRels },
    { name: 'ppt/presentation.xml', data: presentation },
    { name: 'ppt/_rels/presentation.xml.rels', data: presentationRels },
    { name: 'ppt/slides/slide1.xml', data: slide1 },
    { name: 'ppt/slides/slide2.xml', data: slide2 },
    { name: 'ppt/slides/slide3.xml', data: slide3 },
    { name: 'ppt/slides/_rels/slide1.xml.rels', data: slide1Rels },
    { name: 'ppt/slides/_rels/slide2.xml.rels', data: slide2Rels },
    { name: 'ppt/slides/_rels/slide3.xml.rels', data: slide3Rels },
    { name: 'ppt/slideLayouts/slideLayout1.xml', data: slideLayout1 },
    { name: 'ppt/slideLayouts/_rels/slideLayout1.xml.rels', data: slideLayoutRels },
    { name: 'ppt/slideMasters/slideMaster1.xml', data: slideMaster1 },
    { name: 'ppt/slideMasters/_rels/slideMaster1.xml.rels', data: slideMasterRels },
    { name: 'ppt/theme/theme1.xml', data: theme1 },
    { name: 'ppt/media/image1.png', data: image1 }
  ]);
}

// ---------------------------------------------------------------------------
// 文本夹具
// ---------------------------------------------------------------------------

function buildSampleNotesTxt() {
  const lines = [
    '第1章 学习笔记示例',
    '====================',
    '',
    '第1节 章节概述',
    '--------------',
    '本文件是 ticket 13 本地消化的纯文本测试夹具，包含标题、表格、公式与列表。',
    '用于验证 TXT 消化产物保留结构：标题层级、表格列、公式与定位信息。',
    '',
    '第2节 常用公式',
    '--------------',
    '1. 质能方程：E = mc^2',
    '2. 一元二次方程求根公式：x = (-b ± sqrt(b^2 - 4ac)) / (2a)',
    '3. 圆的面积：S = π * r^2',
    '',
    'E = mc^2',
    '',
    '第3节 概念对照表（制表符分隔）',
    '------------------------------',
    ['概念', '符号', '单位', '备注'].join('\t'),
    ['速度', 'v', 'm/s', '位移随时间的变化率'].join('\t'),
    ['加速度', 'a', 'm/s^2', '速度随时间的变化率'].join('\t'),
    ['动能', 'Ek', 'J', 'Ek = 1/2 * m * v^2'].join('\t'),
    '',
    '第4节 学习清单',
    '--------------',
    '- 复习标题与段落层级',
    '  - 子项：保留多级列表缩进',
    '  - 子项：识别项目符号',
    '- 核对表格列与行',
    '- 核对公式是否完整保留',
    '',
    '第5节 定位标记',
    '--------------',
    '[第 1 页] 纯文本没有真实页码，此标记用于验证显式定位信息被保留。'
  ];
  return `${lines.join('\n')}\n`;
}

function buildSampleNotesMd() {
  const lines = [
    '# 微积分与物理复习笔记',
    '',
    '> 这是 ticket 13 的 Markdown 夹具，用于验证多级标题、表格、LaTeX 公式与图片位置。',
    '',
    '## 1. 极限与导数',
    '',
    '### 1.1 导数定义',
    '',
    '函数 $f(x)$ 在点 $x_0$ 处的导数定义为：',
    '',
    '$$',
    "f'(x_0) = \\lim_{h \\to 0} \\frac{f(x_0 + h) - f(x_0)}{h}",
    '$$',
    '',
    '行内公式示例：速度 $v = \\frac{ds}{dt}$，加速度 $a = \\frac{dv}{dt}$。',
    '',
    '### 1.2 常用公式表',
    '',
    '| 名称 | 公式 | 说明 |',
    '| --- | --- | --- |',
    '| 导数 | $f\'(x)$ | 瞬时变化率 |',
    '| 定积分 | $\\int_a^b f(x)\\,dx$ | 曲线下面积 |',
    '| 质能方程 | $E = mc^2$ | 质量与能量等价 |',
    '',
    '## 2. 物理公式',
    '',
    '$$',
    'E = mc^2',
    '$$',
    '',
    '![示意图：学习笔记插图](images/diagram.png)',
    '',
    '图 1：图片位于第 2 节之后，用于验证 Markdown 图片位置被保留。',
    '',
    '## 3. 复习清单',
    '',
    '- 理解极限定义',
    '  - 掌握左右极限',
    '  - 练习等价无穷小',
    '- 熟记常用导数表',
    '  1. 幂函数',
    '  2. 三角函数',
    '  3. 指数与对数函数',
    '- 复习质能方程',
    '',
    '## 4. 页尾说明',
    '',
    '[ticket-13-fixture] Markdown 原文应被原样保留在源文件中，消化产物应保留标题层级、表格、公式与图片位置。'
  ];
  return `${lines.join('\n')}\n`;
}

function buildSampleMaliciousMd() {
  const lines = [
    '# 安全测试：恶意 HTML 与脚本',
    '',
    '本夹具用于验证消化产物渲染不会执行脚本或加载外部资源。',
    '',
    "<script>window.__digestXss = (window.__digestXss || []).concat('script-tag');</script>",
    '',
    '<img src="https://example.invalid/pixel.png" alt="远程追踪像素" onerror="window.__digestXss = (window.__digestXss || []).concat(\'img-onerror\')">',
    '',
    '<svg onload="window.__digestXss = (window.__digestXss || []).concat(\'svg-onload\')"></svg>',
    '',
    '<iframe src="https://example.invalid/frame" title="恶意框架"></iframe>',
    '',
    "[恶意链接](javascript:window.__digestXss=(window.__digestXss||[]).concat('js-link'))",
    '',
    '**正常内容**：这是一段应当正常渲染的 Markdown 文本。',
    '',
    '| 列 A | 列 B |',
    '| --- | --- |',
    '| 安全 | 内容 |',
    '',
    '正常公式 $E = mc^2$ 仍应可见。'
  ];
  return `${lines.join('\n')}\n`;
}

// ---------------------------------------------------------------------------
// 结构自检：PDF / ZIP(PPTX) / 文本
// ---------------------------------------------------------------------------

function validatePdf(buffer, label) {
  const latin1 = buffer.toString('latin1');
  assert(latin1.startsWith('%PDF-1.4\n'), `${label}: 文件头不是 %PDF-1.4`);
  assert(/%\xE2\xE3\xCF\xD3/.test(latin1.slice(0, 16)), `${label}: 缺少 PDF 二进制注释行`);
  assert(/%%EOF\s*$/.test(latin1), `${label}: 文件末尾缺少 %%EOF`);
  const startxrefMatch = /startxref\r?\n(\d+)\r?\n%%EOF\s*$/.exec(latin1);
  assert(startxrefMatch, `${label}: 缺少 startxref`);
  const xrefOffset = Number(startxrefMatch[1]);
  assert(xrefOffset > 0 && xrefOffset < buffer.length, `${label}: startxref 偏移越界`);
  const xrefSlice = latin1.slice(xrefOffset);
  const xrefHeader = /^xref\n0 (\d+)\n/.exec(xrefSlice);
  assert(xrefHeader, `${label}: xref 表头格式非法`);
  const xrefCount = Number(xrefHeader[1]);
  let cursor = xrefOffset + xrefHeader[0].length;
  const entries = [];
  for (let index = 0; index < xrefCount; index += 1) {
    const entry = latin1.slice(cursor, cursor + 20);
    const match = /^(\d{10}) (\d{5}) ([nf]) \n$/.exec(entry);
    assert(match, `${label}: xref 条目 ${index} 格式非法：${JSON.stringify(entry)}`);
    entries.push({ offset: Number(match[1]), generation: Number(match[2]), type: match[3] });
    cursor += 20;
  }
  assert(entries[0].type === 'f' && entries[0].generation === 65535, `${label}: xref 第 0 项应为 free`);
  const trailerStart = cursor;
  assert(latin1.startsWith('trailer\n', trailerStart), `${label}: xref 后缺少 trailer`);
  const trailerEnd = latin1.indexOf('startxref', trailerStart);
  assert(trailerEnd > trailerStart, `${label}: trailer 未闭合`);
  const trailer = latin1.slice(trailerStart, trailerEnd);
  const sizeMatch = /\/Size (\d+)/.exec(trailer);
  const rootMatch = /\/Root (\d+) 0 R/.exec(trailer);
  assert(sizeMatch && Number(sizeMatch[1]) === xrefCount, `${label}: trailer /Size 与 xref 数量不一致`);
  assert(rootMatch && Number(rootMatch[1]) === 1, `${label}: trailer /Root 应指向对象 1`);

  const objects = new Map();
  for (let objectNumber = 1; objectNumber < xrefCount; objectNumber += 1) {
    const entry = entries[objectNumber];
    assert(entry.type === 'n', `${label}: 对象 ${objectNumber} 应为 in-use`);
    const header = `${objectNumber} 0 obj\n`;
    assert(
      latin1.startsWith(header, entry.offset),
      `${label}: xref 偏移 ${entry.offset} 未指向对象 ${objectNumber} 头部`
    );
    const bodyStart = entry.offset + header.length;
    const endIndex = latin1.indexOf('\nendobj', bodyStart);
    assert(endIndex !== -1, `${label}: 对象 ${objectNumber} 缺少 endobj`);
    const body = buffer.subarray(bodyStart, endIndex);
    const bodyLatin1 = body.toString('latin1');
    const info = { objectNumber, body: bodyLatin1 };
    const streamIndex = bodyLatin1.indexOf('stream\n');
    if (streamIndex !== -1) {
      const dictText = bodyLatin1.slice(0, streamIndex);
      const dictMatch = /^<< ([\s\S]*) >>\n?$/.exec(dictText.trimEnd());
      assert(dictMatch, `${label}: 对象 ${objectNumber} 的流字典格式非法`);
      const dictionary = dictMatch[1];
      const lengthMatch = /\/Length (\d+)/.exec(dictionary);
      assert(lengthMatch, `${label}: 对象 ${objectNumber} 的流缺少 /Length`);
      const length = Number(lengthMatch[1]);
      const dataStart = bodyStart + streamIndex + 'stream\n'.length;
      const dataEnd = dataStart + length;
      assert(dataEnd <= buffer.length, `${label}: 对象 ${objectNumber} 的流长度越界`);
      assert(
        latin1.startsWith('\nendstream', dataEnd),
        `${label}: 对象 ${objectNumber} 的 /Length 与 stream 数据长度不一致`
      );
      const rawStream = buffer.subarray(dataStart, dataEnd);
      let decoded = rawStream;
      if (/\/Filter \/FlateDecode/.test(dictionary)) {
        try {
          decoded = inflateSync(rawStream);
        } catch (error) {
          throw new Error(`${label}: 对象 ${objectNumber} 的 FlateDecode 流解压失败：${error.message}`);
        }
      }
      info.dictionary = dictionary;
      info.streamRaw = rawStream;
      info.streamDecoded = decoded;
      info.streamText = decoded.toString('latin1');
    } else {
      info.dictionary = bodyLatin1;
    }
    objects.set(objectNumber, info);
  }

  const pageObjects = [...objects.values()].filter(
    (item) => !item.streamRaw && /\/Type \/Page(?!s)\b/.test(item.dictionary)
  );
  const pagesObjects = [...objects.values()].filter(
    (item) => !item.streamRaw && /\/Type \/Pages\b/.test(item.dictionary)
  );
  assert(pagesObjects.length === 1, `${label}: 应有且仅有一个 /Type /Pages 对象`);
  const pagesDict = pagesObjects[0].dictionary;
  const countMatch = /\/Count (\d+)/.exec(pagesDict);
  assert(countMatch, `${label}: /Pages 缺少 /Count`);
  const pageCount = Number(countMatch[1]);
  assert(pageCount === pageObjects.length, `${label}: /Count 与页面对象数量不一致`);
  assert(
    /\/Type \/Catalog\b/.test(objects.get(1).dictionary) && /\/Pages 2 0 R/.test(objects.get(1).dictionary),
    `${label}: Catalog 对象非法`
  );
  assert(bodyWellFormed(objects), `${label}: 对象字典括号不平衡`);
  return { objects, pageObjects, pageCount, xrefOffset, entries };
}

function bodyWellFormed(objects) {
  for (const info of objects.values()) {
    if (info.streamRaw) continue;
    const open = (info.dictionary.match(/<</g) ?? []).length;
    const close = (info.dictionary.match(/>>/g) ?? []).length;
    if (open !== close) return false;
  }
  return true;
}

function validateSampleTextPdf(buffer, label) {
  const parsed = validatePdf(buffer, label);
  assert(parsed.pageCount === 3, `${label}: 期望 3 页，实际 ${parsed.pageCount} 页`);
  const contentStreams = [...parsed.objects.values()].filter(
    (item) => item.streamRaw && !/\/Subtype \/Image/.test(item.dictionary)
  );
  assert(contentStreams.length === 3, `${label}: 期望 3 个内容流，实际 ${contentStreams.length}`);
  for (const stream of contentStreams) {
    assert(/\/Filter \/FlateDecode/.test(stream.dictionary), `${label}: 内容流必须使用 FlateDecode`);
  }
  const pageStreams = parsed.pageObjects.map((page) => {
    const ref = /\/Contents (\d+) 0 R/.exec(page.dictionary);
    assert(ref, `${label}: 页面缺少 /Contents 引用`);
    const stream = parsed.objects.get(Number(ref[1]));
    assert(stream && stream.streamText !== undefined, `${label}: /Contents 引用无效`);
    return stream.streamText;
  });
  const [page1, page2, page3] = pageStreams;

  assert(/\/F2 20 Tf/.test(page1) && page1.includes('(Linear Algebra Lecture Notes) Tj'), `${label}: 第 1 页标题缺失或字号不是 Helvetica-Bold 20`);
  assert(/\/F1 12 Tf/.test(page1) && page1.includes('sample text PDF fixture'), `${label}: 第 1 页段落缺失`);
  assert(page1.includes('Keywords: linear algebra'), `${label}: 第 1 页关键词段落缺失`);
  assert(/\/F1 11 Tf/.test(page2), `${label}: 第 2 页表格应使用 Helvetica 11`);
  for (const cell of ['Concept', 'Formula', 'Unit', 'Page', 'Velocity', 'Acceleration', 'Kinetic Energy', 'Mass-Energy', 'E = mc^2']) {
    assert(page2.includes(`(${cell}) Tj`), `${label}: 第 2 页表格缺少单元格 ${cell}`);
  }
  const positions = [...page2.matchAll(/1 0 0 1 (\d+) (\d+) Tm\n\(/g)].map((match) => ({
    x: Number(match[1]),
    y: Number(match[2])
  }));
  const distinctX = [...new Set(positions.map((item) => item.x))];
  const distinctY = [...new Set(positions.map((item) => item.y))];
  assert(distinctX.length === 4, `${label}: 第 2 页表格应有 4 列 x 坐标，实际 ${distinctX.length}`);
  assert(distinctY.length === 5, `${label}: 第 2 页表格应有 5 行 y 坐标，实际 ${distinctY.length}`);
  for (const x of [...distinctX].sort((a, b) => a - b)) {
    const count = positions.filter((item) => item.x === x).length;
    assert(count === 5, `${label}: 第 2 页列 x=${x} 应有 5 个单元格，实际 ${count}`);
  }
  assert(page3.includes('(E = mc^2) Tj'), `${label}: 第 3 页缺少公式行 E = mc^2`);
  assert(/\/Im1 Do\b/.test(page3), `${label}: 第 3 页缺少 /Im1 Do 图片指令`);
  assert(/\bcm\b/.test(page3), `${label}: 第 3 页缺少 cm 定位矩阵`);
  const imageObjects = [...parsed.objects.values()].filter((item) =>
    /\/Subtype \/Image/.test(item.dictionary ?? '')
  );
  assert(imageObjects.length === 1, `${label}: 应有且仅有 1 个图片 XObject`);
  const image = imageObjects[0];
  assert(/\/Width 2\b/.test(image.dictionary) && /\/Height 2\b/.test(image.dictionary), `${label}: 图片应为 2x2`);
  assert(/\/ColorSpace \/DeviceRGB\b/.test(image.dictionary), `${label}: 图片应为 DeviceRGB`);
  assert(/\/BitsPerComponent 8\b/.test(image.dictionary), `${label}: 图片应为 8 位`);
  assert(image.streamDecoded && image.streamDecoded.length === 12, `${label}: 2x2 RGB 图片解压后应为 12 字节`);
  assert(
    /\/XObject << \/Im1 11 0 R >>/.test(parsed.pageObjects[2].dictionary),
    `${label}: 第 3 页资源未引用 /Im1`
  );
  return {
    summary: `PDF 1.4，${parsed.pageCount} 页，xref/trailer OK，${contentStreams.length} 个 FlateDecode 内容流，第 3 页 /Im1 Do 2x2 RGB 图片 OK`
  };
}

function validateScanNoTextPdf(buffer, label) {
  const parsed = validatePdf(buffer, label);
  assert(parsed.pageCount === 1, `${label}: 期望 1 页，实际 ${parsed.pageCount} 页`);
  const contentStreams = [...parsed.objects.values()].filter(
    (item) => item.streamRaw && !/\/Subtype \/Image/.test(item.dictionary)
  );
  assert(contentStreams.length === 1, `${label}: 期望 1 个内容流`);
  const content = contentStreams[0].streamText;
  assert(/\/Filter \/FlateDecode/.test(contentStreams[0].dictionary), `${label}: 内容流必须使用 FlateDecode`);
  assert(/\/Im1 Do\b/.test(content), `${label}: 扫描件应绘制 /Im1`);
  assert(!/\bBT\b|\bTj\b|\bTJ\b|\bTf\b|\bTd\b|\bTm\b/.test(content), `${label}: 扫描件内容流不得包含文字操作符`);
  assert(!/\([^)]*\)\s*T[jJ]/.test(content), `${label}: 扫描件内容流不得绘制文字`);
  const image = [...parsed.objects.values()].find((item) => /\/Subtype \/Image/.test(item.dictionary ?? ''));
  assert(image, `${label}: 扫描件缺少图片 XObject`);
  assert(image.streamDecoded && image.streamDecoded.length === 16 * 16 * 3, `${label}: 扫描件图片像素数据长度不符`);
  return { summary: `PDF 1.4，1 页，仅 16x16 RGB 图片 XObject（无文字绘制操作符），xref/trailer OK` };
}

function readZip(buffer, label) {
  let eocdOffset = -1;
  const lowest = Math.max(0, buffer.length - 22 - 65535);
  for (let index = buffer.length - 22; index >= lowest; index -= 1) {
    if (buffer.readUInt32LE(index) === 0x06054b50) {
      eocdOffset = index;
      break;
    }
  }
  assert(eocdOffset >= 0, `${label}: 找不到 ZIP EOCD`);
  const diskNumber = buffer.readUInt16LE(eocdOffset + 4);
  const cdDisk = buffer.readUInt16LE(eocdOffset + 6);
  const entriesOnDisk = buffer.readUInt16LE(eocdOffset + 8);
  const totalEntries = buffer.readUInt16LE(eocdOffset + 10);
  const cdSize = buffer.readUInt32LE(eocdOffset + 12);
  const cdOffset = buffer.readUInt32LE(eocdOffset + 16);
  const commentLength = buffer.readUInt16LE(eocdOffset + 20);
  assert(diskNumber === 0 && cdDisk === 0, `${label}: 不支持分卷 ZIP`);
  assert(entriesOnDisk === totalEntries, `${label}: ZIP 条目计数不一致`);
  assert(eocdOffset + 22 + commentLength === buffer.length, `${label}: ZIP EOCD comment 长度异常`);
  assert(cdOffset + cdSize === eocdOffset, `${label}: ZIP 中央目录位置/长度异常`);
  const entries = new Map();
  let cursor = cdOffset;
  for (let index = 0; index < totalEntries; index += 1) {
    assert(buffer.readUInt32LE(cursor) === 0x02014b50, `${label}: 中央目录签名错误（条目 ${index}）`);
    const flags = buffer.readUInt16LE(cursor + 8);
    const method = buffer.readUInt16LE(cursor + 10);
    const checksum = buffer.readUInt32LE(cursor + 16);
    const compressedSize = buffer.readUInt32LE(cursor + 20);
    const uncompressedSize = buffer.readUInt32LE(cursor + 24);
    const nameLength = buffer.readUInt16LE(cursor + 28);
    const extraLength = buffer.readUInt16LE(cursor + 30);
    const entryCommentLength = buffer.readUInt16LE(cursor + 32);
    const localOffset = buffer.readUInt32LE(cursor + 42);
    const name = buffer.subarray(cursor + 46, cursor + 46 + nameLength).toString('utf8');
    assert(!entries.has(name), `${label}: ZIP 存在重复条目 ${name}`);
    assert(buffer.readUInt32LE(localOffset) === 0x04034b50, `${label}: ${name} 本地文件头签名错误`);
    const localFlags = buffer.readUInt16LE(localOffset + 6);
    const localMethod = buffer.readUInt16LE(localOffset + 8);
    const localNameLength = buffer.readUInt16LE(localOffset + 26);
    const localExtraLength = buffer.readUInt16LE(localOffset + 28);
    const localName = buffer
      .subarray(localOffset + 30, localOffset + 30 + localNameLength)
      .toString('utf8');
    assert(localName === name, `${label}: ${name} 本地文件名与中央目录不一致`);
    assert(localFlags === flags && localMethod === method, `${label}: ${name} 本地头与中央目录标志不一致`);
    const dataStart = localOffset + 30 + localNameLength + localExtraLength;
    const compressed = buffer.subarray(dataStart, dataStart + compressedSize);
    let data;
    if (method === 0) data = Buffer.from(compressed);
    else if (method === 8) data = inflateRawSync(compressed);
    else throw new Error(`${label}: ${name} 使用了不支持的压缩方法 ${method}`);
    assert(data.length === uncompressedSize, `${label}: ${name} 解压长度不符`);
    assert(crc32(data) === checksum, `${label}: ${name} CRC32 不符`);
    entries.set(name, { data, flags, method });
    cursor += 46 + nameLength + extraLength + entryCommentLength;
  }
  assert(cursor === cdOffset + cdSize, `${label}: 中央目录解析结束位置不符`);
  return entries;
}

function assertXmlWellFormed(label, text) {
  assert(text.startsWith('<?xml '), `${label}: 缺少 XML 声明`);
  const tagPattern = /<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<!\[CDATA\[[\s\S]*?\]\]>|<\/?[^>]+>/g;
  const stack = [];
  let match;
  let previousEnd = 0;
  while ((match = tagPattern.exec(text)) !== null) {
    const between = text.slice(previousEnd, match.index);
    assert(!between.includes('<'), `${label}: XML 文本中存在未转义的 <`);
    previousEnd = match.index + match[0].length;
    const token = match[0];
    if (token.startsWith('<?') || token.startsWith('<!--') || token.startsWith('<![CDATA[')) continue;
    if (token.startsWith('</')) {
      const name = token.slice(2, -1).trim();
      const open = stack.pop();
      assert(open === name, `${label}: XML 闭合标签不匹配（期望 </${open}>，实际 </${name}>）`);
      continue;
    }
    if (token.endsWith('/>')) continue;
    const nameMatch = /^<([A-Za-z_][\w:.-]*)(?:\s|>)/.exec(token);
    assert(nameMatch, `${label}: 无法解析 XML 标签 ${token.slice(0, 40)}`);
    stack.push(nameMatch[1]);
  }
  const tail = text.slice(previousEnd);
  assert(!tail.includes('<'), `${label}: XML 尾部存在未转义的 <`);
  assert(stack.length === 0, `${label}: XML 存在未闭合标签 ${stack.join(', ')}`);
  assert((text.match(/<[^>]+>/g) ?? []).length > 0, `${label}: XML 为空`);
  return true;
}

function resolveRelTarget(baseDir, target) {
  const parts = baseDir.split('/').filter(Boolean);
  for (const segment of target.split('/')) {
    if (segment === '' || segment === '.') continue;
    if (segment === '..') parts.pop();
    else parts.push(segment);
  }
  return parts.join('/');
}

function parseRelationships(xml, label) {
  const relationships = new Map();
  for (const match of xml.matchAll(/<Relationship\s+([^>]*)\/>/g)) {
    const attrs = match[1];
    const id = /\bId="([^"]+)"/.exec(attrs)?.[1];
    const type = /\bType="([^"]+)"/.exec(attrs)?.[1];
    const target = /\bTarget="([^"]+)"/.exec(attrs)?.[1];
    assert(id && type && target, `${label}: Relationship 缺少 Id/Type/Target`);
    assert(!relationships.has(id), `${label}: Relationship Id 重复：${id}`);
    relationships.set(id, { type, target });
  }
  return relationships;
}

function validatePptx(buffer, label) {
  const entries = readZip(buffer, label);
  const required = [
    '[Content_Types].xml',
    '_rels/.rels',
    'ppt/presentation.xml',
    'ppt/_rels/presentation.xml.rels',
    'ppt/slides/slide1.xml',
    'ppt/slides/slide2.xml',
    'ppt/slides/slide3.xml',
    'ppt/slides/_rels/slide1.xml.rels',
    'ppt/slides/_rels/slide2.xml.rels',
    'ppt/slides/_rels/slide3.xml.rels',
    'ppt/slideLayouts/slideLayout1.xml',
    'ppt/slideLayouts/_rels/slideLayout1.xml.rels',
    'ppt/slideMasters/slideMaster1.xml',
    'ppt/slideMasters/_rels/slideMaster1.xml.rels',
    'ppt/theme/theme1.xml',
    'ppt/media/image1.png'
  ];
  for (const name of required) {
    assert(entries.has(name), `${label}: PPTX 缺少条目 ${name}`);
  }
  const xmlNames = required.filter((name) => name.endsWith('.xml') || name.endsWith('.rels'));
  const texts = new Map();
  for (const name of xmlNames) {
    const text = entries.get(name).data.toString('utf8');
    assertXmlWellFormed(`${label}:${name}`, text);
    texts.set(name, text);
  }
  for (const entry of entries.values()) {
    if (entry.flags & 0x0800) continue;
    // 条目名均为 ASCII，UTF-8 标志位不是硬性要求；仅确认真实读取成功。
  }

  const contentTypes = texts.get('[Content_Types].xml');
  for (const part of [
    '/ppt/presentation.xml',
    '/ppt/slides/slide1.xml',
    '/ppt/slides/slide2.xml',
    '/ppt/slides/slide3.xml',
    '/ppt/slideLayouts/slideLayout1.xml',
    '/ppt/slideMasters/slideMaster1.xml',
    '/ppt/theme/theme1.xml'
  ]) {
    assert(contentTypes.includes(`PartName="${part}"`), `${label}: [Content_Types].xml 缺少 ${part}`);
  }
  assert(/Extension="png"[^>]*ContentType="image\/png"/.test(contentTypes), `${label}: 缺少 png ContentType`);

  const rootRels = parseRelationships(texts.get('_rels/.rels'), `${label}:_rels/.rels`);
  assert(
    [...rootRels.values()].some(
      (rel) => rel.type.endsWith('/officeDocument') && rel.target === 'ppt/presentation.xml'
    ),
    `${label}: _rels/.rels 未指向 ppt/presentation.xml`
  );

  const presentation = texts.get('ppt/presentation.xml');
  const slideIds = [...presentation.matchAll(/<p:sldId\s+id="(\d+)"\s+r:id="([^"]+)"\s*\/>/g)];
  assert(slideIds.length === 3, `${label}: presentation.xml 应列出 3 张幻灯片，实际 ${slideIds.length}`);
  assert(slideIds.map((item) => Number(item[1])).join(',') === '256,257,258', `${label}: sldId 顺序异常`);

  const presentationRels = parseRelationships(
    texts.get('ppt/_rels/presentation.xml.rels'),
    `${label}:presentation.xml.rels`
  );
  const slideOrder = slideIds.map((item) => {
    const rel = presentationRels.get(item[2]);
    assert(rel && rel.type.endsWith('/slide'), `${label}: presentation rel ${item[2]} 不是 slide`);
    const target = resolveRelTarget('ppt', rel.target);
    assert(entries.has(target), `${label}: presentation rel 目标不存在 ${target}`);
    return target;
  });
  assert(
    slideOrder.join(',') === 'ppt/slides/slide1.xml,ppt/slides/slide2.xml,ppt/slides/slide3.xml',
    `${label}: 幻灯片顺序解析异常：${slideOrder.join(',')}`
  );
  const masterRel = [...presentationRels.values()].find((rel) => rel.type.endsWith('/slideMaster'));
  assert(masterRel && entries.has(resolveRelTarget('ppt', masterRel.target)), `${label}: 缺少 slideMaster 关系`);

  for (let index = 1; index <= 3; index += 1) {
    const slideRels = parseRelationships(
      texts.get(`ppt/slides/_rels/slide${index}.xml.rels`),
      `${label}:slide${index}.xml.rels`
    );
    const layoutRel = [...slideRels.values()].find((rel) => rel.type.endsWith('/slideLayout'));
    assert(layoutRel, `${label}: slide${index} 缺少 slideLayout 关系`);
    const layoutTarget = resolveRelTarget('ppt/slides', layoutRel.target);
    assert(entries.has(layoutTarget), `${label}: slide${index} layout 目标不存在 ${layoutTarget}`);
  }

  const layoutRels = parseRelationships(
    texts.get('ppt/slideLayouts/_rels/slideLayout1.xml.rels'),
    `${label}:slideLayout1.xml.rels`
  );
  assert(
    [...layoutRels.values()].some(
      (rel) => rel.type.endsWith('/slideMaster') && entries.has(resolveRelTarget('ppt/slideLayouts', rel.target))
    ),
    `${label}: slideLayout 缺少 slideMaster 关系`
  );
  const masterRels = parseRelationships(
    texts.get('ppt/slideMasters/_rels/slideMaster1.xml.rels'),
    `${label}:slideMaster1.xml.rels`
  );
  assert(
    [...masterRels.values()].some((rel) => rel.type.endsWith('/slideLayout')),
    `${label}: slideMaster 缺少 slideLayout 关系`
  );
  assert(
    [...masterRels.values()].some(
      (rel) => rel.type.endsWith('/theme') && entries.has(resolveRelTarget('ppt/slideMasters', rel.target))
    ),
    `${label}: slideMaster 缺少 theme 关系`
  );

  const slide1 = texts.get('ppt/slides/slide1.xml');
  assert(/<p:ph type="title"\/>/.test(slide1), `${label}: 第 1 页缺少标题占位符`);
  assert(slide1.includes('学习笔记示例：本地消化夹具'), `${label}: 第 1 页缺少标题文本`);
  for (const level of ['0', '1', '2']) {
    assert(slide1.includes(`<a:pPr lvl="${level}"/>`), `${label}: 第 1 页缺少 lvl=${level} 项目符号`);
  }
  assert(slide1.includes('第二级要点') && slide1.includes('第三级要点'), `${label}: 第 1 页多级项目符号文本缺失`);

  const slide2 = texts.get('ppt/slides/slide2.xml');
  assert(slide2.includes('<a:tbl>'), `${label}: 第 2 页缺少表格`);
  assert((slide2.match(/<a:tr\b/g) ?? []).length === 4, `${label}: 第 2 页表格应有 4 行`);
  assert((slide2.match(/<a:tc>/g) ?? []).length === 12, `${label}: 第 2 页表格应有 12 个单元格`);
  for (const cell of ['名称', '公式', '说明', '质能方程', 'E = mc^2']) {
    assert(slide2.includes(`<a:t>${cell}</a:t>`), `${label}: 第 2 页表格缺少 ${cell}`);
  }

  const slide3 = texts.get('ppt/slides/slide3.xml');
  assert(slide3.includes('<m:oMathPara>'), `${label}: 第 3 页缺少 m:oMathPara`);
  assert((slide3.match(/<m:t>/g) ?? []).length >= 4, `${label}: 第 3 页 OMML m:t 数量不足`);
  const mathTokens = [...slide3.matchAll(/<m:t>([^<]*)<\/m:t>/g)].map((item) => item[1]).join('');
  assert(mathTokens.includes('E') && mathTokens.includes('m') && mathTokens.includes('c') && mathTokens.includes('2'), `${label}: 第 3 页 OMML 公式文本缺失：${mathTokens}`);
  assert(slide3.includes('<p:pic>'), `${label}: 第 3 页缺少图片 p:pic`);
  assert(/<a:blip r:embed="rId2"\/>/.test(slide3), `${label}: 第 3 页图片 r:embed 未指向 rId2`);

  const slide3Rels = parseRelationships(
    texts.get('ppt/slides/_rels/slide3.xml.rels'),
    `${label}:slide3.xml.rels`
  );
  const imageRel = slide3Rels.get('rId2');
  assert(imageRel && imageRel.type.endsWith('/image'), `${label}: slide3 rId2 不是 image 关系`);
  const imageTarget = resolveRelTarget('ppt/slides', imageRel.target);
  assert(imageTarget === 'ppt/media/image1.png', `${label}: slide3 图片目标应为 ppt/media/image1.png，实际 ${imageTarget}`);
  const png = entries.get('ppt/media/image1.png').data;
  assert(
    png.length >= 33 && png.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])),
    `${label}: ppt/media/image1.png 不是合法 PNG`
  );
  assert(png.readUInt32BE(16) === 1 && png.readUInt32BE(20) === 1, `${label}: image1.png 应为 1x1`);
  assert(png.subarray(12, 16).toString('ascii') === 'IHDR', `${label}: PNG 缺少 IHDR`);

  return {
    summary: `PPTX/ZIP 合法（${entries.size} 个条目，CRC 全部通过），3 页幻灯片顺序由 presentation.xml+rels 解析，第 1 页标题+多级列表、第 2 页 4x3 表格、第 3 页 OMML 公式+p:pic→image1.png(1x1) OK`
  };
}

function buildAllFixtures() {
  return [
    {
      name: 'sample-notes.txt',
      data: Buffer.from(buildSampleNotesTxt(), 'utf8'),
      validate: (buffer, label) => {
        const text = buffer.toString('utf8');
        assert(text.endsWith('\n'), `${label}: 应以换行结尾`);
        assert(text.includes('第1章 学习笔记示例') && text.includes('===================='), `${label}: 缺少标题`);
        assert(text.includes('概念\t符号\t单位\t备注'), `${label}: 缺少 tab 表格`);
        assert(text.includes('E = mc^2'), `${label}: 缺少公式`);
        assert(text.includes('- 复习标题与段落层级') && text.includes('  - 子项：保留多级列表缩进'), `${label}: 缺少列表`);
        assert(text.includes('\t') && !text.includes('\r'), `${label}: 应为 LF + tab 文本`);
        return { summary: `UTF-8 文本（${text.split('\n').length - 1} 行），含标题下划线、4x4 tab 表格、独立公式行、嵌套列表` };
      }
    },
    {
      name: 'sample-notes.md',
      data: Buffer.from(buildSampleNotesMd(), 'utf8'),
      validate: (buffer, label) => {
        const text = buffer.toString('utf8');
        assert(text.startsWith('# 微积分与物理复习笔记\n'), `${label}: 缺少一级标题`);
        assert(/^## /m.test(text) && /^### /m.test(text), `${label}: 缺少多级标题`);
        assert(text.includes('| 名称 | 公式 | 说明 |'), `${label}: 缺少表格`);
        assert(text.includes('$f(x)$') && text.includes('$$'), `${label}: 缺少行内/块级公式`);
        assert(text.includes('![示意图：学习笔记插图](images/diagram.png)'), `${label}: 缺少图片 Markdown`);
        assert(!text.includes('\r'), `${label}: 应为 LF 换行`);
        const dollarLines = text.split('\n').filter((line) => line === '$$');
        assert(dollarLines.length % 2 === 0 && dollarLines.length >= 4, `${label}: $$ 块级公式定界符未成对`);
        return { summary: `UTF-8 Markdown（${text.split('\n').length - 1} 行），含 h1-h3、表格、行内/块级公式、图片位置` };
      }
    },
    {
      name: 'sample-text.pdf',
      data: buildSampleTextPdf(),
      validate: validateSampleTextPdf
    },
    {
      name: 'sample-slides.pptx',
      data: buildPptx(),
      validate: validatePptx
    },
    {
      name: 'scan-no-text.pdf',
      data: buildScanNoTextPdf(),
      validate: validateScanNoTextPdf
    },
    {
      name: 'sample-malicious.md',
      data: Buffer.from(buildSampleMaliciousMd(), 'utf8'),
      validate: (buffer, label) => {
        const text = buffer.toString('utf8');
        for (const token of ['<script>', 'onerror=', '<svg onload=', '<iframe', 'javascript:', 'https://example.invalid/']) {
          assert(text.includes(token), `${label}: 缺少恶意载荷样本 ${token}`);
        }
        assert(text.includes('正常内容') && text.includes('$E = mc^2$'), `${label}: 缺少正常 Markdown 内容`);
        return { summary: `UTF-8 Markdown，含 script/onerror/svg onload/iframe/javascript: 链接/远程图片，用于验证安全渲染不执行脚本、不发起网络请求` };
      }
    }
  ];
}

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

function parseCliArgs(argv) {
  let checkOnly = false;
  let outDir = DEFAULT_OUT_DIR;
  let help = false;
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--check') checkOnly = true;
    else if (arg === '--help' || arg === '-h') help = true;
    else if (arg === '--out-dir') {
      const value = argv[index + 1];
      if (!value) throw new Error('--out-dir 缺少目录参数');
      outDir = path.resolve(process.cwd(), value);
      index += 1;
    } else {
      throw new Error(`未知参数：${arg}`);
    }
  }
  return { checkOnly, outDir, help };
}

function formatHelp() {
  return [
    'Ticket 13 本地消化夹具生成器（Node 22+，零依赖）',
    '',
    '用法：',
    '  node scripts/generate-digest-fixtures.mjs [选项]',
    '',
    '选项：',
    '  --check             仅校验现有夹具（字节与确定性生成结果一致且结构合法），不写文件',
    '  --out-dir <dir>     输出目录（默认 tests/fixtures/digest）',
    '  --help, -h          显示本帮助',
    '',
    '生成文件：',
    '  sample-notes.txt       标题、tab 表格、公式、嵌套列表',
    '  sample-notes.md        多级标题、表格、$...$/$$...$$ 公式、图片位置',
    '  sample-text.pdf        PDF 1.4，3 页，FlateDecode 内容流：标题段落 / 表格 / 公式+2x2 RGB 图片',
    '  sample-slides.pptx     3 页幻灯片：标题+多级列表 / 表格 / OMML 公式+p:pic→1x1 PNG',
    '  scan-no-text.pdf       仅图片无文字层的扫描件 PDF（失败状态验证）',
    '  sample-malicious.md    带恶意 HTML/脚本/远程资源的 Markdown（安全渲染验证）'
  ].join('\n');
}

async function main() {
  let options;
  try {
    options = parseCliArgs(process.argv.slice(2));
  } catch (error) {
    process.stderr.write(`参数错误：${error.message}\n\n${formatHelp()}\n`);
    process.exitCode = 2;
    return;
  }
  if (options.help) {
    process.stdout.write(`${formatHelp()}\n`);
    return;
  }

  const fixtures = buildAllFixtures();
  const outDir = options.outDir;
  if (!options.checkOnly) {
    await mkdir(outDir, { recursive: true });
  }

  const manifest = [];
  try {
    for (const fixture of fixtures) {
      const label = fixture.name;
      const validation = fixture.validate(fixture.data, label);
      const targetPath = path.join(outDir, fixture.name);
      if (options.checkOnly) {
        let existing;
        try {
          existing = await readFile(targetPath);
        } catch (error) {
          throw new Error(`缺少夹具 ${targetPath}：${error.message}（请先运行 node scripts/generate-digest-fixtures.mjs）`);
        }
        if (!existing.equals(fixture.data)) {
          throw new Error(
            `夹具 ${targetPath} 与确定性生成结果不一致（现有 ${existing.length} 字节 / 期望 ${fixture.data.length} 字节）；请重新运行生成器`
          );
        }
      } else {
        await writeFile(targetPath, fixture.data);
      }
      const digest = sha256(fixture.data);
      manifest.push({
        name: fixture.name,
        bytes: fixture.data.length,
        sha256: digest,
        summary: validation.summary
      });
      process.stdout.write(
        `${options.checkOnly ? '[check]' : '[write]'} ${fixture.name.padEnd(22)} ${String(fixture.data.length).padStart(6)} B  sha256=${digest.slice(0, 16)}…\n        ${validation.summary}\n`
      );
    }
  } catch (error) {
    process.stderr.write(`[失败] ${error.message}\n`);
    process.exitCode = 1;
    return;
  }

  process.stdout.write(
    `\n[ok] ${manifest.length} 个夹具${options.checkOnly ? '校验通过（确定性输出一致、结构合法）' : '已生成并自检通过'}：${outDir}\n`
  );
  process.stdout.write(`MANIFEST ${JSON.stringify(manifest)}\n`);
}

await main();
