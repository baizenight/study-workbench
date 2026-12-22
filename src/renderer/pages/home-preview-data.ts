// 主页视觉骨架的占位预览数据。
// 真实数据接入与交互（工作区预设、待办、计时器、统计、每日灵感）留给后续票据。

export type PresetTone = 'purple' | 'warm' | 'mint';

export interface HomeHeroPreview {
  eyebrow: string;
  title: string;
  subtitle: string;
  ctaTitle: string;
  ctaSubtitle: string;
}

export interface HomePresetPreview {
  id: string;
  glyph: string;
  name: string;
  meta: string;
  tone: PresetTone;
}

export interface HomeTodoPreview {
  id: string;
  text: string;
  done: boolean;
  postponed: boolean;
}

export interface HomeTimerModePreview {
  id: string;
  label: string;
  active: boolean;
}

export interface HomeTimerPreview {
  status: string;
  time: string;
  round: string;
  subjectLabel: string;
  subject: string;
  noise: string;
}

export interface HomeStatsPreview {
  value: string;
  delta: string;
  caption: string;
}

export interface HomeInspirationPreview {
  id: string;
  title: string;
  text: string;
}

export interface HomeTrendPointPreview {
  label: string;
  /** 0–100 的相对高度，仅用于占位曲线。 */
  value: number;
}

export const HOME_HERO: HomeHeroPreview = {
  eyebrow: '12月22日 · 周二 · 期末备考中',
  title: '你好，今天想学什么？',
  subtitle: '选一个置顶预设直接开始，或快速进入你正在冲刺的工作区。',
  ctaTitle: '快速开始',
  ctaSubtitle: '进入「期末冲刺」工作区'
};

export const HOME_PRESETS: readonly HomePresetPreview[] = [
  {
    id: 'calculus',
    glyph: '∫',
    name: '微积分',
    meta: '高等数学 · 数学预设',
    tone: 'purple'
  },
  {
    id: 'linear-algebra',
    glyph: 'Aᵀ',
    name: '线性代数',
    meta: '矩阵与向量 · 数学预设',
    tone: 'warm'
  },
  {
    id: 'english',
    glyph: 'En',
    name: '英语',
    meta: '阅读与写作 · 语言预设',
    tone: 'mint'
  }
];

export const HOME_TODOS: readonly HomeTodoPreview[] = [
  { id: 'todo-1', text: '订正高数模拟卷一错题 3 道', done: true, postponed: false },
  { id: 'todo-2', text: '英语作文：图表描述开头段背诵', done: true, postponed: false },
  { id: 'todo-3', text: '复习多元函数极值·拉格朗日乘数法', done: false, postponed: false },
  { id: 'todo-4', text: '背诵特征值与相似对角化判定', done: false, postponed: true },
  { id: 'todo-5', text: '概率论：贝叶斯公式 3 道例题', done: false, postponed: true },
  { id: 'todo-6', text: '计网：TCP 三次握手与四次挥手', done: false, postponed: false },
  { id: 'todo-7', text: '近代史纲要：辛亥革命时间线', done: false, postponed: true },
  { id: 'todo-8', text: '六级核心词 30 个（List 3）', done: false, postponed: false }
];

export const HOME_TODO_DATE_LABEL = '今天 · 12月22日 周二';

const completedTodoCount = HOME_TODOS.filter((todo) => todo.done).length;

export const HOME_TODO_SUMMARY = {
  completedCount: completedTodoCount,
  totalCount: HOME_TODOS.length,
  pillLabel: `${completedTodoCount} / ${HOME_TODOS.length} 完成`,
  footerLabel: `今日已完成 ${completedTodoCount} / ${HOME_TODOS.length}`
} as const;

export const HOME_TIMER_MODES: readonly HomeTimerModePreview[] = [
  { id: 'count-up', label: '正计时', active: false },
  { id: 'count-down', label: '倒计时', active: false },
  { id: 'pomodoro', label: '番茄钟', active: true }
];

export const HOME_TIMER: HomeTimerPreview = {
  status: '番茄钟 · 专注中',
  time: '18:42',
  round: '第 2 / 4 轮 · 25:00 专注',
  subjectLabel: '本次科目',
  subject: '微积分',
  noise: '白噪音 · 雨声 60% · 播放中'
};

export const HOME_STATS: HomeStatsPreview = {
  value: '2h 45m',
  delta: '32 分钟',
  caption: '今日累计学习 · 较昨日同时段 +32 分钟'
};

export const HOME_TREND_POINTS: readonly HomeTrendPointPreview[] = [
  { label: '周三', value: 38 },
  { label: '周四', value: 52 },
  { label: '周五', value: 30 },
  { label: '周六', value: 62 },
  { label: '周日', value: 44 },
  { label: '周一', value: 72 },
  { label: '今天', value: 86 }
];

export const HOME_INSPIRATIONS: readonly HomeInspirationPreview[] = [
  {
    id: 'inspired-1',
    title: '拉格朗日乘数法',
    text: '在约束曲线上找极值时，把目标函数与约束方程「打包」成一个新函数，再对它求偏导。'
  },
  {
    id: 'inspired-2',
    title: '特征值',
    text: '矩阵作用在某个向量上只把它拉伸或压缩、不改变方向时，那个伸缩倍数就是特征值。'
  }
];

export const HOME_INSPIRATION_FOOTER = '取自最近 7 天计时科目 · 已缓存本地';
