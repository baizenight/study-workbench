import { describe, expect, it } from 'vitest';
import { DigestResourceLimitError } from '../../src/main/backend/digest/errors';
import { digestPptx } from '../../src/main/backend/digest/pptx-digest';
import {
  buildPptxZip,
  slideXml,
  titleShapeXml,
  type ZipEntryInput
} from './pptx-digest-fixtures';

const SIMPLE_SLIDE = slideXml(titleShapeXml('简单页'));

const MEDIA_SLIDE = slideXml(
  [
    titleShapeXml('媒体页'),
    [
      '<p:pic>',
      '<p:nvPicPr><p:cNvPr id="5" name=""/><p:cNvPicPr/><p:nvPr/></p:nvPicPr>',
      '<p:blipFill><a:blip r:embed="rId2"/></p:blipFill>',
      '<p:spPr/>',
      '</p:pic>'
    ].join('')
  ].join('')
);

const MEDIA_RELS = [
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
  '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">',
  '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/video1.mp4"/>',
  '</Relationships>'
].join('');

function buildSingleSlideDeck(
  slide: string,
  extra: readonly ZipEntryInput[] = [],
  slideRels?: string
): Uint8Array {
  return buildPptxZip([{ number: 1, xml: slide }], {
    presentationOrder: [1],
    ...(slideRels ? { slideRels: { 1: slideRels } } : {}),
    extra
  });
}

describe('digestPptx XML 校验与损坏拒绝', () => {
  it('损坏的 presentation.xml 抛出包含部件名的可读错误', () => {
    const deck = buildPptxZip([{ number: 1, xml: SIMPLE_SLIDE }], {
      presentationOrder: [1],
      presentationXml: '<?xml version="1.0"?><p:presentation xmlns:p="urn:p"><p:sldIdLst></p:sldIdLst>'
    });
    expect(() => digestPptx(deck, { title: '损坏目录' })).toThrow(
      /PPTX 文件损坏：ppt\/presentation\.xml XML 格式无效/
    );
  });

  it('损坏的 slide1.xml 或 slide rels 不会静默成功', () => {
    const badSlide = '<p:sld xmlns:p="urn:p"><p:cSld><p:spTree></p:cSld></p:sld>';
    expect(() => digestPptx(buildSingleSlideDeck(badSlide), { title: '损坏幻灯片' })).toThrow(
      /PPTX 文件损坏：ppt\/slides\/slide1\.xml XML 格式无效/
    );

    const badRels = '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId2" Target="../media/a.png"></Relationships>';
    expect(() =>
      digestPptx(buildSingleSlideDeck(SIMPLE_SLIDE, [], badRels), { title: '损坏关系' })
    ).toThrow(/PPTX 文件损坏：ppt\/slides\/_rels\/slide1\.xml\.rels XML 格式无效/);
  });

  it('损坏的 presentation.xml.rels 抛出包含部件名的可读错误', () => {
    const deck = buildPptxZip([{ number: 1, xml: SIMPLE_SLIDE }], {
      presentationOrder: [1],
      presentationRels:
        '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Target="slides/slide1.xml"></Relationships>'
    });
    expect(() => digestPptx(deck, { title: '损坏关系表' })).toThrow(
      /PPTX 文件损坏：ppt\/_rels\/presentation\.xml\.rels XML 格式无效/
    );
  });

  it('拒绝 DOCTYPE / ENTITY 声明', () => {
    const withDoctype = [
      '<?xml version="1.0"?>',
      '<!DOCTYPE foo [<!ENTITY x "boom">]>',
      '<p:presentation xmlns:p="urn:p"><p:sldIdLst/></p:presentation>'
    ].join('');
    const deck = buildPptxZip([{ number: 1, xml: SIMPLE_SLIDE }], {
      presentationOrder: [1],
      presentationXml: withDoctype
    });
    expect(() => digestPptx(deck, { title: 'DTD 注入' })).toThrow(
      /PPTX 文件损坏：ppt\/presentation\.xml XML 格式无效/
    );

    const slideDoctype = [
      '<?xml version="1.0"?>',
      '<!DOCTYPE sld [<!ENTITY payload "abc">]>',
      '<p:sld xmlns:p="urn:p"><p:cSld><p:spTree/></p:cSld></p:sld>'
    ].join('');
    expect(() => digestPptx(buildSingleSlideDeck(slideDoctype), { title: 'DTD 幻灯片' })).toThrow(
      /PPTX 文件损坏：ppt\/slides\/slide1\.xml XML 格式无效/
    );
  });

  it('校验根节点名称与单根文档', () => {
    const wrongRoot = buildPptxZip([{ number: 1, xml: SIMPLE_SLIDE }], {
      presentationOrder: [1],
      presentationXml: '<p:notPresentation xmlns:p="urn:p"/>'
    });
    expect(() => digestPptx(wrongRoot, { title: '错误根节点' })).toThrow(
      /PPTX 文件损坏：ppt\/presentation\.xml XML 格式无效（根节点无效）/
    );

    const wrongSlideRoot = '<p:notSld xmlns:p="urn:p"/>';
    expect(() => digestPptx(buildSingleSlideDeck(wrongSlideRoot), { title: '错误页根节点' })).toThrow(
      /PPTX 文件损坏：ppt\/slides\/slide1\.xml XML 格式无效（根节点无效）/
    );

    const multipleRoots = buildPptxZip([{ number: 1, xml: SIMPLE_SLIDE }], {
      presentationOrder: [1],
      presentationXml: '<p:presentation xmlns:p="urn:p"/><p:extra/>'
    });
    expect(() => digestPptx(multipleRoots, { title: '多根' })).toThrow(
      /PPTX 文件损坏：ppt\/presentation\.xml XML 格式无效/
    );
  });
});

