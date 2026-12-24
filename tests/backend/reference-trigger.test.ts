import { describe, expect, it } from 'vitest';
import type { LibraryEntry } from '../../src/shared/library';
import {
  detectReferenceTrigger,
  type ReferenceTriggerResult
} from '../../src/main/backend/reference-trigger';

const NOW = '2026-12-24T00:00:00.000Z';

function entry(id: string, title: string, fileName: string, type: LibraryEntry['type']): LibraryEntry {
  const extension = `.${fileName.split('.').at(-1) ?? type}`;
  return {
    id,
    title,
    fileName,
    extension,
    type,
    size: 128,
    importedAt: NOW,
    updatedAt: NOW,
    digest: { status: 'done', updatedAt: NOW, summary: title }
  };
}

const entries: LibraryEntry[] = [
  entry('lib-physics', '物理讲义', '物理讲义.pdf', 'pdf'),
  entry('lib-notes', '学习笔记', '学习笔记.md', 'md'),
  entry('lib-exam', '物理试卷', '物理试卷.pdf', 'pdf'),
  entry('lib-class', '课堂笔记', '课堂笔记.md', 'md')
];

function trigger(content: string, references: Parameters<typeof detectReferenceTrigger>[1] = []): ReferenceTriggerResult {
  return detectReferenceTrigger(content, references, entries);
}

const falseResult: ReferenceTriggerResult = {
  triggered: false,
  explicitLibraryRequest: false,
  focused: [],
  allowAllEntries: false
};

