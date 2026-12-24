// 主页视觉骨架的占位预览数据。
// 置顶预设来自预设库（PresetProvider），其余占位数据留给后续票据。

export interface HomeHeroPreview {
  eyebrow: string;
  title: string;
  subtitle: string;
  ctaTitle: string;
  ctaSubtitle: string;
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