describe('digestPptx 按需解压与资源上限', () => {
  it('媒体条目不参与 CRC 校验，仍可通过 rels 目标名输出图片定位', () => {
    const corruptCrcMedia: ZipEntryInput = {
      name: 'ppt/media/video1.mp4',
      data: new Uint8Array([0, 1, 2, 3]),
      method: 'store',
      crcOverride: 0xdeadbeef
    };
    const deck = buildSingleSlideDeck(MEDIA_SLIDE, [corruptCrcMedia], MEDIA_RELS);
    const markdown = digestPptx(deck, { title: '媒体 CRC' });
    expect(markdown).toContain('> 图片位置：第 1 页幻灯片 · 第 1 张（video1.mp4）');
  });

  it('声明较大解压大小的未读取媒体条目不会触发解压或大小误判', () => {
    const declaredLargeMedia: ZipEntryInput = {
      name: 'ppt/media/video1.mp4',
      data: new Uint8Array([9, 8, 7]),
      method: 'store',
      declaredUncompressedSize: 8 * 1024 * 1024,
      crcOverride: 0x0badf00d
    };
    const deck = buildSingleSlideDeck(MEDIA_SLIDE, [declaredLargeMedia], MEDIA_RELS);
    const markdown = digestPptx(deck, { title: '声明大媒体' });
    expect(markdown).toContain('> 图片位置：第 1 页幻灯片 · 第 1 张（video1.mp4）');
  });

  it('大型且压缩数据损坏的媒体条目不会被解压，性能与结果不受影响', () => {
    const corruptCompressed = new Uint8Array(12000).fill(0xff);
    const brokenMedia: ZipEntryInput = {
      name: 'ppt/media/video1.mp4',
      data: new Uint8Array([1, 2, 3]),
      method: 'deflate',
      compressedOverride: corruptCompressed,
      declaredUncompressedSize: 8 * 1024 * 1024,
      crcOverride: 0x12345678
    };
    const deck = buildSingleSlideDeck(MEDIA_SLIDE, [brokenMedia], MEDIA_RELS);
    const startedAt = performance.now();
    const markdown = digestPptx(deck, { title: '跳过媒体' });
    const elapsed = performance.now() - startedAt;
    expect(markdown).toContain('> 图片位置：第 1 页幻灯片 · 第 1 张（video1.mp4）');
    expect(elapsed).toBeLessThan(2000);
  });

  it('拒绝超过单条目与总解压大小上限的压缩炸弹', () => {
    const singleBomb = buildPptxZip([{ number: 1, xml: SIMPLE_SLIDE }], {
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
    expect(() => digestPptx(singleBomb, { title: '单条目炸弹' })).toThrow(
      DigestResourceLimitError
    );
    expect(() => digestPptx(singleBomb, { title: '单条目炸弹' })).toThrow(
      /单条解压后大小超过安全上限/
    );

    const totalBomb = buildPptxZip([], {
      extra: Array.from({ length: 5 }, (_, index) => ({
        name: `ppt/media/chunk${index}.bin`,
        data: 'x',
        method: 'store' as const,
        declaredUncompressedSize: 60 * 1024 * 1024
      }))
    });
    expect(() => digestPptx(totalBomb, { title: '总大小炸弹' })).toThrow(
      DigestResourceLimitError
    );
    expect(() => digestPptx(totalBomb, { title: '总大小炸弹' })).toThrow(
      /总大小超过安全上限/
    );
  });

  it('拒绝超过 ZIP 条目数量上限的归档', () => {
    const entries = Array.from({ length: 4097 }, (_, index) => ({
      name: `ppt/media/item${index}.bin`,
      data: 'x',
      method: 'store' as const
    }));
    const tooManyEntries = buildPptxZip([], { extra: entries });
    expect(() => digestPptx(tooManyEntries, { title: '条目超限' })).toThrow(
      DigestResourceLimitError
    );
    expect(() => digestPptx(tooManyEntries, { title: '条目超限' })).toThrow(
      /条目数量超过安全上限/
    );
  });
});
