import { PageShell } from '../components/PageShell';
import { TodoCard } from '../components/todo/TodoCard';

export function HomePage(): React.JSX.Element {
  return (
    <PageShell title="主页">
      <section className="home-hero">
        <p className="home-hero-eyebrow">学习工作台</p>
        <h2 className="home-hero-title">你好，今天想学什么？</h2>
        <p className="home-hero-description">先记下今天要做的事，再开始一段专注学习。</p>
      </section>
      <div className="home-cards">
        <TodoCard />
        <section className="home-card home-card-placeholder" aria-label="后续卡片">
          <p className="home-card-placeholder-text">
            计时器、学习统计与每日灵感卡片将在后续版本接入。
          </p>
        </section>
      </div>
    </PageShell>
  );
}
