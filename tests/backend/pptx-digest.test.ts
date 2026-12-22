import { describe, expect, it } from 'vitest';
import { DigestCancelledError, DigestResourceLimitError, DigestTimeoutError } from '../../src/main/backend/digest/errors';
import { digestPptx } from '../../src/main/backend/digest/pptx-digest';
import {
  EXPECTED_MAIN_DECK,
  buildMainDeck,
  buildPptxZip,
  buildZip,
  presentationXml,
  runParagraph,
  slideXml,
  textShapeXml,
  titleShapeXml,
  utf8
} from './pptx-digest-fixtures';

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
  });

  it('拒绝路径穿越条目', () => {
    const traversal = buildZip([
      { name: 'ppt/presentation.xml', data: presentationXml([1]) },
      { name: 'ppt/slides/slide1.xml', data: slideXml(titleShapeXml('穿越')) },
      { name: '../escape.txt', data: 'evil' }
    ]);
    expect(() => digestPptx(traversal, { title: '路径穿越' })).toThrow(
      '不是有效的 PPTX 文件（ZIP 结构损坏）'
    );
  });

  it('缺少 ppt/presentation.xml 时抛出结构不完整错误', () => {
    const deck = buildPptxZip([{ number: 1, xml: slideXml(titleShapeXml('缺目录')) }], {
      includePresentation: false
    });
    expect(() => digestPptx(deck, { title: '缺目录' })).toThrow(
      'PPTX 文件结构不完整（缺少 ppt/presentation.xml）'
    );
  });

  it('真实 AbortSignal 的取消、超时与自定义原因都会中止消化', () => {
    const cancelled = new AbortController();
    cancelled.abort();
    expect(() =>
      digestPptx(buildMainDeck(), { title: '取消', signal: cancelled.signal })
    ).toThrow(DigestCancelledError);
    expect(() =>
      digestPptx(buildMainDeck(), { title: '取消', signal: cancelled.signal })
    ).toThrow(/消化已取消/);

    const timedOut = new AbortController();
    timedOut.abort(new DigestTimeoutError(500));
    expect(() =>
      digestPptx(buildMainDeck(), { title: '超时', signal: timedOut.signal })
    ).toThrow(DigestTimeoutError);
    expect(() =>
      digestPptx(buildMainDeck(), { title: '超时', signal: timedOut.signal })
    ).toThrow(/消化超时/);

    const customReason = new Error('用户主动停止');
    const custom = new AbortController();
    custom.abort(customReason);
    expect(() =>
      digestPptx(buildMainDeck(), { title: '自定义', signal: custom.signal })
    ).toThrow('用户主动停止');

    const active = new AbortController();
    expect(digestPptx(buildMainDeck(), { title: '正常', signal: active.signal })).toContain(
      '# 正常'
    );
  });

  it('幻灯片数量超过上限时拒绝继续解析', () => {
    const slides = Array.from({ length: 1001 }, (_, index) => ({
      number: index + 1,
      xml: slideXml(titleShapeXml(`第 ${index + 1} 页`))
    }));
    const deck = buildPptxZip(slides, { presentationOrder: [] });
    expect(() => digestPptx(deck, { title: '超限' })).toThrow(DigestResourceLimitError);
    expect(() => digestPptx(deck, { title: '超限' })).toThrow(/幻灯片数量超过上限/);
  });
});
