function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function sortedUnique(values: readonly string[]): string[] {
  return [...new Set(values)].sort((left, right) => right.length - left.length || left.localeCompare(right));
}

/** 只在规范化阶段移除的正向提醒语；扫描处理，不做边界模糊的整串替换。 */
export const POSITIVE_REMINDERS = Object.freeze(
  sortedUnique([
    '我不得不说', '不要忘了', '不要忘记', '不要遗漏', '不要漏了', '别忘了',
    '别忘记', '别遗漏', '别漏了', '不要紧', '不得不说', '不得不'
  ])
);

export const SENTENCE_DELIMITERS = new Set(['。', '；', ';', '！', '!', '？', '?', '\n']);
export const CLAUSE_DELIMITERS = new Set(['，', ',']);
export const CONTRAST_WORDS = ['但是', '不过', '可是', '而是', '然而', '却', '但'] as const;

/**
 * 祈使/请求前缀的语用槽位词元。
 * A-not-A 形式必须整体词元匹配（如「能不能」「可不可以」），不能在任意边界做字符串替换。
 */
export const REQUEST_PREFIX_TOKENS = Object.freeze(
  sortedUnique([
    '可以不可以', '可不可以', '需不需要', '能不能', '行不行', '好不好', '要不要', '用不用', '该不该', '能否', '可否',
    '我想让你', '我想知道', '我想了解', '我想', '我要', '我需要', '我想要', '想知道', '想了解', '希望', '想要', '想', '需要',
    '请问一下', '请问', '麻烦你', '麻烦', '劳驾', '拜托', '劳烦', '请您', '请你', '请记得', '请',
    '一定要', '一定', '务必', '记得',
    '帮我个忙', '帮我', '帮忙', '帮', '替我', '给你', '给我', '跟我', '让你', '帮你', '帮您', '给', '跟',
    '参考一下', '打开', '使用', '通过', '利用', '借助', '根据', '依据', '按照', '依照', '按',
    '参考', '结合', '基于', '针对', '围绕', '用一下', '用', '从', '在', '把', '将', '到', '去', '对', '往',
    '另外', '顺便', '然后', '最后', '接着', '并且', '并', '同时', '此外', '还有', '接下来', '首先',
    '任务：', '任务:',
    '我们', '你', '您', '我', '再', '先', '来', '可以', '能够', '能'
  ])
);

/** 只表示愿望/询问、本身不构成动作的前缀词元。 */
export const PREFIX_INQUIRY_TOKENS = new Set(['我想知道', '我想了解', '想知道', '想了解']);

/** 本身带「开始使用/唤起」语义、可以作为整句请求的前缀词元。 */
export const PREFIX_ACTION_TOKENS = new Set(['打开']);

/** 纯主语代词：用于区分「我看完了」这类陈述与祈使。 */
export const SUBJECT_PRONOUN_TOKENS = new Set(['我', '我们', '你', '您']);

/** 动作谓词词干；时态/结果/语气后缀由解析器统一处理，不枚举完整表面形式。 */
export const PREDICATE_STEMS = Object.freeze(
  sortedUnique([
    '检索', '搜索', '查询', '查找', '查阅', '查看', '翻阅', '调取', '调出',
    '总结', '归纳', '对比', '比较', '核对', '对照', '解释', '分析', '回答', '概括', '梳理', '提炼', '说明', '翻译', '给出',
    '介绍', '告诉', '讲解', '整理', '阅读', '打开', '使用', '列举', '引用', '讨论',
    '查', '搜', '翻', '找', '看', '读', '列', '讲', '说', '聊', '谈', '问'
  ])
);

/** 控制关系/说话方式的名词化动词：裸目标「介绍一下资料库」不算检索请求，带内容载体才算。 */
export const SPEECH_META_STEMS = new Set([
  '介绍', '说明', '讲', '说', '聊', '谈', '讨论', '告诉'
]);

/** 资料库目标后可以自然出现的内容载体名词（按长度降序，供最长匹配）。 */
export const CARRIER_NOUNS = Object.freeze(
  sortedUnique([
    '资料内容', '内容', '部分', '资料', '文档', '知识', '信息', '文件', '重点', '要点', '考点',
    '公式', '定理', '定义', '概念', '知识点', '例题', '题目', '问题', '答案', '结论', '说明', '材料', '步骤'
  ])
);

const CARRIER_NOUN_SOURCE = CARRIER_NOUNS.map(escapeRegExp).join('|');
const CONTENT_MARKERS = [...CARRIER_NOUNS, '操作说明'].map(escapeRegExp).join('|');

/** 标题/资料库显式提及的辅助语用词元，用于正向引导尾识别（根据/请根据...）。 */
const REFERENCE_ACTION_VERBS = Object.freeze(
  sortedUnique([...PREDICATE_STEMS, '根据', '依据', '按照', '依照', '按', '参考', '结合', '基于', '针对', '围绕'])
);
export const REFERENCE_ACTION_SOURCE = REFERENCE_ACTION_VERBS.map(escapeRegExp).join('|');

export const ADVICE_QUESTION_PATTERN =
  /(?:应该|应当|需要|要|该)\s*(?:注意|留意|当心)\s*(?:什么|哪(?:些)?(?:方面|地方|点)?|啥)(?=\s*(?:[？?吗呢]|$))/u;

export const LIBRARY_HOWTO_PATTERN = new RegExp(
  `资料库(?:里面|里|中|内)?[^，,。；;！!？?\\n]{0,16}?` +
    '(?:怎么|如何|怎样|咋)[^，,。；;！!？?\\n]*',
  'u'
);

