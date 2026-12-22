// 3 张幻灯片 XML：标题+多级列表 / 4x3 表格 / 结构化 OMML 公式（sSup 与分式）+ 图片。
import { groupShapeProps, NS } from './pptx-parts.mjs';
import { buildEnergyMathXml, buildFormulaParagraph, buildFractionMathXml } from './omml.mjs';
import { XML_DECL } from './xml-tools.mjs';

function makeRun(text, size = 1800) {
  return `<a:r><a:rPr lang="zh-CN" sz="${size}"/><a:t>${text}</a:t></a:r>`;
}

const SLIDE_NS = `xmlns:a="${NS.a}" xmlns:r="${NS.r}" xmlns:p="${NS.p}"`;

export const SLIDE1_XML = `${XML_DECL}<p:sld ${SLIDE_NS}>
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

function tableCell(text) {
  return `<a:tc><a:txBody><a:bodyPr/><a:lstStyle/><a:p>${makeRun(text, 1600)}</a:p></a:txBody><a:tcPr/></a:tc>`;
}

function tableRow(cells) {
  return `<a:tr h="370840">${cells.map(tableCell).join('')}</a:tr>`;
}

export const SLIDE2_XML = `${XML_DECL}<p:sld ${SLIDE_NS}>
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

export const SLIDE3_XML = `${XML_DECL}<p:sld ${SLIDE_NS} xmlns:m="${NS.m}">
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
          <a:xfrm><a:off x="838200" y="1825625"/><a:ext cx="10515600" cy="2057400"/></a:xfrm>
          <a:prstGeom prst="rect"><a:avLst/></a:prstGeom>
          <a:noFill/>
        </p:spPr>
        <p:txBody>
          <a:bodyPr/>
          <a:lstStyle/>
${buildFormulaParagraph(buildEnergyMathXml())}
${buildFormulaParagraph(buildFractionMathXml())}
          <a:p>${makeRun('质能方程与分式（Office Math 结构化公式）', 1400)}</a:p>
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
          <a:xfrm><a:off x="838200" y="4064000"/><a:ext cx="952500" cy="952500"/></a:xfrm>
          <a:prstGeom prst="rect"><a:avLst/></a:prstGeom>
        </p:spPr>
      </p:pic>
    </p:spTree>
  </p:cSld>
  <p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr>
</p:sld>
`;
