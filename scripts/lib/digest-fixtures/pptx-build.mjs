// 组装确定性 PPTX ZIP：固定条目顺序、固定时间、deflate level 9。
import { buildPng1x1, buildZip } from './archive.mjs';
import {
  CONTENT_TYPES_XML,
  PRESENTATION_RELS_XML,
  PRESENTATION_XML,
  ROOT_RELS_XML,
  SLIDE1_RELS_XML,
  SLIDE2_RELS_XML,
  SLIDE3_RELS_XML,
  SLIDE_LAYOUT1_RELS_XML,
  SLIDE_LAYOUT1_XML,
  SLIDE_MASTER1_RELS_XML,
  SLIDE_MASTER1_XML,
  THEME1_XML
} from './pptx-parts.mjs';
import { SLIDE1_XML, SLIDE2_XML, SLIDE3_XML } from './pptx-slides.mjs';

export const PPTX_ENTRY_NAMES = Object.freeze([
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
]);

export function buildPptx() {
  return buildZip([
    { name: '[Content_Types].xml', data: CONTENT_TYPES_XML },
    { name: '_rels/.rels', data: ROOT_RELS_XML },
    { name: 'ppt/presentation.xml', data: PRESENTATION_XML },
    { name: 'ppt/_rels/presentation.xml.rels', data: PRESENTATION_RELS_XML },
    { name: 'ppt/slides/slide1.xml', data: SLIDE1_XML },
    { name: 'ppt/slides/slide2.xml', data: SLIDE2_XML },
    { name: 'ppt/slides/slide3.xml', data: SLIDE3_XML },
    { name: 'ppt/slides/_rels/slide1.xml.rels', data: SLIDE1_RELS_XML },
    { name: 'ppt/slides/_rels/slide2.xml.rels', data: SLIDE2_RELS_XML },
    { name: 'ppt/slides/_rels/slide3.xml.rels', data: SLIDE3_RELS_XML },
    { name: 'ppt/slideLayouts/slideLayout1.xml', data: SLIDE_LAYOUT1_XML },
    { name: 'ppt/slideLayouts/_rels/slideLayout1.xml.rels', data: SLIDE_LAYOUT1_RELS_XML },
    { name: 'ppt/slideMasters/slideMaster1.xml', data: SLIDE_MASTER1_XML },
    { name: 'ppt/slideMasters/_rels/slideMaster1.xml.rels', data: SLIDE_MASTER1_RELS_XML },
    { name: 'ppt/theme/theme1.xml', data: THEME1_XML },
    { name: 'ppt/media/image1.png', data: buildPng1x1(79, 70, 229) }
  ]);
}