describe('触发判定：目标槽、显式请求与结构化引用', () => {
  it.each([
    '不要查资料库里的内容',
    '不要再检索资料',
    '如何检索资料？',
    '搜索资料时应该注意什么',
    '不用查资料库，直接解释动量守恒',
    '无需检索资料库内容',
    '不需要检索资料',
    '禁止检索资料库里的内容',
    '我不想检索资料',
    '别帮我查资料库',
    '检索资料的方法有哪些？',
    '关于检索资料技巧的说明',
    '查一下资料库里的内容时应该注意什么'
  ])('否定指令或普通方法咨询不触发：%s', (content) => {
    expect(trigger(content)).toEqual({
      triggered: false,
      explicitLibraryRequest: false,
      focused: [],
      allowAllEntries: false
    });
  });

  it.each([
    '查一下资料库里关于动量守恒的内容',
    '请帮我查一下资料库里关于极限的内容',
    '麻烦检索资料库中关于导数的内容',
    '我想查一查资料库关于课件的说明',
    '请从资料库里找一下关于导数的内容',
    '帮我在资料库中搜索一下动量守恒'
  ])('真实祈使/请求显式查库触发：%s', (content) => {
    expect(trigger(content)).toMatchObject({
      triggered: true,
      explicitLibraryRequest: true,
      allowAllEntries: true
    });
  });

  it.each([
    '能不能帮我查一下资料库里的内容',
    '可不可以查一下资料库里的物理试卷',
    '我需要查一下资料库里的内容',
    '能查一下资料库吗',
    '帮我找资料库里的内容',
    '找资料库里的内容',
    '从资料库中找出关于动量的内容',
    '打开资料库查一下动量',
    '请用资料库查动量',
    '查一下资料库，然后总结',
    '不要忘了帮我查资料库'
  ])('礼貌/复合/明确查库请求正向触发：%s', (content) => {
    expect(trigger(content)).toMatchObject({
      triggered: true,
      explicitLibraryRequest: true,
      allowAllEntries: true
    });
  });

  it.each([
    ['能不能帮我查一下《物理讲义》第 2 页', [{ entryId: 'lib-physics', locators: ['第 2 页'] }]],
    ['可不可以帮我看看《物理讲义》第 2 页', [{ entryId: 'lib-physics', locators: ['第 2 页'] }]],
    ['能不能告诉我《物理讲义》第 2 页讲什么', [{ entryId: 'lib-physics', locators: ['第 2 页'] }]],
    ['可不可以总结一下《学习笔记》', [{ entryId: 'lib-notes', locators: [] }]]
  ])('礼貌问句中的点名资料正常触发并抽取定位：%s', (content, focused) => {
    expect(trigger(content)).toMatchObject({
      triggered: true,
      explicitLibraryRequest: false,
      allowAllEntries: false,
      focused
    });
  });

  it('无标点对比分句分离否定作用域与后半点名', () => {
    expect(trigger('不要查资料库但请根据《物理讲义》第 2 页解释')).toEqual({
      triggered: true,
      explicitLibraryRequest: false,
      allowAllEntries: false,
      focused: [{ entryId: 'lib-physics', locators: ['第 2 页'] }]
    });
  });

  it.each([
    '不再引用《物理讲义》',
    '别参考物理讲义',
    '物理讲义不讲了',
    '资料库检索功能怎么用',
    '资料库搜索功能怎么用？',
    '资料库检索的办法有哪些',
    '搜索资料功能怎么用',
    '检索资料需要什么工具',
    '搜索资料有啥技巧',
    '查一下资料库里的内容，应该注意什么',
    '写学习笔记有什么技巧',
    '查一下数学资料',
    '查一下资料',
    '帮我查一下相关资料',
    '帮我查资料'
  ])('否定点名、方法咨询、泛化标题/宽泛查资料不误触发：%s', (content) => {
    expect(trigger(content)).toEqual({
      triggered: false,
      explicitLibraryRequest: false,
      focused: [],
      allowAllEntries: false
    });
  });

  it('点名资料标题、《》和 @ 引用触发并抽取紧邻定位', () => {
    expect(trigger('请根据《物理讲义》第 2 页讲讲动量守恒')).toMatchObject({
      triggered: true,
      explicitLibraryRequest: false,
      focused: [{ entryId: 'lib-physics', locators: ['第 2 页'] }]
    });
    expect(trigger('@物理讲义 第 3 页的内容不太明白')).toMatchObject({
      triggered: true,
      focused: [{ entryId: 'lib-physics', locators: ['第 3 页'] }]
    });
    expect(trigger('学习笔记里关于导数的部分请总结一下')).toMatchObject({
      triggered: true,
      focused: [{ entryId: 'lib-notes', locators: [] }]
    });
  });

  it('否定提及不触发，但同一句中独立的显式请求/点名仍触发', () => {
    expect(trigger('不要引用《物理讲义》回答')).toEqual({
      triggered: false,
      explicitLibraryRequest: false,
      focused: [],
      allowAllEntries: false
    });
    expect(trigger('别用物理讲义里的内容')).toEqual({
      triggered: false,
      explicitLibraryRequest: false,
      focused: [],
      allowAllEntries: false
    });
    expect(trigger('不要查资料库，但请根据《物理讲义》第 2 页解释')).toMatchObject({
      triggered: true,
      explicitLibraryRequest: false,
      focused: [{ entryId: 'lib-physics', locators: ['第 2 页'] }]
    });
  });

  it('结构化 @/选择器引用按条目与定位触发', () => {
    expect(trigger('请解释这一段', [{ entryId: 'lib-notes', locator: '第 2 段' }])).toEqual({
      triggered: true,
      explicitLibraryRequest: false,
      focused: [{ entryId: 'lib-notes', locators: ['第 2 段'] }],
      allowAllEntries: false
    });
  });

  it('普通未提及资料的问题不触发', () => {
    expect(trigger('请解释一下动量守恒定律')).toEqual({
      triggered: false,
      explicitLibraryRequest: false,
      focused: [],
      allowAllEntries: false
    });
  });

  it('结构化引用指向不存在的条目时抛出领域错误', () => {
    expect(() => trigger('请解释这一段', [{ entryId: 'missing-entry' }])).toThrowError(
      expect.objectContaining({
        name: 'ReferenceRetrievalError',
        code: 'reference-not-found',
        message: '引用的资料不存在'
      })
    );
  });
});

