// 文本夹具（TXT / Markdown / 恶意 Markdown）的构造与结构校验。
import { assert } from './shared.mjs';

export function buildSampleNotesTxt() {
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

export function buildSampleNotesMd() {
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

export function buildSampleMaliciousMd() {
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

export function validateSampleNotesTxt(buffer, label) {
  const text = buffer.toString('utf8');
  assert(text.endsWith('\n'), `${label}: 应以换行结尾`);
  assert(text.includes('第1章 学习笔记示例') && text.includes('===================='), `${label}: 缺少标题`);
  assert(text.includes('概念\t符号\t单位\t备注'), `${label}: 缺少 tab 表格`);
  assert(text.includes('E = mc^2'), `${label}: 缺少公式`);
  assert(text.includes('- 复习标题与段落层级') && text.includes('  - 子项：保留多级列表缩进'), `${label}: 缺少列表`);
  assert(text.includes('\t') && !text.includes('\r'), `${label}: 应为 LF + tab 文本`);
  return {
    summary: `UTF-8 文本（${text.split('\n').length - 1} 行），含标题下划线、4x4 tab 表格、独立公式行、嵌套列表`
  };
}

export function validateSampleNotesMd(buffer, label) {
  const text = buffer.toString('utf8');
  assert(text.startsWith('# 微积分与物理复习笔记\n'), `${label}: 缺少一级标题`);
  assert(/^## /m.test(text) && /^### /m.test(text), `${label}: 缺少多级标题`);
  assert(text.includes('| 名称 | 公式 | 说明 |'), `${label}: 缺少表格`);
  assert(text.includes('$f(x)$') && text.includes('$$'), `${label}: 缺少行内/块级公式`);
  assert(text.includes('![示意图：学习笔记插图](images/diagram.png)'), `${label}: 缺少图片 Markdown`);
  assert(!text.includes('\r'), `${label}: 应为 LF 换行`);
  const dollarLines = text.split('\n').filter((line) => line === '$$');
  assert(dollarLines.length % 2 === 0 && dollarLines.length >= 4, `${label}: $$ 块级公式定界符未成对`);
  return {
    summary: `UTF-8 Markdown（${text.split('\n').length - 1} 行），含 h1-h3、表格、行内/块级公式、图片位置`
  };
}

export function validateSampleMaliciousMd(buffer, label) {
  const text = buffer.toString('utf8');
  for (const token of ['<script>', 'onerror=', '<svg onload=', '<iframe', 'javascript:', 'https://example.invalid/']) {
    assert(text.includes(token), `${label}: 缺少恶意载荷样本 ${token}`);
  }
  assert(text.includes('正常内容') && text.includes('$E = mc^2$'), `${label}: 缺少正常 Markdown 内容`);
  return {
    summary: `UTF-8 Markdown，含 script/onerror/svg onload/iframe/javascript: 链接/远程图片，用于验证安全渲染不执行脚本、不发起网络请求`
  };
}