export const GENERIC_SEARCH_HOWTO_PATTERN = new RegExp(
  `(?:检索|搜索|查询|查找|查资料|搜索资料|检索资料)[^，,。；;！!？?\\n]{0,8}?` +
    '(?:怎么|如何|怎样|咋)[^，,。；;！!？?\\n]*',
  'u'
);

/** 资料库属性/状态评价问句（难吗/快吗/怎么样等），区别于内容载体询问。 */
export const LIBRARY_EVALUATION_QUESTION_PATTERN = new RegExp(
  `资料库(?:里面|里|中|内)?[^，,。；;！!？?\\n]{0,16}?` +
    '(?:怎么样|好不好|难不难|难吗|快吗|慢吗|贵吗|好用吗|值得买吗|值得吗|适合我吗|有错误|有误|哪里错了|哪里不对|不对)',
  'u'
);

export const REVERSE_HOWTO_PATTERN = new RegExp(
  `(?:怎么|如何|怎样|咋)\\s*(?:用|使用|操作|查|搜|找|看|读|检索|搜索|打开|总结|分析|解释|回答)\\s*(?:资料库|资料)`,
  'u'
);

/** 资料库功能/方法/教程类名词咨询；限制目标与名词间跨度，避免吞掉内容型「动量守恒定律怎么用」。 */
export const FEATURE_METHOD_PATTERN = new RegExp(
  `资料库(?:里面|里|中|内)?[^，,。；;！!？?\\n]{0,6}?` +
    '(?:方法|办法|技巧|教程|步骤|流程|注意事项|要点|攻略|窍门|功能|用法|操作|指南|工具)',
  'u'
);

export const LIBRARY_INTRO_PATTERN =
  /资料库(?:里面|里|中|内)?(?:的)?(?:使用)?(?:说明|介绍)\s*$/u;

export const GENERIC_METHOD_NOUN_PATTERN = new RegExp(
  `(?:检索|搜索|查询|查找|查资料|查阅|翻阅|调取)[^，,。；;！!？?\\n]{0,8}?` +
    '(?:方法|办法|技巧|教程|步骤|流程|注意事项|要点|攻略|窍门|功能|用法|操作|指南|工具)',
  'u'
);

export const GENERIC_METHOD_QUESTION_PATTERN =
  /(?:有什么|有哪些|有啥|需要什么|要什么|需要哪些)(?:技巧|方法|办法|步骤|流程|注意事项|要点|攻略|窍门|建议|经验|工具|功能|权限|条件)/u;

export const LIBRARY_CAPABILITY_PATTERN =
  /资料库(?:里面|里|中|内)?(?:的)?[^，,。；;！!？?\n]{0,4}?(?:能不能|可不可以|能否|可否|能|可以|能够)\s*(?:查|搜|检索|搜索|查询|查找|看|读|用)(?:到)?(?:吗|么|嘛|呢|[？?])?/u;

export const LIBRARY_FAILURE_PATTERN =
  /资料库(?:里面|里|中|内)?[^，,。；;！!？?\n]{0,16}?(?:查不到|搜不到|找不到|没查到|没搜到|没找到|查不了|搜不了|用不了|打不开|看不了)/u;

export const TARGET_CONTENT_REFERENCE_PATTERN = new RegExp(
  `资料库(?:里面|里|中|内)(?:的)?(?:` +
    `(?:有没有|有哪些|有什么)?(?:有?关于|有关)[^，,。；;！!？?\\n]{1,24}?(?:的)?(?:${CONTENT_MARKERS})?|` +
    `(?:有没有|有哪些|有什么)?(?:${CONTENT_MARKERS})|` +
    `[^，,。；;！!？?\\n]{0,10}?的(?:${CONTENT_MARKERS}))`,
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

export const GENERIC_METADATA_SUFFIX =
  /^\s*(?:的)?\s*(?:作者是谁|是谁写的|是谁编的|谁写的|多少钱|价格是多少|什么价格|贵不贵|有电子版吗|有电子版|有PDF吗|有pdf吗|有电子书吗|哪里买|哪里下载|在哪买|能下载吗|可以下载吗|出版了吗|出版社是哪)/u;

export const GENERIC_PAST_SUFFIX =
  /^\s*(?:查看|阅读|查阅|看|读|学|复习|做|查|用|听|买)(?:了|过)(?:吗|么|没|没有|呢)?/u;

export const META_DISCUSSION_PREFIX =
  /^\s*(?:(?:随便)?(?:聊聊|谈谈|说说|讨论|评价|点评|分析|介绍|推荐|分享)|(?:讨论|评价|点评|分析|介绍|推荐|分享|聊|谈)一下|闲聊)\s*$/u;

export const COMPARISON_PATTERN =
  /(?:和|与|跟|同)[^，,。；;！!？?\n]{1,20}?(?:有什么区别|有何区别|区别|差别|比较|对比|有什么不同|一样吗|哪个好|哪个更好)|^\s*(?:比较|对比)(?:一下)?/u;

export const LOCATIVE_CONTENT_PATTERN = new RegExp(
  `^(?:里面|里|中|内)(?:的)?\\s*(?:(?:有没有|有关于|有关|关于|有哪些|有什么|是什么|讲了什么|说了什么|写的什么|写了什么|说的什么|写着什么)|` +
    `[^，,。；;！!？?\\n]{0,12}?(?:${CARRIER_NOUN_SOURCE}))`,
  'u'
);

export { CARRIER_NOUN_SOURCE };
