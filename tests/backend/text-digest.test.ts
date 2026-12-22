import { describe, expect, it } from 'vitest';
import { DigestCancelledError, DigestTimeoutError } from '../../src/main/backend/digest/errors';
import { digestTextDocument } from '../../src/main/backend/digest/text-digest';

const utf8 = (text: string): Uint8Array => Buffer.from(text, 'utf8');

function utf16Le(text: string): Uint8Array {
  return new Uint8Array(
    Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, 'utf16le')])
  );
}

function utf16Be(text: string): Uint8Array {
  const littleEndian = Buffer.from(text, 'utf16le');
  const body = Buffer.alloc(littleEndian.length);
  for (let index = 0; index < littleEndian.length; index += 2) {
    body[index] = littleEndian[index + 1]!;
    body[index + 1] = littleEndian[index]!;
  }
  return new Uint8Array(Buffer.concat([Buffer.from([0xfe, 0xff]), body]));
}

describe('digestTextDocument - Markdown', () => {
  it('保留标题层级、表格、公式与图片位置，并归一化换行与尾部空白', () => {
    const input = utf8(
      '\uFEFF## 二次函数\r\n' +
        '\r\n' +
        '表格：\r\n' +
        '\r\n' +
        '| 名称 | 值 |\r\n' +
        '| --- | --- |\r\n' +
        '| a | 1 |\r\n' +
        '\r\n' +
        '公式 $y = ax^2 + bx + c$ 与：\r\n' +
        '\r\n' +
        '$$\r\n' +
        'y = ax^2\r\n' +
        '$$\r\n' +
        '\r\n' +
        '![图像](images/parabola.png)\r\n' +
        '\r\n' +
        '* 条目一   \r\n'
    );

    const result = digestTextDocument(input, { title: '不应添加的标题', type: 'md' });

    expect(result).toBe(
      '## 二次函数\n' +
        '\n' +
        '表格：\n' +
        '\n' +
        '| 名称 | 值 |\n' +
        '| --- | --- |\n' +
        '| a | 1 |\n' +
        '\n' +
        '公式 $y = ax^2 + bx + c$ 与：\n' +
        '\n' +
        '$$\n' +
        'y = ax^2\n' +
        '$$\n' +
        '\n' +
        '![图像](images/parabola.png)\n' +
        '\n' +
        '* 条目一\n'
    );
    expect(result).not.toContain('\r');
    expect(result.startsWith('\uFEFF')).toBe(false);
    expect(result).not.toContain('# 不应添加的标题');
  });

  it('首个非空行不是 ATX 标题时前置标题并补齐单个换行', () => {
    const input = utf8('\n\n第一段。\n第二段。\n\n');

    const result = digestTextDocument(input, { title: '物理笔记', type: 'md' });

    expect(result).toBe('# 物理笔记\n\n第一段。\n第二段。\n');
  });

  it('首个非空行已是 ATX 标题时原样保留原标题层级', () => {
    const input = utf8('# 原题\n\n内容');

    const result = digestTextDocument(input, { title: '导入标题', type: 'md' });

    expect(result).toBe('# 原题\n\n内容\n');
  });

  it('保留两个及以上行尾空格作为硬换行，并清理其余行尾空白', () => {
    const input = utf8(
      '# 硬换行\r\n' +
        '\r\n' +
        '第一行  \r\n' +
        '第二行   \r\n' +
        '第三行 \r\n' +
        '第四行\n' +
        '\r\n' +
        '第一段  \n' +
        '\n' +
        '第二段\n'
    );

    const result = digestTextDocument(input, { title: '不应添加', type: 'md' });

    expect(result).toBe(
      '# 硬换行\n' +
        '\n' +
        '第一行  \n' +
        '第二行  \n' +
        '第三行\n' +
        '第四行\n' +
        '\n' +
        '第一段\n' +
        '\n' +
        '第二段\n'
    );
    expect(result).not.toContain('\r');
  });

  it('保留反斜杠硬换行以及标题、表格、公式与图片内容', () => {
    const text =
      '# 标题\n\n' +
      '行内 $a + b$ 与块级公式：\n\n' +
      '$$\nE = mc^2\n$$\n\n' +
      '第一行\\\n第二行\n\n' +
      '| 名称 | 值 |\n' +
      '| --- | --- |\n' +
      '| 甲 | 1 |\n\n' +
      '![图](images/a.png)\n';

    expect(digestTextDocument(utf8(text), { title: '忽略', type: 'md' })).toBe(text);
  });

  it('解码 UTF-16BE BOM Markdown（中文标题、表格与硬换行）且不产生 NUL', () => {
    const input = utf16Be(
      '# 大端标题\r\n' +
        '\r\n' +
        '| 名称 | 值 |\r\n' +
        '| --- | --- |\r\n' +
        '| 甲 | 1 |\r\n' +
        '\r\n' +
        '第一行  \r\n' +
        '第二行\r\n'
    );

    const result = digestTextDocument(input, { title: '不应添加', type: 'md' });

    expect(result).toBe(
      '# 大端标题\n' +
        '\n' +
        '| 名称 | 值 |\n' +
        '| --- | --- |\n' +
        '| 甲 | 1 |\n' +
        '\n' +
        '第一行  \n' +
        '第二行\n'
    );
    expect(result).not.toContain('\u0000');
    expect(result).not.toContain('\uFFFD');
  });
});

