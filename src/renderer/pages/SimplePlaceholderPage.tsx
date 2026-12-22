import { ComingSoonPanel } from '../components/ComingSoonPanel';
import type { IconName } from '../components/Icon';
import { PageShell } from '../components/PageShell';

const PAGES: Record<
  'todo' | 'timer' | 'stats' | 'inspiration' | 'management' | 'profile',
  { title: string; panelTitle: string; description: string; icon: IconName }
> = {
  todo: {
    title: '待办',
    panelTitle: '今日待办',
    description: '待办清单、跨日顺延与主页待办卡片将在后续版本呈现。',
    icon: 'todo'
  },
  timer: {
    title: '计时',
    panelTitle: '计时器',
    description: '正计时、倒计时、番茄钟、科目选择与白噪音将在后续版本呈现。',
    icon: 'timer'
  },
  stats: {
    title: '学习统计',
    panelTitle: '学习统计',
    description: '基于计时记录的多天趋势折线图与科目占比饼图将在后续版本呈现。',
    icon: 'sparkle'
  },
  inspiration: {
    title: '每日灵感',
    panelTitle: '每日灵感',
    description: '由模型生成的「专有名词 + 一句话解释」将在后续版本呈现。',
    icon: 'sparkle'
  },
  management: {
    title: '预设与技巧管理',
    panelTitle: '预设与技巧',
    description: '预设与技巧的查看、新建、编辑与导入导出将在后续版本呈现。',
    icon: 'library'
  },
  profile: {
    title: '个人',
    panelTitle: '个人设置',
    description: '昵称与头像、模型设置、外观与数据管理将在后续版本呈现。',
    icon: 'user'
  }
};

export type SimplePageKey = keyof typeof PAGES;

export function SimplePlaceholderPage({ page }: { page: SimplePageKey }): React.JSX.Element {
  const content = PAGES[page];
  return (
    <PageShell title={content.title}>
      <ComingSoonPanel icon={content.icon} title={content.panelTitle} description={content.description} />
    </PageShell>
  );
}

export function TodoPage(): React.JSX.Element {
  return <SimplePlaceholderPage page="todo" />;
}

export function TimerPage(): React.JSX.Element {
  return <SimplePlaceholderPage page="timer" />;
}

export function StatsPage(): React.JSX.Element {
  return <SimplePlaceholderPage page="stats" />;
}

export function InspirationPage(): React.JSX.Element {
  return <SimplePlaceholderPage page="inspiration" />;
}

export function ManagementPage(): React.JSX.Element {
  return <SimplePlaceholderPage page="management" />;
}

export function ProfilePage(): React.JSX.Element {
  return <SimplePlaceholderPage page="profile" />;
}