describe('触发判定：礼貌请求、内容词否定与方法咨询边界', () => {
  it.each([
    '请问查一下资料库里的内容',
    '请问帮我查一下资料库里的内容',
    '请问能帮我查一下资料库里的内容吗',
    '请问能不能帮我查一下资料库里的内容',
    '请问可以查一下资料库里的内容吗',
    '请问可以帮我查一下资料库里的内容吗',
    '请问能不能帮我查一下资料库里的内容吗',
    '能不能查一下资料库里的内容',
    '可不可以查一下资料库里的内容',
    '需不需要查一下资料库里的内容',
    '要不要查一下资料库里的内容'
  ])('礼貌请求前缀组合仍识别为明确查库：%s', (content) => {
    expect(trigger(content)).toMatchObject({
      triggered: true,
      explicitLibraryRequest: true,
      allowAllEntries: true
    });
  });

  it.each([
    '查一下资料库里关于不可逆过程的内容',
    '查一下资料库里关于能量不能凭空产生的内容',
    '查一下资料库里关于禁止超速的内容',
    '查一下资料库里关于拒绝服务攻击的内容',
    '查一下资料库里关于避免惯性误区的内容',
    '不要紧帮我查资料库',
    '我不得不说查一下资料库',
    '不要忘了帮我查一下资料库'
  ])('否定词只作用于支配的请求，不误伤内容词/惯用语：%s', (content) => {
    expect(trigger(content)).toMatchObject({
      triggered: true,
      explicitLibraryRequest: true,
      allowAllEntries: true
    });
  });

  it.each([
    '查一下资料库，要注意引用页码',
    '查一下资料库，应该注意引用页码',
    '查一下资料库里的内容，需要注意给出处',
    '帮我查一下资料库里关于动量的内容，要注意格式',
    '查一下资料库，然后总结',
    '查一下资料库，但是不要编造'
  ])('复合请求与具体输出要求不被后段咨询词吞掉：%s', (content) => {
    expect(trigger(content)).toMatchObject({
      triggered: true,
      explicitLibraryRequest: true,
      allowAllEntries: true
    });
  });

  it.each([
    '使用资料库查一下动量',
    '通过资料库查一下动量',
    '利用资料库查一下动量',
    '借助资料库查一下动量',
    '能不能使用资料库查一下动量',
    '把资料库里的动量找出来',
    '帮我把资料库里的动量找出来',
    '看资料库里关于动量的内容'
  ])('借助/把字句/看等明确查库结构触发：%s', (content) => {
    expect(trigger(content)).toMatchObject({
      triggered: true,
      explicitLibraryRequest: true,
      allowAllEntries: true
    });
  });

  it.each([
    ['请问能查一下《物理讲义》第 2 页吗', [{ entryId: 'lib-physics', locators: ['第 2 页'] }]],
    ['请问可以查一下《学习笔记》吗', [{ entryId: 'lib-notes', locators: [] }]],
    ['能不能查一下《物理讲义》第 2 页', [{ entryId: 'lib-physics', locators: ['第 2 页'] }]],
    ['可不可以查一下《物理讲义》', [{ entryId: 'lib-physics', locators: [] }]],
    ['需不需要查一下《物理讲义》第 2 页', [{ entryId: 'lib-physics', locators: ['第 2 页'] }]],
    ['要不要查一下《物理讲义》', [{ entryId: 'lib-physics', locators: [] }]],
    ['请问查一下《物理讲义》', [{ entryId: 'lib-physics', locators: [] }]],
    ['请问能帮我查一下《物理讲义》第 2 页', [{ entryId: 'lib-physics', locators: ['第 2 页'] }]],
    ['帮我解释《物理讲义》第 2 页的不可逆过程', [{ entryId: 'lib-physics', locators: ['第 2 页'] }]]
  ])('礼貌请求/内容否定词下的点名资料与定位抽取正确：%s', (content, focused) => {
    expect(trigger(content)).toMatchObject({
      triggered: true,
      explicitLibraryRequest: false,
      allowAllEntries: false,
      focused
    });
  });

  it.each([
    '资料库检索怎么用',
    '资料库搜索技巧',
    '资料库检索教程',
    '资料库里查资料的方法',
    '资料库查资料的方法',
    '资料库搜索的正确方法',
    '资料库检索功能怎么用',
    '资料库搜索功能怎么用？',
    '搜索资料功能怎么用',
    '检索资料需要什么工具',
    '搜索资料有啥技巧',
    '《物理讲义》的检索方法有哪些'
  ])('普通方法咨询/泛化教程不触发：%s', (content) => {
    expect(trigger(content)).toEqual({
      triggered: false,
      explicitLibraryRequest: false,
      focused: [],
      allowAllEntries: false
    });
  });

  it.each([
    '学习笔记怎么写',
    '课堂笔记怎么做',
    '物理试卷难不难',
    '《物理讲义》这本书怎么样',
    '随便聊聊物理讲义',
    '物理讲义里说的不对',
    '别根据物理讲义解释',
    '别按物理讲义解释',
    '别依照物理讲义解释',
    '别用物理讲义里的内容',
    '不要查资料库里的《物理讲义》',
    '不要查资料库里关于不可逆的《物理讲义》',
    '不要查找《物理讲义》',
    '别查阅《物理讲义》',
    '不再翻阅《物理讲义》'
  ])('通用标题咨询/评价/讨论及否定的点名不触发：%s', (content) => {
    expect(trigger(content)).toEqual({
      triggered: false,
      explicitLibraryRequest: false,
      focused: [],
      allowAllEntries: false
    });
  });

  it.each([
    '查一下资料',
    '查一下数学资料',
    '帮我查一下相关资料',
    '帮我查资料'
  ])('未指明资料库的泛化查资料不触发整库检索：%s', (content) => {
    expect(trigger(content)).toEqual({
      triggered: false,
      explicitLibraryRequest: false,
      focused: [],
      allowAllEntries: false
    });
  });

  it('点名的 @ 与《》标题引用仍按资料触发而不扩大为整库检索', () => {
    expect(trigger('@物理讲义 第 3 页的内容不太明白')).toMatchObject({
      triggered: true,
      explicitLibraryRequest: false,
      allowAllEntries: false,
      focused: [{ entryId: 'lib-physics', locators: ['第 3 页'] }]
    });
    expect(trigger('《物理讲义》第 2 页的不可逆过程是什么？')).toMatchObject({
      triggered: true,
      explicitLibraryRequest: false,
      allowAllEntries: false,
      focused: [{ entryId: 'lib-physics', locators: ['第 2 页'] }]
    });
  });
});