describe('digestTextDocument - TXT', () => {
  it('识别下划线标题、中文章节、编号标题、已有标题、列表与段落', () => {
    const input = utf8(
      '第一章 概述\n' +
        '===========\n' +
        '\n' +
        '这是第一段的第一行，\n' +
        '这是第一段的第二行。\n' +
        '\n' +
        '概述小节\n' +
        '---------\n' +
        '\n' +
        '- 列表项一\n' +
        '* 列表项二\n' +
        '\n' +
        '第1章 函数与极限\n' +
        '第1节 映射\n' +
        '\n' +
        '1. 函数的概念\n' +
        '1.1 定义域\n' +
        '1.1.1 区间表示\n' +
        '\n' +
        '1. 第一点\n' +
        '2. 第二点\n' +
        '\n' +
        '2. 这是正文句子，不是标题。\n' +
        '\n' +
        '## 已有标题\n' +
        '\n' +
        'The quick brown\n' +
        'fox jumps.\n'
    );

    const result = digestTextDocument(input, { title: '数学笔记', type: 'txt' });

    expect(result).toBe(
      '# 数学笔记\n' +
        '\n' +
        '## 第一章 概述\n' +
        '\n' +
        '这是第一段的第一行，这是第一段的第二行。\n' +
        '\n' +
        '### 概述小节\n' +
        '\n' +
        '- 列表项一\n' +
        '* 列表项二\n' +
        '\n' +
        '## 第1章 函数与极限\n' +
        '\n' +
        '### 第1节 映射\n' +
        '\n' +
        '## 1. 函数的概念\n' +
        '\n' +
        '### 1.1 定义域\n' +
        '\n' +
        '#### 1.1.1 区间表示\n' +
        '\n' +
        '1. 第一点\n' +
        '2. 第二点\n' +
        '\n' +
        '2. 这是正文句子，不是标题。\n' +
        '\n' +
        '## 已有标题\n' +
        '\n' +
        'The quick brown fox jumps.\n'
    );
  });

  it('转换 tab 表格、规范化各类公式并保留非公式中文段落', () => {
    const input = utf8(
      '\uFEFF名称\t公式\t说明\n' +
        '速度\tv=d/t\t路程除以时间\n' +
        '密度\tρ=m/V\t含|竖线\n' +
        '\n' +
        '\\[ a^2 + b^2 = c^2 \\]\n' +
        '\\(x = 1\\)\n' +
        '$$ E = mc^2 $$\n' +
        'v = s / t\n' +
        '面积 = 长 × 宽\n'
    );

    const result = digestTextDocument(input, { title: '公式表', type: 'txt' });

    expect(result).toBe(
      '# 公式表\n' +
        '\n' +
        '| 名称 | 公式 | 说明 |\n' +
        '| --- | --- | --- |\n' +
        '| 速度 | v=d/t | 路程除以时间 |\n' +
        '| 密度 | ρ=m/V | 含\\|竖线 |\n' +
        '\n' +
        '$$\n' +
        'a^2 + b^2 = c^2\n' +
        '$$\n' +
        '\n' +
        '$x = 1$\n' +
        '\n' +
        '$$\n' +
        'E = mc^2\n' +
        '$$\n' +
        '\n' +
        '$$\n' +
        'v = s / t\n' +
        '$$\n' +
        '\n' +
        '面积 = 长 × 宽\n'
    );
    expect(result.startsWith('\uFEFF')).toBe(false);
  });

  it('保留缩进正文段落而不误判为列表', () => {
    const input = utf8('　　第一段第一行，\n　　第一段第二行。\n');

    const result = digestTextDocument(input, { title: '缩进', type: 'txt' });

    expect(result).toBe('# 缩进\n\n第一段第一行，第一段第二行。\n');
  });

  it('保留两级与三级嵌套列表层级并归一化为两空格缩进', () => {
    const input = utf8(
      '- 第一级\n' +
        '    - 第二级\n' +
        '        - 第三级\n' +
        '    - 第二级乙\n' +
        '- 第一级乙\n'
    );

    const result = digestTextDocument(input, { title: '列表', type: 'txt' });

    expect(result).toBe(
      '# 列表\n\n' +
        '- 第一级\n' +
        '  - 第二级\n' +
        '    - 第三级\n' +
        '  - 第二级乙\n' +
        '- 第一级乙\n'
    );
  });

  it('识别制表符与空格混用的列表缩进并归一化层级', () => {
    const input = utf8(
      '- 根项\n' +
        '\t- 制表符子项\n' +
        '\t\t- 制表符孙项\n' +
        '  - 两空格子项\n' +
        '- 根项二\n'
    );

    const result = digestTextDocument(input, { title: '缩进列表', type: 'txt' });

    expect(result).toBe(
      '# 缩进列表\n\n' +
        '- 根项\n' +
        '  - 制表符子项\n' +
        '    - 制表符孙项\n' +
        '  - 两空格子项\n' +
        '- 根项二\n'
    );
  });

  it('保留有序与无序混合嵌套列表的层级与标记', () => {
    const input = utf8(
      '1. 第一步\n' +
        '   - 细则甲\n' +
        '     1. 子步骤\n' +
        '   - 细则乙\n' +
        '2. 第二步\n'
    );

    const result = digestTextDocument(input, { title: '混合列表', type: 'txt' });

    expect(result).toBe(
      '# 混合列表\n\n' +
        '1. 第一步\n' +
        '  - 细则甲\n' +
        '    1. 子步骤\n' +
        '  - 细则乙\n' +
        '2. 第二步\n'
    );
  });

  it('解码 UTF-16LE BOM 中文 TXT（标题、表格与嵌套列表）且不产生 NUL', () => {
    const input = utf16Le(
      '第一章 编码\n' +
        '===========\n' +
        '\n' +
        '名称\t说明\n' +
        '编码\t小端\n' +
        '\n' +
        '- 根项\n' +
        '\t- 子项\n'
    );

    const result = digestTextDocument(input, { title: '编码', type: 'txt' });

    expect(result).toBe(
      '# 编码\n\n' +
        '## 第一章 编码\n' +
        '\n' +
        '| 名称 | 说明 |\n' +
        '| --- | --- |\n' +
        '| 编码 | 小端 |\n' +
        '\n' +
        '- 根项\n' +
        '  - 子项\n'
    );
    expect(result).not.toContain('\u0000');
    expect(result).not.toContain('\uFFFD');
  });

  it('UTF-8 解码失败较多时回退 GB18030 且不崩溃', () => {
    // GB18030/GBK 编码的「中文」
    const gbk = Uint8Array.from([0xd6, 0xd0, 0xce, 0xc4]);

    const result = digestTextDocument(gbk, { title: '旧编码', type: 'txt' });

    expect(result).toBe('# 旧编码\n\n中文\n');
  });
});

