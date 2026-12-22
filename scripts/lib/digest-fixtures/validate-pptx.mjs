// PPTX 结构自检：ZIP 完整解压 + 严格 XML 校验 + 关系/顺序/表格/图片/OMML 结构检查。
import { unzipZip } from './archive.mjs';
import { inspectStructuredOmml } from './omml.mjs';
import { PPTX_ENTRY_NAMES } from './pptx-build.mjs';
import { assert } from './shared.mjs';
import { assertXmlWellFormed } from './xml-tools.mjs';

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

function resolveRelTarget(baseDir, target) {
  const parts = baseDir.split('/').filter(Boolean);
  for (const segment of target.split('/')) {
    if (segment === '' || segment === '.') continue;
    if (segment === '..') parts.pop();
    else parts.push(segment);
  }
  return parts.join('/');
}

function assertSlideOrderAndRels(entries, texts, label) {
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
}

function assertSlidesContent(entries, texts, label) {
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
  const omml = inspectStructuredOmml(slide3, label);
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
  const png = entries.get('ppt/media/image1.png');
  assert(
    png.length >= 33 && png.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])),
    `${label}: ppt/media/image1.png 不是合法 PNG`
  );
  assert(png.readUInt32BE(16) === 1 && png.readUInt32BE(20) === 1, `${label}: image1.png 应为 1x1`);
  assert(png.subarray(12, 16).toString('ascii') === 'IHDR', `${label}: PNG 缺少 IHDR`);
  return omml;
}

export function validatePptx(buffer, label) {
  const entries = unzipZip(buffer, label);
  for (const name of PPTX_ENTRY_NAMES) {
    assert(entries.has(name), `${label}: PPTX 缺少条目 ${name}`);
  }
  const xmlNames = PPTX_ENTRY_NAMES.filter((name) => name.endsWith('.xml') || name.endsWith('.rels'));
  const texts = new Map();
  for (const name of xmlNames) {
    const text = entries.get(name).toString('utf8');
    assertXmlWellFormed(text, `${label}:${name}`);
    texts.set(name, text);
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

  assertSlideOrderAndRels(entries, texts, label);
  const omml = assertSlidesContent(entries, texts, label);

  return {
    summary: `PPTX/ZIP 合法（${entries.size} 个条目，fflate 解压与 XMLValidator 全部通过），3 页幻灯片顺序由 presentation.xml+rels 解析，第 1 页标题+多级列表、第 2 页 4x3 表格、第 3 页 ${omml.summary} + p:pic→image1.png(1x1) OK`,
    omml
  };
}
