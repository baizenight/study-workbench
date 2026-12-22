// PPTX 包内非幻灯片部件：Content_Types、关系、presentation、layout、master、theme。
import { XML_DECL } from './xml-tools.mjs';

export const NS = Object.freeze({
  a: 'http://schemas.openxmlformats.org/drawingml/2006/main',
  p: 'http://schemas.openxmlformats.org/presentationml/2006/main',
  r: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships',
  m: 'http://schemas.openxmlformats.org/officeDocument/2006/math',
  rel: 'http://schemas.openxmlformats.org/package/2006/relationships'
});

export const REL_TYPE = Object.freeze({
  officeDocument: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument',
  slideMaster: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster',
  slideLayout: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout',
  slide: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide',
  theme: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme',
  image: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/image'
});

export function groupShapeProps(id) {
  return `      <p:nvGrpSpPr>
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
}

export const CONTENT_TYPES_XML = `${XML_DECL}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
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

export const ROOT_RELS_XML = `${XML_DECL}<Relationships xmlns="${NS.rel}">
  <Relationship Id="rId1" Type="${REL_TYPE.officeDocument}" Target="ppt/presentation.xml"/>
</Relationships>
`;

export const PRESENTATION_XML = `${XML_DECL}<p:presentation xmlns:a="${NS.a}" xmlns:r="${NS.r}" xmlns:p="${NS.p}">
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

export const PRESENTATION_RELS_XML = `${XML_DECL}<Relationships xmlns="${NS.rel}">
  <Relationship Id="rId1" Type="${REL_TYPE.slideMaster}" Target="slideMasters/slideMaster1.xml"/>
  <Relationship Id="rId2" Type="${REL_TYPE.slide}" Target="slides/slide1.xml"/>
  <Relationship Id="rId3" Type="${REL_TYPE.slide}" Target="slides/slide2.xml"/>
  <Relationship Id="rId4" Type="${REL_TYPE.slide}" Target="slides/slide3.xml"/>
</Relationships>
`;

export function buildSlideRelsXml(extra = '') {
  return `${XML_DECL}<Relationships xmlns="${NS.rel}">
  <Relationship Id="rId1" Type="${REL_TYPE.slideLayout}" Target="../slideLayouts/slideLayout1.xml"/>
${extra}</Relationships>
`;
}

export const SLIDE1_RELS_XML = buildSlideRelsXml();
export const SLIDE2_RELS_XML = buildSlideRelsXml();

export const SLIDE3_RELS_XML = buildSlideRelsXml(
  `  <Relationship Id="rId2" Type="${REL_TYPE.image}" Target="../media/image1.png"/>\n`
);

export const SLIDE_LAYOUT1_XML = `${XML_DECL}<p:sldLayout xmlns:a="${NS.a}" xmlns:r="${NS.r}" xmlns:p="${NS.p}" type="blank" preserve="1">
  <p:cSld name="Blank">
    <p:spTree>
${groupShapeProps(1)}
    </p:spTree>
  </p:cSld>
  <p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr>
</p:sldLayout>
`;

export const SLIDE_LAYOUT1_RELS_XML = `${XML_DECL}<Relationships xmlns="${NS.rel}">
  <Relationship Id="rId1" Type="${REL_TYPE.slideMaster}" Target="../slideMasters/slideMaster1.xml"/>
</Relationships>
`;

export const SLIDE_MASTER1_XML = `${XML_DECL}<p:sldMaster xmlns:a="${NS.a}" xmlns:r="${NS.r}" xmlns:p="${NS.p}">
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

export const SLIDE_MASTER1_RELS_XML = `${XML_DECL}<Relationships xmlns="${NS.rel}">
  <Relationship Id="rId1" Type="${REL_TYPE.slideLayout}" Target="../slideLayouts/slideLayout1.xml"/>
  <Relationship Id="rId2" Type="${REL_TYPE.theme}" Target="../theme/theme1.xml"/>
</Relationships>
`;

function color(name, value) {
  return `        <a:${name}><a:srgbClr val="${value}"/></a:${name}>`;
}

export const THEME1_XML = `${XML_DECL}<a:theme xmlns:a="${NS.a}" name="Study Workbench Fixture">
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