describe('触发判定：复合祈使与连接词作用域', () => {
  it.each([
    '另外帮我查一下资料库里的内容',
    '顺便帮我查一下资料库里的内容',
    '然后查一下资料库里的内容',
    '帮我总结一下动量，然后查一下资料库里的内容',
    '最后帮我查一下资料库里的内容',
    '接着查一下资料库里的内容',
    '并查一下资料库里的内容',
    '并且查一下资料库里的内容',
    '同时查一下资料库里的内容',
    '任务：查一下资料库里的内容',
    '帮查一下资料库里的内容',
    '请一定帮我查一下资料库',
    '我想让你查一下资料库',
    '能不能用一下资料库查动量',
    '拜托帮我查一下资料库',
    '劳烦帮我查一下资料库',
    '用不用查一下资料库里的内容',
    '该不该查一下资料库里的内容',
    '行不行查一下资料库里的内容',
    '好不好查一下资料库里的内容',
    '打开资料库，查一下动量',
    '从资料库中，找出关于动量的内容',
    '资料库中关于动量守恒的内容，帮我找一下',
    '资料库里关于动量的内容，帮我查一下',
    '资料库里关于动量的内容，总结一下',
    '根据资料库里的内容，总结动量守恒',
    '总结一下资料库里的内容',
    '帮我总结资料库里的内容',
    '解释一下资料库里的动量守恒',
    '分析资料库里的内容',
    '回答资料库里的问题',
    '把资料库里的内容总结一下',
    '查一下资料库里的内容，要注意哪些格式要求',
    '查一下资料库里的内容，然后告诉我这道题怎么做',
    '查一下资料库，怎么用动量定理',
    '查一下资料库里的动量守恒定律怎么用'
  ])('连接词/复合祈使/总结解释类动作/跨逗号请求触发显式查库：%s', (content) => {
    expect(trigger(content)).toMatchObject({
      triggered: true,
      explicitLibraryRequest: true,
      allowAllEntries: true
    });
  });
});

describe('触发判定：点名资料与内容词隔离', () => {
  it.each([
    ['根据《物理讲义》第 2 页，这道题怎么做', 'lib-physics', '第 2 页'],
    ['帮我查一下《物理讲义》第 2 页的例题怎么做', 'lib-physics', '第 2 页'],
    ['《物理讲义》第 2 页的公式怎么用', 'lib-physics', '第 2 页'],
    ['用不用查一下《物理讲义》第 2 页', 'lib-physics', '第 2 页'],
    ['不要查资料库里的内容请根据《物理讲义》第 2 页解释', 'lib-physics', '第 2 页'],
    ['《物理讲义》MP3', 'lib-physics', undefined],
    ['解释不能使用《物理讲义》的原因', 'lib-physics', undefined],
    ['关于禁止使用《物理讲义》的说明是什么', 'lib-physics', undefined],
    ['关于拒绝使用《物理讲义》的规定', 'lib-physics', undefined],
    ['分析避免使用《物理讲义》的方法', 'lib-physics', undefined],
    ['课堂笔记里有没有关于导数的内容', 'lib-class', undefined],
    ['学习笔记中关于极限的公式是什么', 'lib-notes', undefined],
    ['学习笔记里关于导数的部分是什么', 'lib-notes', undefined]
  ])('分句方法咨询/内容词否定不毒化独立点名与定位（%s）', (content, entryId, expectedLocator) => {
    const locators = expectedLocator === undefined ? [] : [expectedLocator];
    expect(trigger(content)).toMatchObject({
      triggered: true,
      explicitLibraryRequest: false,
      allowAllEntries: false,
      focused: [{ entryId, locators }]
    });
  });

  it.each([
    '不要《物理讲义》里的内容',
    '不要给我《物理讲义》里的内容',
    '别碰《物理讲义》',
    '别想《物理讲义》',
    '不要参考一下《物理讲义》'
  ])('否定的点名资料不触发：%s', (content) => {
    expect(trigger(content)).toEqual(falseResult);
  });
});

