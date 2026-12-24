function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function sortedUnique(values: readonly string[]): string[] {
  return [...new Set(values)].sort((left, right) => right.length - left.length || left.localeCompare(right));
}

export const SENTENCE_DELIMITERS = new Set(['。', '；', ';', '！', '!', '？', '?', '\n']);
export const CLAUSE_DELIMITERS = new Set(['，', ',']);
export const CONTRAST_WORDS = ['但是', '不过', '可是', '而是', '然而', '却', '但'] as const;

export const POSITIVE_REMINDERS = Object.freeze(
  sortedUnique([
    '我不得不说', '不要忘了', '不要忘记', '不要遗漏', '不要漏了', '别忘了',
    '别忘记', '别遗漏', '别漏了', '不要紧', '不得不说', '不得不'
  ])
);

/** 只用于解析祈使前缀的语用词元；本身不代表内容。 */
export const REQUEST_PREFIX_TOKENS = Object.freeze(
  sortedUnique([
    ...POSITIVE_REMINDERS,
    '用不用', '该不该', '可以不可以', '可不可以', '需不需要', '能不能', '行不行', '好不好', '要不要',
    '请问一下', '请问', '麻烦你', '麻烦', '劳驾', '拜托', '劳烦', '请您', '请你', '请',
    '我想让你', '我想要', '我想', '我要', '我需要', '想要', '想', '需要', '记得', '请记得', '一定要', '一定', '务必',
    '帮我个忙', '帮我', '帮忙', '帮', '替我', '给我', '让你', '帮你', '帮您',
    '打开', '使用', '通过', '利用', '借助', '根据', '依据', '按照', '依照', '按', '参考', '结合', '基于', '针对', '围绕',
    '用一下', '用', '从', '在', '把', '将', '到', '去', '对', '往',
    '另外', '顺便', '然后', '最后', '接着', '并且', '并', '同时', '此外', '还有', '接下来', '首先',
    '任务：', '任务:',
    '你', '您', '我', '再', '先', '来', '可以', '能够', '能', '能否', '可否'
  ])
);

export const LIBRARY_ACTION_VERBS = Object.freeze(
  sortedUnique([
    '查一下', '查一查', '查查', '查询一下', '查询', '查找一下', '查找', '查阅一下', '查阅', '查看一下', '查看', '查',
    '检索一下', '检索', '搜索一下', '搜索', '搜一下', '搜', '翻阅一下', '翻阅', '翻翻', '翻',
    '调取', '调出', '找一下', '找一找', '找找', '找出来', '找出', '找到', '找',
    '看看', '看一下', '看', '读一下', '阅读', '读',
    '总结一下', '总结', '解释一下', '解释', '分析一下', '分析', '回答一下', '回答',
    '概括一下', '概括', '梳理一下', '梳理', '提炼一下', '提炼', '说明一下', '说明',
    '翻译一下', '翻译', '介绍一下', '介绍', '告诉我'
  ])
);

export const IMPERATIVE_VERBS: ReadonlySet<string> = new Set(
  LIBRARY_ACTION_VERBS.filter((verb) => /(?:一下|一查|一找|查查|翻翻|找找|看看)$/u.test(verb))
);

const EXTRA_REFERENCE_ACTIONS = [
  '根据', '依据', '按照', '依照', '按', '参考', '结合', '基于', '针对', '围绕',
  '讲解', '讲讲', '讲一讲', '讲什么', '讲了什么', '讲', '引用', '打开', '使用', '用',
  '把', '拿', '提', '说', '聊', '问', '谈', '讨论'
];

export const REFERENCE_ACTION_VERBS = Object.freeze(
  sortedUnique([...LIBRARY_ACTION_VERBS, ...EXTRA_REFERENCE_ACTIONS])
);

export const LIBRARY_ACTION_SOURCE = LIBRARY_ACTION_VERBS.map(escapeRegExp).join('|');
export const REFERENCE_ACTION_SOURCE = REFERENCE_ACTION_VERBS.map(escapeRegExp).join('|');
export const REFERENCE_INTENT_PATTERN = new RegExp(`(?:${REFERENCE_ACTION_SOURCE})`, 'u');

export const ADVICE_QUESTION_PATTERN =
  /(?:应该|应当|需要|要|该)\s*注意(?:什么|哪(?:些)?(?:方面|地方|点)?|啥)(?=\s*(?:[？?吗呢]|$))/u;

export const LIBRARY_HOWTO_PATTERN = new RegExp(
  '资料库(?:里面|里|中|内)?(?:的)?(?:检索功能|搜索功能|查询功能|检索|搜索|查询|查找|查资料|使用|操作|功能|用法)?' +
    '(?:的)?\\s*(?:怎么|如何|怎样|咋)\\s*(?:用|使用|操作|做|查|搜|找|看|读|检索|搜索|打开|总结|分析|解释|回答)',
  'u'
);

