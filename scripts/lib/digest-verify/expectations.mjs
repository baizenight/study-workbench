// 消化产物 Markdown、渲染视图、编辑入口与安全边界断言。
function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function hasExactBlockFormula(markdown, latex) {
  return new RegExp(`\\$\\$\\s*${escapeRegExp(latex)}\\s*\\$\\$`).test(markdown);
}

function normalizeSpaces(text) {
  return String(text ?? '').replace(/\s+/g, ' ').trim();
}

export function validateDigestMarkdown(fixture, markdown) {
  const problems = [];
  const must = (condition, message) => {
    if (!condition) problems.push(message);
  };
  switch (fixture.slug) {
    case 'txt':
      must(/^# /m.test(markdown), '缺少一级标题');
      must(/## 第1章 学习笔记示例/.test(markdown), '缺少“## 第1章 学习笔记示例”标题');
      must(/\| 概念 \| 符号 \| 单位 \| 备注 \|/.test(markdown), '缺少由 tab 表格转换的 GFM 表格');
      must(/\$\$[\s\S]*E = mc\^2[\s\S]*\$\$/.test(markdown), '缺少独立公式块 $$E = mc^2$$');
      must(/^- 复习标题与段落层级/m.test(markdown), '缺少列表项');
      break;
    case 'md':
      must(markdown.startsWith('# 微积分与物理复习笔记'), '缺少一级标题');
      must(/^## 1\. 极限与导数/m.test(markdown) && /^### 1\.1 导数定义/m.test(markdown), '缺少多级标题');
      must(/\| 质能方程 \| \$E = mc\^2\$ \|/.test(markdown), '缺少表格');
      must(/\$\$[\s\S]*E = mc\^2[\s\S]*\$\$/.test(markdown), '缺少块级公式');
      must(markdown.includes('![示意图：学习笔记插图](images/diagram.png)'), '缺少图片 Markdown 位置');
      break;
    case 'pdf':
      must(/> 第 1 页/.test(markdown) && /> 第 2 页/.test(markdown) && /> 第 3 页/.test(markdown), '缺少 PDF 页码定位标记（> 第 N 页）');
      must(/\| /.test(markdown), '缺少表格');
      must(/\$\$[\s\S]*E = mc\^2[\s\S]*\$\$/.test(markdown), '缺少公式块 $$E = mc^2$$');
      must(/图片位置：第 3 页/.test(markdown), '缺少第 3 页图片位置标记');
      must(/Linear Algebra|Concept|Velocity|Kinetic Energy/.test(markdown), '缺少 PDF 正文/表格文本');
      break;
    case 'pptx':
      must(/## 第 1 页幻灯片/.test(markdown) && /## 第 3 页幻灯片/.test(markdown), '缺少幻灯片定位标题（## 第 N 页幻灯片）');
      must(/\| /.test(markdown), '缺少表格');
      must(hasExactBlockFormula(markdown, 'E = mc^2'), '缺少精确公式块 $$E = mc^2$$（要求实际 ^2 上标，不接受 mc2）');
      must(markdown.includes('\\frac{a}{b}'), '缺少结构化分式 \\frac{a}{b}');
      must(!markdown.includes('mc2'), '公式被扁平化为 mc2（缺少 mc^2 结构化上标）');
      must(/图片位置：第 3 页幻灯片/.test(markdown), '缺少第 3 页幻灯片图片位置标记');
      must(markdown.includes('学习笔记示例：本地消化夹具') && markdown.includes('第二级要点'), '缺少标题/多级列表文本');
      must(markdown.includes('质能方程'), '缺少表格文本');
      break;
    case 'malicious':
      must(markdown.includes('安全测试：恶意 HTML 与脚本'), '缺少标题');
      must(markdown.includes('**正常内容**') && markdown.includes('$E = mc^2$'), '缺少正常 Markdown 内容');
      break;
    default:
      break;
  }
  return problems;
}

export function buildRenderExpectations(fixture, entry) {
  switch (fixture.slug) {
    case 'txt':
      return {
        headings: ['第1章 学习笔记示例', '第2节 常用公式'],
        headingsAny: [],
        tableTokensAny: ['概念', '加速度'],
        requireFormula: true,
        imageTokensAny: [],
        textTokens: ['复习标题与段落层级']
      };
    case 'md':
      return {
        headings: ['微积分与物理复习笔记', '1. 极限与导数', '1.1 导数定义'],
        headingsAny: [],
        tableTokensAny: ['质能方程', '质量与能量等价'],
        requireFormula: true,
        imageTokensAny: ['示意图', 'diagram.png', '图 1'],
        textTokens: []
      };
    case 'pdf':
      return {
        headings: [],
        headingsAny: [entry.title, 'Linear Algebra', '第 1 页'],
        requireAnyHeading: true,
        pageTokenPatterns: [/第\s*1\s*页/, /第\s*2\s*页/, /第\s*3\s*页/],
        tableTokensAny: ['Concept', 'Velocity', 'Kinetic Energy', 'Acceleration'],
        requireFormula: true,
        imageTokensAny: ['图片位置', '图 1', 'Figure 1', 'Page 3'],
        textTokens: []
      };
    case 'pptx':
      return {
        headings: [],
        headingsAny: ['第 1 页幻灯片', '第 3 页幻灯片', '学习笔记示例'],
        requireAnyHeading: true,
        tableTokensAny: ['质能方程', 'E = mc^2', '常用公式对照表'],
        requireFormula: true,
        exactFormulas: ['E = mc^2', '\\frac{a}{b}'],
        forbiddenText: ['mc2'],
        imageTokensAny: ['图片位置', '第 3 页幻灯片'],
        textTokens: ['学习笔记示例：本地消化夹具', '第二级要点']
      };
    case 'malicious':
      return {
        headings: ['安全测试：恶意 HTML 与脚本'],
        headingsAny: [],
        tableTokensAny: ['安全', '内容'],
        requireFormula: true,
        imageTokensAny: [],
        textTokens: ['正常内容']
      };
    default:
      return {
        headings: [],
        headingsAny: [],
        tableTokensAny: [],
        requireFormula: false,
        exactFormulas: [],
        forbiddenText: [],
        imageTokensAny: [],
        textTokens: []
      };
  }
}

export function assertRenderedView(snapshot, expectations) {
  const problems = [];
  const visibleText = String(snapshot.text ?? '');
  const normalizedText = visibleText.replace(/\s+/g, '');
  const headingTexts = (snapshot.headings ?? []).map((heading) => heading.text);
  for (const expected of expectations.headings ?? []) {
    if (!headingTexts.some((text) => text.includes(expected))) {
      problems.push(`缺少标题元素“${expected}”（实际标题：${headingTexts.slice(0, 8).join(' | ') || '无'}）`);
    }
  }
  if ((expectations.headingsAny ?? []).length > 0) {
    const matched = expectations.headingsAny.some((expected) =>
      headingTexts.some((text) => text.includes(expected))
    );
    if (!matched) {
      problems.push(
        `缺少预期标题之一（${expectations.headingsAny.join(' / ')}）；实际标题：${headingTexts.slice(0, 8).join(' | ') || '无'}`
      );
    }
  }
  if (expectations.requireAnyHeading && headingTexts.length === 0) problems.push('渲染视图缺少任何标题元素');
  if ((expectations.tableTokensAny ?? []).length > 0) {
    if (snapshot.tables.length === 0) {
      problems.push('渲染视图缺少 <table> 表格元素');
    } else {
      const tableText = snapshot.tables.map((table) => table.cells.join(' ')).join(' ');
      if (!expectations.tableTokensAny.some((token) => tableText.includes(token))) {
        problems.push(
          `表格内容缺少预期文本之一（${expectations.tableTokensAny.join(' / ')}）；实际表格文本：${tableText.slice(0, 160)}`
        );
      }
    }
  }
  for (const token of expectations.textTokens ?? []) {
    if (!visibleText.includes(token)) problems.push(`可见文本缺少“${token}”`);
  }
  for (const pattern of expectations.pageTokenPatterns ?? []) {
    if (!pattern.test(visibleText)) problems.push(`可见文本缺少定位标记 ${String(pattern)}`);
  }

  const exactFormulas = expectations.exactFormulas ?? [];
  if (expectations.requireFormula || exactFormulas.length > 0) {
    if (exactFormulas.length > 0) {
      // ticket 03b 起公式由真实 KaTeX 排版：role="math" 的 textContent 是排版后的字形，
      // 原始 LaTeX 保存在 aria-label（供读屏/降级用）。两处任一提及精确公式即视为通过。
      const mathTexts = (snapshot.mathEls ?? []).map((el) =>
        normalizeSpaces([el.text, el.label].filter(Boolean).join(' '))
      );
      const normalizedVisible = normalizeSpaces(visibleText);
      for (const formula of exactFormulas) {
        const expected = normalizeSpaces(formula);
        const inMath = mathTexts.some((text) => text.includes(expected));
        const inVisible = normalizedVisible.includes(expected);
        if (!inMath && !inVisible) {
          problems.push(
            `公式未按精确 LaTeX 文本“${formula}”渲染（实际公式元素：${mathTexts.slice(0, 8).join(' | ') || '无'}）`
          );
        }
      }
    } else {
      const formulaVisible = /E=mc\^?\{?2\}?/i.test(normalizedText);
      if (!formulaVisible) problems.push('可见文本中找不到公式 E = mc^2');
    }
    const hasRawDelimiter = /\$\$|\$[^$\n]{1,80}\$/.test(visibleText);
    if ((snapshot.mathEls ?? []).length === 0 && hasRawDelimiter) {
      problems.push('公式仍以原始 $ 定界符显示，未渲染为公式元素');
    }
  }
  for (const token of expectations.forbiddenText ?? []) {
    if (visibleText.includes(token)) problems.push(`渲染视图出现扁平化文本“${token}”`);
  }

  if ((expectations.imageTokensAny ?? []).length > 0) {
    const hasImageElement = (snapshot.images ?? []).length > 0 || (snapshot.figures ?? []).length > 0;
    const hasImageMarker = expectations.imageTokensAny.some(
      (token) =>
        visibleText.includes(token) ||
        (snapshot.images ?? []).some((image) => image.alt.includes(token) || image.src.includes(token)) ||
        (snapshot.figures ?? []).some((figure) => figure.text.includes(token))
    );
    if (!hasImageElement && !hasImageMarker) {
      problems.push(`渲染视图找不到图片位置元素或标记（期望之一：${expectations.imageTokensAny.join(' / ')}）`);
    }
  }
  return problems;
}

export function collectEditProblems(snapshot) {
  const problems = [];
  if ((snapshot.editable ?? []).length > 0) {
    problems.push(`详情区出现可编辑控件：${snapshot.editable.map((item) => item.tag).join('、')}`);
  }
  if ((snapshot.contentEditableNodes ?? []).length > 0) {
    problems.push(`详情区出现 contenteditable 节点：${snapshot.contentEditableNodes.map((item) => item.tag).join('、')}`);
  }
  const editButtons = (snapshot.buttons ?? []).filter(
    (button) => /(编辑|保存|修改)/.test(button.text) && !/重新消化/.test(button.text)
  );
  if (editButtons.length > 0) {
    problems.push(`详情区出现编辑/保存类按钮：${editButtons.map((button) => button.text).join(' / ')}`);
  }
  return problems;
}

export function collectSecurityProblems(snapshot, xssMarkers) {
  const problems = [];
  if ((snapshot.scriptNodes ?? []).length > 0) problems.push(`渲染容器内出现 ${snapshot.scriptNodes.length} 个 <script> 节点`);
  if ((snapshot.riskyAttrs ?? []).length > 0) {
    problems.push(
      `渲染容器内出现可执行事件属性或危险 URL：${snapshot.riskyAttrs
        .slice(0, 4)
        .map((attr) => `${attr.tag}[${attr.name}=${attr.value}]`)
        .join('；')}`
    );
  }
  if ((snapshot.forbiddenElements ?? []).length > 0) {
    problems.push(`渲染容器内出现 iframe/object/embed：${snapshot.forbiddenElements.map((item) => item.tag).join('、')}`);
  }
  if (Array.isArray(xssMarkers) && xssMarkers.length > 0) problems.push(`恶意载荷执行标记：${xssMarkers.join('、')}`);
  else if (xssMarkers !== null && xssMarkers !== undefined && xssMarkers !== false) {
    problems.push(`恶意载荷执行标记：${String(xssMarkers)}`);
  }
  return problems;
}