describe('digestTextDocument - 异常输入', () => {
  it.each(['md', 'txt'] as const)('空文件与仅空白文件抛出可读错误（%s）', (type) => {
    expect(() => digestTextDocument(utf8(''), { title: '空文件', type })).toThrow(
      '文件内容为空，无法生成消化产物'
    );
    expect(() => digestTextDocument(utf8(' \r\n\t\r\n '), { title: '空文件', type })).toThrow(
      '文件内容为空，无法生成消化产物'
    );
  });

  it.each(['md', 'txt'] as const)('含 NUL 等二进制内容时抛出可读错误（%s）', (type) => {
    const binary = Uint8Array.from([0x41, 0x00, 0x42, 0x43]);

    expect(() => digestTextDocument(binary, { title: '二进制', type })).toThrow(
      '文件不是可读的文本'
    );
  });

  it.each(['md', 'txt'] as const)('signal 已取消时抛出取消错误（%s）', (type) => {
    const controller = new AbortController();
    controller.abort();

    expect(() =>
      digestTextDocument(utf8('正文内容'), { title: '取消', type, signal: controller.signal })
    ).toThrow(DigestCancelledError);
    expect(() =>
      digestTextDocument(utf8('正文内容'), { title: '取消', type, signal: controller.signal })
    ).toThrow('消化已取消');
  });

  it.each(['md', 'txt'] as const)(
    'signal 以 DigestTimeoutError 取消时保留超时原因（%s）',
    (type) => {
      const controller = new AbortController();
      controller.abort(new DigestTimeoutError(25));

      expect(() =>
        digestTextDocument(utf8('正文内容'), { title: '超时', type, signal: controller.signal })
      ).toThrow(DigestTimeoutError);
    }
  );

  it('未取消的真实 AbortSignal 正常完成解析', () => {
    const controller = new AbortController();

    expect(
      digestTextDocument(utf8('# 标题\n\n正文\n'), {
        title: '标题',
        type: 'md',
        signal: controller.signal
      })
    ).toBe('# 标题\n\n正文\n');
  });

  it.each(['md', 'txt'] as const)('仅含 UTF-16 BOM 的空文件仍报空文件错误（%s）', (type) => {
    const bomOnly = Uint8Array.from([0xff, 0xfe]);

    expect(() => digestTextDocument(bomOnly, { title: '空文件', type })).toThrow(
      '文件内容为空，无法生成消化产物'
    );
  });
});
