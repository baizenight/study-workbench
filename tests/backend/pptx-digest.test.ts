import { deflateRawSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { digestPptx } from '../../src/main/backend/digest/pptx-digest';

const encoder = new TextEncoder();

function utf8(text: string): Uint8Array {
  return encoder.encode(text);
}

/** 测试用 CRC32（与 ZIP 规范一致的多项式 0xEDB88320）。 */
function crc32(data: Uint8Array): number {
  let crc = 0xffffffff;
  for (let index = 0; index < data.length; index += 1) {
    crc ^= data[index]!;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

interface ZipEntryInput {
  readonly name: string;
  readonly data: string | Uint8Array;
  /** 默认 deflate；传入 'store' 覆盖为 stored(0)。 */
  readonly method?: 'store' | 'deflate';
  /** 仅用于构造“声明解压大小超限”的防御性测试夹具。 */
  readonly declaredUncompressedSize?: number;
}

/** 最小 ZIP writer：支持 stored(0)/deflate(8)、CRC32、本地头/中央目录/EOCD。 */
function buildZip(entries: readonly ZipEntryInput[]): Uint8Array {
  const localChunks: Uint8Array[] = [];
  const centralChunks: Uint8Array[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBytes = utf8(entry.name);
    const raw = typeof entry.data === 'string' ? utf8(entry.data) : entry.data;
    const method = entry.method === 'store' ? 0 : 8;
    const compressed = method === 0 ? raw : new Uint8Array(deflateRawSync(raw));
    const crc = crc32(raw);
    const declaredUncompressed = entry.declaredUncompressedSize ?? raw.length;

    const local = new Uint8Array(30 + nameBytes.length);
    const localView = new DataView(local.buffer);
    localView.setUint32(0, 0x04034b50, true);
    localView.setUint16(4, 20, true);
    localView.setUint16(6, 0, true);
    localView.setUint16(8, method, true);
    localView.setUint16(10, 0, true);
    localView.setUint16(12, 0x21, true);
    localView.setUint32(14, crc, true);
    localView.setUint32(18, compressed.length, true);
    localView.setUint32(22, declaredUncompressed, true);
    localView.setUint16(26, nameBytes.length, true);
    localView.setUint16(28, 0, true);
    local.set(nameBytes, 30);

    const central = new Uint8Array(46 + nameBytes.length);
    const centralView = new DataView(central.buffer);
    centralView.setUint32(0, 0x02014b50, true);
    centralView.setUint16(4, 20, true);
    centralView.setUint16(6, 20, true);
    centralView.setUint16(8, 0, true);
    centralView.setUint16(10, method, true);
    centralView.setUint16(12, 0, true);
    centralView.setUint16(14, 0x21, true);
    centralView.setUint32(16, crc, true);
    centralView.setUint32(20, compressed.length, true);
    centralView.setUint32(24, declaredUncompressed, true);
    centralView.setUint16(28, nameBytes.length, true);
    centralView.setUint16(30, 0, true);
    centralView.setUint16(32, 0, true);
    centralView.setUint16(34, 0, true);
    centralView.setUint16(36, 0, true);
    centralView.setUint32(38, 0, true);
    centralView.setUint32(42, offset, true);
    central.set(nameBytes, 46);

    localChunks.push(local, compressed);
    centralChunks.push(central);
    offset += local.length + compressed.length;
  }

  const centralSize = centralChunks.reduce((sum, chunk) => sum + chunk.length, 0);
  const eocd = new Uint8Array(22);
  const eocdView = new DataView(eocd.buffer);
  eocdView.setUint32(0, 0x06054b50, true);
  eocdView.setUint16(4, 0, true);
  eocdView.setUint16(6, 0, true);
  eocdView.setUint16(8, entries.length, true);
  eocdView.setUint16(10, entries.length, true);
  eocdView.setUint32(12, centralSize, true);
  eocdView.setUint32(16, offset, true);
  eocdView.setUint16(20, 0, true);

  const chunks = [...localChunks, ...centralChunks, eocd];
  const total = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
  const result = new Uint8Array(total);
  let cursor = 0;
  for (const chunk of chunks) {
    result.set(chunk, cursor);
    cursor += chunk.length;
  }
  return result;
}

const DRAWING_NS = [
  'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"',
  'xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"',
  'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"',
  'xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"',
  'xmlns:a14="http://schemas.microsoft.com/office/drawing/2010/main"',
  'xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006"'
].join(' ');

function slideXml(inner: string): string {
  return [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    `<p:sld ${DRAWING_NS}>`,
    '<p:cSld>',
    '<p:spTree>',
    '<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>',
    '<p:grpSpPr/>',
    inner,
    '</p:spTree>',
    '</p:cSld>',
    '</p:sld>'
  ].join('');
}

function titleShapeXml(text: string, type: 'title' | 'ctrTitle' = 'ctrTitle'): string {
  return [
    '<p:sp>',
    '<p:nvSpPr><p:cNvPr id="2" name="Title 1"/><p:cNvSpPr/><p:nvPr>',
    `<p:ph type="${type}"/>`,
    '</p:nvPr></p:nvSpPr>',
    '<p:spPr/>',
    '<p:txBody><a:bodyPr/><a:lstStyle/>',
    `<a:p><a:r><a:rPr lang="zh-CN"/><a:t>${text}</a:t></a:r></a:p>`,
    '</p:txBody>',
    '</p:sp>'
  ].join('');
}

function textShapeXml(paragraphs: string): string {
  return [
    '<p:sp>',
    '<p:nvSpPr><p:cNvPr id="3" name="Content Placeholder"/><p:cNvSpPr/><p:nvPr><p:ph idx="1"/></p:nvPr></p:nvSpPr>',
    '<p:spPr/>',
    '<p:txBody><a:bodyPr/><a:lstStyle/>',
    paragraphs,
    '</p:txBody>',
    '</p:sp>'
  ].join('');
}

function runParagraph(text: string): string {
  return `<a:p><a:r><a:t>${text}</a:t></a:r></a:p>`;
}

function cellXml(paragraphs: string): string {
  return `<a:tc><a:txBody><a:bodyPr/><a:lstStyle/>${paragraphs}</a:txBody><a:tcPr/></a:tc>`;
}

const SLIDE_1_XML = slideXml(
  [
    titleShapeXml('线性代数基础'),
    textShapeXml(
      [
        '<a:p><a:pPr lvl="0"><a:buChar char="•"/></a:pPr><a:r><a:t>矩阵与行列式</a:t></a:r></a:p>',
        '<a:p><a:pPr lvl="1"><a:buAutoNum type="arabicPeriod"/></a:pPr><a:r><a:t>二阶行列式</a:t></a:r></a:p>',
        '<a:p><a:pPr lvl="1"/><a:r><a:t>仅 lvl 也输出列表</a:t></a:r></a:p>',
        '<a:p><a:pPr lvl="0"><a:buChar char="•"/></a:pPr><a:r><a:t>   </a:t></a:r></a:p>',
        [
          '<a:p>',
          '<a:pPr marL="0"/>',
          '<a:r><a:t>行内公式 </a:t></a:r>',
          '<a:r><a:t>保留 $x^2$；</a:t></a:r>',
          '<a:fld id="{11111111-1111-1111-1111-111111111111}" type="datetime1"><a:t>2026-12-22</a:t></a:fld>',
          '<a:br/>',
          '<a:r><a:t>第二行说明</a:t></a:r>',
          '</a:p>'
        ].join(''),
        '<a:p><a:r><a:t>   </a:t></a:r></a:p>'
      ].join('')
    )
  ].join('')
);

const SLIDE_2_TABLE = [
  '<p:graphicFrame>',
  '<p:nvGraphicFramePr><p:cNvPr id="4" name="Table 1"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr>',
  '<p:xfrm><a:off x="0" y="0"/><a:ext cx="6000000" cy="2000000"/></p:xfrm>',
  '<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table">',
  '<a:tbl>',
  '<a:tblPr firstRow="1"/>',
  '<a:tblGrid><a:gridCol w="2000000"/><a:gridCol w="2000000"/><a:gridCol w="2000000"/></a:tblGrid>',
  '<a:tr h="400000">',
  cellXml(runParagraph('名称')),
  cellXml(runParagraph('符号')),
  cellXml(runParagraph('说明')),
  '</a:tr>',
  '<a:tr h="400000">',
  cellXml(runParagraph('矩阵') + runParagraph('方阵')),
  cellXml(runParagraph('a|b')),
  cellXml(runParagraph('$x^2$')),
  '</a:tr>',
  '<a:tr h="400000">',
  cellXml(runParagraph('行列式')),
  cellXml(runParagraph('det')),
  cellXml(runParagraph('仅方阵有')),
  '</a:tr>',
  '</a:tbl>',
  '</a:graphicData></a:graphic>',
  '</p:graphicFrame>'
].join('');

const SLIDE_2_XML = slideXml(titleShapeXml('数据表格') + SLIDE_2_TABLE);

const SLIDE_3_XML = slideXml(
  [
    titleShapeXml('公式与图片', 'title'),
    textShapeXml(
      [
        '<a:p><a:pPr algn="center"/>',
        '<a14:m><m:oMathPara><m:oMathParaPr><m:jc m:val="center"/></m:oMathParaPr>',
        '<m:oMath><m:r><m:t>E = mc^2</m:t></m:r></m:oMath>',
        '</m:oMathPara></a14:m></a:p>',
        '<a:p>',
        '<a:r><a:t>质能方程 </a:t></a:r>',
        '<a14:m><m:oMath><m:r><m:t>E=mc^2</m:t></m:r></m:oMath></a14:m>',
        '<a:r><a:t> 描述了质量与能量的关系</a:t></a:r>',
        '</a:p>',
        '<a:p>',
        '<a:r><a:t>直接 OMML：</a:t></a:r>',
        '<m:oMath><m:r><m:t>a^2+b^2=c^2</m:t></m:r></m:oMath>',
        '</a:p>'
      ].join('')
    ),
    [
      '<p:pic>',
      '<p:nvPicPr><p:cNvPr id="5" name="勾股定理示意图"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr>',
      '<p:blipFill><a:blip r:embed="rId2"/><a:stretch><a:fillRect/></a:stretch></p:blipFill>',
      '<p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="1000000" cy="1000000"/></a:xfrm>',
      '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr>',
      '</p:pic>'
    ].join(''),
    [
      '<p:pic>',
      '<p:nvPicPr><p:cNvPr id="6" name=""/><p:cNvPicPr/><p:nvPr/></p:nvPicPr>',
      '<p:blipFill><a:blip r:embed="rId3"/></p:blipFill>',
      '<p:spPr/>',
      '</p:pic>'
    ].join('')
  ].join('')
);

const SLIDE_3_RELS = [
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
  '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">',
  '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/image1.png"/>',
  '<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/photo-2.jpg"/>',
  '</Relationships>'
].join('');

function presentationXml(slideOrder: readonly number[]): string {
  const slideIds = slideOrder
    .map((_, index) => `<p:sldId id="${256 + index}" r:id="rId${index + 1}"/>`)
    .join('');
  return [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    `<p:presentation ${DRAWING_NS}>`,
    '<p:sldMasterIdLst/>',
    `<p:sldIdLst>${slideIds}</p:sldIdLst>`,
    '<p:sldSz cx="12192000" cy="6858000"/>',
    '<p:notesSz cx="6858000" cy="9144000"/>',
    '</p:presentation>'
  ].join('');
}

function presentationRelsXml(slideOrder: readonly number[]): string {
  const relationships = slideOrder
    .map(
      (slideNumber, index) =>
        `<Relationship Id="rId${index + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide${slideNumber}.xml"/>`
    )
    .join('');
  return [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">',
    relationships,
    '</Relationships>'
  ].join('');
}

interface PptxFixtureOptions {
  readonly presentationOrder?: readonly number[];
  readonly includePresentation?: boolean;
  readonly includePresentationRels?: boolean;
  readonly slideRels?: Readonly<Record<number, string>>;
  readonly media?: ReadonlyArray<{ readonly name: string; readonly data: string | Uint8Array }>;
  readonly extra?: readonly ZipEntryInput[];
}

function buildPptxZip(
  slides: ReadonlyArray<{ readonly number: number; readonly xml: string }>,
  options: PptxFixtureOptions = {}
): Uint8Array {
  const order = options.presentationOrder ?? [1, 2, 3];
  const entries: ZipEntryInput[] = [
    {
      name: '[Content_Types].xml',
      data: '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>',
      method: 'store'
    },
    {
      name: '_rels/.rels',
      data: '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/></Relationships>'
    }
  ];
  if (options.includePresentation !== false) {
    entries.push({ name: 'ppt/presentation.xml', data: presentationXml(order) });
    if (options.includePresentationRels !== false) {
      entries.push({
        name: 'ppt/_rels/presentation.xml.rels',
        data: presentationRelsXml(order)
      });
    }
  }
  for (const slide of slides) {
    entries.push({ name: `ppt/slides/slide${slide.number}.xml`, data: slide.xml });
    const rels = options.slideRels?.[slide.number];
    if (rels) {
      entries.push({ name: `ppt/slides/_rels/slide${slide.number}.xml.rels`, data: rels });
    }
  }
  for (const media of options.media ?? []) {
    entries.push({ name: `ppt/media/${media.name}`, data: media.data, method: 'store' });
  }
  for (const entry of options.extra ?? []) entries.push(entry);
  return buildZip(entries);
}

function buildMainDeck(slideOrder: readonly number[] = [1, 2, 3]): Uint8Array {
  return buildPptxZip(
    [
      { number: 1, xml: SLIDE_1_XML },
      { number: 2, xml: SLIDE_2_XML },
      { number: 3, xml: SLIDE_3_XML }
    ],
    {
      presentationOrder: slideOrder,
      slideRels: { 3: SLIDE_3_RELS },
      media: [
        { name: 'image1.png', data: new Uint8Array([0x89, 0x50, 0x4e, 0x47]) },
        { name: 'photo-2.jpg', data: new Uint8Array([0xff, 0xd8, 0xff]) }
      ]
    }
  );
}

const EXPECTED_MAIN_DECK = [
  '# 线性代数课件',
  '',
  '## 第 1 页幻灯片',
  '',
  '### 线性代数基础',
  '',
  '- 矩阵与行列式',
  '  - 二阶行列式',
  '  - 仅 lvl 也输出列表',
  '',
  '行内公式 保留 $x^2$；2026-12-22',
  '第二行说明',
  '',
  '## 第 2 页幻灯片',
  '',
  '### 数据表格',
  '',
  '| 名称 | 符号 | 说明 |',
  '| --- | --- | --- |',
  '| 矩阵 方阵 | a\\|b | $x^2$ |',
  '| 行列式 | det | 仅方阵有 |',
  '',
  '## 第 3 页幻灯片',
  '',
  '### 公式与图片',
  '',
  '$$E = mc^2$$',
  '',
  '质能方程 $E=mc^2$ 描述了质量与能量的关系',
  '',
  '直接 OMML：$a^2+b^2=c^2$',
  '',
  '> 图片位置：第 3 页幻灯片 · 第 1 张（勾股定理示意图）',
  '',
  '> 图片位置：第 3 页幻灯片 · 第 2 张（photo-2.jpg）',
  ''
].join('\n');

describe('digestPptx 本地 PPTX 解析器', () => {
  it('按幻灯片顺序输出标题、多级列表、表格、公式与图片定位', () => {
    const markdown = digestPptx(buildMainDeck(), { title: '线性代数课件' });
    expect(markdown.startsWith('# 线性代数课件')).toBe(true);
    expect(markdown.endsWith('\n')).toBe(true);
    expect(markdown).not.toContain('\r');
    expect(markdown).toBe(EXPECTED_MAIN_DECK);
  });

  it('按 presentation.xml + rels 的 r:id 顺序排列幻灯片而非文件编号', () => {
    const markdown = digestPptx(buildMainDeck([2, 1, 3]), { title: '乱序课件' });
    const page1 = markdown.slice(markdown.indexOf('## 第 1 页幻灯片'), markdown.indexOf('## 第 2 页幻灯片'));
    const page2 = markdown.slice(markdown.indexOf('## 第 2 页幻灯片'), markdown.indexOf('## 第 3 页幻灯片'));
    expect(page1).toContain('### 数据表格');
    expect(page1).toContain('| 名称 | 符号 | 说明 |');
    expect(page1).not.toContain('线性代数基础');
    expect(page2).toContain('### 线性代数基础');
    expect(page2).toContain('- 矩阵与行列式');
    expect(page2).not.toContain('数据表格');
  });

  it('缺少 rels 的映射时按 ppt/slides/slideN.xml 数字顺序回退', () => {
    const deck = buildPptxZip(
      [
        {
          number: 10,
          xml: slideXml(titleShapeXml('第十页标题') + textShapeXml(runParagraph('第十页内容')))
        },
        {
          number: 2,
          xml: slideXml(titleShapeXml('第二页标题') + textShapeXml(runParagraph('第二页内容')))
        }
      ],
      { presentationOrder: [2, 10], includePresentationRels: false }
    );
    const markdown = digestPptx(deck, { title: '顺序回退' });
    expect(markdown).toBe(
      [
        '# 顺序回退',
        '',
        '## 第 1 页幻灯片',
        '',
        '### 第二页标题',
        '',
        '第二页内容',
        '',
        '## 第 2 页幻灯片',
        '',
        '### 第十页标题',
        '',
        '第十页内容',
        ''
      ].join('\n')
    );
  });

  it('解析 XML 实体、CDATA、注释并保留普通文本中的 $...$', () => {
    const deck = buildPptxZip(
      [
        {
          number: 1,
          xml: slideXml(
            titleShapeXml('A &amp; B &lt;C&gt; &quot;D&quot; &apos;E&apos; &#x4e2d;&#25991;') +
              textShapeXml(
                [
                  '<a:p>',
                  '<a:r><a:t><![CDATA[原始 <文本> & 符号]]></a:t></a:r>',
                  '<!-- 注释不应进入产物 -->',
                  '<a:r><a:t> 正常</a:t></a:r>',
                  '</a:p>',
                  '<a:p><a:r><a:t>价格 $5 与公式 $x^2$ 原样保留</a:t></a:r></a:p>'
                ].join('')
              )
          )
        }
      ],
      { presentationOrder: [1] }
    );
    const markdown = digestPptx(deck, { title: '实体与 CDATA' });
    expect(markdown).toContain('### A & B <C> "D" \'E\' 中文');
    expect(markdown).toContain('原始 <文本> & 符号 正常');
    expect(markdown).not.toContain('注释不应进入产物');
    expect(markdown).toContain('价格 $5 与公式 $x^2$ 原样保留');
  });

  it('损坏或非法的 ZIP 统一抛出可读错误', () => {
    const message = '不是有效的 PPTX 文件（ZIP 结构损坏）';
    expect(() => digestPptx(utf8('this is not a zip file'), { title: '损坏' })).toThrow(message);

    const deck = buildMainDeck();
    const truncated = deck.slice(0, Math.floor(deck.length / 2));
    expect(() => digestPptx(truncated, { title: '截断' })).toThrow(message);

    const traversal = buildZip([
      { name: 'ppt/presentation.xml', data: presentationXml([1]) },
      { name: 'ppt/slides/slide1.xml', data: SLIDE_1_XML },
      { name: '../escape.txt', data: 'evil' }
    ]);
    expect(() => digestPptx(traversal, { title: '路径穿越' })).toThrow(message);

    const bomb = buildPptxZip([{ number: 1, xml: SLIDE_1_XML }], {
      presentationOrder: [1],
      extra: [
        {
          name: 'ppt/media/huge.bin',
          data: new Uint8Array([1, 2, 3, 4]),
          method: 'store',
          declaredUncompressedSize: 100 * 1024 * 1024
        }
      ]
    });
    expect(() => digestPptx(bomb, { title: '压缩炸弹' })).toThrow(message);
  });

  it('缺少 ppt/presentation.xml 时抛出结构不完整错误', () => {
    const deck = buildPptxZip([{ number: 1, xml: SLIDE_1_XML }], {
      includePresentation: false
    });
    expect(() => digestPptx(deck, { title: '缺目录' })).toThrow(
      'PPTX 文件结构不完整（缺少 ppt/presentation.xml）'
    );
  });

  it('取消信号在入口和幻灯片之间都会中止消化', () => {
    const controller = new AbortController();
    controller.abort(new Error('测试取消'));
    expect(() => digestPptx(buildMainDeck(), { title: '取消', signal: controller.signal })).toThrow(
      /消化已取消/
    );

    let reads = 0;
    const betweenSlides = {
      get aborted(): boolean {
        reads += 1;
        // 前几次检查（入口/ZIP 解析/第 1 页）未取消，进入第 2 页前取消
        return reads >= 4;
      }
    } as unknown as AbortSignal;
    expect(() => digestPptx(buildMainDeck(), { title: '页间取消', signal: betweenSlides })).toThrow(
      /消化已取消/
    );
    expect(reads).toBeGreaterThanOrEqual(4);
  });

  it('幻灯片数量超过上限时拒绝继续解析', () => {
    const slides = Array.from({ length: 1001 }, (_, index) => ({
      number: index + 1,
      xml: slideXml(titleShapeXml(`第 ${index + 1} 页`))
    }));
    const deck = buildPptxZip(slides, { presentationOrder: [] });
    expect(() => digestPptx(deck, { title: '超限' })).toThrow(/幻灯片数量超过上限/);
  });
});