export const GENERIC_SEARCH_HOWTO_PATTERN = new RegExp(
  `(?:检索|搜索|查询|查找|查资料|搜索资料|检索资料)[^，,。；;！!？?\\n]{0,8}?` +
    '(?:怎么|如何|怎样|咋)\\s*(?:用|使用|操作|做|查|搜|找|看|读|检索|搜索|打开|总结|分析|解释|回答)',
  'u'
);

export const REVERSE_HOWTO_PATTERN = new RegExp(
  `(?:怎么|如何|怎样|咋)\\s*(?:用|使用|操作|查|搜|找|看|读|检索|搜索|打开|总结|分析|解释|回答)\\s*(?:资料库|资料)`,
  'u'
);

export const FEATURE_METHOD_PATTERN = new RegExp(
  `资料库(?:的)?(?:检索功能|搜索功能|查询功能|检索|搜索|查询|查找|查资料|查|使用|功能)?` +
    `(?:的)?(?:正确|常用|好)?(?:的)?(?:方法|办法|技巧|教程|步骤|流程|注意事项|要点|攻略|窍门|功能|用法|操作|指南|工具)`,
  'u'
);

export const GENERIC_METHOD_NOUN_PATTERN = new RegExp(
  `(?:检索|搜索|查询|查找|查资料|查阅|翻阅|调取)[^，,。；;！!？?\\n]{0,8}?` +
    `(?:的)?(?:正确|常用|好)?(?:的)?(?:方法|办法|技巧|教程|步骤|流程|注意事项|要点|攻略|窍门|功能|用法|工具)`,
  'u'
);

export const GENERIC_METHOD_QUESTION_PATTERN =
  /(?:有什么|有哪些|有啥|需要什么|要什么|需要哪些)(?:技巧|方法|步骤|流程|注意事项|要点|攻略|窍门|建议|经验|工具|功能|权限|条件)/u;

const CONTENT_MARKERS = '操作说明|内容|部分|公式|定理|定义|概念|知识点|例题|题目|答案|结论|说明|材料|文档|资料|信息|步骤';

export const TARGET_CONTENT_REFERENCE_PATTERN = new RegExp(
  `资料库(?:里面|里|中|内)(?:的)?(?:(?:关于|有关)[^，,。；;！!？?\\n]{1,24}?(?:的)?(?:${CONTENT_MARKERS})?|` +
    `(?:${CONTENT_MARKERS})|[^，,。；;！!？?\\n]{0,10}?的(?:${CONTENT_MARKERS}))`,
  'u'
);

export const LOCATOR_PATTERNS: readonly RegExp[] = [
  /第\s*\d+\s*(?:页幻灯片|页|段|张|节)/u,
  /(?<![A-Za-z0-9])P\s*\d+(?![A-Za-z0-9])/iu,
  /时间戳\s*[:：]\s*\d{1,2}:\d{2}(?:\s*[-~～–—]\s*\d{1,2}:\d{2})?/u,
  /\d{1,2}:\d{2}\s*[-~～–—]\s*\d{1,2}:\d{2}/u
];

export const GENERIC_EVALUATION_SUFFIX =
  /^\s*(?:的)?\s*(?:这本书|那本书|这本书籍|难度|质量|内容|口碑|评价|水平|价格|作者|出版社)?\s*(?:怎么样|如何|好不好|难不难|难吗|有用吗|值得买吗|值得吗|值不值得|靠谱吗|可信吗|推荐吗|值得读吗|值得看吗|适合我吗|好用吗)/u;

export const GENERIC_HOWTO_SUFFIX =
  /^\s*(?:这本书|那本书)?\s*(?:怎么|如何|怎样|咋)\s*(?:写|做|用|使用|学习|复习|分析|总结|讲解|讲|看|查|读|阅读|理解|学|处理|解决|入门|掌握)/u;

export const GENERIC_EVALUATION_AFTER =
  /^\s*(?:里头|里面|里|中|内)?\s*(?:有错误|有误|哪里错了|哪里不对|错了|(?:讲|说)(?:的|得)?不对|讲得错|不准确|不对)/u;

export const META_DISCUSSION_PREFIX =
  /^\s*(?:(?:随便)?(?:聊聊|谈谈|说说|讨论|评价|点评|分析|介绍|推荐|分享)|(?:讨论|评价|点评|分析|介绍|推荐|分享|聊|谈)一下|闲聊)\s*$/u;

export const COMPARISON_PATTERN =
  /(?:和|与|跟|同)[^，,。；;！!？?\n]{1,20}?(?:有什么区别|有何区别|区别|差别|比较|对比|有什么不同|一样吗|哪个好|哪个更好)|^\s*(?:比较|对比)(?:一下)?/u;

export const LOCATIVE_CONTENT_PATTERN =
  /^(?:里面|里|中|内)(?:的)?\s*(?:(?:有没有|有关于|有关|关于|有哪些|有什么|讲了什么|说的什么|写着什么)|[^，,。；;！!？?\n]{0,12}?(?:内容|部分|公式|定理|定义|概念|知识点|例题|题目|答案|结论|说明|重点|要点|考点))/u;
