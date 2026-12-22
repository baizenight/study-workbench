import { describe, expect, it } from 'vitest';
import { digestTextDocument } from '../../src/main/backend/digest/text-digest';

const utf8 = (text: string): Uint8Array => Buffer.from(text, 'utf8');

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
    ).toThrow('消化已取消');
  });
});