describe('触发判定：目标后置否定与陈述作用域', () => {
  it.each([
    '资料库不用查',
    '资料库里不用查',
    '资料库不要查',
    '资料库别查了',
    '资料库里别查了',
    '资料库不查',
    '资料库不用找了',
    '资料库不用看了',
    '资料库不需要查',
    '资料库无需查阅',
    '资料库待会查',
    '资料库明天看',
    '资料库周末读',
    '资料库你查了吗',
    '资料库待会看',
    '资料库我待会查一下',
    '资料库明天查一下',
    '资料库免费阅读',
    '我在资料库里没查到',
    '我看了资料库',
    '我也查了资料库',
    '你看了资料库吗'
  ])('目标后置否定、完成体、将来陈述不误触发：%s', (content) => {
    expect(trigger(content)).toEqual(falseResult);
  });
});

describe('触发判定：方法咨询、能力与检索失败边界', () => {
  it.each([
    '资料库怎么看',
    '资料库里怎么看内容',
    '资料库怎么搜',
    '资料库怎么搜资料',
    '资料库如何搜资料',
    '资料库能查吗',
    '资料库里查不到怎么办',
    '资料库里查不到内容',
    '资料库里搜不到怎么办',
    '资料库里搜不到内容',
    '资料库里找不到动量怎么办',
    '资料库查资料操作',
    '查资料库操作',
    '资料库观看指南'
  ])('功能/操作/能力/检索失败咨询不触发：%s', (content) => {
    expect(trigger(content)).toEqual(falseResult);
  });
});

describe('触发判定：通用标题评价、使用咨询与讨论', () => {
  it.each([
    '物理讲义怎么复习',
    '物理讲义怎么分析',
    '物理讲义怎么总结',
    '物理讲义怎么学习',
    '物理讲义有错误',
    '物理讲义哪里错了',
    '物理讲义值得买吗',
    '物理讲义和课堂笔记有什么区别',
    '物理讲义怎么讲解',
    '学习笔记怎么总结',
    '物理试卷怎么分析',
    '分析一下物理讲义的质量',
    '评价一下《物理讲义》',
    '介绍一下《物理讲义》',
    '《物理讲义》的难度怎么样',
    '《物理讲义》好用吗',
    '《物理讲义》适合我吗',
    '《物理讲义》讲得不对',
    '《物理讲义》 怎么样',
    '物理讲义 怎么样',
    '@物理讲义 难吗',
    '@物理讲义 这本书怎么样',
    '物理讲义如何使用',
    '物理讲义怎么使用'
  ])('通用标题评价/使用咨询/讨论不误触发：%s', (content) => {
    expect(trigger(content)).toEqual(falseResult);
  });

  it('重叠标题仅聚焦用户精确点名的资料而非标题子串', () => {
    const overlapping = [
      entry('lib-physics-base', '物理', '物理.pdf', 'pdf'),
      entry('lib-physics', '物理讲义', '物理讲义.pdf', 'pdf'),
      entry('lib-lecture', '讲义', '讲义.pdf', 'pdf')
    ];
    for (const content of [
      '根据《物理讲义》第 2 页解释动量',
      '根据物理讲义第 2 页解释动量'
    ]) {
      const result = detectReferenceTrigger(content, [], overlapping);
      expect(result).toMatchObject({
        triggered: true,
        explicitLibraryRequest: false,
        allowAllEntries: false,
        focused: [{ entryId: 'lib-physics', locators: ['第 2 页'] }]
      });
      expect(result.focused).toHaveLength(1);
    }
  });
});
