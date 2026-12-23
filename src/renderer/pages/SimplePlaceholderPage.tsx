import { ComingSoonPanel } from '../components/ComingSoonPanel';
import type { IconName } from '../components/Icon';
import { PageShell } from '../components/PageShell';

const PAGES: Record<
  'inspiration',
  { title: string; panelTitle: string; description: string; icon: IconName }
> = {
  inspiration: {
    title: '每日灵感',
    panelTitle: '每日灵感',
    description: '由模型生成的「专有名词 + 一句话解释」将在后续版本呈现。',
    icon: 'sparkle'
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

export function InspirationPage(): React.JSX.Element {
  return <SimplePlaceholderPage page="inspiration" />;
}
